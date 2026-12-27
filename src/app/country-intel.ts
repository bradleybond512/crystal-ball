import type { AppContext, AppModule, CountryBriefSignals } from '@/app/app-context';
import type { TimelineEvent } from '@/components/CountryTimeline';
import { CountryTimeline } from '@/components/CountryTimeline';
import { CountryBriefPage } from '@/components/CountryBriefPage';
import { reverseGeocode } from '@/utils/reverse-geocode';
import { getCountryAtCoordinates, hasCountryGeometry, isCoordinateInCountry, ME_STRIKE_BOUNDS } from '@/services/country-geometry';
import { calculateCII, getCountryData, TIER1_COUNTRIES, type CountryScore } from '@/services/country-instability';
import { signalAggregator } from '@/services/signal-aggregator';
import { dataFreshness } from '@/services/data-freshness';
import { fetchCountryMarkets } from '@/services/prediction';
import { collectStoryData } from '@/services/story-data';
import { renderStoryToCanvas } from '@/services/story-renderer';
import { openStoryModal } from '@/components/StoryModal';
import { MarketServiceClient } from '@/generated/client/crystalball/market/v1/service_client';
import { BETA_MODE } from '@/config/beta';
import { mlWorker } from '@/services/ml-worker';
import { t } from '@/services/i18n';
import { trackCountrySelected, trackCountryBriefOpened } from '@/services/analytics';
import type { StrategicPosturePanel } from '@/components/StrategicPosturePanel';
import { fetchWorldBankProfile, formatWorldBankContext } from '@/services/world-bank';
import { evaluateWatchlistPlaybook } from '@/services/watchlist-playbooks';
import { slog } from '@/services/structured-log';
import type { WatchCountrySnapshot } from '@/components/WatchlistPanel';

// Keep the existing truthy default semantics, evaluating the fallback lazily.
function truthyFallback<T>(value: T | null | undefined, fallback: () => T): T {
  if (value) return value;
  return fallback();
}

type IntlDisplayNamesCtor = new (
  locales: string | string[],
  options: { type: 'region' }
) => { of: (code: string) => string | undefined };

export class CountryIntelManager implements AppModule {
  private ctx: AppContext;
  private briefRequestToken = 0;

  constructor(ctx: AppContext) {
 this.ctx = ctx;
  }

  init(): void {
 this.setupCountryIntel();
  }

  destroy(): void {
 this.briefRequestToken++;
 this.ctx.countryTimeline?.destroy();
 this.ctx.countryTimeline = null;
 this.ctx.countryBriefPage = null;
  }

  private setupCountryIntel(): void {
 if (!this.ctx.map) return;
 this.ctx.countryBriefPage = new CountryBriefPage();
 this.ctx.countryBriefPage.setShareStoryHandler((code, name) => {
 this.ctx.countryBriefPage?.hide();
 this.openCountryStory(code, name);
 });
 this.ctx.countryBriefPage.setExportImageHandler((code, name) => {
 void this.exportCountryImage(code, name);
 });

 this.ctx.map.onCountryClicked((countryClick) => {
 // Retain synchronous dispatch and the old async callback's rejection boundary.
 void new Promise<void>((resolve) => {
  if (countryClick.code && countryClick.name) {
   trackCountrySelected(countryClick.code, countryClick.name, 'map');
   void this.openCountryBriefByCode(countryClick.code, countryClick.name);
  } else {
   void this.openCountryBrief(countryClick.lat, countryClick.lon);
  }
  resolve();
 });
 });

 this.ctx.countryBriefPage.onClose(() => {
 this.briefRequestToken++;
 this.ctx.map?.clearCountryHighlight();
 this.ctx.map?.setRenderPaused(false);
 this.ctx.countryTimeline?.destroy();
 this.ctx.countryTimeline = null;
 });
  }

  private async exportCountryImage(code: string, name: string): Promise<void> {
 try {
 const signals = this.getCountrySignals(code, name);
 const cluster = signalAggregator.getCountryClusters().find(c => c.country === code);
 const regional = signalAggregator.getRegionalConvergence().filter(r => r.countries.includes(code));
 const convergence = cluster ? {
 score: cluster.convergenceScore,
 signalTypes: [...cluster.signalTypes],
 regionalDescriptions: regional.map(r => r.description),
 } : null;
 const posturePanel = this.ctx.panels['strategic-posture'] as StrategicPosturePanel | undefined;
 const postures = truthyFallback(posturePanel?.getPostures(), () => []);
 const data = collectStoryData(code, name, this.ctx.latestClusters, postures, this.ctx.latestPredictions, signals, convergence);
 const canvas = await renderStoryToCanvas(data);
 const dataUrl = canvas.toDataURL('image/png');
 const a = document.createElement('a');
 a.href = dataUrl;
 a.download = `country-brief-${code.toLowerCase()}-${Date.now()}.png`;
 a.click();
 } catch {
 slog('error', 'country-brief', 'Image export failed');
 }
  }

  async openCountryBrief(lat: number, lon: number): Promise<void> {
 if (!this.ctx.countryBriefPage) return;
 const token = ++this.briefRequestToken;
 this.ctx.countryBriefPage.showLoading();
 this.ctx.map?.setRenderPaused(true);

 const localGeo = getCountryAtCoordinates(lat, lon);
 if (localGeo) {
 if (token !== this.briefRequestToken) return;
 void this.openCountryBriefByCode(localGeo.code, localGeo.name);
 return;
 }

 const geo = await reverseGeocode(lat, lon);
 if (token !== this.briefRequestToken) return;
 if (!geo) {
 this.ctx.countryBriefPage.hide();
 this.ctx.map?.setRenderPaused(false);
 return;
 }

 void this.openCountryBriefByCode(geo.code, geo.country);
  }

  async openCountryBriefByCode(code: string, country: string): Promise<void> {
 const page = this.ctx.countryBriefPage;
 if (!page) return;
 const token = ++this.briefRequestToken;
 const isCurrent = () => token === this.briefRequestToken && this.ctx.countryBriefPage === page && page.getCode() === code;
 this.ctx.map?.setRenderPaused(true);
 trackCountryBriefOpened(code);

 const canonicalName = truthyFallback(TIER1_COUNTRIES[code], () => CountryIntelManager.resolveCountryName(code));
 country = canonicalName === code ? country : canonicalName;

 const scores = calculateCII();
 const score = scores.find((s) => s.code === code) ?? null;
 const signals = this.getCountrySignals(code, country);

 page.show(country, code, score, signals);
 const signal = page.signal;
 this.ctx.map?.highlightCountry(code);

 const worldBankPromise = fetchWorldBankProfile(code).catch(() => null);

 const stockPromise = this.loadBriefMarkets(code, country, page, isCurrent);

 const filteredNews = this.countryNews(country, code);

 page.updateInfrastructure(code);

 this.mountCountryTimeline(code, country);

 try {
 const context = this.buildBriefContext(code, score, signals, filteredNews);
 const briefHeadlines = truthyFallback(context.headlines as string[] | undefined, () => []);

 const [stockData, wbProfile] = await Promise.all([stockPromise, worldBankPromise]);
 if (!isCurrent()) return;
 this.appendEconomicContext(context, stockData, wbProfile);
 if (!isCurrent()) return;

 let briefText = '';
 try {
 const contextSnapshot = this.buildBriefContextSnapshot(country, code, score, signals, context);
 briefText = await this.fetchCountryIntelBrief(code, contextSnapshot, signal);
 } catch { /* server unreachable */ }
 if (!isCurrent()) return;

 if (briefText) {
 page.updateBrief({ brief: briefText, country, code });
 return;
 }
 let fallbackBrief = '';
 const sumModelId = BETA_MODE ? 'summarization-beta' : 'summarization';
 if (this.canSummarize(briefHeadlines, sumModelId)) {
 fallbackBrief = await this.summarizeCurrentHeadlines(country, briefHeadlines);
 }
 if (!isCurrent()) return;

 this.showFallback(page, isCurrent, country, code, score, signals, context, briefHeadlines, fallbackBrief);
 } catch {
 if (!isCurrent()) return;
 slog('error', 'country-brief', 'Brief generation failed');
 page.updateBrief({ brief: '', country, code, error: 'Failed to generate brief' });
 }
  }

  private async summarizeCurrentHeadlines(country: string, briefHeadlines: string[]): Promise<string> {
 try {
 const prompt = `Summarize the current situation in ${country} based on these headlines: ${briefHeadlines.slice(0, 8).join('. ')}`;
 const [summary] = await mlWorker.summarize([prompt], BETA_MODE ? 'summarization-beta' : undefined);
 if (summary && summary.length > 20) return summary;
 } catch { /* T5 failed */ }
 return '';
  }

  private canSummarize(briefHeadlines: string[], sumModelId: 'summarization' | 'summarization-beta'): boolean {
 return briefHeadlines.length >= 2 && mlWorker.isAvailable && mlWorker.isModelLoaded(sumModelId);
  }

  private loadBriefMarkets(code: string, country: string, page: CountryBriefPage, isCurrent: () => boolean) {
 const marketClient = new MarketServiceClient('', { fetch: (...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args) });
 const stockPromise = marketClient.getCountryStockIndex({ countryCode: code })
 .then((resp) => ({
 available: resp.available,
 code: resp.code,
 symbol: resp.symbol,
 indexName: resp.indexName,
 price: String(resp.price),
 weekChangePercent: String(resp.weekChangePercent),
 currency: resp.currency,
 }))
 .catch(() => ({ available: false as const, code: '', symbol: '', indexName: '', price: '0', weekChangePercent: '0', currency: '' }));

 void stockPromise.then((stock) => {
 if (isCurrent()) page.updateStock(stock);
 });

 fetchCountryMarkets(country)
 .then((markets) => {
 if (isCurrent()) page.updateMarkets(markets);
 })
 .catch(() => {
 if (isCurrent()) page.updateMarkets([]);
 });
 return stockPromise;
  }

  private countryNews(country: string, code: string): AppContext['allNews'] {
 const searchTerms = CountryIntelManager.getCountrySearchTerms(country, code);
 const otherCountryTerms = CountryIntelManager.getOtherCountryTerms(code);
 const matchingNews = this.ctx.allNews.filter((n) => {
 const t = n.title.toLowerCase();
 return searchTerms.some((term) => t.includes(term));
 });
 const filteredNews = matchingNews.filter((n) => {
 const t = n.title.toLowerCase();
 const ourPos = CountryIntelManager.firstMentionPosition(t, searchTerms);
 const otherPos = CountryIntelManager.firstMentionPosition(t, otherCountryTerms);
 return ourPos !== Infinity && (otherPos === Infinity || ourPos <= otherPos);
 });
 if (filteredNews.length > 0) {
 this.ctx.countryBriefPage!.updateNews(filteredNews.slice(0, 8));
 }
 return filteredNews;
  }

  private appendEconomicContext(context: Record<string, unknown>, stockData: Awaited<ReturnType<CountryIntelManager['loadBriefMarkets']>>, wbProfile: Awaited<ReturnType<typeof fetchWorldBankProfile>> | null): void {
 if (stockData.available) {
 const pct = Number.parseFloat(stockData.weekChangePercent);
 context.stockIndex = `${stockData.indexName}: ${stockData.price} (${pct >= 0 ? '+' : ''}${stockData.weekChangePercent}% week)`;
 }
 if (wbProfile) {
 const wbLine = formatWorldBankContext(wbProfile);
 if (wbLine) context.worldBankEconomic = wbLine;
 }
  }

  private buildBriefContext(code: string, score: CountryScore | null, signals: CountryBriefSignals, filteredNews: AppContext['allNews']): Record<string, unknown> {
 const context: Record<string, unknown> = {};
 if (score) {
 context.score = score.score;
 context.level = score.level;
 context.trend = score.trend;
 context.components = score.components;
 context.change24h = score.change24h;
 }
 Object.assign(context, signals);

 const countryCluster = signalAggregator.getCountryClusters().find((c) => c.country === code);
 if (countryCluster) {
 context.convergenceScore = countryCluster.convergenceScore;
 context.signalTypes = [...countryCluster.signalTypes];
 }

 const convergences = signalAggregator.getRegionalConvergence()
 .filter((r) => r.countries.includes(code));
 if (convergences.length) {
 context.regionalConvergence = convergences.map((r) => r.description);
 }

 if (this.ctx.intelligenceCache.advisories) {
 const countryAdvisories = this.ctx.intelligenceCache.advisories.filter(a => a.country === code);
 if (countryAdvisories.length > 0) {
 context.travelAdvisories = countryAdvisories.map(a => ({ source: a.source, level: a.level, title: a.title }));
 }
 }

 const headlines = filteredNews.slice(0, 15).map((n) => n.title);
 if (headlines.length) context.headlines = headlines;
 return context;
  }

  private showFallback(page: CountryBriefPage, isCurrent: () => boolean, country: string, code: string, score: CountryScore | null, signals: CountryBriefSignals, context: Record<string, unknown>, briefHeadlines: string[], fallbackBrief: string): void {
 if (fallbackBrief) {
 page.updateBrief({ brief: fallbackBrief, country, code, fallback: true });
 } else {
 const lines = this.fallbackLines(score, signals, context, briefHeadlines);
 if (!isCurrent()) return;
 if (lines.length > 0) {
 page.updateBrief({ brief: lines.join('\n'), country, code, fallback: true });
 } else {
 page.updateBrief({ brief: '', country, code, error: 'No AI service available. Configure GROQ_API_KEY in Settings for full briefs.' });
 }
 }
  }

  private fallbackLines(score: CountryScore | null, signals: CountryBriefSignals, context: Record<string, unknown>, briefHeadlines: string[]): string[] {
 const lines: string[] = [];
 if (score) lines.push(t('countryBrief.fallback.instabilityIndex', { score: String(score.score), level: t(`countryBrief.levels.${score.level}`), trend: t(`countryBrief.trends.${score.trend}`) }));
 if (signals.protests > 0) lines.push(t('countryBrief.fallback.protestsDetected', { count: String(signals.protests) }));
 if (signals.militaryFlights > 0) lines.push(t('countryBrief.fallback.aircraftTracked', { count: String(signals.militaryFlights) }));
 if (signals.militaryVessels > 0) lines.push(t('countryBrief.fallback.vesselsTracked', { count: String(signals.militaryVessels) }));
 if (signals.activeStrikes > 0) lines.push(t('countryBrief.fallback.activeStrikes', { count: String(signals.activeStrikes) }));
 this.appendAdvisoryFallback(lines, signals);
 this.appendFallbackDetails(lines, signals, context, briefHeadlines);
 return lines;
  }

  private appendAdvisoryFallback(lines: string[], signals: CountryBriefSignals): void {
 if (signals.travelAdvisoryMaxLevel === 'do-not-travel') lines.push(`⚠️ Travel advisory: Do Not Travel (${signals.travelAdvisories} source${signals.travelAdvisories > 1 ? 's' : ''})`);
 else if (signals.travelAdvisoryMaxLevel === 'reconsider') lines.push(`⚠️ Travel advisory: Reconsider Travel (${signals.travelAdvisories} source${signals.travelAdvisories > 1 ? 's' : ''})`);
  }

  private appendFallbackDetails(lines: string[], signals: CountryBriefSignals, context: Record<string, unknown>, briefHeadlines: string[]): void {
 if (signals.outages > 0) lines.push(t('countryBrief.fallback.internetOutages', { count: String(signals.outages) }));
 if (signals.criticalNews > 0) lines.push(`🚨 Critical headlines in scope: ${signals.criticalNews}`);
 if (signals.cyberThreats > 0) lines.push(`🛡️ Cyber threat indicators: ${signals.cyberThreats}`);
 if (signals.aisDisruptions > 0) lines.push(`🚢 Maritime AIS disruptions: ${signals.aisDisruptions}`);
 if (signals.satelliteFires > 0) lines.push(`🔥 Satellite fire detections: ${signals.satelliteFires}`);
 if (signals.temporalAnomalies > 0) lines.push(`⏱️ Temporal anomaly alerts: ${signals.temporalAnomalies}`);
 if (signals.earthquakes > 0) lines.push(t('countryBrief.fallback.recentEarthquakes', { count: String(signals.earthquakes) }));
 if (signals.orefHistory24h > 0) lines.push(`🚨 Sirens in past 24h: ${signals.orefHistory24h}`);
 if (context.stockIndex) lines.push(t('countryBrief.fallback.stockIndex', { value: context.stockIndex }));
 if (briefHeadlines.length > 0) {
 lines.push('', t('countryBrief.fallback.recentHeadlines'));
 briefHeadlines.slice(0, 5).forEach(h => lines.push(`• ${h}`));
 }
  }

  private async fetchCountryIntelBrief(code: string, contextSnapshot: string, signal: AbortSignal): Promise<string> {
 const params = new URLSearchParams({ country_code: code });
 const trimmed = contextSnapshot.trim();
 if (trimmed.length > 0) {
 params.set('context', trimmed.slice(0, 2200));
 }

 const resp = await fetch(`/api/intelligence/v1/get-country-intel-brief?${params.toString()}`, {
 method: 'GET',
 headers: { Accept: 'application/json' },
 signal,
 });
 if (!resp.ok) return '';

 const body = (await resp.json()) as { brief?: string };
 return typeof body.brief === 'string' ? body.brief.trim() : '';
  }

  private buildBriefContextSnapshot(
 country: string,
 code: string,
 score: CountryScore | null,
 signals: CountryBriefSignals,
 context: Record<string, unknown>,
  ): string {
 const lines: string[] = [ `Country: ${country} (${code})`];

 if (score) {
 lines.push(`CII: ${score.score}/100 (${score.level}), trend=${score.trend}, 24h_change=${score.change24h}`,
 `CII components: unrest=${Math.round(score.components.unrest)}, conflict=${Math.round(score.components.conflict)}, security=${Math.round(score.components.security)}, information=${Math.round(score.components.information)}`);
 }

 lines.push(
 `Signals: critical_news=${signals.criticalNews}, protests=${signals.protests}, active_strikes=${signals.activeStrikes}, military_flights=${signals.militaryFlights}, military_vessels=${signals.militaryVessels}, outages=${signals.outages}, aviation_disruptions=${signals.aviationDisruptions}, travel_advisories=${signals.travelAdvisories}, oref_sirens=${signals.orefSirens}, oref_24h=${signals.orefHistory24h}, gps_jamming_hexes=${signals.gpsJammingHexes}, ais_disruptions=${signals.aisDisruptions}, satellite_fires=${signals.satelliteFires}, temporal_anomalies=${signals.temporalAnomalies}, cyber_threats=${signals.cyberThreats}, earthquakes=${signals.earthquakes}, conflict_events=${signals.conflictEvents}`,
 );

 if (signals.travelAdvisoryMaxLevel) {
 lines.push(`Travel advisory max level: ${signals.travelAdvisoryMaxLevel}`);
 }

 const stockIndex = typeof context.stockIndex === 'string' ? context.stockIndex : '';
 if (stockIndex) lines.push(`Stock index: ${stockIndex}`);

 const worldBankEconomic = typeof context.worldBankEconomic === 'string' ? context.worldBankEconomic : '';
 if (worldBankEconomic) lines.push(worldBankEconomic);

 const convergenceScore = typeof context.convergenceScore === 'number' ? context.convergenceScore : null;
 const signalTypes = Array.isArray(context.signalTypes) ? context.signalTypes as string[] : [];
 if (convergenceScore != undefined || signalTypes.length > 0) {
 lines.push(`Signal convergence: score=${convergenceScore ?? 0}, types=${signalTypes.slice(0, 8).join(', ')}`);
 }

 const regionalConvergence = Array.isArray(context.regionalConvergence) ? context.regionalConvergence as string[] : [];
 if (regionalConvergence.length > 0) {
 lines.push(`Regional context: ${regionalConvergence.slice(0, 3).join(' | ')}`);
 }

 const headlines = Array.isArray(context.headlines) ? context.headlines as string[] : [];
 if (headlines.length > 0) {
 lines.push(`Headlines: ${headlines.slice(0, 6).join(' | ')}`);
 }

 return lines.join('\n');
  }

  private mountCountryTimeline(code: string, country: string): void {
 this.ctx.countryTimeline?.destroy();
 this.ctx.countryTimeline = null;

 const mount = this.ctx.countryBriefPage?.getTimelineMount();
 if (!mount) return;

 const events: TimelineEvent[] = [];
 const countryLower = country.toLowerCase();
 const hasGeoShape = hasCountryGeometry(code) || !!CountryIntelManager.COUNTRY_BOUNDS[code];
 const inCountry = (lat: number, lon: number) => hasGeoShape && this.isInCountry(lat, lon, code);
 const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;

 this.appendProtests(events, countryLower, inCountry);

 this.appendEarthquakes(events, countryLower, inCountry);

 this.appendExistingMilitaryTimeline(events, code, hasGeoShape);
 this.appendExistingPublicConflictTimeline(events, code, hasGeoShape);

 this.ctx.countryTimeline = new CountryTimeline(mount);
 this.ctx.countryTimeline.render(events.filter(e => e.timestamp >= sevenDaysAgo));
  }

  private protestSeverity(severity: string): TimelineEvent['severity'] {
 if (severity === 'high') return 'high';
 if (severity === 'medium') return 'medium';
 return 'low';
  }

  private earthquakeSeverity(magnitude: number): TimelineEvent['severity'] {
 if (magnitude >= 6) return 'critical';
 if (magnitude >= 5) return 'high';
 if (magnitude >= 4) return 'medium';
 return 'low';
  }

  private appendProtests(events: TimelineEvent[], countryLower: string, inCountry: (lat: number, lon: number) => boolean): void {
 if (this.ctx.intelligenceCache.protests?.events) {
 for (const e of this.ctx.intelligenceCache.protests.events) {
 if (e.country?.toLowerCase() === countryLower || inCountry(e.lat, e.lon)) {
 events.push({
 timestamp: new Date(e.time).getTime(),
 lane: 'protest',
 label: truthyFallback(e.title, () => `${e.eventType} in ${truthyFallback(e.city, () => e.country)}`),
 severity: this.protestSeverity(e.severity),
 });
 }
 }
 }
  }

  private appendEarthquakes(events: TimelineEvent[], countryLower: string, inCountry: (lat: number, lon: number) => boolean): void {
 if (this.ctx.intelligenceCache.earthquakes) {
 for (const eq of this.ctx.intelligenceCache.earthquakes) {
 if (inCountry(eq.location?.latitude ?? 0, eq.location?.longitude ?? 0) || eq.place?.toLowerCase().includes(countryLower)) {
 events.push({
 timestamp: eq.occurredAt,
 lane: 'natural',
 label: `M${eq.magnitude.toFixed(1)} ${eq.place}`,
 severity: this.earthquakeSeverity(eq.magnitude),
 });
 }
 }
 }
  }

  private appendExistingMilitaryTimeline(events: TimelineEvent[], code: string, hasGeoShape: boolean): void {
 if (this.ctx.intelligenceCache.military) {
 this.appendExistingFlightDisplay(events, code, hasGeoShape);
 this.appendExistingVesselDisplay(events, code, hasGeoShape);
 }

  }

  private appendExistingFlightDisplay(events: TimelineEvent[], code: string, hasGeoShape: boolean): void {
 for (const f of this.ctx.intelligenceCache.military!.flights) {
 if (hasGeoShape ? this.isInCountry(f.lat, f.lon, code) : f.operatorCountry?.toUpperCase() === code) {
 events.push({
 timestamp: new Date(f.lastSeen).getTime(),
 lane: 'military',
 label: `${f.callsign} (${truthyFallback(f.aircraftModel, () => f.aircraftType)})`,
 severity: f.isInteresting ? 'high' : 'low',
 });
 }
 }
  }

  private appendExistingVesselDisplay(events: TimelineEvent[], code: string, hasGeoShape: boolean): void {
 for (const v of this.ctx.intelligenceCache.military!.vessels) {
 if (hasGeoShape ? this.isInCountry(v.lat, v.lon, code) : v.operatorCountry?.toUpperCase() === code) {
 events.push({
 timestamp: new Date(v.lastAisUpdate).getTime(),
 lane: 'military',
 label: `${v.name} (${v.vesselType})`,
 severity: v.isDark ? 'high' : 'low',
 });
 }
 }
  }

  private appendExistingPublicConflictTimeline(events: TimelineEvent[], code: string, hasGeoShape: boolean): void {
 const ciiData = getCountryData(code);
 if (ciiData?.conflicts) {
 for (const c of ciiData.conflicts) {
 events.push({
 timestamp: new Date(c.time).getTime(),
 lane: 'conflict',
 label: `${c.eventType}: ${truthyFallback(c.location, () => c.country)}`,
 severity: c.fatalities > 0 ? 'critical' : 'high',
 });
 }
 }

 for (const e of this.getCountryStrikes(code, hasGeoShape)) {
 const ts = e.timestamp < 1e12 ? e.timestamp * 1000 : e.timestamp;
 events.push({
 timestamp: ts,
 lane: 'conflict',
 label: truthyFallback(e.title, () => `Strike: ${e.locationName}`),
 severity: (e.severity.toLowerCase() === 'high' || e.severity.toLowerCase() === 'critical') ? 'critical' : 'high',
 });
 }
  }

  getCountrySignals(code: string, country: string): CountryBriefSignals {
 const countryLower = country.toLowerCase();
 const hasGeoShape = hasCountryGeometry(code) || !!CountryIntelManager.COUNTRY_BOUNDS[code];
 const { signalTypeCounts, globalTemporalAnomalies } = this.existingSignalTypeCounts(code);

 const searchTerms = CountryIntelManager.getCountrySearchTerms(country, code);
 const otherCountryTerms = CountryIntelManager.getOtherCountryTerms(code);
 const criticalNews = this.ctx.latestClusters.filter((cluster) => {
 const title = cluster.primaryTitle.toLowerCase();
 const ourPos = CountryIntelManager.firstMentionPosition(title, searchTerms);
 const otherPos = CountryIntelManager.firstMentionPosition(title, otherCountryTerms);
 if (ourPos === Infinity || (otherPos !== Infinity && otherPos < ourPos)) return false;
 return cluster.isAlert || cluster.threat?.level === 'critical' || cluster.threat?.level === 'high';
 }).length;

 let protests = 0;
 if (this.ctx.intelligenceCache.protests?.events) {
 protests = this.ctx.intelligenceCache.protests.events.filter((e) =>
 e.country?.toLowerCase() === countryLower || (hasGeoShape && this.isInCountry(e.lat, e.lon, code))
 ).length;
 }

 let militaryFlights = 0;
 let militaryVessels = 0;
 if (this.ctx.intelligenceCache.military) {
 militaryFlights = this.ctx.intelligenceCache.military.flights.filter((f) =>
 hasGeoShape ? this.isInCountry(f.lat, f.lon, code) : f.operatorCountry?.toUpperCase() === code
 ).length;
 militaryVessels = this.ctx.intelligenceCache.military.vessels.filter((v) =>
 hasGeoShape ? this.isInCountry(v.lat, v.lon, code) : v.operatorCountry?.toUpperCase() === code
 ).length;
 }

 let outages = 0;
 if (this.ctx.intelligenceCache.outages) {
 outages = this.ctx.intelligenceCache.outages.filter((o) =>
 o.country?.toLowerCase() === countryLower || (hasGeoShape && this.isInCountry(o.lat, o.lon, code))
 ).length;
 }

 let earthquakes = 0;
 if (this.ctx.intelligenceCache.earthquakes) {
 earthquakes = this.ctx.intelligenceCache.earthquakes.filter((eq) => {
 if (hasGeoShape) return this.isInCountry(eq.location?.latitude ?? 0, eq.location?.longitude ?? 0, code);
 return eq.place?.toLowerCase().includes(countryLower);
 }).length;
 }

 const activeStrikes = this.getCountryStrikes(code, hasGeoShape).length;

 let aviationDisruptions = 0;
 if (this.ctx.intelligenceCache.flightDelays) {
 aviationDisruptions = this.ctx.intelligenceCache.flightDelays.filter(d =>
 (d.severity === 'major' || d.severity === 'severe' || d.delayType === 'closure') &&
 d.country?.toLowerCase() === countryLower
 ).length;
 }

 const ciiData = getCountryData(code);
 const isTier1 = !!TIER1_COUNTRIES[code];

 let orefSirens = 0;
 let orefHistory24h = 0;
 if (code === 'IL' && this.ctx.intelligenceCache.orefAlerts) {
 orefSirens = this.ctx.intelligenceCache.orefAlerts.alertCount;
 orefHistory24h = this.ctx.intelligenceCache.orefAlerts.historyCount24h;
 }

 const { travelAdvisories, travelAdvisoryMaxLevel } = this.travelAdvisorySummary(code);

 let cyberThreats = 0;
 if (this.ctx.cyberThreatsCache) {
 cyberThreats = this.ctx.cyberThreatsCache.filter((threat) => {
 if (threat.country?.length === 2) return threat.country.toUpperCase() === code;
 return hasGeoShape && this.isInCountry(threat.lat, threat.lon, code);
 }).length;
 }

 return {
 criticalNews,
 protests,
 militaryFlights,
 militaryVessels,
 outages,
 aisDisruptions: signalTypeCounts.aisDisruptions,
 satelliteFires: signalTypeCounts.satelliteFires,
 temporalAnomalies: signalTypeCounts.temporalAnomalies > 0 ? signalTypeCounts.temporalAnomalies : globalTemporalAnomalies,
 cyberThreats,
 earthquakes,
 displacementOutflow: ciiData?.displacementOutflow ?? 0,
 climateStress: ciiData?.climateStress ?? 0,
 conflictEvents: ciiData?.conflicts?.length ?? 0,
 activeStrikes,
 orefSirens,
 orefHistory24h,
 aviationDisruptions,
 travelAdvisories,
 travelAdvisoryMaxLevel,
 gpsJammingHexes: (ciiData?.gpsJammingHighCount ?? 0) + (ciiData?.gpsJammingMediumCount ?? 0),
 isTier1,
 };
  }

  private existingSignalTypeCounts(code: string) {
 const clusters = signalAggregator.getCountryClusters();
 const countryCluster = clusters.find(c => c.country === code);
 const globalCluster = clusters.find(c => c.country === 'XX');
 const signalTypeCounts = {
 aisDisruptions: 0,
 satelliteFires: 0,
 temporalAnomalies: 0,
 };
 if (countryCluster) {
 for (const s of countryCluster.signals) {
 if (s.type === 'ais_disruption') signalTypeCounts.aisDisruptions++;
 else if (s.type === 'satellite_fire') signalTypeCounts.satelliteFires++;
 else if (s.type === 'temporal_anomaly') signalTypeCounts.temporalAnomalies++;
 }
 }
 const globalTemporalAnomalies = globalCluster
 ? globalCluster.signals.filter((s) => s.type === 'temporal_anomaly').length
 : 0;
 return { signalTypeCounts, globalTemporalAnomalies };
  }

  private travelAdvisorySummary(code: string) {
 let travelAdvisories = 0;
 let travelAdvisoryMaxLevel: string | null = null;
 const advisoryLevelRank: Record<string, number> = { 'do-not-travel': 4, 'reconsider': 3, 'caution': 2, 'normal': 1, 'info': 0 };
 if (this.ctx.intelligenceCache.advisories) {
 const countryAdvisories = this.ctx.intelligenceCache.advisories.filter(a => a.country === code);
 travelAdvisories = countryAdvisories.length;
 for (const a of countryAdvisories) {
 if (a.level && (truthyFallback(advisoryLevelRank[a.level], () => 0)) > (truthyFallback(advisoryLevelRank[truthyFallback(travelAdvisoryMaxLevel, () => '')], () => 0))) {
 travelAdvisoryMaxLevel = a.level;
 }
 }
 }
 return { travelAdvisories, travelAdvisoryMaxLevel };
  }

  public getCountryWatchSnapshot(code: string, country: string): WatchCountrySnapshot {
 const canonicalName = truthyFallback(TIER1_COUNTRIES[code], () => truthyFallback(CountryIntelManager.resolveCountryName(code), () => country));
 const score = calculateCII().find((entry) => entry.code === code) ?? null;
 const signals = this.getCountrySignals(code, canonicalName);
 return {
 code,
 name: canonicalName,
 score: score?.score ?? 0,
 trend: score?.trend ?? 'stable',
 playbook: evaluateWatchlistPlaybook({
 code,
 name: canonicalName,
 score: score?.score ?? 0,
 trend: score?.trend ?? 'stable',
 signals,
 }),
 };
  }

  openCountryStory(code: string, name: string): void {
 if (!dataFreshness.hasSufficientData() || this.ctx.latestClusters.length === 0) {
 this.showToast('Data still loading — try again in a moment');
 return;
 }
 const posturePanel = this.ctx.panels['strategic-posture'] as StrategicPosturePanel | undefined;
 const postures = truthyFallback(posturePanel?.getPostures(), () => []);
 const signals = this.getCountrySignals(code, name);
 const cluster = signalAggregator.getCountryClusters().find(c => c.country === code);
 const regional = signalAggregator.getRegionalConvergence().filter(r => r.countries.includes(code));
 const convergence = cluster ? {
 score: cluster.convergenceScore,
 signalTypes: [...cluster.signalTypes],
 regionalDescriptions: regional.map(r => r.description),
 } : null;
 const data = collectStoryData(code, name, this.ctx.latestClusters, postures, this.ctx.latestPredictions, signals, convergence);
 openStoryModal(data);
  }

  showToast(msg: string): void {
 document.querySelector('.toast-notification')?.remove();
 const el = document.createElement('div');
 el.className = 'toast-notification';
 el.textContent = msg;
 document.body.append(el);
 requestAnimationFrame(() => el.classList.add('visible'));
 setTimeout(() => { el.classList.remove('visible'); setTimeout(() => el.remove(), 300); }, 3000);
  }

  private getCountryStrikes(code: string, hasGeoShape: boolean): typeof this.ctx.intelligenceCache.iranEvents & object {
 if (!this.ctx.intelligenceCache.iranEvents) return [];
 const seen = new Set<string>();
 return this.ctx.intelligenceCache.iranEvents.filter(e => {
 if (seen.has(e.id)) return false;
 seen.add(e.id);
 return hasGeoShape && this.isInCountry(e.latitude, e.longitude, code);
 });
  }

  private isInCountry(lat: number, lon: number, code: string): boolean {
 const precise = isCoordinateInCountry(lat, lon, code);
 if (precise != undefined) return precise;
 const b = CountryIntelManager.COUNTRY_BOUNDS[code];
 if (!b) return false;
 return lat >= b.s && lat <= b.n && lon >= b.w && lon <= b.e;
  }

  static readonly COUNTRY_BOUNDS: Record<string, { n: number; s: number; e: number; w: number }> = {
 ...ME_STRIKE_BOUNDS,
 CN: { n: 53.6, s: 18.2, e: 134.8, w: 73.5 }, TW: { n: 25.3, s: 21.9, e: 122, w: 120 },
 JP: { n: 45.5, s: 24.2, e: 153.9, w: 122.9 }, KR: { n: 38.6, s: 33.1, e: 131.9, w: 124.6 },
 KP: { n: 43, s: 37.7, e: 130.7, w: 124.2 }, IN: { n: 35.5, s: 6.7, e: 97.4, w: 68.2 },
 PK: { n: 37, s: 24, e: 77, w: 61 }, AF: { n: 38.5, s: 29.4, e: 74.9, w: 60.5 },
 UA: { n: 52.4, s: 44.4, e: 40.2, w: 22.1 }, RU: { n: 82, s: 41.2, e: 180, w: 19.6 },
 BY: { n: 56.2, s: 51.3, e: 32.8, w: 23.2 }, PL: { n: 54.8, s: 49, e: 24.1, w: 14.1 },
 EG: { n: 31.7, s: 22, e: 36.9, w: 25 }, LY: { n: 33, s: 19.5, e: 25, w: 9.4 },
 SD: { n: 22, s: 8.7, e: 38.6, w: 21.8 }, US: { n: 49, s: 24.5, e: -66.9, w: -125 },
 GB: { n: 58.7, s: 49.9, e: 1.8, w: -8.2 }, DE: { n: 55.1, s: 47.3, e: 15, w: 5.9 },
 FR: { n: 51.1, s: 41.3, e: 9.6, w: -5.1 }, TR: { n: 42.1, s: 36, e: 44.8, w: 26 },
 BR: { n: 5.3, s: -33.8, e: -34.8, w: -73.9 },
  };

  static readonly COUNTRY_ALIASES: Record<string, string[]> = {
 IL: ['israel', 'israeli', 'gaza', 'hamas', 'hezbollah', 'netanyahu', 'idf', 'west bank', 'tel aviv', 'jerusalem'],
 IR: ['iran', 'iranian', 'tehran', 'persian', 'irgc', 'khamenei'],
 RU: ['russia', 'russian', 'moscow', 'kremlin', 'putin', 'ukraine war'],
 UA: ['ukraine', 'ukrainian', 'kyiv', 'zelensky', 'zelenskyy'],
 CN: ['china', 'chinese', 'beijing', 'taiwan strait', 'south china sea', 'xi jinping'],
 TW: ['taiwan', 'taiwanese', 'taipei'],
 KP: ['north korea', 'pyongyang', 'kim jong'],
 KR: ['south korea', 'seoul'],
 SA: ['saudi', 'riyadh', 'mbs'],
 SY: ['syria', 'syrian', 'damascus', 'assad'],
 YE: ['yemen', 'houthi', 'sanaa'],
 IQ: ['iraq', 'iraqi', 'baghdad'],
 AF: ['afghanistan', 'afghan', 'kabul', 'taliban'],
 PK: ['pakistan', 'pakistani', 'islamabad'],
 IN: ['india', 'indian', 'new delhi', 'modi'],
 EG: ['egypt', 'egyptian', 'cairo', 'suez'],
 LB: ['lebanon', 'lebanese', 'beirut'],
 TR: ['turkey', 'turkish', 'ankara', 'erdogan', 'türkiye'],
 US: ['united states', 'american', 'washington', 'pentagon', 'white house'],
 GB: ['united kingdom', 'british', 'london', 'uk '],
 BR: ['brazil', 'brazilian', 'brasilia', 'lula', 'bolsonaro'],
 AE: ['united arab emirates', 'uae', 'emirati', 'dubai', 'abu dhabi'],
  };

  private static otherCountryTermsCache = new Map<string, string[]>();

  static firstMentionPosition(text: string, terms: string[]): number {
 let earliest = Infinity;
 for (const term of terms) {
 const idx = text.indexOf(term);
 if (idx !== -1 && idx < earliest) earliest = idx;
 }
 return earliest;
  }

  static getOtherCountryTerms(code: string): string[] {
 const cached = CountryIntelManager.otherCountryTermsCache.get(code);
 if (cached) return cached;

 const dedup = new Set<string>();
 Object.entries(CountryIntelManager.COUNTRY_ALIASES).forEach(([countryCode, aliases]) => {
 if (countryCode === code) return;
 aliases.forEach((alias) => {
 const normalized = alias.toLowerCase();
 if (normalized.trim().length > 0) dedup.add(normalized);
 });
 });

 const terms = [...dedup];
 CountryIntelManager.otherCountryTermsCache.set(code, terms);
 return terms;
  }

  static resolveCountryName(code: string): string {
 if (TIER1_COUNTRIES[code]) return TIER1_COUNTRIES[code];

 try {
 const displayNamesCtor = (Intl as unknown as { DisplayNames?: IntlDisplayNamesCtor }).DisplayNames;
 if (!displayNamesCtor) return code;
 const displayNames = new displayNamesCtor(['en'], { type: 'region' });
 const resolved = displayNames.of(code);
 if (resolved && resolved.toUpperCase() !== code) return resolved;
 } catch {
 // Intl.DisplayNames unavailable in older runtimes.
 }

 return code;
  }

  static getCountrySearchTerms(country: string, code: string): string[] {
 const aliases = CountryIntelManager.COUNTRY_ALIASES[code];
 if (aliases) return aliases;
 if (/^[A-Z]{2}$/i.test(country.trim())) return [];
 return [country.toLowerCase()];
  }

  static toFlagEmoji(code: string): string {
 const upperCode = code.toUpperCase();
 if (!/^[A-Z]{2}$/.test(upperCode)) return '🏳️';
 return [...upperCode]
 .map((char) => String.fromCodePoint(0x1_F1_E6 + char.codePointAt(0)! - 65))
 .join('');
  }
}

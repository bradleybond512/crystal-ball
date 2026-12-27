import { Panel } from './Panel';
import { WindowedList } from './VirtualList';
import type { NewsItem, ClusteredEvent, DeviationLevel, RelatedAsset, RelatedAssetContext } from '@/types';
import { THREAT_PRIORITY } from '@/services/threat-classifier';
import { formatTime, getCSSColor } from '@/utils';
import { escapeHtml, sanitizeUrl } from '@/utils/sanitize';
import { analysisWorker, enrichWithVelocityML, getClusterAssetContext, MAX_DISTANCE_KM, activityTracker, generateSummary, translateText } from '@/services';
import { getSourcePropagandaRisk, getSourceTier, getSourceType, type SourceRiskProfile } from '@/config/feeds';
import { SITE_VARIANT } from '@/config';
import { t, getCurrentLanguage } from '@/services/i18n';
import { EvidenceDrawer } from './EvidenceDrawer';

/** Threshold for enabling virtual scrolling */
const VIRTUAL_SCROLL_THRESHOLD = 15;

/** Summary cache TTL in milliseconds (10 minutes) */
const SUMMARY_CACHE_TTL = 10 * 60 * 1000;

/** Prepared cluster data for rendering */
interface PreparedCluster {
  cluster: ClusteredEvent;
  isNew: boolean;
  shouldHighlight: boolean;
  showNewTag: boolean;
}

export class NewsPanel extends Panel {
  private clusteredMode = true;
  private deviationEl: HTMLElement | null = null;
  private relatedAssetContext = new Map<string, RelatedAssetContext>();
  private onRelatedAssetClick?: (asset: RelatedAsset) => void;
  private onRelatedAssetsFocus?: (assets: RelatedAsset[], originLabel: string) => void;
  private onRelatedAssetsClear?: () => void;
  private isFirstRender = true;
  private windowedList: WindowedList<PreparedCluster> | null = null;
  private useVirtualScroll = true;
  private renderRequestId = 0;
  private boundScrollHandler: (() => void) | null = null;
  private boundClickHandler: (() => void) | null = null;
  private boundEvidenceClickHandler: ((e: Event) => void) | null = null;
  private boundRelatedClickHandler: ((e: Event) => void) | null = null;
  private currentClustersById = new Map<string, ClusteredEvent>();
  private readonly evidenceDrawer = new EvidenceDrawer();

  // Panel summary feature
  private summaryBtn: HTMLButtonElement | null = null;
  private summaryContainer: HTMLElement | null = null;
  private currentHeadlines: string[] = [];
  private lastHeadlineSignature = '';
  private isSummarizing = false;
  private summaryErrorTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(id: string, title: string) {
 super({ id, title, showCount: true, trackActivity: true });
 const notice = document.createElement('div');
 notice.className = 'news-playback-notice';
 notice.textContent = t('components.newsPanel.playbackNotice');
 this.header.after(notice);
 this.createDeviationIndicator();
 this.createSummarizeButton();
 this.setupActivityTracking();
 this.initWindowedList();
  }

  private initWindowedList(): void {
 this.windowedList = new WindowedList<PreparedCluster>(
 {
 container: this.content,
 chunkSize: 8, // Render 8 items per chunk
 bufferChunks: 1, // 1 chunk buffer above/below
 },
 (prepared) => this.renderClusterHtmlSafely(
 prepared.cluster,
 prepared.isNew,
 prepared.shouldHighlight,
 prepared.showNewTag
 ),
 () => this.bindRelatedAssetEvents()
 );
  }

  private setupActivityTracking(): void {
 // Register with activity tracker
 activityTracker.register(this.panelId);

 // Listen for new count changes
 activityTracker.onChange(this.panelId, (newCount) => {
 // Pulse if there are new items
 this.setNewBadge(newCount, newCount > 0);
 });

 // Mark as seen when panel content is scrolled
 this.boundScrollHandler = () => {
 activityTracker.markAsSeen(this.panelId);
 };
 this.content.addEventListener('scroll', this.boundScrollHandler);

 // Mark as seen on click anywhere in panel
 this.boundClickHandler = () => {
 activityTracker.markAsSeen(this.panelId);
 };
 this.element.addEventListener('click', this.boundClickHandler);

 this.boundEvidenceClickHandler = (event: Event) => {
 const target = event.target as HTMLElement;
 const whyBtn = target.closest('.cluster-why-btn') as HTMLElement | null;
 if (!whyBtn) return;

 event.preventDefault();
 event.stopPropagation();

 const clusterId = whyBtn.dataset.clusterId;
 if (!clusterId) return;
 const cluster = this.currentClustersById.get(clusterId);
 if (!cluster?.evidence) return;

 this.evidenceDrawer.show({
 title: cluster.primaryTitle,
 subtitle: cluster.primarySource,
 evidence: cluster.evidence,
 });
 };
 this.content.addEventListener('click', this.boundEvidenceClickHandler);

 // Related-asset + translate buttons live inside cluster cards that
 // setContent() rebuilds on every news refresh (formatTime() relative
 // timestamps defeat the setContent no-op guard), so per-render click
 // listeners get torn down between pointerdown and pointerup. Delegate them
 // onto the stable content root; ids/text are re-resolved at event time.
 this.boundRelatedClickHandler = (event: Event) => {
 const target = event.target as HTMLElement;
 const assetBtn = target.closest<HTMLButtonElement>('.related-asset');
 if (assetBtn) {
 event.stopPropagation();
 const clusterId = assetBtn.dataset.clusterId;
 const assetId = assetBtn.dataset.assetId;
 const assetType = assetBtn.dataset.assetType as RelatedAsset['type'] | undefined;
 if (!clusterId || !assetId || !assetType) return;
 const context = this.relatedAssetContext.get(clusterId);
 const asset = context?.assets.find(item => item.id === assetId && item.type === assetType);
 if (asset) this.onRelatedAssetClick?.(asset);
 return;
 }
 const translateBtn = target.closest<HTMLElement>('.item-translate-btn');
 if (translateBtn) {
 event.stopPropagation();
 const text = translateBtn.dataset.text;
 if (text) void this.handleTranslate(translateBtn, text);
 }
 };
 this.content.addEventListener('click', this.boundRelatedClickHandler);
  }

  public setRelatedAssetHandlers(options: {
 onRelatedAssetClick?: (asset: RelatedAsset) => void;
 onRelatedAssetsFocus?: (assets: RelatedAsset[], originLabel: string) => void;
 onRelatedAssetsClear?: () => void;
  }): void {
 this.onRelatedAssetClick = options.onRelatedAssetClick;
 this.onRelatedAssetsFocus = options.onRelatedAssetsFocus;
 this.onRelatedAssetsClear = options.onRelatedAssetsClear;
  }

  private createDeviationIndicator(): void {
 const header = this.getElement().querySelector('.panel-header-left');
 if (header) {
 this.deviationEl = document.createElement('span');
 this.deviationEl.className = 'deviation-indicator';
 header.append(this.deviationEl);
 }
  }

  private createSummarizeButton(): void {
 // Create summary container (inserted between header and content)
 this.summaryContainer = document.createElement('div');
 this.summaryContainer.className = 'panel-summary';
 this.summaryContainer.style.display = 'none';
 this.element.insertBefore(this.summaryContainer, this.content);

 // Create summarize button
 this.summaryBtn = document.createElement('button');
 this.summaryBtn.className = 'panel-summarize-btn';
 this.summaryBtn.innerHTML = '✨';
 this.summaryBtn.title = t('components.newsPanel.summarize');
 this.summaryBtn.addEventListener('keydown', event => {
 if (event.key === 'Enter' && event.repeat) event.preventDefault();
 });
 this.summaryBtn.addEventListener('click', () => { void this.handleSummarize(); });

 // Insert before count element (use inherited this.header directly)
 const countEl = this.header.querySelector('.panel-count');
 if (countEl) {
 this.header.insertBefore(this.summaryBtn, countEl);
 } else {
 this.header.append(this.summaryBtn);
 }
  }

  private async handleSummarize(): Promise<void> {
 if (this.signal.aborted) return;
 if (this.isSummarizing || !this.summaryContainer || !this.summaryBtn) return;
 if (this.currentHeadlines.length === 0) return;
 this.clearSummaryErrorTimer();

 // Check cache first (include variant, version, and language)
 const currentLang = getCurrentLanguage();
 const cacheKey = `panel_summary_v3_${SITE_VARIANT}_${this.panelId}_${currentLang}`;
 const cached = this.getCachedSummary(cacheKey);
 if (cached) {
 this.showSummary(cached);
 return;
 }

 // Show loading state
 this.isSummarizing = true;
 this.summaryBtn.innerHTML = '<span class="panel-summarize-spinner"></span>';
 this.summaryBtn.disabled = true;
 this.summaryContainer.style.display = 'block';
 this.summaryContainer.innerHTML = `<div class="panel-summary-loading">${t('components.newsPanel.generatingSummary')}</div>`;

 const sigAtStart = this.lastHeadlineSignature;

 try {
 const result = await generateSummary(this.currentHeadlines.slice(0, 8), undefined, this.panelId, currentLang);
 if (this.signal.aborted) return;
 if (this.lastHeadlineSignature !== sigAtStart) {
 this.hideSummary();
 return;
 }
 if (result?.summary) {
 this.setCachedSummary(cacheKey, result.summary);
 this.showSummary(result.summary);
 } else {
 this.showSummaryError('Could not generate summary');
 }
 } catch {
 this.showSummaryError('Summary failed');
 } finally {
 this.isSummarizing = false;
 if (!this.signal.aborted) {
 this.summaryBtn.innerHTML = '✨';
 this.summaryBtn.disabled = false;
 }
 }
  }

  private async handleTranslate(element: HTMLElement, text: string): Promise<void> {
 const currentLang = getCurrentLanguage();
 if (currentLang === 'en') return; // Assume news is mostly English, no need to translate if UI is English (or add detection later)

 const titleEl = element.closest('.item')?.querySelector('.item-title') as HTMLElement;
 if (!titleEl) return;

 const originalText = titleEl.textContent || '';

 // Visual feedback
 element.innerHTML = '...';
 element.style.pointerEvents = 'none';

 try {
 const translated = await translateText(text, currentLang);
 if (translated) {
 titleEl.textContent = translated;
 titleEl.dataset.original = originalText;
 element.innerHTML = '✓';
 element.title = 'Original: ' + originalText;
 element.classList.add('translated');
 } else {
 element.innerHTML = '文';
 // Shake animation or error state could be added here
 }
 } catch (error) {
 // eslint-disable-next-line no-console -- surface translation failures for diagnostics
 console.error('Translation failed', error);
 element.innerHTML = '文';
 } finally {
 element.style.pointerEvents = 'auto';
 }
  }

  private showSummary(summary: string): void {
 if (!this.summaryContainer) return;
 this.summaryContainer.style.display = 'block';
 this.summaryContainer.innerHTML = `
 <div class="panel-summary-content">
 <span class="panel-summary-text">${escapeHtml(summary)}</span>
 <button class="panel-summary-close" title="${t('components.newsPanel.close')}">×</button>
 </div>
 `;
 const close = this.summaryContainer.querySelector<HTMLButtonElement>('.panel-summary-close');
 close?.addEventListener('click', () => this.closeSummary(close));
  }

  private closeSummary(close: HTMLButtonElement): void {
 if (this.signal.aborted || this.summaryContainer?.querySelector('.panel-summary-close') !== close) return;
 const ownedFocus = document.activeElement === close;
 this.hideSummary();
 const launcher = this.summaryBtn;
 if (!ownedFocus || document.activeElement !== document.body || this.signal.aborted) return;
 if (!launcher?.isConnected || !this.element.contains(launcher) || launcher.matches(':disabled')) return;
 if (launcher.closest('[hidden], .hidden, [inert], [aria-hidden="true"]')) return;
 if (launcher.checkVisibility?.({ checkVisibilityCSS: true }) === false) return;
 launcher.focus({ preventScroll: true });
  }

  private showSummaryError(message: string): void {
 if (this.signal.aborted || !this.summaryContainer) return;
 this.summaryContainer.innerHTML = `<div class="panel-summary-error">${escapeHtml(message)}</div>`;
 this.summaryErrorTimer = setTimeout(() => this.hideSummary(), 3000);
  }

  private clearSummaryErrorTimer(): void {
 if (this.summaryErrorTimer === null) return;
 clearTimeout(this.summaryErrorTimer);
 this.summaryErrorTimer = null;
  }

  private hideSummary(): void {
 this.clearSummaryErrorTimer();
 if (!this.summaryContainer) return;
 this.summaryContainer.style.display = 'none';
 this.summaryContainer.innerHTML = '';
  }

  private getHeadlineSignature(): string {
 return JSON.stringify(this.currentHeadlines.slice(0, 5).sort((a, b) => a.localeCompare(b)));
  }

  private updateHeadlineSignature(): void {
 const newSig = this.getHeadlineSignature();
 if (newSig !== this.lastHeadlineSignature) {
 this.lastHeadlineSignature = newSig;
 if (this.summaryContainer?.style.display === 'block') {
 this.hideSummary();
 }
 }
  }

  private getCachedSummary(key: string): string | null {
 try {
 const cached = localStorage.getItem(key);
 if (!cached) return null;
 const parsed = JSON.parse(cached) as { headlineSignature?: string; summary: string; timestamp: number };
 if (!parsed.headlineSignature) { localStorage.removeItem(key); return null; }
 if (parsed.headlineSignature !== this.lastHeadlineSignature) return null;
 if (Date.now() - parsed.timestamp > SUMMARY_CACHE_TTL) { localStorage.removeItem(key); return null; }
 return parsed.summary;
 } catch {
 return null;
 }
  }

  private setCachedSummary(key: string, summary: string): void {
 try {
 localStorage.setItem(key, JSON.stringify({
 headlineSignature: this.lastHeadlineSignature,
 summary,
 timestamp: Date.now(),
 }));
 } catch { /* storage full */ }
  }

  public setDeviation(zScore: number, percentChange: number, level: DeviationLevel): void {
 if (!this.deviationEl) return;

 if (level === 'normal') {
 this.deviationEl.textContent = '';
 this.deviationEl.className = 'deviation-indicator';
 return;
 }

 const arrow = zScore > 0 ? '↑' : '↓';
 const sign = percentChange > 0 ? '+' : '';
 this.deviationEl.textContent = `${arrow}${sign}${percentChange}%`;
 this.deviationEl.className = `deviation-indicator ${level}`;
 this.deviationEl.title = `z-score: ${zScore} (vs 7-day avg)`;
  }

  public override showError(message?: string): void {
 if (this.signal.aborted) return;
 this.renderRequestId += 1;
 this.discardPendingContent();
 super.showError(message);
  }

  public renderNews(items: NewsItem[]): void {
 if (this.signal.aborted) return;
 const requestId = ++this.renderRequestId;
 if (items.length === 0) {
 this.setDataBadge('unavailable');
 this.discardPendingContent();
 super.showError(t('common.noNewsAvailable'));
 return;
 }

 this.setDataBadge('live');

 // Always show flat items immediately for instant visual feedback,
 // then upgrade to clustered view in the background when ready.
 this.renderFlat(items);

 if (this.clusteredMode) {
 void this.renderClustersAsync(items, requestId);
 }
  }

  public renderFilteredEmpty(message: string): void {
 if (this.signal.aborted) return;
 this.renderRequestId += 1; // Cancel in-flight clustering from previous renders.
 this.setDataBadge('live');
 this.setCount(0);
 this.relatedAssetContext.clear();
 this.currentClustersById.clear();
 this.currentHeadlines = [];
 this.updateHeadlineSignature();
 this.setContent(`<div class="panel-empty">${escapeHtml(message)}</div>`);
  }

  private async renderClustersAsync(items: NewsItem[], requestId: number): Promise<void> {
 try {
 const clusters = await analysisWorker.clusterNews(items);
 if (requestId !== this.renderRequestId) return;
 const enriched = await enrichWithVelocityML(clusters);
 if (requestId !== this.renderRequestId) return;
 this.renderClusters(enriched, items);
 } catch (error) {
 if (requestId !== this.renderRequestId) return;
 // Keep already-rendered flat list visible when clustering fails.
 // eslint-disable-next-line no-console -- keep visibility into clustering failures
 console.warn('[NewsPanel] Failed to cluster news, keeping flat list:', error);
 }
  }

  private renderFlat(items: NewsItem[]): void {
 this.setCount(items.length);
 this.currentClustersById.clear();
 this.currentHeadlines = items
 .slice(0, 5)
 .map(item => item.title)
 .filter((title): title is string => typeof title === 'string' && title.trim().length > 0);

 this.updateHeadlineSignature();

 const html = items
 .map(
 (item) => `
 <div class="item ${item.isAlert ? 'alert' : ''}" ${item.monitorColor ? `style="border-inline-start-color: ${escapeHtml(item.monitorColor)}"` : ''}>
 <div class="item-source">
 ${escapeHtml(item.source)}
 ${item.lang && item.lang !== getCurrentLanguage() ? `<span class="lang-badge">${item.lang.toUpperCase()}</span>` : ''}
 ${item.isAlert ? '<span class="alert-tag">ALERT</span>' : ''}
 </div>
 <a class="item-title" href="${sanitizeUrl(item.link)}" target="_blank" rel="noopener">${escapeHtml(item.title)}</a>
 <div class="item-time">
 ${formatTime(item.pubDate)}
 ${getCurrentLanguage() === 'en' ? '' : this.translateButtonHtml(item.title)}
 </div>
 </div>
 `
 )
 .join('');

 this.setContent(html);
  }

  private renderClusters(clusters: ClusteredEvent[], items: NewsItem[]): void {
 // Sort by threat priority, then by time within same level
 const sorted = [...clusters].sort((a, b) => {
 const pa = THREAT_PRIORITY[a.threat?.level ?? 'info'];
 const pb = THREAT_PRIORITY[b.threat?.level ?? 'info'];
 if (pb !== pa) return pb - pa;
 return b.lastUpdated.getTime() - a.lastUpdated.getTime();
 });

 const totalItems = sorted.reduce((sum, c) => sum + c.sourceCount, 0);
 this.setCount(totalItems);
 this.relatedAssetContext.clear();
 this.currentClustersById = new Map(sorted.map((cluster) => [cluster.id, cluster]));

 // Store headlines for summarization (cap at 5 to reduce entity conflation in small models)
 this.currentHeadlines = sorted.slice(0, 5).map(c => c.primaryTitle);

 this.updateHeadlineSignature();

 const clusterIds = sorted.map(c => c.id);
 let newItemIds: Set<string>;

 if (this.isFirstRender) {
 // First render: mark all items as seen
 activityTracker.updateItems(this.panelId, clusterIds);
 activityTracker.markAsSeen(this.panelId);
 newItemIds = new Set();
 this.isFirstRender = false;
 } else {
 // Subsequent renders: track new items
 const newIds = activityTracker.updateItems(this.panelId, clusterIds);
 newItemIds = new Set(newIds);
 }

 // Prepare all clusters with their rendering data (defer HTML creation)
 const prepared: PreparedCluster[] = sorted.map(cluster => {
 const isNew = newItemIds.has(cluster.id);
 const shouldHighlight = activityTracker.shouldHighlight(this.panelId, cluster.id);
 const showNewTag = activityTracker.isNewItem(this.panelId, cluster.id) && isNew;

 return {
 cluster,
 isNew,
 shouldHighlight,
 showNewTag,
 };
 });

 // Use windowed rendering for large lists, direct render for small
 if (this.useVirtualScroll && sorted.length > VIRTUAL_SCROLL_THRESHOLD && this.windowedList) {
 try {
 this.windowedList.setItems(prepared);
 } catch (error) {
 // The windowed renderer can clear an already committed flat list before failing.
 this.invalidateContentCache();
 this.renderFlat(items);
 throw error;
 }
 this.discardPendingContent();
 this.invalidateContentCache();
 this.recordContentRendered(prepared.length > 0);
 } else {
 // Direct render for small lists
 const html = prepared
 .map(p => this.renderClusterHtmlSafely(p.cluster, p.isNew, p.shouldHighlight, p.showNewTag))
 .join('');
 this.setContent(html);
 this.bindRelatedAssetEvents();
 }
  }

  private renderClusterHtmlSafely(
 cluster: ClusteredEvent,
 isNew: boolean,
 shouldHighlight: boolean,
 showNewTag: boolean
  ): string {
 try {
 return this.renderClusterHtml(cluster, isNew, shouldHighlight, showNewTag);
 } catch (error) {
 // eslint-disable-next-line no-console -- keep visibility into per-cluster render failures
 console.error('[NewsPanel] Failed to render cluster card:', error, cluster);
 const clusterId = typeof cluster?.id === 'string' ? cluster.id : 'unknown-cluster';
 return `
 <div class="item clustered item-render-error" data-cluster-id="${escapeHtml(clusterId)}">
 <div class="item-source">${t('common.error')}</div>
 <div class="item-title">Failed to display this cluster.</div>
 </div>
 `;
 }
  }

  /**
 * Render a single cluster to HTML string
 */
  private renderClusterHtml(
    cluster: ClusteredEvent,
    isNew: boolean,
    shouldHighlight: boolean,
    showNewTag: boolean
  ): string {
    const sourceBadge = cluster.sourceCount > 1
      ? `<span class="source-count">${t('components.newsPanel.sources', { count: String(cluster.sourceCount) })}</span>`
      : '';
    const velocityBadge = this.velocityBadgeHtml(cluster);
    const sentimentBadge = this.sentimentBadgeHtml(cluster);

    const newTag = showNewTag ? `<span class="new-tag">${t('common.new')}</span>` : '';
    const langBadge = cluster.lang && cluster.lang !== getCurrentLanguage()
      ? `<span class="lang-badge">${cluster.lang.toUpperCase()}</span>`
      : '';

    const primaryPropBadge = this.propagandaBadgeHtml(getSourcePropagandaRisk(cluster.primarySource), false);
    const tierBadge = this.credibilityBadgeHtml(cluster);
    const topSourcesHtml = this.alsoReportedHtml(cluster);

    const whyButton = cluster.evidence
      ? `<button class="cluster-why-btn" data-cluster-id="${escapeHtml(cluster.id)}" type="button">Why we believe this</button>`
      : '';

    const assetContext = getClusterAssetContext(cluster);
    if (assetContext && assetContext.assets.length > 0) {
      this.relatedAssetContext.set(cluster.id, assetContext);
    }
    const relatedAssetsHtml = this.relatedAssetsSection(cluster, assetContext);

    const categoryBadge = this.categoryBadgeHtml(cluster);
    const itemClasses = this.itemClassList(cluster, shouldHighlight, isNew);

    return `
      <div class="${itemClasses}" ${cluster.monitorColor ? `style="border-inline-start-color: ${escapeHtml(cluster.monitorColor)}"` : ''} data-cluster-id="${escapeHtml(cluster.id)}" data-news-id="${escapeHtml(cluster.primaryLink)}">
        <div class="item-source">
          ${tierBadge}
          ${escapeHtml(cluster.primarySource)}
          ${primaryPropBadge}
          ${langBadge}
          ${newTag}
          ${sourceBadge}
          ${velocityBadge}
          ${sentimentBadge}
          ${cluster.isAlert ? '<span class="alert-tag">ALERT</span>' : ''}
          ${categoryBadge}
        </div>
        <a class="item-title" href="${sanitizeUrl(cluster.primaryLink)}" target="_blank" rel="noopener">${escapeHtml(cluster.primaryTitle)}</a>
        <div class="cluster-meta">
          <span class="top-sources">${topSourcesHtml}</span>
          <span class="item-time">${formatTime(cluster.lastUpdated)}</span>
          ${whyButton}
          ${getCurrentLanguage() === 'en' ? '' : this.translateButtonHtml(cluster.primaryTitle)}
        </div>
        ${relatedAssetsHtml}
      </div>
    `;
  }

  private velocityBadgeHtml(cluster: ClusteredEvent): string {
    const velocity = cluster.velocity;
    if (!velocity || velocity.level === 'normal' || cluster.sourceCount <= 1) return '';
    const arrow = velocity.trend === 'rising' ? '↑' : '';
    return `<span class="velocity-badge ${velocity.level}">${arrow}+${velocity.sourcesPerHour}/hr</span>`;
  }

  private sentimentBadgeHtml(cluster: ClusteredEvent): string {
    const velocity = cluster.velocity;
    if (!velocity) return '';
    let icon = '';
    if (velocity.sentiment === 'negative') icon = '⚠';
    else if (velocity.sentiment === 'positive') icon = '✓';
    if (!icon || Math.abs(velocity.sentimentScore) <= 2) return '';
    return `<span class="sentiment-badge ${velocity.sentiment}">${icon}</span>`;
  }

  private propagandaBadgeHtml(risk: SourceRiskProfile, compact: boolean): string {
    if (risk.risk === 'low') return '';
    const affiliation = risk.stateAffiliated ?? 'Unknown';
    const note = risk.note ?? `State-affiliated: ${affiliation}`;
    let label: string;
    if (compact) label = risk.risk === 'high' ? '⚠' : '!';
    else label = risk.risk === 'high' ? '⚠ State Media' : '! Caution';
    return `<span class="propaganda-badge ${risk.risk}" title="${escapeHtml(note)}">${label}</span>`;
  }

  private credibilityBadgeHtml(cluster: ClusteredEvent): string {
    const tier = getSourceTier(cluster.primarySource);
    if (tier > 2) return '';
    const type = getSourceType(cluster.primarySource);
    let title = 'Verified News Outlet';
    if (type === 'wire') title = 'Wire Service - Highest reliability';
    else if (type === 'gov') title = 'Official Government Source';
    const symbol = tier === 1 ? '★' : '●';
    const label = tier === 1 ? ' Wire' : '';
    return `<span class="tier-badge tier-${tier}" title="${title}">${symbol}${label}</span>`;
  }

  private alsoReportedHtml(cluster: ClusteredEvent): string {
    const otherSources = cluster.topSources.filter(s => s.name !== cluster.primarySource);
    if (otherSources.length === 0) return '';
    const chips = otherSources.map(s => {
      const propBadge = this.propagandaBadgeHtml(getSourcePropagandaRisk(s.name), true);
      return `<span class="top-source tier-${s.tier}">${escapeHtml(s.name)}${propBadge}</span>`;
    }).join('');
    return `<span class="also-reported">Also:</span>${chips}`;
  }

  private categoryBadgeHtml(cluster: ClusteredEvent): string {
    const threat = cluster.threat;
    if (!threat) return '';
    const cat = threat.category;
    if (!cat || cat === 'general') return '';
    const catLabel = cat.charAt(0).toUpperCase() + cat.slice(1);
    const threatVarMap: Record<string, string> = { critical: '--threat-critical', high: '--threat-high', medium: '--threat-medium', low: '--threat-low', info: '--threat-info' };
    const catColor = getCSSColor(threatVarMap[threat.level] ?? '--text-dim');
    return `<span class="category-tag" style="color:${catColor};border-color:${catColor}40;background:${catColor}20">${catLabel}</span>`;
  }

  private translateButtonHtml(title: string): string {
    return `<button class="item-translate-btn" title="Translate" data-text="${escapeHtml(title)}">文</button>`;
  }

  private relatedAssetsSection(cluster: ClusteredEvent, assetContext: RelatedAssetContext | null): string {
    if (!assetContext || assetContext.assets.length === 0) return '';
    const rows = assetContext.assets.map(asset => `
          <button class="related-asset" data-cluster-id="${escapeHtml(cluster.id)}" data-asset-id="${escapeHtml(asset.id)}" data-asset-type="${escapeHtml(asset.type)}">
            <span class="related-asset-type">${escapeHtml(this.getLocalizedAssetLabel(asset.type))}</span>
            <span class="related-asset-name">${escapeHtml(asset.name)}</span>
            <span class="related-asset-distance">${Math.round(asset.distanceKm)}km</span>
          </button>
        `).join('');
    return `
        <div class="related-assets" data-cluster-id="${escapeHtml(cluster.id)}">
          <div class="related-assets-header">
            ${t('components.newsPanel.relatedAssetsNear', { location: escapeHtml(assetContext.origin.label) })}
            <span class="related-assets-range">(${MAX_DISTANCE_KM}km)</span>
          </div>
          <div class="related-assets-list">
            ${rows}
          </div>
        </div>
      `;
  }

  private itemClassList(cluster: ClusteredEvent, shouldHighlight: boolean, isNew: boolean): string {
    return [
      'item',
      'clustered',
      cluster.isAlert ? 'alert' : '',
      shouldHighlight ? 'item-new-highlight' : '',
      isNew ? 'item-new' : '',
    ].filter(Boolean).join(' ');
  }

    private bindRelatedAssetEvents(): void {
 const containers = this.content.querySelectorAll<HTMLDivElement>('.related-assets');
 containers.forEach((container) => {
 const clusterId = container.dataset.clusterId;
 if (!clusterId) return;
 const context = this.relatedAssetContext.get(clusterId);
 if (!context) return;

 container.addEventListener('mouseenter', () => {
 this.onRelatedAssetsFocus?.(context.assets, context.origin.label);
 });

 container.addEventListener('mouseleave', () => {
 this.onRelatedAssetsClear?.();
 });
 });

 // Related-asset + translate CLICKS are handled by the delegated listener
 // bound once on this.content in the constructor (survives setContent
 // rebuilds). Only the hover focus/clear above stays per-render: mouseenter/
 // mouseleave don't bubble, and hover isn't subject to the swallowed-click
 // race (it needs no pointerdown/pointerup landing on the same node).
  }

  private getLocalizedAssetLabel(type: RelatedAsset['type']): string {
 const keyMap: Record<RelatedAsset['type'], string> = {
 pipeline: 'modals.countryBrief.infra.pipeline',
 cable: 'modals.countryBrief.infra.cable',
 datacenter: 'modals.countryBrief.infra.datacenter',
 base: 'modals.countryBrief.infra.base',
 nuclear: 'modals.countryBrief.infra.nuclear',
 };
 return t(keyMap[type]);
  }

  /**
 * Clean up resources
 */
  public destroy(): void {
 if (this.signal.aborted) return;
 this.clearSummaryErrorTimer();
 this.renderRequestId += 1;

 // Clean up windowed list
 this.windowedList?.destroy();
 this.windowedList = null;

 // Remove activity tracking listeners
 if (this.boundScrollHandler) {
 this.content.removeEventListener('scroll', this.boundScrollHandler);
 this.boundScrollHandler = null;
 }
 if (this.boundClickHandler) {
 this.element.removeEventListener('click', this.boundClickHandler);
 this.boundClickHandler = null;
 }
 if (this.boundEvidenceClickHandler) {
 this.content.removeEventListener('click', this.boundEvidenceClickHandler);
 this.boundEvidenceClickHandler = null;
 }
 if (this.boundRelatedClickHandler) {
 this.content.removeEventListener('click', this.boundRelatedClickHandler);
 this.boundRelatedClickHandler = null;
 }

 // Unregister from activity tracker
 activityTracker.unregister(this.panelId);

 // Call parent destroy
 super.destroy();
  }
}

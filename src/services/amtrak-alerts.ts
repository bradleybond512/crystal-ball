/**
 * Amtrak service disruption alerts via public RSS/Atom feeds.
 * Primary: https://www.amtrak.com/content/amtrak/en-us/plan/alerts.atom
 * Fallback: https://www.amtrak.com/rss.xml
 *
 * Both fetched through /api/rss-proxy.
 */

import { dataFreshness } from '@/services/data-freshness';
import { removeAngleSpans } from '@/utils/remove-angle-spans';

const DELAY_HOURS_RE = /(?:^|\D)(\d+)\s*(?:hour|hr)s?\s*(?:delay|late)?/i;

export type AmtrakCorridor =
  | 'Northeast Corridor'
  | 'California'
  | 'Midwest'
  | 'Southeast'
  | 'Long Distance'
  | 'National';

export interface AmtrakAlert {
  id: string;
  title: string;
  description: string;
  trainName: string | null;
  trainNumber: string | null;
  corridor: AmtrakCorridor;
  alertType: 'cancellation' | 'delay' | 'disruption' | 'weather' | 'equipment' | 'general';
  pubDate: Date;
  url: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
}

const AMTRAK_ATOM_FEED = 'https://www.amtrak.com/content/amtrak/en-us/plan/alerts.atom';
const AMTRAK_RSS_FEED = 'https://www.amtrak.com/rss.xml';

const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export type AmtrakOutcome = 'denied' | 'unavailable' | 'malformed' | 'empty' | 'filtered' | 'populated';

export interface AmtrakSnapshot {
  coverage: 'complete' | 'incomplete' | 'unavailable';
  checkedAt: number;
  lastCompleteAt: number | null;
  current: AmtrakAlert[];
  history: { alert: AmtrakAlert; acquiredAt: number }[];
  feeds: { atom: AmtrakOutcome; rss: AmtrakOutcome };
}

type Feed = keyof AmtrakSnapshot['feeds'];
interface FeedResult {
  outcome: AmtrakOutcome;
  alerts: AmtrakAlert[];
  acquiredAt: number;
}

const lastGood: Record<Feed, AmtrakSnapshot['history']> = { atom: [], rss: [] };
let cache: AmtrakSnapshot | null = null;
let inFlight: Promise<AmtrakSnapshot> | null = null;

// Known Amtrak train names for extraction
const AMTRAK_TRAINS: string[] = [
  'Acela',
  'Northeast Regional',
  'Crescent',
  'Cardinal',
  'Capitol Limited',
  'Empire Builder',
  'California Zephyr',
  'Southwest Chief',
  'Sunset Limited',
  'Auto Train',
  'Silver Star',
  'Silver Meteor',
  'Palmetto',
  'Carolinian',
  'Piedmont',
  'Vermonter',
  'Ethan Allen',
  'Maple Leaf',
  'Adirondack',
  'Lake Shore Limited',
  'Keystone',
  'Pennsylvanian',
  'Wolverine',
  'Blue Water',
  'Pere Marquette',
  'Illini',
  'Saluki',
  'Illinois Zephyr',
  'Carl Sandburg',
  'Hiawatha',
  'Heartland Flyer',
  'Texas Eagle',
  'Pacific Surfliner',
  'Capitol Corridor',
  'San Joaquins',
  'Coast Starlight',
  'Cascades',
];

const NEC_KEYWORDS = [
  'acela',
  'northeast regional',
  'northeast corridor',
  'nec',
  'boston',
  'new york',
  'washington',
  'philadelphia',
  'new haven',
  'providence',
  'penn station',
  'union station',
  'south station',
  'keystone',
  'pennsylvanian',
];

const CALIFORNIA_KEYWORDS = [
  'pacific surfliner',
  'capitol corridor',
  'san joaquin',
  'coast starlight',
  'california',
  'los angeles',
  'san francisco',
  'oakland',
  'sacramento',
  'san diego',
  'santa barbara',
  'emeryville',
];

const MIDWEST_KEYWORDS = [
  'chicago',
  'hiawatha',
  'wolverine',
  'blue water',
  'pere marquette',
  'illini',
  'saluki',
  'illinois zephyr',
  'carl sandburg',
  'heartland flyer',
  'midwest',
  'milwaukee',
  'detroit',
  'st. louis',
  'kansas city',
];

const SOUTHEAST_KEYWORDS = [
  'auto train',
  'silver star',
  'silver meteor',
  'palmetto',
  'carolinian',
  'piedmont',
  'crescent',
  'southeast',
  'florida',
  'miami',
  'orlando',
  'charlotte',
  'atlanta',
  'raleigh',
  'savannah',
];

const LONG_DISTANCE_KEYWORDS = [
  'empire builder',
  'california zephyr',
  'southwest chief',
  'sunset limited',
  'cardinal',
  'capitol limited',
  'texas eagle',
  'vermonter',
  'ethan allen',
  'maple leaf',
  'adirondack',
  'lake shore limited',
  'long distance',
  'transcontinental',
];

function extractTrainName(text: string): string | null {
  const lower = text.toLowerCase();
  for (const train of AMTRAK_TRAINS) {
 if (lower.includes(train.toLowerCase())) return train;
  }
  return null;
}

function extractTrainNumber(text: string): string | null {
  const match = /\b(?:train\s*(?:#|number|no\.?\s*)?|#\s*)(\d{1,4})\b/i.exec(text);
  return match ? (match[1] ?? null) : null;
}

function detectCorridor(title: string, description: string): AmtrakCorridor {
  const text = (title + ' ' + description).toLowerCase();

  if (NEC_KEYWORDS.some(k => text.includes(k))) return 'Northeast Corridor';
  if (CALIFORNIA_KEYWORDS.some(k => text.includes(k))) return 'California';
  if (SOUTHEAST_KEYWORDS.some(k => text.includes(k))) return 'Southeast';
  if (MIDWEST_KEYWORDS.some(k => text.includes(k))) return 'Midwest';
  if (LONG_DISTANCE_KEYWORDS.some(k => text.includes(k))) return 'Long Distance';

  return 'National';
}

function detectAlertType(
  title: string,
  description: string,
): AmtrakAlert['alertType'] {
  const text = (title + ' ' + description).toLowerCase();

  if (/\bcancell?(?:ed|ation)\b/.test(text)) return 'cancellation';
  if (/\b(?:delay|delayed|late|behind schedule)\b/.test(text)) return 'delay';
  if (/\b(?:weather|flood|snow|storm|ice|hurricane|tornado|wind)\b/.test(text)) return 'weather';
  if (/\b(?:mechanical|equipment|locomotive|engine\s*failure|power\s*outage)\b/.test(text)) return 'equipment';
  if (/\b(?:service\s*change|bus\s*bridge|bus\s*replacement|substitute|alternate)\b/.test(text)) return 'disruption';

  return 'general';
}

function parseDelayHours(text: string): number | null {
  // eslint-disable-next-line @typescript-eslint/prefer-regexp-exec, sonarjs/prefer-regexp-exec -- using match for security hook compatibility
  const match = text.match(DELAY_HOURS_RE);
  return match ? Number.parseInt(match[1] ?? '0', 10) : null;
}

function computeSeverity(
  alertType: AmtrakAlert['alertType'],
  corridor: AmtrakCorridor,
  title: string,
  description: string,
): AmtrakAlert['severity'] {
  const text = title + ' ' + description;

  if (alertType === 'cancellation' && corridor === 'Northeast Corridor') return 'critical';
  if (alertType === 'cancellation') return 'high';

  const delayHours = parseDelayHours(text);
  if (delayHours !== null && delayHours >= 2) return 'high';

  if (alertType === 'disruption' || alertType === 'weather' || alertType === 'equipment') return 'medium';
  if (alertType === 'delay') return 'medium';

  return 'low';
}

function readDate(row: Element, feed: Feed, acquiredAt: number): Date | null {
  const dates = new Map<string, Date>();
  for (const child of row.children) {
    const name = child.localName;
    if (feed === 'atom' ? name !== 'published' && name !== 'updated' : name !== 'pubDate') continue;
    if (child.namespaceURI !== row.namespaceURI || dates.has(name)) return null;
    const value = child.textContent?.trim() ?? '';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return null;
    dates.set(name, date);
  }
  return dates.get('published') ?? dates.get('updated') ?? dates.get('pubDate') ?? new Date(acquiredAt);
}

function parseAlert(row: Element, feed: Feed, acquiredAt: number): AmtrakAlert | null {
  const atom = feed === 'atom';
  const children = [...row.children].filter(child => child.namespaceURI === row.namespaceURI);
  const field = (name: string) => children.find(child => child.localName === name);
  const title = field('title')?.textContent?.trim() ?? '';
  if (!/[\p{L}\p{N}]/u.test(removeAngleSpans(title))) return null;
  const pubDate = readDate(row, feed, acquiredAt);
  if (!pubDate) return null;
  const content = atom ? field('summary') ?? field('content') : field('description');
  const description = removeAngleSpans(content?.textContent ?? '').trim();
  const link = field('link');
  const url = (atom ? link?.getAttribute('href') : null) ?? link?.textContent?.trim() ?? '';
  const id = field(atom ? 'id' : 'guid')?.textContent?.trim() ?? url;
  const text = title + ' ' + description;
  const corridor = detectCorridor(title, description);
  const alertType = detectAlertType(title, description);
  return {
    id: `amtrak-${id.split('/').pop()?.replace(/\W/g, '') ?? title.replace(/\W/g, '').slice(0, 20)}`,
    title,
    description: description.slice(0, 500),
    trainName: extractTrainName(text),
    trainNumber: extractTrainNumber(text),
    corridor,
    alertType,
    pubDate,
    url,
    severity: computeSeverity(alertType, corridor, title, description),
  };
}

const SEVEN_DAYS_MS = 7 * 24 * 3_600_000;
const metadata = {
  atom: new Set(['author', 'category', 'contributor', 'generator', 'icon', 'id', 'link', 'logo', 'rights', 'subtitle', 'title', 'updated']),
  rss: new Set(['title', 'link', 'description', 'language', 'copyright', 'managingEditor', 'webMaster', 'pubDate', 'lastBuildDate', 'category', 'generator', 'docs', 'cloud', 'ttl', 'image', 'rating', 'textInput', 'skipHours', 'skipDays']),
};

function hasBareText(element: Element): boolean {
  return [...element.childNodes].some(child =>
    (child.nodeType === 3 || child.nodeType === 4) && child.textContent?.trim());
}

function feedContainer(doc: Document, feed: Feed): Element | null {
  const root = doc.documentElement;
  if (!root || doc.querySelector('parsererror')) return null;
  if (feed === 'atom') {
    if (root.namespaceURI && root.namespaceURI !== 'http://www.w3.org/2005/Atom') return null;
    return root.localName === 'feed' ? root : null;
  }
  if (root.localName !== 'rss' || root.namespaceURI || root.children.length !== 1 || hasBareText(root)) return null;
  const channel = root.firstElementChild;
  return channel?.localName === 'channel' && !channel.namespaceURI ? channel : null;
}

function parseFeed(doc: Document, feed: Feed, acquiredAt: number): FeedResult {
  const container = feedContainer(doc, feed);
  if (!container) return { outcome: 'malformed', alerts: [], acquiredAt };

  const rowName = feed === 'atom' ? 'entry' : 'item';
  const alerts: AmtrakAlert[] = [];
  let invalid = hasBareText(container);
  for (const element of container.children) {
    if (element.querySelector('entry, item')) invalid = true;
    if (metadata[feed].has(element.localName)) continue;
    if (element.localName !== rowName || element.namespaceURI !== container.namespaceURI) {
      invalid = true;
      continue;
    }
    const alert = parseAlert(element, feed, acquiredAt);
    if (alert) alerts.push(alert);
    else invalid = true;
  }
  if (invalid) return { outcome: 'malformed', alerts, acquiredAt };
  if (!alerts.length) return { outcome: 'empty', alerts, acquiredAt };
  const recent = alerts.some(alert => acquiredAt - alert.pubDate.getTime() < SEVEN_DAYS_MS);
  return { outcome: recent ? 'populated' : 'filtered', alerts, acquiredAt };
}

async function fetchFeed(feed: Feed, feedUrl: string): Promise<FeedResult> {
  try {
    const proxyUrl = `/api/rss-proxy?url=${encodeURIComponent(feedUrl)}`;
    const res = await fetch(proxyUrl, { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) {
      const outcome = res.status === 401 || res.status === 403 ? 'denied' : 'unavailable';
      return { outcome, alerts: [], acquiredAt: Date.now() };
    }
    const doc = new DOMParser().parseFromString(await res.text(), 'text/xml');
    return parseFeed(doc, feed, Date.now());
  } catch {
    return { outcome: 'unavailable', alerts: [], acquiredAt: Date.now() };
  }
}

function selectAlerts(alerts: AmtrakAlert[], now: number): AmtrakAlert[] {
  const seen = new Set<string>();
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  return alerts.filter(alert => {
    const key = alert.url || alert.title;
    if (seen.has(key)) return false;
    seen.add(key);
    return now - alert.pubDate.getTime() < SEVEN_DAYS_MS;
  }).sort((a, b) => order[a.severity] - order[b.severity] || b.pubDate.getTime() - a.pubDate.getTime())
    .slice(0, 20);
}

function retainFeed(feed: Feed, result: FeedResult, checkedAt: number): boolean {
  const { outcome, alerts, acquiredAt } = result;
  if (outcome !== 'empty' && outcome !== 'filtered' && outcome !== 'populated') return false;
  lastGood[feed] = selectAlerts(alerts, checkedAt).map(alert => ({ alert, acquiredAt }));
  return true;
}

async function refreshAmtrakSnapshot(): Promise<AmtrakSnapshot> {
  const [atom, rss] = await Promise.all([
    fetchFeed('atom', AMTRAK_ATOM_FEED),
    fetchFeed('rss', AMTRAK_RSS_FEED),
  ]);
  const checkedAt = Date.now();
  const current = selectAlerts([...atom.alerts, ...rss.alerts], checkedAt);
  const atomOk = retainFeed('atom', atom, checkedAt);
  const rssOk = retainFeed('rss', rss, checkedAt);
  const seen = new Set(current.map(alert => alert.url || alert.title));
  const history = [...(atomOk ? [] : lastGood.atom), ...(rssOk ? [] : lastGood.rss)].filter(({ alert }) => {
    const key = alert.url || alert.title;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let coverage: AmtrakSnapshot['coverage'] = 'unavailable';
  if (atomOk && rssOk) coverage = 'complete';
  else if (atomOk || rssOk || current.length > 0) coverage = 'incomplete';
  cache = {
    coverage,
    checkedAt,
    lastCompleteAt: coverage === 'complete' ? checkedAt : cache?.lastCompleteAt ?? null,
    current,
    history,
    feeds: { atom: atom.outcome, rss: rss.outcome },
  };
  if (coverage === 'complete') dataFreshness.recordUpdate('amtrak-alerts', current.length, checkedAt);
  else dataFreshness.recordError('amtrak-alerts', `Amtrak feed coverage ${coverage}`);
  return cache;
}

export async function fetchAmtrakSnapshot(): Promise<AmtrakSnapshot> {
  if (inFlight) return inFlight;
  if (cache && Date.now() - cache.checkedAt < CACHE_TTL_MS) return cache;
  inFlight = refreshAmtrakSnapshot();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

export async function fetchAmtrakAlerts(): Promise<AmtrakAlert[]> {
  const snapshot = await fetchAmtrakSnapshot();
  return snapshot.current;
}

export async function fetchAmtrakStatus(): Promise<{
  operational: boolean | null;
  alertCount: number;
  fetchedAt: Date;
}> {
  const { coverage, current, checkedAt } = await fetchAmtrakSnapshot();
  const serious = current.some(alert => alert.severity === 'critical' || alert.severity === 'high');
  const operational = coverage === 'complete' ? true : null;
  return {
    operational: serious ? false : operational,
    alertCount: current.length,
    fetchedAt: new Date(checkedAt),
  };
}

export function amtrakSeverityClass(severity: AmtrakAlert['severity']): string {
  return (
 {
 critical: 'eq-row eq-major',
 high: 'eq-row eq-strong',
 medium: 'eq-row eq-moderate',
 low: 'eq-row',
 }[severity] ?? 'eq-row'
  );
}

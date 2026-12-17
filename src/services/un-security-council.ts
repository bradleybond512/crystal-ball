/**
 * UN Security Council resolutions, press statements, and peace/security news.
 *
 * Three RSS/Atom feeds through /api/rss-proxy. Filters for Security Council
 * relevance, classifies item type, and detects affected region.
 *
 * Keeps last 14 days. Limit 50, sorted by severity then date desc.
 * Cache TTL: 20 minutes.
 */

import { dataFreshness } from '@/services/data-freshness';
import { replaceNonemptyAngleSpans } from '@/utils/angle-span-text';

export type UnScItemType =
  | 'resolution' | 'presidential-statement' | 'press-statement'
  | 'meeting' | 'briefing' | 'sanctions' | 'general';

export interface UnScItem {
  id: string;
  title: string;
  description: string;
  itemType: UnScItemType;
  region: string;
  pubDate: Date;
  url: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
}

const FEED_URLS = {
  news: 'https://news.un.org/feed/subscribe/en/news/topic/peace-and-security/feed/rss.xml',
  press: 'https://www.un.org/press/en/rss.xml',
  council: 'https://www.un.org/securitycouncil/sites/www.un.org.securitycouncil/files/rss.xml',
};

const CACHE_TTL_MS = 20 * 60 * 1000;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
type Feed = keyof typeof FEED_URLS;
export type UnScOutcome = 'denied' | 'unavailable' | 'malformed' | 'empty' | 'filtered' | 'populated';

export interface UnScSnapshot {
  coverage: 'complete' | 'incomplete' | 'unavailable';
  checkedAt: number;
  lastCompleteAt: number | null;
  partialAt: number | null;
  current: UnScItem[];
  history: { item: UnScItem; acquiredAt: number }[];
  feeds: Record<Feed, UnScOutcome>;
  acquiredAt: Record<Feed, number | null>;
}

interface FeedResult {
  outcome: UnScOutcome;
  items: UnScItem[];
  receivedAt: number;
}

const lastGood: Record<Feed, UnScSnapshot['history']> = { news: [], press: [], council: [] };
let cache: UnScSnapshot | null = null;
let inFlight: Promise<UnScSnapshot> | null = null;

// Relevance: must mention one of these OR come from securitycouncil URL
const RELEVANCE_PATTERN = /security council|chapter vii|ceasefire|cease.fire|resolution|sanctions|peacekeeping|veto|emergency session/i;

const CONFLICT_REGIONS = [
  'Syria', 'Libya', 'Yemen', 'Sudan', 'South Sudan', 'DRC', 'Congo',
  'Somalia', 'Mali', 'Sahel', 'Ukraine', 'Gaza', 'Lebanon', 'Iran',
  'North Korea', 'Kosovo', 'Haiti', 'Myanmar', 'Afghanistan', 'Iraq',
  'Ethiopia', 'Tigray', 'Darfur', 'Central African Republic', 'CAR',
  'Burkina Faso', 'Niger', 'Chad', 'Mozambique', 'Colombia', 'Venezuela',
  'Palestine', 'Israel', 'West Bank', 'Bosnia', 'Moldova', 'Georgia',
  'Azerbaijan', 'Armenia', 'Nagorno-Karabakh', 'Taiwan', 'Korean Peninsula',
  'Sahara', 'Sri Lanka', 'Pakistan', 'Nigeria', 'Cameroon', 'Zimbabwe',
  'Western Sahara', 'Eritrea', 'Burundi',
];

function stripHtml(html: string): string {
  return replaceNonemptyAngleSpans(html)
 .replace(/&amp;/g, '&')
 .replace(/&lt;/g, '<')
 .replace(/&gt;/g, '>')
 .replace(/&quot;/g, '"')
 .replace(/&#039;/g, "'")
 .replace(/&apos;/g, "'")
 .replace(/&nbsp;/g, ' ')
 .replace(/\s{2,}/g, ' ')
 .trim();
}

function detectItemType(title: string, description: string): UnScItemType {
  const combined = title + ' ' + description;
  const lc = combined.toLowerCase();

  if (lc.includes('resolution') && /s\/res\/\d+/i.test(combined)) return 'resolution';
  if (/presidential statement|prst\b/.test(lc)) return 'presidential-statement';
  if (/press statement|sc\/\d{5}/.test(lc)) return 'press-statement';
  if (/sanction|asset freeze|arms embargo|travel ban/.test(lc)) return 'sanctions';
  if (/briefing|informed the council|brief the council/.test(lc)) return 'briefing';
  if (/meeting|session|convene|called/.test(lc)) return 'meeting';
  return 'general';
}

function detectRegion(title: string, description: string): string {
  const combined = title + ' ' + description;
  for (const region of CONFLICT_REGIONS) {
 const re = new RegExp(String.raw`\b${region}\b`, 'i');
 if (re.test(combined)) return region;
  }
  return 'Global';
}

function detectSeverity(
  itemType: UnScItemType,
  title: string,
  description: string,
): UnScItem['severity'] {
  const combined = (title + ' ' + description).toLowerCase();

  if (
 combined.includes('emergency session') ||
 (/meeting|session/.test(combined) && /chapter vii|threat to (?:international )?peace/.test(combined))
  ) {
 return 'critical';
  }

  if (itemType === 'resolution' || itemType === 'sanctions') return 'high';
  if (itemType === 'presidential-statement' || itemType === 'press-statement') return 'medium';
  if (itemType === 'briefing' || itemType === 'meeting') return 'medium';
  return 'low';
}

function normalizeId(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60);
}

const metadata = {
  feed: new Set(['author', 'category', 'contributor', 'generator', 'icon', 'id', 'link', 'logo', 'rights', 'subtitle', 'title', 'updated']),
  channel: new Set(['title', 'link', 'description', 'language', 'copyright', 'managingEditor', 'webMaster', 'pubDate', 'lastBuildDate', 'category', 'generator', 'docs', 'cloud', 'ttl', 'image', 'rating', 'textInput', 'skipHours', 'skipDays']),
};

function hasBareText(element: Element): boolean {
  return [...element.childNodes].some(child =>
    (child.nodeType === 3 || child.nodeType === 4) && child.textContent?.trim());
}

function feedContainer(doc: Document): Element | null {
  const root = doc.documentElement;
  if (!root || doc.querySelector('parsererror')) return null;
  if (root.localName === 'feed') {
    if (root.namespaceURI && root.namespaceURI !== 'http://www.w3.org/2005/Atom') return null;
    return root;
  }
  if (root.localName !== 'rss' || root.namespaceURI || root.children.length !== 1 || hasBareText(root)) return null;
  const channel = root.firstElementChild;
  return channel?.localName === 'channel' && !channel.namespaceURI ? channel : null;
}

function readDate(row: Element, atom: boolean, receivedAt: number): Date | null {
  const dates = new Map<string, Date>();
  for (const child of row.children) {
    const name = child.localName;
    if (atom ? name !== 'published' && name !== 'updated' : name !== 'pubDate') continue;
    if (child.namespaceURI !== row.namespaceURI || dates.has(name)) return null;
    const date = new Date(child.textContent?.trim() ?? '');
    if (!Number.isFinite(date.getTime())) return null;
    dates.set(name, date);
  }
  return dates.get('published') ?? dates.get('updated') ?? dates.get('pubDate') ?? new Date(receivedAt);
}

type ParsedItem = Pick<UnScItem, 'title' | 'description' | 'pubDate' | 'url'>;

function parseItem(row: Element, receivedAt: number): ParsedItem | null {
  const atom = row.localName === 'entry';
  const fields = [...row.children].filter(child => child.namespaceURI === row.namespaceURI);
  const field = (name: string) => fields.find(child => child.localName === name);
  const title = field('title')?.textContent?.trim() ?? '';
  const pubDate = readDate(row, atom, receivedAt);
  if (!pubDate || !/[\p{L}\p{N}]/u.test(stripHtml(title))) return null;

  const content = atom ? field('content') ?? field('summary') : field('description');
  const link = field('link');
  return {
    title,
    description: stripHtml(content?.textContent ?? ''),
    pubDate,
    url: (atom ? link?.getAttribute('href') : null) ?? link?.textContent?.trim() ?? '',
  };
}

function classifyItem({ title, description, pubDate, url }: ParsedItem): UnScItem {
  const itemType = detectItemType(title, description);
  return {
    id: `unsc-${normalizeId(title)}`,
    title,
    description: description.slice(0, 400),
    itemType,
    region: detectRegion(title, description),
    pubDate,
    url,
    severity: detectSeverity(itemType, title, description),
  };
}

function parseFeed(doc: Document, feed: Feed, receivedAt: number): FeedResult {
  const container = feedContainer(doc);
  if (!container) return { outcome: 'malformed', items: [], receivedAt };
  const { rowName, allowed } = container.localName === 'feed'
    ? { rowName: 'entry', allowed: metadata.feed }
    : { rowName: 'item', allowed: metadata.channel };
  const parsed: ParsedItem[] = [];
  let invalid = hasBareText(container);
  for (const row of container.children) {
    if ([...row.getElementsByTagName('*')].some(child => child.localName === 'entry' || child.localName === 'item')) {
      invalid = true;
      continue;
    }
    if (allowed.has(row.localName)) continue;
    if (row.localName !== rowName || row.namespaceURI !== container.namespaceURI) {
      invalid = true;
      continue;
    }
    const item = parseItem(row, receivedAt);
    if (item) parsed.push(item);
    else invalid = true;
  }
  const items = parsed
    .filter(item => item.pubDate.getTime() >= receivedAt - MAX_AGE_MS)
    .filter(item => feed === 'council' || RELEVANCE_PATTERN.test(item.title + ' ' + item.description))
    .map(item => classifyItem(item));
  if (invalid) return { outcome: 'malformed', items, receivedAt };
  if (!parsed.length) return { outcome: 'empty', items, receivedAt };
  return { outcome: items.length ? 'populated' : 'filtered', items, receivedAt };
}

async function fetchFeedItems(feed: Feed): Promise<FeedResult> {
  try {
    const proxyUrl = `/api/rss-proxy?url=${encodeURIComponent(FEED_URLS[feed])}`;
    const res = await fetch(proxyUrl, { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) {
      const outcome = res.status === 401 || res.status === 403 ? 'denied' : 'unavailable';
      return { outcome, items: [], receivedAt: Date.now() };
    }
    const doc = new DOMParser().parseFromString(await res.text(), 'text/xml');
    return parseFeed(doc, feed, Date.now());
  } catch {
    return { outcome: 'unavailable', items: [], receivedAt: Date.now() };
  }
}

const SEVERITY_ORDER: Record<UnScItem['severity'], number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

function selectItems(items: UnScItem[]): UnScItem[] {
  const seen = new Set<string>();
  return items.filter(item => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  }).sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
    b.pubDate.getTime() - a.pubDate.getTime()).slice(0, 50);
}

async function refreshSnapshot(): Promise<UnScSnapshot> {
  const [news, press, council] = await Promise.all([
    fetchFeedItems('news'), fetchFeedItems('press'), fetchFeedItems('council'),
  ]);
  const results = { news, press, council };
  const combined = [...news.items, ...press.items, ...council.items];
  const seen = new Set(combined.map(item => item.id));
  const history: UnScSnapshot['history'] = [];
  const acquiredAt: UnScSnapshot['acquiredAt'] = { news: null, press: null, council: null };
  let successes = 0;
  for (const feed of ['news', 'press', 'council'] as const) {
    const { outcome, items, receivedAt } = results[feed];
    if (outcome === 'populated' || outcome === 'empty' || outcome === 'filtered') {
      successes++;
      acquiredAt[feed] = receivedAt;
      lastGood[feed] = selectItems(items).map(item => ({ item, acquiredAt: receivedAt }));
      continue;
    }
    acquiredAt[feed] = cache?.acquiredAt[feed] ?? null;
    for (const row of lastGood[feed]) {
      if (seen.has(row.item.id)) continue;
      seen.add(row.item.id);
      history.push(row);
    }
  }
  let coverage: UnScSnapshot['coverage'] = 'unavailable';
  if (successes === 3) coverage = 'complete';
  else if (successes || combined.length) coverage = 'incomplete';
  const checkedAt = Date.now();
  const current = selectItems(combined);
  const selected = new Set(current);
  const partialTimes = Object.values(results)
    .filter(result => result.outcome === 'malformed' && result.items.some(item => selected.has(item)))
    .map(result => result.receivedAt);
  cache = {
    coverage, checkedAt, acquiredAt, current, history,
    partialAt: partialTimes.length ? Math.min(...partialTimes) : null,
    lastCompleteAt: coverage === 'complete' ? checkedAt : cache?.lastCompleteAt ?? null,
    feeds: { news: news.outcome, press: press.outcome, council: council.outcome },
  };
  if (coverage === 'complete') dataFreshness.recordUpdate('un-security-council', current.length, checkedAt);
  else dataFreshness.recordError('un-security-council', `UN feed coverage ${coverage}`);
  return cache;
}

export async function fetchUnSecurityCouncilSnapshot(): Promise<UnScSnapshot> {
  if (inFlight) return inFlight;
  if (cache && Date.now() - cache.checkedAt < CACHE_TTL_MS) return cache;
  inFlight = refreshSnapshot();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

export async function fetchUnSecurityCouncil(): Promise<UnScItem[]> {
  const snapshot = await fetchUnSecurityCouncilSnapshot();
  return snapshot.current;
}

export function unScSeverityClass(severity: UnScItem['severity']): string {
  switch (severity) {
 case 'critical': { return 'text-red-500';
 }
 case 'high': { return 'text-orange-500';
 }
 case 'medium': { return 'text-yellow-500';
 }
 default: { return 'text-gray-400';
 }
  }
}

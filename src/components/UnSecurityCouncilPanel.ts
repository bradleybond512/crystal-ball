import { Panel } from './Panel';
import type { UnScItem, UnScOutcome, UnScSnapshot } from '@/services/un-security-council';
import { escapeHtml, sanitizeUrl } from '@/utils/sanitize';

const FRESH_MS = 15 * 60 * 1000;
const feeds = ['news', 'press', 'council'] as const;
const names = { news: 'News', press: 'Press', council: 'Council' };
const outcomes: Record<UnScOutcome, string> = {
  denied: 'denied',
  unavailable: 'unavailable',
  malformed: 'malformed',
  empty: 'empty',
  filtered: 'no matching items',
  populated: 'items received',
};

function timestamp(ms: number): string {
  const date = new Date(ms);
  return `<time datetime="${date.toISOString()}">${escapeHtml(date.toLocaleString())}</time>`;
}

function itemRow(item: UnScItem, acquiredAt?: number): string {
  const url = sanitizeUrl(item.url);
  const title = escapeHtml(item.title);
  const link = url ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${title}</a>` : title;
  return `<div class="intel-feed-row" style="padding:6px 0;border-bottom:1px solid var(--border)">
    <div>${escapeHtml(item.itemType.toUpperCase())} · ${timestamp(item.pubDate.getTime())}</div>
    <strong>${link}</strong>
    <div>${escapeHtml(item.description.slice(0, 200))}</div>
    ${acquiredAt === undefined ? '' : `<div>Retrieved ${timestamp(acquiredAt)}</div>`}
  </div>`;
}

function succeeded(outcome: UnScOutcome): boolean {
  return outcome === 'populated' || outcome === 'empty' || outcome === 'filtered';
}

function retrieval(at: number, now: number): string {
  return ` · ${now < at + FRESH_MS ? 'fresh' : 'stale'} · Retrieved ${timestamp(at)}`;
}

function coverageStatus(snapshot: UnScSnapshot, now: number): string {
  const details = feeds.map(feed => {
    const outcome = snapshot.feeds[feed];
    const at = snapshot.acquiredAt[feed];
    let detail = '';
    if (at !== null && succeeded(outcome)) {
      detail = retrieval(at, now);
    } else if (at !== null) {
      detail = ` · Last success ${timestamp(at)}`;
    }
    return `<div>${names[feed]} ${outcomes[outcome]}${detail}</div>`;
  }).join('');
  const { coverage, checkedAt, lastCompleteAt, partialAt } = snapshot;
  const lastComplete = lastCompleteAt === null ? 'unknown' : timestamp(lastCompleteAt);
  const empty = feeds.every(feed => snapshot.feeds[feed] === 'empty');
  const noMatches = empty ? 'All three feeds returned no items.' : 'No matching items.';
  const status = coverage === 'complete' ? noMatches : 'Missing coverage may hide additional items.';
  return `<div role="status" tabindex="-1">
    <strong>Coverage ${coverage}</strong>
    <div>Checked ${timestamp(checkedAt)}</div>
    ${coverage === 'complete' ? '' : `<div>Last complete check ${lastComplete}</div>`}
    ${details}
    ${partialAt === null ? '' : `<div>Partial items${retrieval(partialAt, now)}</div>`}
    ${snapshot.current.length ? '' : `<div>${status}</div>`}
  </div>`;
}

function completeAndFresh(snapshot: UnScSnapshot, now: number): boolean {
  return snapshot.coverage === 'complete' && feeds.every(feed => {
    const at = snapshot.acquiredAt[feed];
    return at !== null && now < at + FRESH_MS;
  });
}

export class UnSecurityCouncilPanel extends Panel {
  private snapshot: UnScSnapshot | null = null;
  private summaryAt: number | null = null;
  private lastRenderedCompleteAt: number | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private nextExpiry = Infinity;
  private disposed = false;

  constructor() {
    super({
      id: 'un-security-council', title: 'UN Security Council', showCount: true,
      trackActivity: false, presentationRefreshPolicy: 'visible-only',
    });
    this.heartbeatEl?.remove();
    this.heartbeatEl = null;
    this.setAiSummaryEnabled(false);
    this.showLoading('Checking UN Security Council feeds...');
    document.addEventListener('visibilitychange', this.refreshAge);
  }

  protected override renderUpdatesData(): boolean {
    return !!this.snapshot && this.snapshot.checkedAt !== this.lastRenderedCompleteAt
      && completeAndFresh(this.snapshot, Date.now());
  }

  protected override captureContentFocus(): (() => void) | undefined {
    const active = document.activeElement;
    if (!active || !this.content.contains(active)) return;
    const href = active.getAttribute('href');
    return () => {
      const link = [...this.content.querySelectorAll('a')].find(a => a.getAttribute('href') === href);
      (link ?? this.content.querySelector<HTMLElement>('[role="status"]'))?.focus({ preventScroll: true });
    };
  }

  private readonly refreshAge = (): void => {
    if (this.disposed || this.expiryTimer === null || Date.now() < this.nextExpiry) return;
    clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    this.nextExpiry = Infinity;
    this.setAiSummaryEnabled(false);
    this.renderWhenVisible(() => this.updateSnapshot(this.snapshot));
  };

  private scheduleExpiry(snapshot: UnScSnapshot | null, now: number): void {
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    this.nextExpiry = Infinity;
    if (!snapshot) return;
    if (snapshot.partialAt !== null && snapshot.partialAt + FRESH_MS > now) {
      this.nextExpiry = snapshot.partialAt + FRESH_MS;
    }
    for (const feed of feeds) {
      const at = snapshot.acquiredAt[feed];
      if (at !== null && succeeded(snapshot.feeds[feed]) && at + FRESH_MS > now) {
        this.nextExpiry = Math.min(this.nextExpiry, at + FRESH_MS);
      }
    }
    if (Number.isFinite(this.nextExpiry)) {
      const timer = setTimeout(() => {
        if (this.disposed || this.expiryTimer !== timer) return;
        const firedAt = Date.now();
        if (firedAt < this.nextExpiry) this.scheduleExpiry(this.snapshot, firedAt);
        else this.refreshAge();
      }, this.nextExpiry - now);
      this.expiryTimer = timer;
    }
  }

  public updateSnapshot(snapshot: UnScSnapshot | null): void {
    if (this.disposed) return;
    const now = Date.now();
    this.scheduleExpiry(snapshot, now);
    const unavailable = !snapshot || snapshot.coverage === 'unavailable';
    const enteringOutage = unavailable && this.snapshot && this.snapshot.coverage !== 'unavailable';
    const summarize = !!snapshot && completeAndFresh(snapshot, now) && snapshot.current.length > 0;
    const summaryAt = summarize ? snapshot.checkedAt : null;
    if (enteringOutage || (this.summaryAt !== null && this.summaryAt !== summaryAt)) {
      this.setAiSummaryEnabled(false);
      this.invalidateContentCache();
    }
    this.summaryAt = summaryAt;
    this.snapshot = snapshot;
    this.setCount(snapshot?.current.length ?? 0);
    const error = 'UN Security Council coverage unavailable';
    if (!snapshot) {
      this.setErrorContent('<div role="status" tabindex="-1">Coverage unavailable. UN feeds could not be checked.</div>', error);
      return;
    }

    const { current, history } = snapshot;
    const html = `<div class="intel-feed-list" style="overflow-wrap:anywhere">
      ${coverageStatus(snapshot, now)}
      ${current.map(item => itemRow(item)).join('')}
      ${history.length ? `<section><h3>History</h3>
        <div>Earlier items are unconfirmed and excluded from the current count.</div>
        ${history.map(row => itemRow(row.item, row.acquiredAt)).join('')}
      </section>` : ''}
    </div>`;
    if (unavailable) {
      this.setErrorContent(html, error);
      return;
    }
    this.setContent(html, () => {
      const fresh = completeAndFresh(snapshot, Date.now());
      if (fresh) this.lastRenderedCompleteAt = snapshot.checkedAt;
      this.setAiSummaryEnabled(summarize && fresh);
    });
  }

  public override destroy(): void {
    this.disposed = true;
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
    document.removeEventListener('visibilitychange', this.refreshAge);
    this.snapshot = null;
    super.destroy();
  }
}

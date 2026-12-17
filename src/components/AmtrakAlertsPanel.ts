import { Panel } from './Panel';
import type { AmtrakAlert, AmtrakOutcome, AmtrakSnapshot } from '@/services/amtrak-alerts';
import { escapeHtml, sanitizeUrl } from '@/utils/sanitize';

const outcomes: Record<AmtrakOutcome, string> = {
  denied: 'denied',
  unavailable: 'unavailable',
  malformed: 'malformed',
  empty: 'empty',
  filtered: 'older alerts only',
  populated: 'alerts received',
};

function timestamp(ms: number): string {
  const date = new Date(ms);
  return `<time datetime="${date.toISOString()}">${escapeHtml(date.toLocaleString())}</time>`;
}

function alertRow(alert: AmtrakAlert, acquiredAt?: number): string {
  const url = sanitizeUrl(alert.url);
  const title = escapeHtml(alert.title);
  const link = url ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${title}</a>` : title;
  return `<div class="intel-feed-row" style="padding:6px 0;border-bottom:1px solid var(--border)">
    <div>${escapeHtml(alert.corridor)} · ${timestamp(alert.pubDate.getTime())}</div>
    <strong>${link}</strong>
    <div>${escapeHtml(alert.description.slice(0, 200))}</div>
    ${acquiredAt === undefined ? '' : `<div>Retrieved ${timestamp(acquiredAt)}</div>`}
  </div>`;
}

export class AmtrakAlertsPanel extends Panel {
  private wasUnavailable = false;
  private summaryAt: number | null = null;
  private completeAt: number | null = null;
  private lastRenderedCompleteAt: number | null = null;

  constructor() {
    super({ id: 'amtrak-alerts', title: 'Amtrak Service Alerts', showCount: true, trackActivity: false });
    this.heartbeatEl?.remove();
    this.heartbeatEl = null;
    this.setAiSummaryEnabled(false);
    this.showLoading('Checking Amtrak alerts...');
  }

  protected override renderUpdatesData(): boolean {
    return this.completeAt !== null && this.completeAt !== this.lastRenderedCompleteAt;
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

  public updateSnapshot(snapshot: AmtrakSnapshot | null): void {
    const complete = snapshot?.coverage === 'complete';
    this.completeAt = complete ? snapshot.checkedAt : null;
    this.setCount(snapshot?.current.length ?? 0);
    const summarize = complete && snapshot.current.length > 0;
    const summaryAt = summarize ? snapshot.checkedAt : null;
    const isUnavailable = !snapshot || snapshot.coverage === 'unavailable';
    if ((isUnavailable && !this.wasUnavailable) || (this.summaryAt !== null && this.summaryAt !== summaryAt)) {
      this.setAiSummaryEnabled(false);
      // A quick recovery may restore identical HTML before the pending render runs.
      this.invalidateContentCache();
    }
    this.wasUnavailable = isUnavailable;
    this.summaryAt = summaryAt;
    const unavailable = 'Amtrak alert coverage unavailable';
    if (!snapshot) {
      this.setErrorContent('<div role="status" tabindex="-1">Coverage unavailable. Amtrak alerts could not be checked.</div>', unavailable);
      return;
    }

    const { coverage, checkedAt, lastCompleteAt, feeds, current, history } = snapshot;
    const empty = feeds.atom === 'empty' && feeds.rss === 'empty';
    const noAlerts = empty ? 'Both feeds returned no alerts.' : 'No recent alerts matched.';
    const status = complete ? noAlerts : 'Current disruptions cannot be ruled out.';
    const lastComplete = lastCompleteAt === null ? 'unknown' : timestamp(lastCompleteAt);
    const html = `<div class="intel-feed-list" style="overflow-wrap:anywhere">
      <div role="status" tabindex="-1">
        <strong>Coverage ${coverage}</strong>
        <div>Atom ${outcomes[feeds.atom]} · RSS ${outcomes[feeds.rss]}</div>
        <div>Checked ${timestamp(checkedAt)}</div>
        ${complete ? '' : `<div>Last complete check ${lastComplete}</div>`}
        ${current.length ? '' : `<div>${status}</div>`}
      </div>
      ${current.map(alert => alertRow(alert)).join('')}
      ${history.length ? `<section><h3>History</h3>
        <div>Earlier alerts are unconfirmed and excluded from the current count.</div>
        ${history.map(item => alertRow(item.alert, item.acquiredAt)).join('')}
      </section>` : ''}
    </div>`;
    if (coverage === 'unavailable') {
      this.setErrorContent(html, unavailable);
      return;
    }
    this.setContent(html, () => {
      if (complete) this.lastRenderedCompleteAt = checkedAt;
      this.setAiSummaryEnabled(summarize);
    });
  }
}

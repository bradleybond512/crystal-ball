 
import { Panel } from './Panel';
import { escapeHtml } from '@/utils/sanitize';
import { getApiBaseUrl } from '@/services/runtime';
import type { SdnEntry } from '@/services/sanctions/ofac-types';

type Tab = 'search' | 'vessels' | 'aircraft';

const TAB_STORAGE_KEY = 'cb:sanctions-tab';
const ACTIVE_TAB_BACKGROUND = 'rgba(96,165,250,0.18)';
const TAB_LABELS: Record<Tab, string> = {
  search: 'Search',
  vessels: 'Vessels',
  aircraft: 'Aircraft',
};

interface SearchHit { entry: SdnEntry; score: number }

interface CacheMeta {
  ready?: boolean;
  fetchedAt?: number | null;
  entryCount?: number;
  ageMs?: number | null;
  upstreamBytes?: number;
}

export class SanctionsPanel extends Panel {
  private readonly scroller = this.content;
  private readonly searchOutcome = document.createElement('span');
  private activeTab: Tab = readStoredTab();
  private renderedTab: Tab | null = null;
  private query = '';
  private searchState: 'idle' | 'pending' | 'ready' | 'unavailable' = 'idle';
  private hits: SearchHit[] = [];
  private vessels: SdnEntry[] = [];
  private aircraft: SdnEntry[] = [];
  private meta: CacheMeta = {};
  private retryButton: HTMLButtonElement | null = null;
  private searchAbort: AbortController | null = null;
  private searchDeadlineTimer: ReturnType<typeof setTimeout> | null = null;
  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private vesselsLoaded = false;
  private aircraftLoaded = false;
  private restoredListObserver: IntersectionObserver | null = null;

  constructor() {
    super({
      id: 'sanctions-intel',
      title: 'OFAC Sanctions Intel',
      showCount: true,
      trackActivity: true,
      infoTooltip: 'OFAC SDN list — search, vessel and aircraft cross-reference. Cache refreshes weekly from treasury.gov/ofac/downloads/sdn.xml.',
    });
    // Only the results participate in Panel's debounced HTML replacement.
    this.content = document.createElement('div');
    this.content.append(...this.scroller.childNodes);
    this.searchOutcome.className = 'critical-ui-announcer sanc-search-outcome';
    this.searchOutcome.setAttribute('aria-live', 'polite');
    this.searchOutcome.setAttribute('aria-atomic', 'true');
    this.scroller.append(this.content, this.searchOutcome);
    this.content.addEventListener('click', this.retrySearch);
    this.content.addEventListener('keydown', this.onRetryKeyDown);
    this.render();
    if (this.activeTab !== 'search' && typeof IntersectionObserver !== 'undefined') {
      document.addEventListener('visibilitychange', this.observeRestoredList);
      this.observeRestoredList();
    }
  }

  public override getContentElement(): HTMLElement {
    return this.scroller;
  }

  protected override renderUpdatesData(): boolean {
    return this.activeTab !== 'search' || this.searchState === 'ready';
  }

  public override destroy(): void {
    this.content.removeEventListener('click', this.retrySearch);
    this.content.removeEventListener('keydown', this.onRetryKeyDown);
    this.retryButton = null;
    this.stopRestoredList();
    if (this.searchDebounceTimer !== null) clearTimeout(this.searchDebounceTimer);
    this.searchDebounceTimer = null;
    const previousSearch = this.releaseSearch();
    super.destroy();
    previousSearch?.abort();
  }

  private canLoadRestoredList(): boolean {
    return !this.signal.aborted && document.visibilityState !== 'hidden'
      && this.element.isConnected && !this.element.closest('[hidden], .hidden')
      && this.element.checkVisibility?.({ checkVisibilityCSS: true }) !== false;
  }

  private readonly observeRestoredList = (): void => {
    this.restoredListObserver?.disconnect();
    this.restoredListObserver = null;
    if (document.visibilityState === 'hidden') return;
    const observer = new IntersectionObserver(entries => {
      if (this.restoredListObserver !== observer) return;
      const latest = entries[entries.length - 1];
      if (latest?.isIntersecting && latest.intersectionRatio > 0 && this.canLoadRestoredList()) {
        this.stopRestoredList();
        void this.ensureTabData(this.activeTab);
      }
    }, { threshold: Number.EPSILON });
    this.restoredListObserver = observer;
    observer.observe(this.element);
  };

  private stopRestoredList(): void {
    document.removeEventListener('visibilitychange', this.observeRestoredList);
    this.restoredListObserver?.disconnect();
    this.restoredListObserver = null;
  }

  private async ensureTabData(tab: Tab): Promise<void> {
    if (tab === 'vessels' && !this.vesselsLoaded) {
      this.vesselsLoaded = true;
      await this.loadList('/api/sanctions/vessels', 'vessels');
    }
    if (tab === 'aircraft' && !this.aircraftLoaded) {
      this.aircraftLoaded = true;
      await this.loadList('/api/sanctions/aircraft', 'aircraft');
    }
  }

  private async loadList(path: string, kind: 'vessels' | 'aircraft'): Promise<void> {
    const data = await fetchJson(path, this.signal);
    if (this.signal.aborted || !data) return;
    const list = (data as Record<string, unknown>)[kind];
    if (!Array.isArray(list)) return;
    if (kind === 'vessels') {
      this.vessels = list as SdnEntry[];
      this.setCount(this.vessels.length);
    } else {
      this.aircraft = list as SdnEntry[];
    }
    this.meta = (data as { meta?: CacheMeta }).meta ?? this.meta;
    if (this.activeTab === kind) this.render();
  }

  private releaseSearch(): AbortController | null {
    const controller = this.searchAbort;
    this.searchAbort = null;
    if (this.searchDeadlineTimer !== null) clearTimeout(this.searchDeadlineTimer);
    this.searchDeadlineTimer = null;
    return controller;
  }

  private readonly onRetryKeyDown = (event: KeyboardEvent): void => {
    if (event.target === this.retryButton && event.repeat && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
    }
  };

  private readonly retrySearch = (event: MouseEvent): void => {
    if (event.defaultPrevented || this.signal.aborted || this.activeTab !== 'search' || this.searchState !== 'unavailable') return;
    const button = this.retryButton;
    if (!button?.isConnected || event.target !== button || !this.content.contains(button)) return;
    const input = this.scroller.querySelector<HTMLInputElement>('.sanc-search-input');
    if (input?.value !== this.query || !this.query.trim()) return;
    const restoreFocus = document.activeElement === button;
    this.queueSearch(this.query);
    if (restoreFocus && document.activeElement === document.body) input.focus({ preventScroll: true });
  };

  private queueSearch(query: string): void {
    this.setSearchOutcome('');
    if (this.searchDebounceTimer !== null) clearTimeout(this.searchDebounceTimer);
    this.searchDebounceTimer = null;
    const previousSearch = this.releaseSearch();
    this.query = query;
    this.hits = [];
    const previous = this.searchState;
    this.searchState = query.trim() ? 'pending' : 'idle';
    // A tab switch may already have queued a list while the field is still mounted.
    if (this.activeTab === 'search') this.discardPendingContent();
    if (previous !== this.searchState) {
      this.retryButton = null;
      this.content.innerHTML = this.renderSearchTab();
      this.invalidateContentCache();
    }
    if (this.searchState !== 'idle') {
      this.searchDebounceTimer = setTimeout(() => {
        this.searchDebounceTimer = null;
        void this.runSearch(query);
      }, 200);
    }
    previousSearch?.abort();
  }

  private async runSearch(query: string): Promise<void> {
    if (this.signal.aborted) return;
    const controller = new AbortController();
    this.searchAbort = controller;
    let data: { hits?: SearchHit[]; meta?: CacheMeta } | null = null;
    try {
      const url = `${getApiBaseUrl()}/api/sanctions/search?q=${encodeURIComponent(query)}&limit=50`;
      this.searchDeadlineTimer = setTimeout(() => {
        if (this.searchAbort !== controller) return;
        this.releaseSearch();
        this.searchState = 'unavailable';
        if (this.activeTab === 'search') this.render();
        controller.abort();
      }, 15_000);
      const r = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (this.searchAbort !== controller) return;
      if (r.ok) data = await r.json() as { hits?: SearchHit[]; meta?: CacheMeta };
    } catch {
      // Only the current request may report a network or decoding failure.
    }
    if (this.searchAbort !== controller) return;
    this.releaseSearch();
    if (data && Array.isArray(data.hits)) {
      this.hits = data.hits;
      this.meta = data.meta ?? this.meta;
      this.searchState = 'ready';
    } else {
      this.searchState = 'unavailable';
    }
    if (this.activeTab === 'search') this.render();
  }

  private renderTabStrip(): string {
    const tabs: Tab[] = ['search', 'vessels', 'aircraft'];
    return `<div class="sanc-tab-strip" role="tablist" style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap">${tabs
      .map((tab) => {
        const active = tab === this.activeTab;
        return `<button class="sanc-tab" data-tab="${tab}" role="tab" aria-selected="${active}" type="button" style="padding:4px 10px;border:1px solid rgba(255,255,255,0.12);background:${active ? ACTIVE_TAB_BACKGROUND : 'transparent'};color:inherit;border-radius:4px;cursor:pointer;font-size:12px">${escapeHtml(TAB_LABELS[tab])}</button>`;
      })
      .join('')}</div>`;
  }

  private renderSearchTab(): string {
    if (this.searchState === 'pending' || this.searchState === 'unavailable') {
      const message = this.searchState === 'pending' ? 'Searching the SDN list…' : 'Search unavailable. Please try again.';
      const retry = this.searchState === 'unavailable'
        ? '<button type="button" class="panel-state-retry sanc-search-retry">Retry search</button>'
        : '';
      return `<div class="panel-empty" role="status" style="padding:16px 0;text-align:center;opacity:0.7">${message}</div>${retry}`;
    }
    const queryAttr = escapeHtml(this.query);
    const meta = this.renderMeta();
    if (this.searchState === 'idle') {
      return `
        <div class="panel-empty" style="padding:16px 0;text-align:center;opacity:0.7">
          Enter at least one character to search the SDN list.
        </div>
        ${meta}`;
    }
    if (this.hits.length === 0) {
      return `
        <div class="panel-empty" style="padding:16px 0;text-align:center;opacity:0.7">
          No matches for "${queryAttr}".
        </div>
        ${meta}`;
    }
    const rows = this.hits.map((h) => this.renderHitRow(h)).join('');
    return `
      <table class="eq-table" style="width:100%;font-size:12px">
        <thead><tr><th>Type</th><th>Name</th><th>Programs</th><th>Country</th><th style="text-align:right">Score</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      ${meta}`;
  }

  private renderSearchInput(value: string): string {
    return `<input type="search" class="sanc-search-input" placeholder="Search OFAC SDN…" value="${value}"
      style="width:100%;padding:6px 10px;margin-bottom:8px;background:rgba(255,255,255,0.04);color:inherit;border:1px solid rgba(255,255,255,0.12);border-radius:4px;font-size:13px" />`;
  }

  private renderHitRow(h: SearchHit): string {
    const e = h.entry;
    const programs = e.programs.length === 0 ? '—' : e.programs.map((p) => `<span style="padding:1px 4px;border-radius:3px;background:rgba(248,113,113,0.14);font-size:10px;margin-right:2px">${escapeHtml(p)}</span>`).join('');
    const country = e.countries[0] ?? (e.vessel?.vesselFlag ?? '—');
    return `<tr>
      <td>${typeBadge(e.type)}</td>
      <td><strong>${escapeHtml(e.name)}</strong></td>
      <td>${programs}</td>
      <td>${escapeHtml(country)}</td>
      <td style="text-align:right;opacity:0.7">${h.score}</td>
    </tr>`;
  }

  private renderVesselsTab(): string {
    if (!this.vesselsLoaded) {
      return `<div class="panel-empty" style="padding:16px 0;text-align:center;opacity:0.7">Loading sanctioned vessels…</div>`;
    }
    if (this.vessels.length === 0) {
      return `<div class="panel-empty" style="padding:16px 0;text-align:center;opacity:0.7">No vessel entries returned.</div>`;
    }
    const rows = this.vessels.slice(0, 200).map((v) => `<tr>
      <td><strong>${escapeHtml(v.name)}</strong></td>
      <td>${escapeHtml(v.vessel?.vesselFlag ?? '—')}</td>
      <td>${escapeHtml(v.vessel?.vesselType ?? '—')}</td>
      <td><code style="font-size:10px">${escapeHtml(v.vessel?.imo ?? '—')}</code></td>
      <td>${v.programs.map((p) => `<span style="padding:1px 4px;border-radius:3px;background:rgba(248,113,113,0.14);font-size:10px;margin-right:2px">${escapeHtml(p)}</span>`).join('') || '—'}</td>
    </tr>`).join('');
    return `<table class="eq-table" style="width:100%;font-size:12px">
      <thead><tr><th>Vessel</th><th>Flag</th><th>Type</th><th>IMO</th><th>Program</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div style="opacity:0.65;font-size:11px;margin-top:6px">Showing ${Math.min(this.vessels.length, 200)} of ${this.vessels.length} sanctioned vessels.</div>
    ${this.renderMeta()}`;
  }

  private renderAircraftTab(): string {
    if (!this.aircraftLoaded) {
      return `<div class="panel-empty" style="padding:16px 0;text-align:center;opacity:0.7">Loading sanctioned aircraft…</div>`;
    }
    if (this.aircraft.length === 0) {
      return `<div class="panel-empty" style="padding:16px 0;text-align:center;opacity:0.7">No aircraft entries returned.</div>`;
    }
    const rows = this.aircraft.slice(0, 200).map((a) => `<tr>
      <td><strong>${escapeHtml(a.name)}</strong></td>
      <td>${escapeHtml(a.aircraft?.tailNumber ?? '—')}</td>
      <td>${escapeHtml(a.aircraft?.operator ?? '—')}</td>
      <td>${escapeHtml(a.countries[0] ?? '—')}</td>
      <td>${a.programs.map((p) => `<span style="padding:1px 4px;border-radius:3px;background:rgba(248,113,113,0.14);font-size:10px;margin-right:2px">${escapeHtml(p)}</span>`).join('') || '—'}</td>
    </tr>`).join('');
    return `<table class="eq-table" style="width:100%;font-size:12px">
      <thead><tr><th>Name</th><th>Tail #</th><th>Operator</th><th>Country</th><th>Program</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div style="opacity:0.65;font-size:11px;margin-top:6px">Showing ${Math.min(this.aircraft.length, 200)} of ${this.aircraft.length} sanctioned aircraft.</div>
    ${this.renderMeta()}`;
  }

  private renderMeta(): string {
    const entryCount = this.meta.entryCount ?? 0;
    const fetchedAt = this.meta.fetchedAt ?? null;
    const ageStr = fetchedAt ? humanAge(Math.floor((Date.now() - fetchedAt) / 1000)) : '—';
    return `<div class="fires-footer" style="display:flex;justify-content:space-between;margin-top:8px;font-size:11px;opacity:0.7">
      <span>Treasury OFAC SDN · ${entryCount.toLocaleString()} entries</span>
      <span>Cache age ${ageStr}</span>
    </div>`;
  }

  private render(): void {
    let body = '';
    switch (this.activeTab) {
      case 'search': { body = this.renderSearchTab(); break; }
      case 'vessels': { body = this.renderVesselsTab(); break; }
      case 'aircraft': { body = this.renderAircraftTab(); break; }
    }
    this.setContent(body, () => this.syncControls());
  }

  private setSearchOutcome(message: string): void {
    if (this.searchOutcome.textContent !== message) this.searchOutcome.textContent = message;
  }

  private announceSearchOutcome(): void {
    if (this.activeTab === 'search' && this.searchState === 'ready') {
      const count = this.hits.length;
      const noun = count === 1 ? 'match' : 'matches';
      this.setSearchOutcome(count === 0 ? 'No SDN matches.' : `Showing ${count} SDN ${noun}.`);
    }
  }

  private syncControls(): void {
    this.announceSearchOutcome();
    this.retryButton = this.activeTab === 'search' && this.searchState === 'unavailable'
      ? this.content.querySelector<HTMLButtonElement>('button.sanc-search-retry') : null;
    if (this.renderedTab === this.activeTab) return;
    if (this.renderedTab === null) {
      this.content.insertAdjacentHTML('beforebegin', this.renderTabStrip());
      this.wireTabs();
    } else {
      for (const btn of this.scroller.querySelectorAll<HTMLButtonElement>('.sanc-tab')) {
        const selected = btn.dataset.tab === this.activeTab;
        btn.setAttribute('aria-selected', String(selected));
        btn.style.background = selected ? ACTIVE_TAB_BACKGROUND : 'transparent';
      }
    }
    const enterSearch = this.renderedTab !== null && document.activeElement === this.scroller.querySelector('.sanc-tab[data-tab="search"]');
    this.renderedTab = this.activeTab;
    if (this.activeTab !== 'search') {
      this.scroller.querySelector('.sanc-search-input')?.remove();
      return;
    }

    this.content.insertAdjacentHTML('beforebegin', this.renderSearchInput(escapeHtml(this.query)));
    const input = this.scroller.querySelector<HTMLInputElement>('.sanc-search-input')!;
    input.addEventListener('input', () => {
      if (this.signal.aborted || !this.scroller.contains(input)) return;
      this.queueSearch(input.value);
    });
    if (!enterSearch) return;
    input.focus({ preventScroll: true });
    if (document.activeElement !== input) return;
    try {
      input.setSelectionRange(input.value.length, input.value.length);
    } catch { /* Some webviews do not support selection on search inputs. */ }
  }

  private wireTabs(): void {
    for (const btn of this.scroller.querySelectorAll<HTMLButtonElement>('.sanc-tab')) {
      btn.addEventListener('click', (event) => {
        if (this.signal.aborted || !this.scroller.contains(btn)) return;
        const tab = btn.dataset.tab as Tab | undefined;
        if (!tab) return;
        if (tab === this.activeTab) {
          if (typeof IntersectionObserver === 'undefined' && this.canLoadRestoredList()) void this.ensureTabData(tab);
          return;
        }
        this.stopRestoredList();
        if (tab === 'search' && event.isTrusted && document.activeElement === document.body) btn.focus({ preventScroll: true });
        this.setSearchOutcome('');
        this.activeTab = tab;
        this.invalidateContentCache();
        try { localStorage.setItem(TAB_STORAGE_KEY, tab); } catch { /* noop */ }
        this.render();
        void this.ensureTabData(tab);
      });
    }
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────

function typeBadge(type: SdnEntry['type']): string {
  const colors: Record<SdnEntry['type'], string> = {
    individual: 'rgba(96,165,250,0.18)',
    vessel: 'rgba(34,197,94,0.20)',
    aircraft: 'rgba(245,158,11,0.20)',
    entity: 'rgba(168,85,247,0.18)',
    unknown: 'rgba(255,255,255,0.06)',
  };
  return `<span style="padding:1px 5px;border-radius:3px;background:${colors[type]};font-size:10px;text-transform:uppercase">${escapeHtml(type)}</span>`;
}

function humanAge(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return 'unknown';
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

async function fetchJson(path: string, signal: AbortSignal): Promise<unknown> {
  try {
    const r = await fetch(`${getApiBaseUrl()}${path}`, { headers: { Accept: 'application/json' } });
    if (signal.aborted || !r.ok) return null;
    return await r.json() as unknown;
  } catch {
    return null;
  }
}

function readStoredTab(): Tab {
  try {
    const stored = localStorage.getItem(TAB_STORAGE_KEY);
    if (stored === 'search' || stored === 'vessels' || stored === 'aircraft') return stored;
  } catch { /* noop */ }
  return 'search';
}

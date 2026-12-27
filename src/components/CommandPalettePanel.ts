/**
 * CommandPalettePanel — Phase 2 keyboard-first ⌘K palette.
 *
 * Mounts a single overlay backed by the shared command registry. Keyboard
 * model: ↑/↓ moves the cursor, Enter runs the selected command, Escape closes,
 * and ⌘1…⌘8 jumps directly to the Nth visible result. Results are grouped by
 * category with a small category chip rendered on each row.
 */

import {
  getCommandRegistry,
  PALETTE_CATEGORY_LABELS,
  PALETTE_CATEGORY_ORDER,
  type CommandRegistry,
  type CommandSearchResult,
  type PaletteCategory,
  type PaletteCommand,
} from '@/services/command-palette/command-registry';
import { slog } from '@/services/structured-log';

const MAX_VISIBLE = 8;
const SEARCH_LABELS = {
  alerts: 'Search alerts · filtered Alert Inbox titles',
  situations: 'Search situations · active situation names',
};
type SearchScope = keyof typeof SEARCH_LABELS;
type BuiltinCatalogModule = typeof import('@/services/command-palette/built-in-commands');

interface PaletteKey {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

const CATEGORY_BADGE: Record<PaletteCategory, string> = {
  navigation: 'NAV',
  panel: 'PANEL',
  action: 'ACTION',
  search: 'SEARCH',
};

export interface CommandPalettePanelOptions {
  /** Override the registry (mostly for tests). Defaults to the singleton. */
  registry?: CommandRegistry;
  /** Override the result cap. Defaults to 8. */
  maxVisible?: number;
  /** Load the standard catalog on first show; custom registries stay ready by default. */
  lazyBuiltins?: boolean;
  readSearchTitles?: (scope: SearchScope) => readonly string[] | null;
}

export class CommandPalettePanel {
  private focusTimer: ReturnType<typeof setTimeout> | null = null;
  private filterTimer: ReturnType<typeof setTimeout> | null = null;
  private listResize: ResizeObserver | null = null;
  private filteredQuery = '';
  private overlay: HTMLElement;
  private input: HTMLInputElement;
  private list: HTMLElement;
  private registry: CommandRegistry;
  private results: CommandSearchResult[] = [];
  private cursor = 0;
  private visible = false;
  private readonly maxVisible: number;
  private readonly readSearchTitles: CommandPalettePanelOptions['readSearchTitles'];
  private scope: SearchScope | null = null;
  private readonly heading = document.createElement('div');
  private readonly back = document.createElement('button');
  private readonly status = document.createElement('div');
  private mounted = false;
  private mountGeneration = 0;
  private catalogState: 'idle' | 'loading' | 'ready' | 'failed';
  private catalogLoad: Promise<BuiltinCatalogModule> | null = null;
  private cancelOpener: { element: HTMLElement; source: 'help' | 'home' } | null = null;

  constructor(opts: CommandPalettePanelOptions = {}) {
    this.registry = opts.registry ?? getCommandRegistry();
    this.maxVisible = opts.maxVisible ?? MAX_VISIBLE;
    this.readSearchTitles = opts.readSearchTitles ?? (opts.lazyBuiltins ? () => null : undefined);
    this.catalogState = opts.lazyBuiltins ? 'idle' : 'ready';

    this.overlay = document.createElement('div');
    this.overlay.className = 'cmdk-v2-overlay';
    this.overlay.hidden = true;
    this.overlay.setAttribute('role', 'dialog');
    this.overlay.setAttribute('aria-label', 'Command palette');

    const panel = document.createElement('div');
    panel.className = 'cmdk-v2-panel';

    this.input = document.createElement('input');
    this.input.className = 'cmdk-v2-input';
    this.input.autocomplete = 'off';
    this.input.spellcheck = false;
    this.input.placeholder = 'Search commands…';
    this.input.setAttribute('aria-label', 'Command palette search');
    this.input.addEventListener('input', this.queueFilter);
    this.input.addEventListener('compositionstart', () => { if (this.scope) this.cancelFilter(); });
    this.input.addEventListener('compositionend', event => { if (this.scope) this.queueFilter(event); });
    this.input.addEventListener('keydown', e => {
      // Replace stale rows before native Tab traversal chooses a focus target.
      if (!this.scope && e.key === 'Tab' && this.visible && !e.defaultPrevented && !e.isComposing
        && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && this.needsRefilter()) {
        this.refilter();
      }
      this.onKeyDown(e);
    });

    this.list = document.createElement('div');
    this.list.className = 'cmdk-v2-list';
    this.list.setAttribute('role', 'listbox');

    this.heading.className = 'cmdk-v2-scope';
    this.back.className = 'cmdk-v2-back';
    this.back.type = 'button';
    this.back.textContent = 'Back to commands';
    this.back.addEventListener('click', () => {
      if (!this.scope || !this.visible || !this.overlay.isConnected) return;
      this.show();
    });
    this.list.addEventListener('keydown', e => this.scope ? this.onScopedControlKey(e) : this.onListKeyDown(e));
    this.back.addEventListener('keydown', this.onScopedControlKey);
    this.status.className = 'cmdk-v2-status';
    this.status.dir = 'auto';
    this.status.setAttribute('role', 'status');
    panel.append(this.input, this.list);
    this.overlay.append(panel);
    this.overlay.addEventListener('keydown', event => this.onCommandTab(event));
    this.overlay.addEventListener('click', e => {
      if (e.target === this.overlay) this.hide();
    });
  }

  /** Append the overlay to a parent (typically `document.body`). */
  mount(parent: HTMLElement): void {
    if (!this.mounted) this.mountGeneration++;
    this.mounted = true;
    parent.append(this.overlay);
    if (this.readSearchTitles) document.addEventListener('cb:palette-search-scope', this.onScope);
  }

  /** Remove the overlay from the DOM. */
  unmount(): void {
    document.removeEventListener('cb:palette-search-scope', this.onScope);
    this.cancelOpener = null;
    this.hide();
    this.mounted = false;
    this.mountGeneration++;
    this.catalogLoad = null;
    if (this.catalogState === 'loading') this.catalogState = 'idle';
    this.overlay.remove();
  }

  isVisible(): boolean { return this.visible; }

  /** Current top-N search results — exposed for tests. */
  currentResults(): readonly CommandSearchResult[] { return this.results; }

  /** Current root element — exposed for tests + integration wiring. */
  element(): HTMLElement { return this.overlay; }

  toggle(launcher?: HTMLElement): void { if (this.visible) this.hide(); else this.show(launcher); }

  private canRestoreHelp(opener: HTMLElement): boolean {
    return opener.matches('.help-overlay .help-close, .help-overlay .help-body') && this.canFocus(opener);
  }

  private canRestoreHome(launcher: HTMLElement): boolean {
    const current = document.querySelector(
      'body.home-shell-active > .home-shell:not([hidden]) button.home-shell-cmdk[data-action="cmdk"]',
    );
    if (launcher !== current || !this.canFocus(launcher) || launcher.closest('[aria-disabled="true"]')) return false;
    const { left, top, width, height } = launcher.getBoundingClientRect();
    return width > 0 && height > 0 && launcher.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  }

  private canFocus(element: HTMLElement): boolean {
    if (!element.isConnected || element.matches(':disabled')
      || element.closest('[hidden], [inert], [aria-hidden="true"], .closing')) return false;
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    }
    return true;
  }

  show(launcher?: HTMLElement): void {
    if (!this.mounted || !this.overlay.isConnected) return;
    if (!this.visible) {
      const active = document.activeElement;
      this.cancelOpener = null;
      if (active instanceof HTMLElement && this.canRestoreHelp(active)) {
        this.cancelOpener = { element: active, source: 'help' };
      } else if (launcher instanceof HTMLElement && this.canRestoreHome(launcher)) {
        this.cancelOpener = { element: launcher, source: 'home' };
      }
    }
    const fromScope = this.scope !== null;
    this.clearScope();
    if (this.focusTimer !== null) clearTimeout(this.focusTimer);
    this.focusTimer = null;
    this.visible = true;
    this.overlay.hidden = false;
    this.input.value = '';
    this.cursor = 0;
    this.beginBuiltinCatalogLoad();
    this.refilter();
    this.observeList();
    if (fromScope) {
      this.input.focus();
      return;
    }
    // Focus on next tick so a key-up that fired ⌘K doesn't immediately cancel.
    this.focusTimer = setTimeout(() => {
      this.focusTimer = null;
      if (this.visible && this.overlay.isConnected) this.input.focus();
    }, 0);
  }

  private ownsFocus(): boolean {
    return document.activeElement === document.body || this.overlay.contains(document.activeElement);
  }

  hide(): void {
    this.listResize?.disconnect();
    this.listResize = null;
    this.cancelFilter();
    if (this.focusTimer !== null) clearTimeout(this.focusTimer);
    this.focusTimer = null;
    const opener = this.cancelOpener;
    this.cancelOpener = null;
    const owned = this.ownsFocus();
    this.visible = false;
    this.overlay.hidden = true;
    this.clearScope();
    if (!opener || !owned || this.visible || !this.ownsFocus()) return;
    const { element, source } = opener;
    if (source === 'help' ? this.canRestoreHelp(element) : this.canRestoreHome(element)) {
      element.focus({ preventScroll: true });
    }
  }

  private readonly onScope = (event: Event): void => {
    if (!this.mounted || !this.overlay.isConnected || !(event instanceof CustomEvent)) return;
    const scope = (event as CustomEvent<{ scope?: unknown }>).detail?.scope;
    if (scope !== 'alerts' && scope !== 'situations') return;
    const opener = this.cancelOpener;
    this.cancelOpener = null;
    this.hide();
    this.cancelOpener = opener;
    this.scope = scope;
    this.visible = true;
    this.overlay.hidden = false;
    this.overlay.setAttribute('aria-busy', 'false');
    this.input.value = '';
    this.results = [];
    const label = SEARCH_LABELS[scope];
    this.input.placeholder = label;
    this.input.setAttribute('aria-label', label);
    this.heading.textContent = label;
    this.heading.append(this.back);
    this.input.before(this.heading);
    this.list.before(this.status);
    this.list.setAttribute('role', 'list');
    this.list.setAttribute('aria-label', label);
    this.list.tabIndex = -1;
    this.refilter();
    this.input.focus();
  };

  private clearScope(): void {
    if (!this.scope) return;
    this.scope = null;
    this.heading.remove();
    this.status.remove();
    this.status.textContent = '';
    this.list.replaceChildren();
    this.list.setAttribute('role', 'listbox');
    this.list.removeAttribute('aria-label');
    this.list.removeAttribute('tabindex');
    this.input.value = '';
    this.filteredQuery = '';
    this.input.placeholder = 'Search commands…';
    this.input.setAttribute('aria-label', 'Command palette search');
  }

  private renderMatches(scope: SearchScope): void {
    this.list.replaceChildren();
    this.list.scrollTop = 0;
    const query = this.input.value.trim().toLowerCase();
    if (!query) {
      this.status.textContent = 'Type to search.';
      return;
    }
    let titles: readonly string[] | null;
    try {
      titles = this.readSearchTitles?.(scope) ?? null;
    } catch {
      titles = null;
    }
    if (!Array.isArray(titles)) {
      this.status.textContent = 'Search unavailable.';
      return;
    }
    let count = 0;
    for (const title of titles) {
      if (typeof title !== 'string' || !title.toLowerCase().includes(query)) continue;
      count++;
      if (count > this.maxVisible) continue;
      const row = document.createElement('div');
      row.className = 'cmdk-v2-match';
      row.setAttribute('role', 'listitem');
      row.textContent = title;
      this.list.append(row);
    }
    const noun = count === 1 ? 'match' : 'matches';
    if (count > this.maxVisible) {
      this.status.textContent = `${this.maxVisible} of ${count} ${noun} shown. Refine your search.`;
      return;
    }
    this.status.textContent = count ? `${count} ${noun} shown.` : 'No matches.';
  }

  /**
   * Handle a key event coming from outside the palette (used by the ⌘K
   * listener glue so the document keydown can be funneled in for tests).
   * Returns true if the event was handled.
   */
  handleKey(event: PaletteKey): boolean {
    return this.onKeyDown(event);
  }

  // Debounce: 420+ commands × 5 keyword fields = ~189 k char comparisons per
  // keystroke. 50 ms coalesces fast typing without perceptible lag.
  private readonly queueFilter = (event: Event): void => {
    if (!this.visible) return;
    this.cancelFilter();
    if (this.scope && 'isComposing' in event && event.isComposing) return;
    this.filterTimer = setTimeout(() => this.refilter(), 50);
  };

  private cancelFilter(): void {
    if (this.filterTimer !== null) clearTimeout(this.filterTimer);
    this.filterTimer = null;
  }

  private needsRefilter(): boolean {
    return this.filterTimer !== null || this.input.value !== this.filteredQuery;
  }

  private refilter(): void {
    if (this.needsRefilter()) this.cursor = 0;
    this.cancelFilter();
    if (!this.mounted || !this.overlay.isConnected) return;
    this.filteredQuery = this.input.value;
    if (this.scope) {
      this.renderMatches(this.scope);
      return;
    }
    this.list.scrollTop = 0;
    this.results = this.registry.search(this.filteredQuery, this.maxVisible);
    if (this.cursor >= this.results.length) {
      this.cursor = Math.max(0, this.results.length - 1);
    }
    this.render();
  }

  private render(): void {
    if (!this.mounted || !this.overlay.isConnected) return;
    this.overlay.setAttribute('aria-busy', this.catalogState === 'loading' ? 'true' : 'false');
    this.list.replaceChildren();
    if (this.catalogState !== 'ready') {
      this.renderCatalogStatus();
      return;
    }
    if (this.results.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cmdk-v2-empty';
      empty.textContent = this.input.value.trim() ? 'No commands match.' : 'No commands registered.';
      this.list.append(empty);
      return;
    }
    const grouped = groupResults(this.results);
    let row = 0;
    for (const cat of PALETTE_CATEGORY_ORDER) {
      const entries = grouped.get(cat);
      if (!entries || entries.length === 0) continue;
      const header = document.createElement('div');
      header.className = 'cmdk-v2-section';
      header.textContent = PALETTE_CATEGORY_LABELS[cat];
      this.list.append(header);
      for (const entry of entries) {
        const idx = row;
        this.list.append(this.makeRow(entry.command, idx));
        row += 1;
      }
    }
    this.revealSelection();
  }

  private observeList(): void {
    if (this.listResize || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (this.listResize !== observer || !this.visible || this.scope || this.needsRefilter()
        || !this.overlay.contains(this.list)) return;
      const focused = document.activeElement;
      const row = focused === this.input && this.canFocus(this.input)
        ? this.list.querySelector('.cmdk-v2-row.is-active') : focused;
      if (row instanceof HTMLButtonElement && row.parentElement === this.list
        && row.matches('.cmdk-v2-row[data-command-id]') && this.canFocus(row)) this.revealSelection(row);
    });
    this.listResize = observer;
    observer.observe(this.list);
  }

  private revealSelection(active = this.list.querySelector('.cmdk-v2-row.is-active')): void {
    if (!active) return;
    const list = this.list.getBoundingClientRect();
    if (!list.height) return;
    const row = active.getBoundingClientRect();
    if (row.top < list.top || row.height > list.height) {
      this.list.scrollTop += Math.floor(row.top - list.top);
    } else if (row.bottom > list.bottom) {
      this.list.scrollTop += Math.ceil(row.bottom - list.bottom);
    }
  }

  private makeRow(cmd: PaletteCommand, idx: number): HTMLElement {
    const btn = document.createElement('button');
    btn.className = `cmdk-v2-row${idx === this.cursor ? ' is-active' : ''}`;
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', idx === this.cursor ? 'true' : 'false');
    btn.dataset.commandId = cmd.id;

    if (cmd.icon) {
      const icon = document.createElement('span');
      icon.className = 'cmdk-v2-icon';
      icon.textContent = cmd.icon;
      btn.append(icon);
    }

    const body = document.createElement('span');
    body.className = 'cmdk-v2-body';
    const title = document.createElement('span');
    title.className = 'cmdk-v2-title';
    title.textContent = cmd.title;
    body.append(title);
    if (cmd.subtitle) {
      const sub = document.createElement('span');
      sub.className = 'cmdk-v2-subtitle';
      sub.textContent = cmd.subtitle;
      body.append(document.createElement('br'), sub);
    }
    btn.append(body);

    const badge = document.createElement('span');
    badge.className = 'cmdk-v2-badge';
    badge.textContent = CATEGORY_BADGE[cmd.category];
    btn.append(badge);

    btn.addEventListener('mousedown', event => {
      if (this.needsRefilter()) event.preventDefault();
    });
    btn.addEventListener('click', () => {
      if (!this.list.contains(btn) || this.needsRefilter()) return;
      this.runAt(idx);
    });
    return btn;
  }

  private runAt(idx: number): void {
    if (this.scope || !this.mounted || !this.visible || !this.overlay.isConnected || this.catalogState !== 'ready') return;
    const result = this.flatResultsInRenderOrder()[idx];
    if (!result) return;
    if (result.command.id.startsWith('place:') && !this.registry.getAll().includes(result.command)) {
      this.refilter();
      if (document.activeElement === document.body || this.overlay.contains(document.activeElement)) {
        this.input.focus({ preventScroll: true });
      }
      return;
    }
    const opener = this.cancelOpener;
    const generation = this.mountGeneration;
    this.cancelOpener = null;
    this.hide();
    try {
      result.command.action();
      if (opener && this.scope && this.visible && generation === this.mountGeneration && !this.cancelOpener) {
        this.cancelOpener = opener;
      }
    } catch {
      // Swallow — a faulty action must not strand the palette open.
    }
  }

  protected loadBuiltinCatalog(): Promise<BuiltinCatalogModule> {
    return import('@/services/command-palette/built-in-commands');
  }

  private beginBuiltinCatalogLoad(): void {
    if (!this.mounted || !this.visible || !this.overlay.isConnected
      || this.catalogState === 'loading' || this.catalogState === 'ready') return;
    const generation = this.mountGeneration;
    this.catalogState = 'loading';
    const pending = this.loadBuiltinCatalog();
    this.catalogLoad = pending;
    void pending.then((catalog) => {
      if (!this.isCurrentCatalogLoad(generation, pending)) return;
      try {
        catalog.registerBuiltinCommands(this.registry);
      } catch (error) {
        this.failCatalogLoad(generation, pending, error);
        return;
      }
      this.catalogLoad = null;
      this.catalogState = 'ready';
      this.overlay.setAttribute('aria-busy', 'false');
      if (this.visible && !this.scope) this.refilter();
    }, (error: unknown) => this.failCatalogLoad(generation, pending, error));
  }

  private isCurrentCatalogLoad(generation: number, pending: Promise<BuiltinCatalogModule>): boolean {
    return this.mounted && this.overlay.isConnected
      && generation === this.mountGeneration && pending === this.catalogLoad;
  }

  private failCatalogLoad(generation: number, pending: Promise<BuiltinCatalogModule>, error: unknown): void {
    if (!this.isCurrentCatalogLoad(generation, pending)) return;
    this.catalogLoad = null;
    this.catalogState = 'failed';
    this.overlay.setAttribute('aria-busy', 'false');
    slog('error', 'palette', 'Builtin catalog failed to load', { fields: { error: String(error).slice(0, 200) } });
    if (this.visible && !this.scope) this.refilter();
  }

  private renderCatalogStatus(): void {
    const status = document.createElement('div');
    status.className = 'cmdk-v2-empty';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.textContent = this.catalogState === 'failed'
      ? 'Commands unavailable. Retry to load the full catalog.'
      : 'Loading commands…';
    this.list.append(status);
    if (this.catalogState !== 'failed') return;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'cmdk-v2-row';
    retry.dataset.action = 'retry-builtin-catalog';
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => {
      if (!this.mounted || !this.visible || !this.overlay.isConnected || !this.list.contains(retry)) return;
      this.beginBuiltinCatalogLoad();
      this.refilter();
      this.input.focus();
    });
    this.list.append(retry);
  }

  /**
   * Results in the order they're rendered (category buckets in
   * PALETTE_CATEGORY_ORDER, scored within each).
   */
  private flatResultsInRenderOrder(): CommandSearchResult[] {
    const grouped = groupResults(this.results);
    const out: CommandSearchResult[] = [];
    for (const cat of PALETTE_CATEGORY_ORDER) {
      const entries = grouped.get(cat);
      if (!entries) continue;
      for (const e of entries) out.push(e);
    }
    return out;
  }

  private onCommandTab(e: KeyboardEvent): void {
    if (e.key !== 'Tab' || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey
      || this.scope || !this.mounted || !this.visible || this.needsRefilter()) return;
    const active = document.activeElement;
    if (e.target !== active || !(active instanceof HTMLElement) || !this.overlay.contains(active)
      || !this.canFocus(active)) return;
    const rows = [...this.list.querySelectorAll<HTMLElement>('button.cmdk-v2-row')];
    rows.reverse();
    const last = rows.find(row => row.tabIndex >= 0 && this.canFocus(row));
    let destination: HTMLElement = this.input;
    if (active === this.input) {
      if (last && !e.shiftKey) return;
      if (last) destination = last;
      else if (this.list.clientHeight > 0 && this.list.scrollHeight > this.list.clientHeight && this.canFocus(this.list)) {
        this.list.tabIndex = -1;
        destination = this.list;
      }
    } else if (active !== this.list && (active !== last || e.shiftKey)) return;
    e.preventDefault();
    e.stopPropagation();
    destination.focus();
  }

  private onListKeyDown(e: KeyboardEvent): void {
    if (!this.mounted || !this.visible || !this.overlay.isConnected) return;
    const numbered = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key);
    if (e.key !== 'Escape' && !numbered) return;
    e.stopPropagation();
    if (e.isComposing) return;
    // Settings may already have canceled Escape to leave the palette in charge.
    if (numbered && (e.repeat || e.defaultPrevented)) {
      e.preventDefault();
      return;
    }
    if (!this.handleKey(e)) e.preventDefault();
  }

  private readonly onScopedControlKey = (event: KeyboardEvent): void => {
    if (!this.scope) return;
    // Keep native button activation and list scrolling out of the underlying HUD.
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown'
      || (event.currentTarget === this.back && event.key === 'Enter')) {
      event.stopPropagation();
      return;
    }
    this.onKeyDown(event);
  };

  private onSearchKey(e: PaletteKey, numbered: boolean): boolean {
    const tab = e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (!tab && !numbered && e.key !== 'Enter') return false;
    e.preventDefault?.();
    e.stopPropagation?.();
    if (tab) {
      const stops: HTMLElement[] = [this.input, this.back];
      if (this.list.scrollHeight > this.list.clientHeight) stops.push(this.list);
      const current = stops.indexOf(document.activeElement as HTMLElement);
      stops[(current + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
    }
    if (e.key === 'Enter') this.refilter();
    return true;
  }

  private onKeyDown(e: PaletteKey): boolean {
    if (!this.visible) return false;
    if (e.isComposing) {
      if (this.scope) e.stopPropagation?.();
      return false;
    }
    if (e.key === 'Escape') {
      e.preventDefault?.();
      if (this.scope) e.stopPropagation?.();
      this.hide();
      return true;
    }
    const numbered = (e.metaKey === true || e.ctrlKey === true) && /^[1-9]$/.test(e.key);
    if (this.scope) return this.onSearchKey(e, numbered);
    return this.onCommandKey(e, numbered);
  }

  private onCommandKey(e: PaletteKey, numbered: boolean): boolean {
    if (e.repeat && (e.key === 'Enter' || numbered)) {
      e.preventDefault?.();
      return true;
    }
    if (!numbered && e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter') return false;
    if (this.needsRefilter()) this.refilter();
    if (e.key === 'ArrowDown') {
      e.preventDefault?.();
      this.cursor = Math.min(this.cursor + 1, Math.max(0, this.results.length - 1));
      this.render();
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault?.();
      this.cursor = Math.max(0, this.cursor - 1);
      this.render();
      return true;
    }
    if (e.key === 'Enter') {
      e.preventDefault?.();
      this.runAt(this.cursor);
      return true;
    }
    // ⌘1…⌘8 — jump straight to the Nth visible result.
    if (numbered) {
      const n = Number.parseInt(e.key, 10);
      if (n - 1 < this.results.length) {
        e.preventDefault?.();
        this.runAt(n - 1);
        return true;
      }
    }
    return false;
  }
}

export function groupResults(results: readonly CommandSearchResult[]): Map<PaletteCategory, CommandSearchResult[]> {
  const map = new Map<PaletteCategory, CommandSearchResult[]>();
  for (const r of results) {
    const arr = map.get(r.command.category) ?? [];
    arr.push(r);
    map.set(r.command.category, arr);
  }
  return map;
}

/**
 * Library — Phase 2 of the UI shell re-imagination
 * (docs/superpowers/specs/2026-07-11-ui-shell-reimagination-design.md).
 *
 * Browsable catalog of every panel, grouped into 12 domains with curated
 * featured rows and a collapsed long tail. Composition logic lives in the
 * pure view-model src/services/home-shell/library-view.ts. All DOM built
 * with createElement/textContent — no HTML-string sinks.
 */

import { DEFAULT_PANELS } from '@/config/panels';
import { LIBRARY_DOMAIN_LABELS, PANEL_METADATA } from '@/config/panel-metadata';
import type { LibraryDomain } from '@/config/panel-metadata';
import { buildLibraryView } from '@/services/home-shell/library-view';
import type { LibraryDomainView, LibraryPanelView } from '@/services/home-shell/library-view';
import { debounce } from '@/utils';

const LIBRARY_VIEW_INPUTS = { metadata: PANEL_METADATA, names: DEFAULT_PANELS, domainLabels: LIBRARY_DOMAIN_LABELS };

export class LibraryOverlay {
  private root: HTMLElement | null = null;
  private navEl: HTMLElement | null = null;
  private contentEl: HTMLElement | null = null;
  private searchEl: HTMLInputElement | null = null;
  private visible = false;
  private activeDomain: LibraryDomain = 'personal-safety';
  private query = '';
  private expanded = new Set<LibraryDomain>();

  private readonly onKeydown = (e: KeyboardEvent): void => {
    // cmdk (z 10005) sits above the Library but handles Escape on its input
    // in the target phase, after our capture handler — defer to it while open.
    if (e.key === 'Escape' && !e.defaultPrevented && this.ownsFocus()) {
      // preventDefault marks the Escape as consumed so the Home Shell's own
      // document-level handler doesn't also close the layer underneath.
      e.preventDefault();
      if (e.repeat) {
        e.stopPropagation();
        return;
      }
      this.hide();
    }
  };

  private higherOwners(): HTMLElement[] {
    const owners = document.querySelectorAll<HTMLElement>(
      '.cmdk-v2-overlay, .help-overlay, .setup-wizard-overlay, .digest-overlay, .corr-overlay, '
      + '.country-brief-overlay.active, .story-modal-overlay, [role="dialog"][aria-labelledby="cb-welcome-title"]',
    );
    return [...owners].filter(owner => isVisible(owner));
  }

  private storyVisible(): boolean {
    return this.higherOwners().some(owner => owner.classList.contains('story-modal-overlay'));
  }

  private ownsFocus(): boolean {
    return this.visible && !!this.root && isVisible(this.root) && this.higherOwners().length === 0;
  }

  private readonly onRecoveryTab = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab' || e.defaultPrevented) return;
    const active = document.activeElement;
    if (e.target !== active || (active !== document.body && !active?.matches('.cmdk-v2-overlay[hidden] input'))) return;
    const dialogs = document.querySelectorAll<HTMLElement>(
      '#unifiedSettingsModal.active, #savedPlaceModal.active, .story-modal-overlay',
    );
    if ([...dialogs].some(dialog => isVisible(dialog))) return;
    this.onTab(e);
  };

  private readonly onTab = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab' || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!this.root || !this.ownsFocus()) return;
    const controls = [...this.root.querySelectorAll<HTMLElement>('input, button')];
    const active = document.activeElement;
    const index = active instanceof HTMLElement ? controls.indexOf(active) : -1;
    const direction = e.shiftKey ? -1 : 1;
    const start = index === -1 && e.shiftKey ? 0 : index;
    e.preventDefault();
    for (let step = 1; step <= controls.length; step++) {
      const next = controls[(start + direction * step + controls.length) % controls.length]!;
      if (next.tabIndex < 0 || next.matches(':disabled') || !isVisible(next)) continue;
      next.focus();
      break;
    }
  };

  mount(parent: HTMLElement): void {
    if (this.root) return;
    const root = el('div', 'library-overlay');
    root.hidden = true;

    const topbar = el('header', 'library-topbar');
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'library-search';
    search.placeholder = 'Filter panels by name or tag…';
    this.searchEl = search;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'library-close';
    close.dataset.action = 'close';
    close.textContent = 'Close ⎋';
    topbar.append(el('span', 'library-title', '📚 Library'), search, close);

    const body = el('div', 'library-body');
    this.navEl = el('nav', 'library-nav');
    this.contentEl = el('div', 'library-content');
    body.append(this.navEl, this.contentEl);
    root.append(topbar, body);

    root.addEventListener('click', (e) => this.onClick(e));
    root.addEventListener('keydown', this.onTab);
    // Debounce: a fast typist fires 8+ input events/s, each causing a full
    // 406-panel DOM rebuild. 80 ms coalesces bursts without feeling laggy.
    const debouncedFilter = debounce(() => {
      if (this.root !== root) return;
      this.query = search.value;
      this.render();
    }, 80);
    search.addEventListener('input', debouncedFilter);
    search.addEventListener('keydown', this.onSearchKeydown);
    parent.append(root);
    this.root = root;
  }

  show(): void {
    if (!this.root || this.visible) return;
    const owners = this.higherOwners();
    if (owners.length) {
      if (owners.length !== 1 || !owners[0]?.classList.contains('help-overlay')) return;
      const active = document.activeElement;
      if (active !== document.body && !active?.closest('.cmdk-v2-overlay[hidden]')) return;
      const close = owners[0].querySelector<HTMLElement>('.help-close:not(:disabled)');
      if (close && isVisible(close)) close.focus({ preventScroll: true });
      return;
    }
    this.visible = true;
    this.root.hidden = false;
    // Fresh filter on every open (house convention: cmdk clears its input on
    // show). Domain selection and expanded long-tails persist deliberately.
    this.query = '';
    if (this.searchEl) this.searchEl.value = '';
    // Capture phase: the Home Shell's bubble-phase Escape handler was
    // registered first (at boot) and would otherwise run before ours and
    // close the layer underneath. Capture runs first regardless of order.
    document.addEventListener('keydown', this.onKeydown, true);
    document.addEventListener('keydown', this.onRecoveryTab);
    this.render();
    if (this.ownsFocus()) this.searchEl?.focus();
  }

  hide(): void {
    if (!this.root || !this.visible) return;
    this.visible = false;
    this.root.hidden = true;
    document.removeEventListener('keydown', this.onKeydown, true);
    document.removeEventListener('keydown', this.onRecoveryTab);
  }

  toggle(): void {
    if (this.visible && this.storyVisible()) return;
    if (this.visible) this.hide();
    else this.show();
  }

  isVisible(): boolean {
    return this.visible;
  }

  destroy(): void {
    this.hide();
    this.root?.removeEventListener('keydown', this.onTab);
    this.root?.remove();
    this.root = null;
  }

  // ── Render ────────────────────────────────────────────────────────

  private render(): void {
    if (!this.navEl || !this.contentEl) return;
    const focused = document.activeElement;
    const recover = focused instanceof HTMLElement && (this.navEl.contains(focused) || this.contentEl.contains(focused));
    const view = buildLibraryView(LIBRARY_VIEW_INPUTS, this.query);

    // A query can empty out the currently active domain while other
    // domains still have matches — jump to the first non-empty one rather
    // than showing a dead-end empty page under a tab that has no results.
    if (view.matchCount > 0) {
      const activeStillHasMatches = view.domains.some(
        (d) => d.domain === this.activeDomain && d.totalCount > 0,
      );
      if (!activeStillHasMatches) {
        const firstNonEmpty = view.domains.find((d) => d.totalCount > 0);
        if (firstNonEmpty) this.activeDomain = firstNonEmpty.domain;
      }
    }

    this.navEl.replaceChildren(
      ...view.domains.map((d) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.domain = d.domain;
        if (d.domain === this.activeDomain) b.classList.add('active');
        b.append(el('span', undefined, d.label), el('span', 'lib-count', String(d.totalCount)));
        return b;
      }),
    );

    const active = view.domains.find((d) => d.domain === this.activeDomain)!;
    if (view.matchCount === 0) {
      this.contentEl.replaceChildren(el('div', 'lib-empty', `No panels match "${this.query}".`));
    } else {
      this.contentEl.replaceChildren(...this.renderDomain(active));
    }
    if (recover && document.activeElement === document.body) {
      this.restoreFocus(focused, active);
    }
  }

  private restoreFocus(previous: HTMLElement, active: LibraryDomainView): void {
    if (!this.root || !this.ownsFocus()) return;
    const { action, domain, panelKey } = previous.dataset;
    const key = action === 'expand' && domain === active.domain ? active.rest[0]?.panelId : panelKey;
    const target = [...this.root.querySelectorAll<HTMLElement>('button')].find(button =>
      key ? button.dataset.panelKey === key : !action && domain && button.dataset.domain === domain,
    );
    (target ?? this.searchEl)?.focus();
  }

  private renderDomain(d: LibraryDomainView): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (d.featured.length > 0) {
      out.push(el('div', 'lib-section-label', 'Featured'), grid(d.featured));
    }
    if (d.rest.length > 0) {
      const showAll = this.expanded.has(d.domain) || this.query.trim().length > 0 || d.featured.length === 0;
      if (showAll) {
        out.push(el('div', 'lib-section-label', `More (${d.rest.length})`), grid(d.rest));
      } else {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'lib-more';
        more.dataset.action = 'expand';
        more.dataset.domain = d.domain;
        more.textContent = `+ ${d.rest.length} more panels →`;
        out.push(more);
      }
    }
    return out;
  }

  // ── Interactions ──────────────────────────────────────────────────

  private readonly onSearchKeydown = (e: KeyboardEvent): void => {
    if (!this.visible || e.key !== 'Enter' || e.defaultPrevented || e.repeat
      || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey
      || document.querySelector('.cmdk-v2-overlay:not([hidden])') || this.storyVisible()) return;

    // Filter rendering is debounced and displays one domain at a time. Use the
    // current input and the global match count rather than the visible cards.
    const query = this.searchEl?.value.trim();
    if (!query) return;
    const view = buildLibraryView(LIBRARY_VIEW_INPUTS, query);
    if (view.matchCount !== 1) return;
    const domain = view.domains.find((d) => d.totalCount === 1);
    const match = domain && (domain.featured[0] ?? domain.rest[0]);
    if (!match) return;

    e.preventDefault();
    this.activatePanel(match.panelId);
  };

  private onClick(e: MouseEvent): void {
    const target = e.target as HTMLElement;
    const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
    if (action === 'close') {
      this.hide();
      return;
    }
    if (action === 'expand') {
      const domain = target.closest<HTMLElement>('[data-domain]')?.dataset.domain as LibraryDomain | undefined;
      if (domain) {
        this.expanded.add(domain);
        this.render();
      }
      return;
    }
    const navDomain = target.closest<HTMLElement>('.library-nav button')?.dataset.domain as LibraryDomain | undefined;
    if (navDomain) {
      this.activeDomain = navDomain;
      this.render();
      return;
    }
    const panelKey = target.closest<HTMLElement>('[data-panel-key]')?.dataset.panelKey;
    if (panelKey) this.activatePanel(panelKey);
  }

  private activatePanel(panelKey: string): void {
    this.hide();
    if (document.body.classList.contains('home-shell-active')) {
      document.dispatchEvent(new CustomEvent('cb:open-panel', { detail: { panelKey, source: 'library' } }));
    } else {
      document.dispatchEvent(new CustomEvent('cb:navigate-panel', { detail: { panelKey } }));
    }
  }
}

// ── Module-private helpers ──────────────────────────────────────────

function isVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.closest('[hidden], [inert], [aria-hidden="true"], .closing')) return false;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
  }
  return true;
}

function el(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function grid(panels: readonly LibraryPanelView[]): HTMLElement {
  const g = el('div', 'lib-grid');
  g.append(
    ...panels.map((p) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = p.tier === 'system' ? 'lib-card lib-system' : 'lib-card';
      card.dataset.panelKey = p.panelId;
      if (p.icon) card.append(el('span', 'lib-icon', p.icon));
      card.append(el('span', undefined, p.title));
      return card;
    }),
  );
  return g;
}

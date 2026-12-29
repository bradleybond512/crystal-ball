/**
 * Home Shell — Phase 1 of the UI shell re-imagination
 * (docs/superpowers/specs/2026-07-11-ui-shell-reimagination-design.md).
 *
 * Full-screen overlay: map canvas backdrop + four briefing bands +
 * pinned panel deck + status ribbon. Default-on since Phase 2 for the
 * full desktop variant — see src/services/home-shell/shell-gate.ts for
 * the gate and the classic-view opt-out. Composition logic lives in the
 * pure view-models under src/services/home-shell/. All DOM is built with
 * createElement/textContent — no HTML-string sinks.
 */

import { DEFAULT_PANELS, STORAGE_KEYS } from '@/config/panels';
import { PANEL_METADATA } from '@/config/panel-metadata';
import { PanelFocusHost } from '@/components/PanelFocusHost';
import { createHomeShellStartupReadiness } from '@/components/HomeShellStartupReadiness';
import type { HomeShellStartupReadinessPresenter } from '@/components/HomeShellStartupReadiness';
import { SituationDossier } from '@/components/SituationDossier';
import { getCommandRegistry } from '@/services/command-palette/command-registry';
import {
  getActiveSituation,
  getPersonalImpactReport,
  getPersonalProfile,
  getRecentEvents,
} from '@/services/insights/insights-state';
import type { SituationDescriptor } from '@/services/insights/action-briefs';
import type { PlaybookCategory } from '@/services/insights/reaction-playbooks';
import { getSnapshotCount, getWhatChanged } from '@/services/command-center/what-changed';
import type { WhatChangedEvent } from '@/services/command-center/what-changed';
import { tryInvokeTauri } from '@/services/tauri-bridge';
import {
  getFeatureHealthRegistry,
  getPanelHealthRegistry,
} from '@/services/diagnostics/diagnostics-state';
import { getLiveDiagnosticsSnapshot } from '@/services/diagnostics/live-diagnostics-snapshot';
import { aggregateSystemHealth, contextFromSnapshots } from '@/services/diagnostics/system-health';
import { registerRecurringLoop } from '@/services/diagnostics/recurring-loops';
import type { LoopHandle } from '@/services/diagnostics/recurring-loops';
import { buildBriefingView } from '@/services/home-shell/briefing-view';
import type { BriefingBandView, BriefingView } from '@/services/home-shell/briefing-view';
import { matchPinnablePanels } from '@/services/home-shell/pin-picker-filter';
import {
  DECK_CONTRIBUTOR_SOURCE_IDS,
  buildDeckCards,
  movePin,
  parseDeckPins,
  serializeDeckPins,
  togglePin,
} from '@/services/home-shell/deck-view';
import type { ContributorEvidenceLike, DeckCardView } from '@/services/home-shell/deck-view';
import type {
  ContextualDeckInputs,
  ContextualDeckView,
  ContextualPanelCardView,
} from '@/services/home-shell/contextual-deck-view';
import { buildStatusRibbon } from '@/services/home-shell/status-ribbon-view';
import type { StatusRibbonView } from '@/services/home-shell/status-ribbon-view';
import {
  KEYLESS_SOURCE_IDS,
  buildHomeShellReadinessView,
  buildKeylessSourceReadiness,
} from '@/services/home-shell/startup-readiness-view';
import type { KeylessSourceStateLike } from '@/services/home-shell/startup-readiness-view';
import { dataFreshness } from '@/services/data-freshness';
import type { DataSourceId } from '@/services/data-freshness';
import { safeSetItem } from '@/utils/safe-storage';
import { mountGhostModeNotice } from './GhostModeNotice';
import { mountImessagePausedNotice } from './ImessagePausedNotice';
import {
  getStormSnapshot,
  hydrateStormPosture,
  subscribeStormPosture,
  commitStormMove,
} from '@/services/survival/storm-posture-state';
import type { SurvivalMove, WorldSnapshot } from '@/services/survival/survival-types';
import type { HomePostureBand } from './HomePostureBand';

const DECK_PINS_KEY = STORAGE_KEYS.deckPins;
const CHANGED_WINDOW_MS = 60 * 60 * 1000;
const REFRESH_MS = 10_000;

interface NarrativeSource {
  getNarrative(): string;
}

export type ContextualDeckBuilder = (
  inputs: ContextualDeckInputs,
  now: number,
) => ContextualDeckView;

export type ContextualProjectionSource =
  | { kind: 'ready'; build: ContextualDeckBuilder }
  | { kind: 'lazy'; load: () => Promise<ContextualDeckBuilder> };

const DEFAULT_CONTEXTUAL_PROJECTION: ContextualProjectionSource = {
  kind: 'lazy',
  load: () => import('@/services/home-shell/contextual-deck-view')
    .then((module) => module.buildContextualDeckView),
};

const CONTEXTUAL_LOADING_VIEW: ContextualDeckView = {
  state: 'checking',
  headline: 'Contextual panels',
  summary: 'Loading contextual guidance…',
  cards: [],
  semanticKey: 'contextual-loading',
};

const CONTEXTUAL_FAILED_VIEW: ContextualDeckView = {
  state: 'unavailable',
  headline: 'Contextual panels unavailable',
  summary: 'Use Your Deck or Library to open panels.',
  cards: [],
  semanticKey: 'contextual-unavailable',
};

export interface HomeShellOptions {
  getPanel: (panelId: string) => NarrativeSource | undefined;
  /** Mounts a lazy panel without touching the classic grid's scroll. */
  ensurePanel: (panelId: string) => Promise<unknown>;
  /** Explicit pins for the new Full profile even if storage failed. */
  initialPins?: readonly string[];
  /** Deterministic clock seam for first-run readiness tests. */
  now?: () => number;
  /** Snapshot lifecycle seam; defaults to the existing survival posture store. */
  contextualSnapshotSource?: {
    get: () => WorldSnapshot | null;
    subscribe: (callback: () => void) => () => void;
    hydrate: () => Promise<void>;
  };
  /** Pure contextual projection seam; production loads it only when the shell opens. */
  contextualProjection?: ContextualProjectionSource;
  /** Lazy presentation seam; acquisition stays with the shared snapshot source. */
  postureBandLoader?: () => Promise<typeof HomePostureBand>;
  /** Explicit action seam; production uses the existing survival plan commit. */
  commitPostureMove?: (move: SurvivalMove) => void;
}

function isVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.closest('[hidden], [inert], [aria-hidden="true"], .closing')) return false;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
  }
  return true;
}

function deferToHelp(): boolean {
  const help = [...document.querySelectorAll<HTMLElement>('.help-overlay')].find(element => isVisible(element));
  if (!help) return false;

  const active = document.activeElement;
  if (active !== document.body && !active?.closest('.cmdk-v2-overlay[hidden]')) return true;
  const owners = document.querySelectorAll<HTMLElement>(
    '.cmdk-v2-overlay, .setup-wizard-overlay, .digest-overlay, .corr-overlay, .country-brief-overlay.active, '
    + '#unifiedSettingsModal.active, #savedPlaceModal.active, [role="dialog"][aria-labelledby="cb-welcome-title"]',
  );
  if ([...owners].some(element => isVisible(element))) return true;
  const close = help.querySelector<HTMLElement>('.help-close:not(:disabled)');
  if (close && isVisible(close)) close.focus({ preventScroll: true });
  return true;
}

function matchingGhostControl(from: HTMLElement | null, to: HTMLElement | null): HTMLButtonElement | undefined {
  const focused = document.activeElement?.closest<HTMLButtonElement>('.cb-ghost-notice button[data-action]');
  if (!focused || !from?.contains(focused) || !to) return undefined;
  const controls = [...to.querySelectorAll<HTMLButtonElement>('.cb-ghost-notice:not([hidden]) button:not([hidden]):not([disabled])')];
  return controls.find(button => button.dataset.action === focused.dataset.action) ?? controls[0];
}

export class HomeShellOverlay {
  private root: HTMLElement | null = null;
  private mapSlot: HTMLElement | null = null;
  private headerEl: HTMLElement | null = null;
  private headerObserver: ResizeObserver | null = null;
  private readinessEl: HTMLElement | null = null;
  private readinessPresenter: HomeShellStartupReadinessPresenter | null = null;
  private briefingEl: HTMLElement | null = null;
  private contextBandsEl: HTMLElement | null = null;
  private postureSlot: HTMLElement | null = null;
  private postureBand: HomePostureBand | null = null;
  private postureBandLoad: Promise<typeof HomePostureBand> | null = null;
  private postureBandFailed = false;
  private deckEl: HTMLElement | null = null;
  private contextualEl: HTMLElement | null = null;
  private ribbonEl: HTMLElement | null = null;
  private unmountGhostNotice: (() => void) | null = null;
  private unmountImessageNotice: (() => void) | null = null;
  private mapHome: Comment | null = null;
  private loop: LoopHandle | null = null;
  private pins: string[] = [];
  private visible = false;
  private dossier: SituationDossier | null = null;
  private focusHost: PanelFocusHost | null = null;
  private _onOpenDossier: ((e: Event) => void) | null = null;
  private _onOpenPanel: ((e: Event) => void) | null = null;
  private lastSituationCommandId: string | null = null;
  private startupStartedAt: number | undefined;
  private contextualUnsubscribe: (() => void) | null = null;
  private contextualGeneration = 0;
  private contextualHydrationStarted = false;
  private contextualHydrationSettled = false;
  private contextualSemanticKey: string | null = null;
  private pendingContextualView: ContextualDeckView | null = null;
  private contextualBuilder: ContextualDeckBuilder | null = null;
  private contextualProjectionLoad: Promise<ContextualDeckBuilder> | null = null;
  private contextualProjectionFailed = false;
  private readonly getPanel: HomeShellOptions['getPanel'];
  private readonly initialPins?: readonly string[];
  // used by the focus host
  private readonly ensurePanel: HomeShellOptions['ensurePanel'];
  private readonly now: () => number;
  private readonly contextualSnapshotSource: NonNullable<HomeShellOptions['contextualSnapshotSource']>;
  private readonly contextualProjection: ContextualProjectionSource;
  private readonly postureBandLoader: () => Promise<typeof HomePostureBand>;
  private readonly commitPostureMove: (move: SurvivalMove) => void;

  private readonly revealTopbarAction = (): void => {
    const button = document.activeElement;
    if (!this.visible || !(button instanceof HTMLButtonElement) || button.disabled) return;
    const bar = this.headerEl?.querySelector('.home-shell-topbar');
    if (!bar?.contains(button) || !isVisible(button)) return;
    const left = bar.getBoundingClientRect().left + bar.clientLeft;
    const right = left + bar.clientWidth;
    const rect = button.getBoundingClientRect();
    if (rect.left < left) bar.scrollLeft += Math.floor(rect.left - left);
    else if (rect.right > right) bar.scrollLeft += Math.ceil(rect.right - right);
  };

  private readonly measureHeader = (): void => {
    this.revealTopbarAction();
    const height = this.headerEl?.offsetHeight;
    if (height) this.root?.style.setProperty('--hs-topbar-h', `${height}px`);
  };

  private readonly mapDetailEscapes = new WeakSet<KeyboardEvent>();

  private readonly captureMapEscape = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.repeat || e.defaultPrevented) return;
    const viewers = document.querySelectorAll<HTMLElement>('.map-popup.map-popup-from-features, .country-brief-overlay.active');
    if ([...viewers].some(viewer => isVisible(viewer))) this.mapDetailEscapes.add(e);
  };

  private readonly onKeydown = (e: KeyboardEvent): void => {
    if (this.mapDetailEscapes.has(e)) return;
    if (e.key === 'Escape' && !e.defaultPrevented && !e.repeat && this.visible && !this.focusHost?.isOpen() && !this.dossier?.isOpen()) this.hide();
  };

  constructor(options: HomeShellOptions) {
    this.getPanel = options.getPanel;
    this.initialPins = options.initialPins;
    this.ensurePanel = options.ensurePanel;
    this.now = options.now ?? Date.now;
    this.postureBandLoader = options.postureBandLoader
      ?? (() => import('./HomePostureBand').then((module) => module.HomePostureBand));
    this.commitPostureMove = options.commitPostureMove ?? commitStormMove;
    this.contextualProjection = options.contextualProjection ?? DEFAULT_CONTEXTUAL_PROJECTION;
    if (this.contextualProjection.kind === 'ready') {
      this.contextualBuilder = this.contextualProjection.build;
    }
    this.contextualSnapshotSource = options.contextualSnapshotSource ?? {
      get: getStormSnapshot,
      subscribe: subscribeStormPosture,
      hydrate: hydrateStormPosture,
    };
  }

  mount(parent: HTMLElement): void {
    if (this.root) return;
    let savedPins: string | null = null;
    try { savedPins = localStorage.getItem(DECK_PINS_KEY); } catch { /* Use the default deck when storage is unavailable. */ }
    this.pins = parseDeckPins(savedPins ?? (this.initialPins ? JSON.stringify(this.initialPins) : null), new Set(Object.keys(DEFAULT_PANELS)));

    const root = el('div', 'home-shell');
    root.hidden = true;

    this.mapSlot = el('div', 'home-shell-map');

    const scroll = el('div', 'home-shell-scroll');
    const viewport = el('section', 'home-shell-viewport');

    const topbar = el('header', 'home-shell-topbar');
    const command = button('home-shell-cmdk', 'cmdk', '⌘K — panels, places, situations…');
    const library = button('home-shell-library', 'library', '📚 Library');
    command.addEventListener('keydown', preventHeldEnter);
    library.addEventListener('keydown', preventHeldEnter);
    topbar.append(
      el('span', 'home-shell-brand', '🔮 Crystal Ball'),
      command,
      el('span', 'home-shell-topbar-spacer'),
      library,
      button('home-shell-diagnostics', 'diagnostics', 'Diagnostics'),
      button('home-shell-exit', 'exit', 'Classic view ⎋'),
    );
    // Drag the window by its top bar. The shell has no classic toolbar, so
    // without this the window can't be moved (WKWebView ignores app-region;
    // must go mousedown → start_dragging). Interactive children are excluded.
    topbar.addEventListener('mousedown', (ev) => {
      const e = ev as MouseEvent;
      if (e.button !== 0) return;
      if ((e.target as Element | null)?.closest('button, input, select, a, [role="button"]')) return;
      e.preventDefault();
      void tryInvokeTauri('plugin:window|start_dragging').catch(() => {/* web build / silent */});
    });

    this.readinessEl = el('div', 'home-shell-readiness-slot');
    this.briefingEl = el('div', 'home-shell-briefing');
    this.contextBandsEl = el('div', 'hs-context-bands');
    this.postureSlot = el('section', 'hs-band hs-tone-info hs-posture-band');
    this.postureSlot.append(
      el('div', 'hs-band-label', 'Survival posture'),
      el('div', 'hs-band-headline', 'Loading posture display…'),
      button('hs-posture-evidence', 'posture-evidence', 'Evidence and plan'),
    );
    this.briefingEl.append(this.contextBandsEl, this.postureSlot);
    // The map backdrop now owns wheel/drag (scroll-zoom + pan), so wheeling
    // over empty areas zooms the map instead of scrolling to the deck — make
    // the hint an explicit scroll-to-deck button.
    const deckHint = el('button', 'home-shell-deck-hint', '▼ Your Deck');
    deckHint.addEventListener('click', () => {
      const target = this.contextualEl?.querySelector('[data-action="context-open"]')
        ? this.contextualEl
        : this.deckEl;
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    viewport.append(this.readinessEl, this.briefingEl, deckHint);
    // R4-BUG-001: the Home Shell covers the notification stack, so a paused
    // iMessage channel must be visible here too.
    this.unmountImessageNotice?.();
    this.unmountImessageNotice = mountImessagePausedNotice(viewport);

    this.deckEl = el('section', 'home-shell-deck');
    this.deckEl.addEventListener('keydown', this.onDeckKeydown);
    this.contextualEl = el('section', 'home-shell-contextual');
    this.contextualEl.setAttribute('aria-labelledby', 'home-shell-contextual-title');
    this.contextualEl.addEventListener('focusout', (event) => {
      const next = (event as FocusEvent).relatedTarget as Node | null;
      if (!next || !this.contextualEl?.contains(next)) this.flushPendingContextualView();
    });
    this.ribbonEl = el('footer', 'home-shell-ribbon');
    const header = el('div', 'home-shell-header');
    this.headerEl = header;
    topbar.addEventListener('focusin', this.revealTopbarAction);
    this.unmountGhostNotice = mountGhostModeNotice(header);
    header.prepend(topbar);
    scroll.append(header, viewport, this.contextualEl, this.deckEl, this.ribbonEl);
    root.append(this.mapSlot, scroll);

    this.dossier = new SituationDossier({
      getNarrative: (id) => this.getPanel(id)?.getNarrative() ?? undefined,
      onLocate: (lat, lon) => {
        document.dispatchEvent(new CustomEvent('cb:map-focus', { detail: { lat, lon } }));
      },
      onOpenPanel: (panelId) => {
        this.openInFocus(panelId);
      },
    });
    this.dossier.mount(root);

    this.focusHost = new PanelFocusHost({
      ensurePanel: (id) => this.ensurePanel(id),
      onOpenClassic: (panelId) => {
        this.hide();
        document.dispatchEvent(new CustomEvent('cb:navigate-panel', { detail: { panelKey: panelId } }));
      },
    });
    this.focusHost.mount(root);

    this._onOpenDossier = (e: Event) => {
      const id = (e as CustomEvent<{ situationId?: string }>).detail?.situationId;
      const subject = this.resolveSituation(id);
      if (subject) {
        if (!this.visible) this.show();
        this.dossier?.open(subject);
      }
    };
    document.addEventListener('cb:open-dossier', this._onOpenDossier);

    this._onOpenPanel = (e: Event) => {
      const detail = (e as CustomEvent<{ panelKey?: string; source?: string }>).detail;
      const panelKey = detail?.panelKey;
      if (!panelKey) return;
      if (this.visible) {
        const opener = detail.source === 'library' ? topbar.querySelector<HTMLElement>('.home-shell-library') : null;
        this.openInFocus(panelKey, opener);
      } else {
        document.dispatchEvent(new CustomEvent('cb:navigate-panel', { detail: { panelKey } }));
      }
    };
    document.addEventListener('cb:open-panel', this._onOpenPanel);

    root.addEventListener('click', (e) => this.onClick(e));
    // Pin-picker: filter as the user types, open on focus.
    const onPinInput = (e: Event): void => {
      const t = e.target as HTMLElement | null;
      if (t instanceof HTMLInputElement && t.dataset.action === 'pin-filter') this.renderPinList(t);
    };
    root.addEventListener('input', onPinInput);
    root.addEventListener('focusin', onPinInput);
    // Close the list when focus/clicks leave the picker.
    root.addEventListener('focusout', (e) => {
      const to = (e as FocusEvent).relatedTarget as Node | null;
      if (!to || !this.deckEl?.querySelector('.hs-pin-picker')?.contains(to)) this.closePinList();
    });
    parent.append(root);
    this.root = root;
  }

  private openBriefingDossier(situationId: string, source: HTMLElement): void {
    const subject = this.resolveSituation(situationId);
    if (subject) this.dossier?.open(subject, this.briefingLauncher(source));
  }

  private resolveSituation(id: unknown): SituationDescriptor | undefined {
    const active = getActiveSituation();
    if (id === undefined) return active;
    if (typeof id !== 'string' || !id.trim()) return undefined;
    if (active?.id === id) return active;
    const event = getRecentEvents().find((e) => e.eventId === id);
    if (!event) return undefined;
    return {
      id: event.eventId,
      title: event.description,
      category: categoryForDomain(event.domain),
      severityScore: event.severity,
      confidence: 'medium',
    };
  }

  show(): void {
    if (!this.root || this.visible) return;
    const nextFocus = matchingGhostControl(document.getElementById('cb-notification-stack'), this.headerEl);
    this.visible = true;
    this.root.hidden = false;
    this.startupStartedAt ??= this.now();
    document.body.classList.add('home-shell-active');
    this.measureHeader();
    if (this.headerEl && typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        if (this.headerObserver === observer) this.measureHeader();
      });
      this.headerObserver = observer;
      observer.observe(this.headerEl);
    }
    document.addEventListener('keydown', this.captureMapEscape, true);
    document.addEventListener('keydown', this.onKeydown);
    this.adoptMap();
    this.startContextualView();
    this.startPostureBand();
    this.loop = registerRecurringLoop('home-shell-refresh', () => this.refresh(), REFRESH_MS, {
      priority: 'low',
      runImmediately: true,
    });
    nextFocus?.focus({ preventScroll: true });
  }

  hide(): void {
    if (!this.root || !this.visible) return;
    const nextFocus = matchingGhostControl(this.headerEl, document.getElementById('cb-notification-stack'));
    this.visible = false;
    this.headerObserver?.disconnect();
    this.headerObserver = null;
    this.loop?.cancel();
    this.loop = null;
    this.stopContextualView();
    document.removeEventListener('keydown', this.captureMapEscape, true);
    document.removeEventListener('keydown', this.onKeydown);
    this.closePinList();
    this.focusHost?.close();
    this.dossier?.close();
    this.releaseMap();
    this.root.hidden = true;
    document.body.classList.remove('home-shell-active');
    nextFocus?.focus({ preventScroll: true });
  }

  toggle(): void {
    if (this.visible) this.hide();
    else this.show();
  }

  isVisible(): boolean {
    return this.visible;
  }

  destroy(): void {
    this.hide();
    this.unmountImessageNotice?.();
    this.unmountImessageNotice = null;
    this.deckEl?.removeEventListener('keydown', this.onDeckKeydown);
    this.headerEl?.querySelector('.home-shell-topbar')?.removeEventListener('focusin', this.revealTopbarAction);
    this.unmountGhostNotice?.();
    this.unmountGhostNotice = null;
    if (this._onOpenDossier) {
      document.removeEventListener('cb:open-dossier', this._onOpenDossier);
      this._onOpenDossier = null;
    }
    if (this._onOpenPanel) {
      document.removeEventListener('cb:open-panel', this._onOpenPanel);
      this._onOpenPanel = null;
    }
    this.focusHost?.destroy();
    this.focusHost = null;
    this.dossier?.destroy();
    this.dossier = null;
    if (this.lastSituationCommandId) {
      getCommandRegistry().unregister(this.lastSituationCommandId);
      this.lastSituationCommandId = null;
    }
    this.detachPinKeys();
    this.root?.remove();
    this.root = null;
    this.headerEl = null;
    this.readinessPresenter = null;
    this.contextualEl = null;
    this.contextualSemanticKey = null;
    this.pendingContextualView = null;
    this.postureBand?.destroy();
    this.postureBand = null;
    this.postureSlot = null;
    this.contextBandsEl = null;
  }

  // ── Data + render ─────────────────────────────────────────────────

  private refresh(): void {
    const now = this.now();

    let personal;
    try {
      personal = getPersonalImpactReport();
    } catch {
      personal = undefined;
    }

    // getWhatChanged returns [] when the shared store holds fewer than 2
    // snapshots (cold boot, or the single writer — CommandCenterPanel — not
    // recording yet). That is "can't answer", not "nothing changed": leave
    // the digest undefined so the band renders its unavailable state.
    let changed: WhatChangedEvent[] | undefined;
    try {
      if (getSnapshotCount() >= 2) {
        changed = getWhatChanged(now - CHANGED_WINDOW_MS);
      }
    } catch {
      changed = undefined;
    }

    const briefing = buildBriefingView(
      {
        personal,
        savedPlacesCount: getPersonalProfile().savedPlaces.length,
        changed,
        situation: getActiveSituation(),
        recentEvents: getRecentEvents().map((e) => ({
          eventId: e.eventId,
          description: e.description,
          domain: e.domain,
          severity: e.severity,
        })),
      },
      now,
    );
    this.renderBriefing(briefing);
    // Skip the deck rebuild while focus is inside it — a 10 s re-render
    // would yank the open pin picker shut mid-filter. Direct calls from
    // setPins still render unconditionally, which releases the guard.
    const cards = this.buildDeckView(now);
    this.renderReadiness(cards);
    if (this.deckEl?.contains(document.activeElement)) {
      refreshFocusedDeck(this.deckEl, cards);
    } else {
      this.renderDeck(cards);
    }
    this.renderCurrentContextualView(now);
    this.renderRibbon(now);
    this.syncSituationCommand(getActiveSituation());
  }

  private syncSituationCommand(active: SituationDescriptor | undefined): void {
    const reg = getCommandRegistry();
    if (this.lastSituationCommandId) {
      reg.unregister(this.lastSituationCommandId);
      this.lastSituationCommandId = null;
    }
    if (!active) return;
    const id = 'situation:active';
    reg.register({
      id,
      title: `Dossier: ${active.title}`,
      subtitle: 'active situation',
      keywords: ['situation', 'dossier', active.title.toLowerCase()],
      category: 'navigation',
      icon: '🗂️',
      weight: 1,
      action: () => {
        if (!this.resolveSituation(active.id)) return;
        if (deferToHelp()) return;
        document.dispatchEvent(new CustomEvent('cb:open-dossier', { detail: { situationId: active.id } }));
      },
    });
    this.lastSituationCommandId = id;
  }

  private renderBriefing(view: BriefingView): void {
    const bands = this.contextBandsEl;
    if (!bands) return;
    const next = document.createDocumentFragment();
    next.append(...view.bands.map((b) => renderBand(b)));
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active.parentElement?.parentElement !== bands
      || uniqueBriefingRow(bands, active) !== active) {
      bands.replaceChildren(next);
      return;
    }
    const replacement = uniqueBriefingRow(next, active);
    if (!replacement) {
      bands.replaceChildren(next);
      return;
    }
    // Keep the native button attached between Space keydown and keyup.
    const band = active.parentElement;
    const nextBand = replacement.parentElement!;
    active.textContent = replacement.textContent;
    band.className = nextBand.className;
    replaceSiblings(active, replacement);
    replaceSiblings(band, nextBand);
  }

  private briefingLauncher(source: HTMLElement): (() => HTMLElement | null) | undefined {
    if (!source.matches('button.hs-band-link') || !this.contextBandsEl?.contains(source)) return;
    const { situationId, bandKind } = source.dataset;
    const matches = () => {
      if (!this.contextBandsEl) return [];
      const rows = this.contextBandsEl.querySelectorAll<HTMLElement>('button.hs-band-link');
      return [...rows].filter(row => row.dataset.situationId === situationId && row.dataset.bandKind === bandKind);
    };
    const wasUnique = matches().length === 1;
    return () => {
      const current = matches();
      if (current.includes(source)) return source;
      return wasUnique && current.length === 1 ? current[0]! : null;
    };
  }

  private buildDeckView(now: number): DeckCardView[] {
    const narratives: Record<string, string | undefined> = {};
    const contributors: Record<string, ContributorEvidenceLike[]> = {};
    for (const id of this.pins) {
      const n = this.getPanel(id)?.getNarrative();
      narratives[id] = n === '' || n === undefined ? undefined : n;
      contributors[id] = (DECK_CONTRIBUTOR_SOURCE_IDS[id] ?? []).flatMap((sourceId) => {
        const source = dataFreshness.getSource(sourceId as DataSourceId);
        if (!source) return [];
        return [{
          sourceId,
          name: source.name,
          status: source.status,
          lastUpdateAt: source.lastUpdate?.getTime() ?? null,
          latestItemCount: source.lastBatchItemCount,
          lastError: source.lastError,
        }];
      });
    }
    return buildDeckCards(
      this.pins,
      { names: DEFAULT_PANELS, health: getPanelHealthRegistry().all(), narratives, contributors },
      now,
      this.startupStartedAt ?? now,
    );
  }

  private renderReadiness(cards: readonly DeckCardView[]): void {
    if (!this.readinessEl) return;
    const now = this.now();
    const sourceSnapshots: KeylessSourceStateLike[] = KEYLESS_SOURCE_IDS.map((id) => {
      const source = dataFreshness.getSource(id);
      return {
        id,
        status: source?.status ?? 'no_data',
        lastUpdateAt: source?.lastUpdate?.getTime() ?? null,
        lastError: source?.lastError ?? null,
        latestItemCount: source?.lastBatchItemCount ?? 0,
        unknownReason: source?.unknownReason ?? null,
      };
    });
    const sources = buildKeylessSourceReadiness(sourceSnapshots, now, this.startupStartedAt ?? now);
    const view = buildHomeShellReadinessView(cards, sources);
    if (this.readinessPresenter) {
      this.readinessPresenter.update(view);
      return;
    }
    this.readinessPresenter = createHomeShellStartupReadiness(view, {
      onRetryAll: () => {
        document.dispatchEvent(new CustomEvent('cb:panel-retry'));
      },
      onOpenSettings: () => {
        document.dispatchEvent(new CustomEvent('wm:open-settings'));
      },
    });
    this.readinessEl.replaceChildren(this.readinessPresenter.element);
  }

  private renderDeck(cards: readonly DeckCardView[]): void {
    if (!this.deckEl) return;
    this.detachPinKeys();
    const header = el('div', 'hs-deck-header');
    header.append(
      el('span', undefined, 'Your Deck'),
      el('span', 'hs-deck-sub', `${cards.length} pinned · use Open panel to inspect`),
      this.buildPinPicker(),
    );

    const grid = el('div', 'hs-deck-grid');
    grid.append(...cards.map((c) => renderDeckCard(c)));
    this.deckEl.replaceChildren(header, grid);
  }

  private startContextualView(): void {
    if (!this.contextualEl) return;
    const generation = ++this.contextualGeneration;
    this.contextualUnsubscribe = this.contextualSnapshotSource.subscribe(() => {
      if (!this.visible || generation !== this.contextualGeneration) return;
      this.renderCurrentContextualView();
    });
    this.renderCurrentContextualView();
    this.startContextualProjectionLoad();
    if (this.contextualHydrationStarted) return;
    this.contextualHydrationStarted = true;
    void this.contextualSnapshotSource.hydrate().then(
      () => this.finishContextualHydration(),
      () => this.finishContextualHydration(),
    );
  }

  private finishContextualHydration(): void {
    this.contextualHydrationSettled = true;
    if (!this.visible || !this.root) return;
    this.renderCurrentContextualView();
  }

  private stopContextualView(): void {
    this.contextualGeneration += 1;
    this.contextualUnsubscribe?.();
    this.contextualUnsubscribe = null;
    this.pendingContextualView = null;
    this.postureBandLoad = null;
  }

  private startPostureBand(): void {
    if (this.postureBand || this.postureBandLoad || this.postureBandFailed) return;
    const generation = this.contextualGeneration;
    const pending = this.postureBandLoader();
    this.postureBandLoad = pending;
    void pending.then((Band) => {
      if (!this.visible || !this.root || !this.postureSlot || generation !== this.contextualGeneration) return;
      this.postureBand = new Band(this.postureSlot, {
        openEvidence: () => { if (this.visible) this.openInFocus('storm-posture'); },
        commitMoveId: (id) => {
          if (!this.visible) return;
          const snapshot = this.contextualSnapshotSource.get();
          const selected = snapshot && Band.select(snapshot, this.now()).move;
          if (selected?.id === id) this.commitPostureMove(selected);
          this.renderCurrentContextualView();
        },
      });
      this.renderCurrentContextualView();
    }, () => {
      if (!this.visible || !this.postureSlot || generation !== this.contextualGeneration) return;
      this.postureBandFailed = true;
      const headline = this.postureSlot.querySelector('.hs-band-headline');
      if (headline) headline.textContent = 'Posture display unavailable. Open evidence and plan.';
    });
  }

  private startContextualProjectionLoad(): void {
    if (
      this.contextualBuilder
      || this.contextualProjection.kind === 'ready'
      || this.contextualProjectionLoad
      || this.contextualProjectionFailed
    ) return;
    const pending = this.loadContextualProjection();
    this.contextualProjectionLoad = pending;
    void pending.then(
      (builder) => {
        this.contextualBuilder = builder;
        if (this.visible && this.root) this.renderCurrentContextualView();
      },
      () => this.finishContextualProjectionFailure(),
    );
  }

  private async loadContextualProjection(): Promise<ContextualDeckBuilder> {
    if (this.contextualProjection.kind === 'ready') return this.contextualProjection.build;
    return this.contextualProjection.load();
  }

  private finishContextualProjectionFailure(): void {
    this.contextualProjectionFailed = true;
    if (this.visible && this.root) this.renderCurrentContextualView();
  }

  private renderCurrentContextualView(now = this.now()): void {
    if (!this.contextualBuilder && !this.postureBand) {
      this.renderContextualView(
        this.contextualProjectionFailed ? CONTEXTUAL_FAILED_VIEW : CONTEXTUAL_LOADING_VIEW,
      );
      return;
    }
    const current = this.contextualSnapshotSource.get();
    const snapshot = current ?? (this.contextualHydrationSettled ? null : undefined);
    this.postureBand?.update(snapshot, now);
    if (!this.contextualBuilder) {
      this.renderContextualView(
        this.contextualProjectionFailed ? CONTEXTUAL_FAILED_VIEW : CONTEXTUAL_LOADING_VIEW,
      );
      return;
    }
    this.renderContextualView(this.contextualBuilder({
      snapshot,
      pins: this.pins,
      panels: DEFAULT_PANELS,
      metadata: PANEL_METADATA,
    }, now));
  }

  private renderContextualView(view: ContextualDeckView): void {
    if (!this.contextualEl) return;
    if (view.semanticKey === this.contextualSemanticKey) {
      this.pendingContextualView = null;
      return;
    }
    if (this.contextualEl.contains(document.activeElement)) {
      this.pendingContextualView = view;
      return;
    }
    this.commitContextualView(view);
  }

  private flushPendingContextualView(): void {
    const pending = this.pendingContextualView;
    if (!pending || !this.contextualEl) return;
    this.pendingContextualView = null;
    this.commitContextualView(pending);
  }

  private commitContextualView(view: ContextualDeckView): void {
    if (!this.contextualEl) return;
    const header = el('div', 'hs-contextual-header');
    const heading = el('h2', 'hs-contextual-title', view.headline);
    heading.id = 'home-shell-contextual-title';
    header.append(heading, el('div', 'hs-contextual-summary', view.summary));
    const grid = el('div', 'hs-contextual-grid');
    grid.append(...view.cards.map((card) => renderContextualCard(card)));
    this.contextualEl.dataset.state = view.state;
    this.contextualEl.replaceChildren(header, grid);
    this.contextualSemanticKey = view.semanticKey;
    this.pendingContextualView = null;
  }

  /** Filterable pin picker. Replaces a 185-item native <select> whose
   *  type-to-jump fired `change` on every matching keystroke and pinned the
   *  wrong panel. Commit only on an explicit click or keyboard selection. */
  private buildPinPicker(): HTMLElement {
    const wrap = el('div', 'hs-pin-picker');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'hs-pin-input';
    input.placeholder = '+ pin a panel…';
    input.dataset.action = 'pin-filter';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-label', 'Pin a panel');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.autocomplete = 'off';
    const list = el('ul', 'hs-pin-list');
    list.id = 'hs-pin-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Available panels');
    input.setAttribute('aria-controls', list.id);
    input.addEventListener('keydown', this.onPinKeydown);
    list.hidden = true;
    // Keep the input focused while clicking an item, or the focusout handler
    // would hide the list before the click lands (combobox blur race).
    list.addEventListener('mousedown', (e) => e.preventDefault());
    wrap.append(input, list);
    return wrap;
  }

  private renderPinList(input: HTMLInputElement): void {
    const list = input.parentElement?.querySelector<HTMLElement>('.hs-pin-list');
    if (!list) return;
    const matches = matchPinnablePanels(input.value, Object.entries(DEFAULT_PANELS), this.pins);
    input.removeAttribute('aria-activedescendant');
    list.dataset.query = input.value;
    list.replaceChildren(
      ...matches.map(([key, name], index) => {
        const li = el('li', 'hs-pin-item', name);
        li.id = `${list.id}-${index}`;
        li.dataset.action = 'pin-add';
        li.dataset.panelKey = key;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', 'false');
        return li;
      }),
    );
    const open = matches.length > 0;
    list.hidden = !open;
    input.setAttribute('aria-expanded', String(open));
  }

  private closePinList(): void {
    const list = this.deckEl?.querySelector<HTMLElement>('.hs-pin-list');
    const input = this.deckEl?.querySelector<HTMLElement>('.hs-pin-input');
    if (!list || !input) return;
    list.hidden = true;
    list.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded', 'false');
  }

  private detachPinKeys(): void {
    this.deckEl?.querySelector<HTMLInputElement>('.hs-pin-input')?.removeEventListener('keydown', this.onPinKeydown);
  }

  private readonly onPinKeydown = (event: KeyboardEvent): void => {
    const input = event.currentTarget;
    if (event.defaultPrevented || !this.visible || !(input instanceof HTMLInputElement) || document.activeElement !== input) return;
    const list = input.parentElement?.querySelector<HTMLElement>('.hs-pin-list');
    if (!list) return;
    if (this.ignorePinKey(event)) {
      if (event.key === 'Escape') event.stopPropagation();
      return;
    }
    if (event.key === 'Escape' && !list.hidden) {
      event.preventDefault();
      this.closePinList();
      input.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.hidden) this.renderPinList(input);
      this.movePinSelection(input, list, event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter' && !event.repeat && !list.hidden) {
      this.commitPinSelection(event, input, list);
    }
  };

  private ignorePinKey(event: { isComposing: boolean; keyCode: number; repeat: boolean; key: string }): boolean {
    return event.isComposing || event.keyCode === 229 || (event.repeat && event.key === 'Escape');
  }

  private movePinSelection(input: HTMLInputElement, list: HTMLElement, direction: number): void {
    const options = [...list.querySelectorAll<HTMLElement>('.hs-pin-item')];
    if (!options.length) return;
    const current = options.findIndex(option => option.getAttribute('aria-selected') === 'true');
    const start = current === -1 && direction === -1 ? 0 : current;
    const next = options[(start + direction + options.length) % options.length]!;
    options[current]?.setAttribute('aria-selected', 'false');
    next.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', next.id);
    next.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  private commitPinSelection(event: KeyboardEvent, input: HTMLInputElement, list: HTMLElement): void {
    const option = list.querySelector<HTMLElement>('.hs-pin-item[aria-selected="true"]');
    if (!option || option.hidden || option.id !== input.getAttribute('aria-activedescendant') || list.dataset.query !== input.value) return;
    const matches = matchPinnablePanels(input.value, Object.entries(DEFAULT_PANELS), this.pins);
    const match = matches[[...list.children].indexOf(option)];
    if (!match || match[0] !== option.dataset.panelKey || match[1] !== option.textContent) return;
    event.preventDefault();
    option.click();
    if (input.isConnected || document.activeElement !== document.body || !this.visible) return;
    const replacement = this.deckEl?.querySelector<HTMLInputElement>('.hs-pin-input');
    replacement?.focus({ preventScroll: true });
    this.closePinList();
    if (replacement?.matches(':focus')) replacement.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  private renderRibbon(now: number): void {
    if (!this.ribbonEl) return;
    let view: StatusRibbonView;
    try {
      const snapshot = getLiveDiagnosticsSnapshot();
      const ctx = contextFromSnapshots({
        panels: snapshot.panels,
        sources: snapshot.sources,
        providers: snapshot.providers,
      });
      const report = aggregateSystemHealth({
        panels: snapshot.panels,
        features: getFeatureHealthRegistry().all(ctx),
        sources: snapshot.sources,
        providers: snapshot.providers,
        notifications: snapshot.notificationSummary,
        sidecar: snapshot.sidecar,
      });
      view = buildStatusRibbon(
        { systemStatus: report.status, summary: report.summary, lastSweepAt: now },
        now,
      );
    } catch {
      view = { tone: 'warn', text: 'diagnostics unavailable' };
    }
    const dot = el('span', `hs-ribbon-dot hs-ribbon-${view.tone}`);
    this.ribbonEl.replaceChildren(dot, document.createTextNode(view.text));
  }

  // ── Interactions ──────────────────────────────────────────────────

  /** Open a panel in the focus host; on failure (disabled/unknown panel)
   *  fall back to the classic path so the user still sees its existing
   *  disabled-panel toast instead of a silent no-op. */
  private openInFocus(panelId: string, opener?: HTMLElement | null): void {
    void this.focusHost?.open(panelId, opener).then((ok) => {
      if (!ok) {
        this.hide();
        document.dispatchEvent(new CustomEvent('cb:navigate-panel', { detail: { panelKey: panelId } }));
      }
    });
  }

  private onClick(e: MouseEvent): void {
    const target = e.target as HTMLElement;
    // Dossier containment: the drawer handles its own clicks; without this
    // guard its data-panel-key cards bubble into the branches below and
    // double-dispatch. (stopPropagation in the dossier would instead starve
    // the app's document-level outside-click closers — don't do that.)
    if (target.closest('.hs-dossier, .hs-dossier-scrim')) return;
    const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
    if (action === 'cmdk') {
      const launcher = target.closest('button.home-shell-cmdk[data-action="cmdk"]');
      document.dispatchEvent(new CustomEvent('cb:toggle-cmdk', { detail: { launcher } }));
      return;
    }
    if (action === 'library') {
      document.dispatchEvent(new CustomEvent('cb:toggle-library'));
      return;
    }
    if (action === 'diagnostics') {
      document.dispatchEvent(new CustomEvent('cb:open-diagnostics'));
      return;
    }
    if (action === 'exit') {
      this.hide();
      return;
    }
    if (action === 'posture-evidence') {
      this.openInFocus('storm-posture');
      return;
    }
    const source = target.closest<HTMLElement>('[data-situation-id]');
    if (source?.dataset.situationId !== undefined) {
      this.openBriefingDossier(source.dataset.situationId, source);
      return;
    }
    const key = target.closest<HTMLElement>('[data-panel-key]')?.dataset.panelKey;
    if (!key) return;
    if (action === 'pin-add') {
      // Explicit pick from the filter list — the only way a pin commits now.
      this.setPins(togglePin(this.pins, key)); // renderDeck rebuilds a fresh, empty picker
      return;
    }
    if (action === 'unpin' || action === 'move-left' || action === 'move-right') {
      this.editDeck(target, key, action);
      return;
    }
    if (action === 'open') {
      this.openInFocus(key);
      return;
    }
    if (action === 'context-open') {
      this.openInFocus(key);
    }
  }

  private readonly onDeckKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || !event.repeat || !(event.target instanceof HTMLElement)) return;
    const action = event.target.dataset.action;
    if (action === 'unpin' || action === 'move-left' || action === 'move-right') event.preventDefault();
  };

  private editDeck(target: HTMLElement, key: string, action: 'unpin' | 'move-left' | 'move-right'): void {
    const source = target.closest('button[data-action]');
    const index = this.pins.indexOf(key);
    if (index === -1 || !source || !this.deckEl?.contains(source)) return;
    const direction = action === 'move-left' ? -1 : 1;
    const next = action === 'unpin' ? togglePin(this.pins, key) : movePin(this.pins, key, direction);
    if (next[index] === key) return;
    const restore = document.activeElement === source;
    this.setPins(next);
    if (!restore || !this.visible || document.activeElement !== document.body) return;

    const focusKey = action === 'unpin' ? next[index] ?? next[index - 1] : key;
    const cards = this.deckEl.querySelectorAll<HTMLElement>('.hs-card');
    const card = [...cards].find(item => item.dataset.panelKey === focusKey);
    if (action !== 'unpin') {
      card?.querySelector<HTMLElement>(`button[data-action="${action}"]`)?.focus();
      return;
    }
    const title = card?.querySelector<HTMLElement>('.hs-card-title')
      ?? this.deckEl.querySelector<HTMLElement>('.hs-deck-header > span:first-child');
    if (title) {
      title.tabIndex = -1;
      title.focus();
    }
  }

  private setPins(pins: string[]): void {
    this.pins = pins;
    safeSetItem(DECK_PINS_KEY, serializeDeckPins(pins));
    const cards = this.buildDeckView(this.now());
    this.renderReadiness(cards);
    this.renderDeck(cards);
    if (this.visible) this.renderCurrentContextualView();
  }

  // ── Map adoption ──────────────────────────────────────────────────

  private adoptMap(): void {
    const mapEl = document.getElementById('mapContainer');
    if (!mapEl || !this.mapSlot || this.mapHome) return;
    this.mapHome = document.createComment('home-shell-map-home');
    mapEl.before(this.mapHome);
    this.mapSlot.append(mapEl);
    window.dispatchEvent(new Event('resize'));
  }

  private releaseMap(): void {
    if (!this.mapHome) return;
    const mapEl = document.getElementById('mapContainer');
    if (mapEl && this.mapSlot?.contains(mapEl)) {
      this.mapHome.replaceWith(mapEl);
    } else {
      // Map vanished or was moved by someone else — still remove the
      // placeholder so future adoptions aren't permanently blocked.
      this.mapHome.remove();
    }
    this.mapHome = null;
    window.dispatchEvent(new Event('resize'));
  }
}

// ── Module-private helpers ──────────────────────────────────────────

/** Map an event's free-text domain to the playbook category whose evidence
 *  and actions fit it. The live bridges emit only weather/earthquake today;
 *  the other rows cover synthetic and future bridge domains. Unknown domains
 *  fall back to severe_weather — its dossier renders honestly (evidence and
 *  brief clearly weather-labeled) rather than pretending domain knowledge. */
const DOMAIN_TO_CATEGORY: Readonly<Record<string, PlaybookCategory>> = {
  weather: 'severe_weather',
  earthquake: 'earthquake',
  seismic: 'earthquake',
  wildfire: 'wildfire',
  conflict: 'conflict_escalation',
  cyber: 'cyber_campaign',
  health: 'disease_outbreak',
  disease: 'disease_outbreak',
  energy: 'grid_outage',
  grid: 'grid_outage',
  infrastructure: 'grid_outage',
  utility: 'grid_outage',
  finance: 'banking_outage',
  market: 'banking_outage',
  travel: 'travel_disruption',
  aviation: 'travel_disruption',
  food: 'food_shortage',
  fuel: 'oil_fuel_shortage',
};

function categoryForDomain(domain: string): PlaybookCategory {
  return DOMAIN_TO_CATEGORY[domain] ?? 'severe_weather';
}

function el(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function preventHeldEnter(event: KeyboardEvent): void {
  if (event.key === 'Enter' && event.repeat && !event.isComposing && !event.defaultPrevented) event.preventDefault();
}

function button(className: string, action: string, label: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  if (className) b.className = className;
  b.dataset.action = action;
  b.textContent = label;
  return b;
}

function uniqueBriefingRow(root: ParentNode, active: HTMLElement): HTMLElement | undefined {
  const { bandKind, situationId } = active.dataset;
  const rows = [...root.querySelectorAll<HTMLElement>('button.hs-band-link')].filter(
    row => row.dataset.bandKind === bandKind && row.dataset.situationId === situationId,
  );
  return rows.length === 1 ? rows[0] : undefined;
}

function replaceSiblings(anchor: HTMLElement, replacement: HTMLElement): void {
  const fresh = [...replacement.parentNode!.children];
  const index = fresh.indexOf(replacement);
  while (anchor.previousElementSibling) anchor.previousElementSibling.remove();
  while (anchor.nextElementSibling) anchor.nextElementSibling.remove();
  anchor.before(...fresh.slice(0, index));
  anchor.after(...fresh.slice(index + 1));
}

function renderBand(b: BriefingBandView): HTMLElement {
  const band = el('div', `hs-band hs-tone-${b.tone}`);
  band.append(el('div', 'hs-band-label', b.label), el('div', 'hs-band-headline', b.headline));
  for (const entry of b.entries) {
    if (entry.situationId) {
      const line = document.createElement('button');
      line.type = 'button';
      line.className = 'hs-band-line hs-band-link';
      line.textContent = entry.text;
      line.dataset.situationId = entry.situationId;
      line.dataset.bandKind = b.kind;
      band.append(line);
    } else {
      band.append(el('div', 'hs-band-line', entry.text));
    }
  }
  band.append(el('div', 'hs-band-stale', b.evidenceNote));
  return band;
}

function deckCardClass(c: DeckCardView): string {
  return `hs-card hs-card-${c.tone} hs-card-readiness-${c.readiness}`;
}

function refreshFocusedDeck(deck: HTMLElement, cards: readonly DeckCardView[]): void {
  const byId = new Map(cards.map((card) => [card.panelId, card]));
  for (const node of deck.querySelectorAll<HTMLElement>('.hs-card')) {
    const card = byId.get(node.dataset.panelKey ?? '');
    const status = node.querySelector('.hs-card-status');
    if (!card || !status) continue;

    const className = deckCardClass(card);
    if (node.className !== className) node.className = className;
    if (status.textContent !== card.statusLabel) status.textContent = card.statusLabel;
    const narrative = node.querySelector('.hs-card-narrative');
    if (!card.narrative) narrative?.remove();
    else if (!narrative) status.before(el('div', 'hs-card-narrative', card.narrative));
    else if (narrative.textContent !== card.narrative) narrative.textContent = card.narrative;
  }
}

export function renderDeckCard(c: DeckCardView): HTMLElement {
  const card = el('article', deckCardClass(c));
  card.dataset.panelKey = c.panelId;
  card.append(el('div', 'hs-card-title', c.title));
  if (c.narrative) card.append(el('div', 'hs-card-narrative', c.narrative));
  card.append(el('div', 'hs-card-status', c.statusLabel));

  const actions = el('div', 'hs-card-actions');
  const controls: (readonly [string, string, string])[] = [
    ['open', 'Open panel', `Open ${c.title}`],
    ['move-left', '‹', 'Move left'],
    ['move-right', '›', 'Move right'],
    ['unpin', '×', 'Unpin'],
  ];
  for (const [action, glyph, title] of controls) {
    const b = button('', action, glyph);
    if (action === 'open') b.className = 'hs-card-open';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.dataset.panelKey = c.panelId;
    actions.append(b);
  }
  card.append(actions);
  return card;
}

export function renderContextualCard(card: ContextualPanelCardView): HTMLElement {
  const node = el('article', 'hs-contextual-card');
  node.dataset.panelKey = card.panelId;
  node.dataset.semanticKey = card.semanticKey;
  node.append(
    el('div', 'hs-contextual-card-title', card.title),
    el('div', 'hs-contextual-card-reason', card.reason),
  );
  const open = button('hs-contextual-open', 'context-open', 'Open');
  open.dataset.panelKey = card.panelId;
  open.setAttribute('aria-label', `Open ${card.title} — ${card.reason}`);
  node.append(open);
  return node;
}

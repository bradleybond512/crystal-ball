/**
 * Bootstrap glue between the pure shortcut registry and the live DOM.
 *
 * Owns three responsibilities:
 *   1. Register navigation, feature actions and panel focus in the registry.
 *   2. Attach a single document keydown listener that dispatches via the
 *      registry (so the matching/suppression rules are centralized).
 *   3. Refresh ⌘1…⌘9 panel hint badges in the sidebar whenever the panel
 *      list changes (initial render + reorder + variant switch).
 *
 * Kept thin: this is glue, not logic. All logic lives in shortcut-registry.ts.
 */

import {
  createShortcutRegistry,
  parseChord,
  buildPanelFocusBindings,
  isTypingTarget,
  type ShortcutRegistry,
  type KeyboardEventLike,
} from './shortcut-registry';
import { isHomeShellAvailable } from '@/services/home-shell/shell-gate';

const HINT_CLASS = 'mac-sidebar-panel-hint';
const SIDEBAR_SELECTOR = '.mac-sidebar-panel-item[data-panel-key]';

let activeRegistry: ShortcutRegistry | null = null;
let activeHandles: BootstrapHandles | null = null;

export interface BootstrapHandles {
  registry: ShortcutRegistry;
  refreshPanelHints: () => void;
  destroy: () => void;
}

export interface ShortcutBootstrapOptions {
  isDesktopApp?: boolean;
  /** Preserve the legacy alias's setMode behavior, distinct from toggleGhostMode. */
  toggleLegacyGhost?: () => void;
}

function isVisibleOwner(root: HTMLElement): boolean {
  if (!root.isConnected) return false;
  for (let element: HTMLElement | null = root; element; element = element.parentElement) {
    if (element.hidden || element.inert || element.getAttribute('aria-hidden') === 'true' || element.classList.contains('closing')) return false;
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

function hasVisibleClassicSearch(): boolean {
  for (const search of document.querySelectorAll<HTMLElement>('.search-overlay')) {
    if (isVisibleOwner(search)) return true;
  }
  return false;
}

function hasVisibleLibraryOrBrief(): boolean {
  for (const owner of document.querySelectorAll<HTMLElement>('.library-overlay, .country-brief-overlay.active')) {
    if (isVisibleOwner(owner)) return true;
  }
  return false;
}

function canTogglePalette(event: KeyboardEventLike): boolean {
  if (event.defaultPrevented || event.repeat || event.isComposing) return false;
  return !hasVisibleClassicSearch();
}

/** Only the migrated feature toggles observe this foreground-action policy. */
function canRunFeature(event: KeyboardEventLike, action: 'hud' | 'ghost' | 'globe'): boolean {
  if (event.defaultPrevented || event.repeat || event.isComposing || isTypingTarget(document.activeElement)) return false;
  if (action !== 'ghost' && hasVisibleLibraryOrBrief()) return false;
  const owners = document.querySelectorAll<HTMLElement>(
    '#unifiedSettingsModal.active, .cmdk-v2-overlay, .help-overlay, .analyst-hud, [role="dialog"][aria-labelledby="cb-welcome-title"]',
  );
  for (const owner of owners) {
    if (!isVisibleOwner(owner)) continue;
    if (action === 'hud' && owner.classList.contains('analyst-hud')
      && owner.contains(document.activeElement) && event.target instanceof Node && owner.contains(event.target)) continue;
    return false;
  }
  return true;
}

/**
 * Install the global shortcut handlers. Returns handles for tests / hot reload.
 * Safe to call multiple times — previous registration is torn down first.
 */
export function installShortcuts(options: ShortcutBootstrapOptions = {}): BootstrapHandles {
  // Tear down any previous installation.
  activeHandles?.destroy();
  let destroyed = false;

  const reg = createShortcutRegistry();
  activeRegistry = reg;

  reg.register({
    id: 'cmd-k',
    label: 'Open command palette',
    group: 'Navigation',
    display: '⌘K',
    chord: parseChord('Cmd+K'),
    canRun: canTogglePalette,
    run: () => document.dispatchEvent(new CustomEvent('cb:toggle-cmdk')),
  });
  reg.register({
    id: 'cmd-slash',
    label: 'Show keyboard shortcuts',
    group: 'Help',
    display: '⌘/',
    chord: parseChord('Cmd+/'),
    canRun: (event) => !event.defaultPrevented && !event.repeat && !event.isComposing,
    run: () => document.dispatchEvent(new CustomEvent('cb:toggle-help')),
  });
  // Registers whenever the shell CAN mount (full desktop) — NOT only when it's
  // the default view. Gating on the default would unregister ⌘⇧O the moment the
  // user opts into classic, stranding them there with no way back. Still avoids
  // swallowing Ctrl+Shift+O on web/mobile variants where the shell never boots.
  if (isHomeShellAvailable()) {
    reg.register({
      id: 'cmd-shift-o',
      label: 'Toggle Home Shell',
      group: 'Navigation',
      display: '⌘⇧O',
      chord: parseChord('Cmd+Shift+O'),
      run: () => {
        const settings = document.querySelector<HTMLElement>('#unifiedSettingsModal.active');
        if (settings && isVisibleOwner(settings)) return;
        if (hasVisibleClassicSearch() || hasVisibleLibraryOrBrief()) return;
        const owners = document.querySelectorAll<HTMLElement>('.help-overlay, [role="dialog"][aria-labelledby="cb-welcome-title"]');
        for (const owner of owners) {
          if (isVisibleOwner(owner)) return;
        }
        document.dispatchEvent(new CustomEvent('cb:toggle-home-shell'));
      },
    });
  }

  reg.register({
    id: 'analyst-hud', label: 'Toggle Analyst HUD', group: 'Actions', display: '⌘⇧A',
    chord: parseChord('Cmd+Shift+A'), canRun: (event) => canRunFeature(event, 'hud'),
    run: () => document.dispatchEvent(new CustomEvent('cb:toggle-analyst-hud')),
  });
  reg.register({
    id: 'ghost-mode', label: 'Toggle Ghost Mode', group: 'Actions', display: '⌘⇧G',
    chord: parseChord('Cmd+Shift+G'), canRun: (event) => canRunFeature(event, 'ghost'),
    run: () => document.dispatchEvent(new CustomEvent('wm:toggle-ghost-mode')),
  });
  reg.register({
    id: 'gods-vision', label: "Toggle God's Vision", group: 'Navigation', display: 'G',
    chord: parseChord('G'), canRun: (event) => canRunFeature(event, 'globe'),
    run: () => document.dispatchEvent(new CustomEvent('cb:toggle-gods-vision')),
  });
  if (options.isDesktopApp && options.toggleLegacyGhost) {
    reg.register({
      id: 'ghost-mode-legacy', label: 'Toggle Ghost Mode (desktop legacy)', group: 'Actions', display: '⌘M',
      chord: parseChord('Cmd+M'),
      canRun: (event) => Boolean(event.metaKey) && !event.ctrlKey && canRunFeature(event, 'ghost'),
      run: options.toggleLegacyGhost,
    });
  }

  // ⌘1…⌘9 — bound to the *current* sidebar order at registration time, and
  // re-bound whenever refreshPanelHints() runs (so reorders take effect).
  const refreshPanelHints = () => {
    if (destroyed) return;
    const keys = readPanelKeysFromSidebar();
    // Wipe any previously registered panel-focus-* bindings.
    for (const b of reg.list()) {
      if (b.id.startsWith('panel-focus-')) reg.unregister(b.id);
    }
    const bindings = buildPanelFocusBindings(keys, (key) => {
      const owners = document.querySelectorAll<HTMLElement>(
        '.help-overlay, #unifiedSettingsModal.active, [role="dialog"][aria-labelledby="cb-welcome-title"], .analyst-hud, .library-overlay, .country-brief-overlay.active, #savedPlaceModal.active:not(.spm-pick-mode)',
      );
      for (const owner of owners) {
        if (isVisibleOwner(owner)) return;
      }
      // Route through cb:navigate-panel → navigateToPanel (lazy-mounts + always
      // gives visible feedback) instead of the silent jumpToPanel/flashPanel,
      // which no-op on unmounted/disabled panels — the cause of "dead" ⌘-number
      // keys while sidebar clicks worked (Defect B2).
      document.dispatchEvent(new CustomEvent('cb:navigate-panel', { detail: { panelKey: key } }));
    });
    for (const b of bindings) reg.register(b);
    paintHintBadges(keys.slice(0, 9));
  };

  refreshPanelHints();

  // Re-paint badges when the sidebar re-renders. We watch for child additions
  // / removals on the sidebar panel list; debounce via rAF so a batch of
  // mutations only triggers one repaint.
  //
  // refreshPanelHints() → paintHintBadges() removes and re-appends badge <span>s
  // INSIDE this observed subtree. With the observer still attached, those self-
  // inflicted mutations retrigger onMutate → rAF → repaint → mutate … a runaway
  // feedback loop that repainted the badges every frame and pinned the whole
  // WebKit rendering pipeline at ~60fps on an idle dashboard. Disconnect while
  // we mutate, then re-observe, so only genuine sidebar changes (panel add /
  // remove / reorder) schedule a repaint.
  const OBSERVE_OPTS: MutationObserverInit = { childList: true, subtree: true };
  const observers: { obs: MutationObserver; target: Node }[] = [];
  const observeAll = (): void => {
    if (destroyed) return;
    for (const { obs, target } of observers) obs.observe(target, OBSERVE_OPTS);
  };
  let scheduled: number | null = null;
  const onMutate = () => {
    if (destroyed || scheduled !== null) return;
    scheduled = requestAnimationFrame(() => {
      scheduled = null;
      if (destroyed) return;
      for (const { obs } of observers) obs.disconnect();
      refreshPanelHints();
      observeAll();
    });
  };
  for (const list of document.querySelectorAll('.mac-sidebar-panels, .mac-sidebar-panel-list, aside.mac-sidebar, #sidebar, .mac-sidebar')) {
    observers.push({ obs: new MutationObserver(onMutate), target: list });
  }
  observeAll();

  const listener = (e: KeyboardEvent) => {
    const matched = reg.dispatch({
      key: e.key,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      shiftKey: e.shiftKey,
      altKey: e.altKey,
      target: e.target,
      defaultPrevented: e.defaultPrevented,
      repeat: e.repeat,
      isComposing: e.isComposing,
    });
    if (matched) e.preventDefault();
  };
  document.addEventListener('keydown', listener);

  // Capture-phase safety net for the command palette (see paletteCaptureNet).
  window.addEventListener('keydown', paletteCaptureNet, true);

  const handles: BootstrapHandles = {
    registry: reg,
    refreshPanelHints,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (scheduled !== null) cancelAnimationFrame(scheduled);
      scheduled = null;
      document.removeEventListener('keydown', listener);
      window.removeEventListener('keydown', paletteCaptureNet, true);
      for (const { obs } of observers) obs.disconnect();
      if (activeRegistry === reg) activeRegistry = null;
      if (activeHandles === handles) activeHandles = null;
    },
  };
  activeHandles = handles;
  return handles;
}

export function getActiveRegistry(): ShortcutRegistry | null {
  return activeRegistry;
}

/**
 * Capture-phase safety net for ⌘K. The main shortcut listener is on `document`
 * (bubble phase), so any element between the focused target and document can
 * swallow ⌘K first — which is what makes it go dead in the Home Shell, where the
 * reparented, focusable map canvas is the keydown target and its map-library
 * keyboard handler stops propagation. Catching ⌘K at capture on `window` fires
 * before any element handler, so the palette always opens. Exported for tests.
 */
export function paletteCaptureNet(e: KeyboardEvent): void {
  if (e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'k' || e.key === 'K') && !isTypingTarget(e.target) && canTogglePalette(e)) {
    e.preventDefault();
    e.stopImmediatePropagation(); // we handle it — don't let the bubble listener toggle it twice
    document.dispatchEvent(new CustomEvent('cb:toggle-cmdk'));
  }
}

function readPanelKeysFromSidebar(): string[] {
  const out: string[] = [];
  document.querySelectorAll<HTMLElement>(SIDEBAR_SELECTOR).forEach(el => {
    const key = el.dataset.panelKey;
    if (key) out.push(key);
  });
  return out;
}

function paintHintBadges(firstNineKeys: readonly string[]): void {
  // Clear existing badges first.
  document.querySelectorAll(`.${HINT_CLASS}`).forEach(el => el.remove());
  firstNineKeys.forEach((key, i) => {
    const el = document.querySelector<HTMLElement>(`.mac-sidebar-panel-item[data-panel-key="${CSS.escape(key)}"]`);
    if (!el) return;
    const badge = document.createElement('span');
    badge.className = HINT_CLASS;
    badge.textContent = `⌘${i + 1}`;
    el.append(badge);
  });
}

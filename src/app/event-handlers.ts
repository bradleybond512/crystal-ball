import { persistFullWorkspaceChoices, readFullWorkspaceSettings } from '@/app/curated-workspace';
import type { AppContext, AppModule } from '@/app/app-context';
import type { PanelConfig } from '@/types';
import type { MapView } from '@/components';
import type { ClusteredEvent } from '@/types';
import type { DashboardSnapshot } from '@/services/storage';
import {
  PlaybackControl,
  StatusPanel,
  MobileWarningModal,
  PizzIntIndicator,
  CIIPanel,
  PredictionPanel,
} from '@/components';
import {
  buildMapUrl,
  debounce,
  rafSchedule,
  saveToStorage,
  ExportPanel,
  getCurrentTheme,
  setTheme,
} from '@/utils';
import {
  STORAGE_KEYS,
  SITE_VARIANT,
  LAYER_TO_SOURCE,
  FEEDS,
  INTEL_SOURCES,
  DEFAULT_PANELS,
} from '@/config';
import {
  saveSnapshot,
  initAisStream,
  disconnectAisStream,
} from '@/services';
import {
  trackPanelView,
  trackVariantSwitch,
  trackThemeChanged,
  trackMapViewChange,
  trackMapLayerToggle,
  trackPanelToggled,
  trackDownloadClicked,
} from '@/services/analytics';
import { detectPlatform, allButtons, buttonsForPlatform } from '@/components/DownloadBanner';
import type { Platform } from '@/components/DownloadBanner';
import { invokeTauri } from '@/services/tauri-bridge';
import { openExternalSafe } from '@/utils/safe-open';
import { getMode, setMode } from '@/services/mode-manager';
import { isAppActive, onActivityChange } from '@/services/app-activity';
import { playUiClick } from '@/services/sound-manager';
import { dataFreshness } from '@/services/data-freshness';
import { mlWorker } from '@/services/ml-worker';
import { UnifiedSettings } from '@/components/UnifiedSettings';
import { t } from '@/services/i18n';
import { isTypingTarget } from '@/services/keyboard/shortcut-registry';
import { TvModeController } from '@/services/tv-mode';

export interface EventHandlerCallbacks {
  updateSearchIndex: () => void;
  loadAllData: () => Promise<void>;
  flushStaleRefreshes: () => void;
  setHiddenSince: (ts: number) => void;
  loadDataForLayer: (layer: string) => void;
  waitForAisData: () => void;
  syncDataFreshnessWithLayers: () => void;
}

function hasSettingsShortcutOwner(): boolean {
  const owners = document.querySelectorAll<HTMLElement>(
    '[role="dialog"], #unifiedSettingsModal.active, .analyst-hud, .library-overlay, .search-overlay, .corr-overlay, .country-brief-overlay.active',
  );
  return [...owners].some(owner => {
    if (owner.closest('[hidden], [inert], [aria-hidden="true"], .closing')) return false;
    for (let node: HTMLElement | null = owner; node; node = node.parentElement) {
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    }
    return true;
  });
}

export class EventHandlerManager implements AppModule {
  private ctx: AppContext;
  private callbacks: EventHandlerCallbacks;

  private boundFullscreenHandler: (() => void) | null = null;
  private boundResizeHandler: (() => void) | null = null;
  private boundVisibilityHandler: (() => void) | null = null;
  private boundDesktopExternalLinkHandler: ((e: MouseEvent) => void) | null = null;
  private boundIdleResetHandler: (() => void) | null = null;
  private boundKeydownHandler: ((e: KeyboardEvent) => void) | null = null;
  private boundModeChangedHandler: (() => void) | null = null;
  private boundFocusSituationHandler: ((e: Event) => void) | null = null;
  private readonly boundOpenSettingsHandler = (event: Event): void => {
    // The paused-iMessage notice asks for General → iMessage (R4-BUG-001).
    const detail = (event as CustomEvent<{ focus?: unknown } | null>).detail;
    if (this.ctx.isDesktopApp && detail?.focus === 'imessage') this.ctx.unifiedSettings?.open('general', 'imessage');
    else this.ctx.unifiedSettings?.open();
  };
  private _mapResizeMouseMove: ((e: MouseEvent) => void) | null = null;
  private _mapResizeMouseUp: (() => void) | null = null;
  private _panelViewObserver: IntersectionObserver | null = null;
  private _unbindSidebar: (() => void) | null = null;
  private idleTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private snapshotIntervalId: ReturnType<typeof setInterval> | null = null;
  private clockIntervalId: ReturnType<typeof setInterval> | null = null;
  private _unsubActivity: (() => void) | null = null;
  private unbindSearch: (() => void) | null = null;
  private _unbindToolbarSettings: (() => void) | null = null;
  private readonly IDLE_PAUSE_MS = 2 * 60 * 1000;
  private debouncedUrlSync = debounce(() => {
 const shareUrl = this.getShareUrl();
 if (!shareUrl) return;
 history.replaceState(null, '', shareUrl);
  }, 250);

  constructor(ctx: AppContext, callbacks: EventHandlerCallbacks) {
 this.ctx = ctx;
 this.callbacks = callbacks;
  }

  init(): void {
 this.setupEventListeners();
 this.setupIdleDetection();
 this.setupTvMode();
  }

  private setupTvMode(): void {
 if (SITE_VARIANT !== 'happy') return;

 const tvBtn = document.getElementById('tvModeBtn');
 const tvExitBtn = document.getElementById('tvExitBtn');
 if (tvBtn) {
 tvBtn.addEventListener('click', () => this.toggleTvMode());
 }
 if (tvExitBtn) {
 tvExitBtn.addEventListener('click', () => this.toggleTvMode());
 }
 // Keyboard shortcut: Shift+T
 document.addEventListener('keydown', (e) => {
 if (e.shiftKey && e.key === 'T' && !e.ctrlKey && !e.metaKey && !e.altKey) {
 const active = document.activeElement;
 if (active?.tagName !== 'INPUT' && active?.tagName !== 'TEXTAREA') {
 e.preventDefault();
 this.toggleTvMode();
 }
 }
 });
  }

  private toggleTvMode(): void {
 const panelKeys = Object.keys(DEFAULT_PANELS).filter(
 key => this.ctx.panelSettings[key]?.enabled !== false
 );
 if (this.ctx.tvMode) {
 this.ctx.tvMode.updatePanelKeys(panelKeys);
 } else {
 this.ctx.tvMode = new TvModeController({
 panelKeys,
 onPanelChange: () => {
 document.getElementById('tvModeBtn')?.classList.toggle('active', this.ctx.tvMode?.active ?? false);
 }
 });
 }
 this.ctx.tvMode.toggle();
 document.getElementById('tvModeBtn')?.classList.toggle('active', this.ctx.tvMode.active);
  }

  destroy(): void {
 this.unbindSearch?.();
 this.unbindSearch = null;
 document.removeEventListener('wm:open-settings', this.boundOpenSettingsHandler);
 if (this.boundFullscreenHandler) {
 document.removeEventListener('fullscreenchange', this.boundFullscreenHandler);
 this.boundFullscreenHandler = null;
 }
 if (this.boundResizeHandler) {
 window.removeEventListener('resize', this.boundResizeHandler);
 this.boundResizeHandler = null;
 }
 if (this.boundVisibilityHandler) {
 document.removeEventListener('visibilitychange', this.boundVisibilityHandler);
 this.boundVisibilityHandler = null;
 }
 window.removeEventListener('storage', this.boundDisabledFeedsHandler);
 if (this.boundDesktopExternalLinkHandler) {
 document.removeEventListener('click', this.boundDesktopExternalLinkHandler, true);
 this.boundDesktopExternalLinkHandler = null;
 }
 if (this.idleTimeoutId) {
 clearTimeout(this.idleTimeoutId);
 this.idleTimeoutId = null;
 }
 if (this.boundIdleResetHandler) {
 ['mousedown', 'keydown', 'scroll', 'touchstart', 'mousemove'].forEach(event => {
 document.removeEventListener(event, this.boundIdleResetHandler!);
 });
 this.boundIdleResetHandler = null;
 }
 if (this.snapshotIntervalId) {
 clearInterval(this.snapshotIntervalId);
 this.snapshotIntervalId = null;
 }
 if (this.clockIntervalId) {
 clearInterval(this.clockIntervalId);
 this.clockIntervalId = null;
 }
 this._unbindSidebar?.();
 this._unbindSidebar = null;
 if (this._mapResizeMouseMove) {
 document.removeEventListener('mousemove', this._mapResizeMouseMove);
 this._mapResizeMouseMove = null;
 }
 if (this._mapResizeMouseUp) {
 document.removeEventListener('mouseup', this._mapResizeMouseUp);
 this._mapResizeMouseUp = null;
 }
 this._unsubActivity?.();
 this._unsubActivity = null;
 this._unbindToolbarSettings?.();
 this._unbindToolbarSettings = null;
 if (this._panelViewObserver) {
 this._panelViewObserver.disconnect();
 this._panelViewObserver = null;
 }
 if (this.boundKeydownHandler) {
 document.removeEventListener('keydown', this.boundKeydownHandler);
 this.boundKeydownHandler = null;
 }
 if (this.boundModeChangedHandler) {
 document.removeEventListener('wm:mode-changed', this.boundModeChangedHandler);
 this.boundModeChangedHandler = null;
 }
 if (this.boundFocusSituationHandler) {
 document.removeEventListener('wm:focus-situation', this.boundFocusSituationHandler);
 this.boundFocusSituationHandler = null;
 }
 this.ctx.tvMode?.destroy();
 this.ctx.tvMode = null;
 const status = this.ctx.statusPanel;
 if (status) {
 this.ctx.statusPanel = null;
 status.onUpdate = null;
 status.destroy();
 }
 this.ctx.unifiedSettings?.destroy();
 this.ctx.unifiedSettings = null;
  }

  private bindSearch(): void {
 this.unbindSearch?.();
 this.unbindSearch = null;
 const button = document.getElementById('searchBtn');
 if (!button) return;
 const onKeyDown = (event: KeyboardEvent) => {
 if (event.key === 'Enter' && event.repeat) event.preventDefault();
 };
 const open = () => {
 this.callbacks.updateSearchIndex();
 const modal = this.ctx.searchModal;
 modal?.open(() => {
 if (this.unbindSearch !== unbind || this.ctx.searchModal !== modal || !button.isConnected
 || document.getElementById('searchBtn') !== button || document.body.classList.contains('home-shell-active')
 || button.matches(':disabled') || button.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]')) return;
 for (let node: HTMLElement | null = button; node; node = node.parentElement) {
 const style = window.getComputedStyle(node);
 if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return;
 }
 const { left, top, width, height } = button.getBoundingClientRect();
 if (width > 0 && height > 0 && button.contains(document.elementFromPoint(left + width / 2, top + height / 2))) {
 button.focus({ preventScroll: true });
 }
 });
 };
 const unbind = () => {
 button.removeEventListener('click', open);
 button.removeEventListener('keydown', onKeyDown);
 };
 button.addEventListener('click', open);
 button.addEventListener('keydown', onKeyDown);
 this.unbindSearch = unbind;
  }

  private readonly boundDisabledFeedsHandler = (event: StorageEvent): void => {
 if (event.key !== STORAGE_KEYS.disabledFeeds && event.key !== null) return;
 this.syncDisabledFeeds(event);
  };

  private readonly pendingDisabledFeeds = new Map<string, boolean>();

  private readDisabledFeeds(event?: StorageEvent): Set<string> | undefined {
 try {
 const storage = window.localStorage;
 if (event && event.storageArea !== storage) return;
 // A later write may already have superseded this queued event.
 const raw = storage.getItem(STORAGE_KEYS.disabledFeeds);
 const names: unknown = raw === null ? [] : JSON.parse(raw);
 if (!Array.isArray(names) || !names.every(name => typeof name === 'string')) return;
 const stored = new Set<string>(names);
 for (const [name, disabled] of this.pendingDisabledFeeds) {
 if (stored.has(name) === disabled) this.pendingDisabledFeeds.delete(name);
 }
 return stored;
 } catch {
 return;
 }
  }

  private updateDisabledSources(next: Set<string>): boolean {
 const current = this.ctx.disabledSources;
 if (current.size === next.size && [...next].every(name => current.has(name))) return false;
 this.ctx.disabledSources = next;
 this.ctx.newsSnapshot.getSnapshot();
 return true;
  }

  private withPendingFeeds(stored: Set<string>): Set<string> {
 const next = new Set(stored);
 for (const [name, disabled] of this.pendingDisabledFeeds) {
 if (disabled) next.add(name);
 else next.delete(name);
 }
 return next;
  }

  private syncDisabledFeeds(event?: StorageEvent): void {
 const stored = this.readDisabledFeeds(event);
 if (stored && this.updateDisabledSources(this.withPendingFeeds(stored))) this.ctx.unifiedSettings?.refreshSourceToggles();
  }

  private setSourcesEnabled(names: string[], enabled: boolean): void {
 const stored = this.readDisabledFeeds();
 const next = this.withPendingFeeds(stored ?? this.ctx.disabledSources);
 let changed = false;
 for (const name of names) {
 if (next.has(name) !== enabled) continue;
 changed = true;
 if (enabled) next.delete(name);
 else next.add(name);
 if (stored?.has(name) === !enabled) this.pendingDisabledFeeds.delete(name);
 else this.pendingDisabledFeeds.set(name, !enabled);
 }
 this.updateDisabledSources(next);
 if (!changed || !this.pendingDisabledFeeds.size) return;
 saveToStorage(STORAGE_KEYS.disabledFeeds, [...next]);
 // The storage helper can silently drop a write. Retire only confirmed choices.
 this.readDisabledFeeds();
  }

  private setupEventListeners(): void {
 this.bindSearch();

 document.getElementById('copyLinkBtn')?.addEventListener('click', async () => {
 const shareUrl = this.getShareUrl();
 if (!shareUrl) return;
 const button = document.getElementById('copyLinkBtn');
 try {
 await this.copyToClipboard(shareUrl);
 this.setCopyLinkFeedback(button, 'Copied!');
 } catch (error) {
 console.warn('Failed to copy share link:', error);
 this.setCopyLinkFeedback(button, 'Copy failed');
 }
 });

 this.initDownloadDropdown();

 window.addEventListener('storage', this.boundDisabledFeedsHandler);
 this.syncDisabledFeeds();
 window.addEventListener('storage', (e) => {
 if (e.key === STORAGE_KEYS.panels && e.newValue) {
 try {
 // `storage` events are cross-tab: cast to `unknown` first and validate
 // shape before assigning. An attacker-controlled or schema-drifted value
 // here would corrupt panelSettings and crash applyPanelSettings().
 const parsed = JSON.parse(e.newValue) as unknown;
 if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
 this.ctx.panelSettings = SITE_VARIANT === 'full'
 ? readFullWorkspaceSettings(localStorage, DEFAULT_PANELS, e.newValue)
 : parsed as Record<string, PanelConfig>;
 this.applyPanelSettings();
 this.ctx.unifiedSettings?.refreshPanelToggles();
 }
 } catch (error) {
 console.warn('[event-handlers] panel settings parse failed — keeping prior state', error);  
 }
 }
 if (e.key === STORAGE_KEYS.liveChannels && e.newValue) {
 const panel = this.ctx.panels['live-news'];
 if (panel && typeof (panel as unknown as { refreshChannelsFromStorage?: () => void }).refreshChannelsFromStorage === 'function') {
 (panel as unknown as { refreshChannelsFromStorage: () => void }).refreshChannelsFromStorage();
 }
 }
 });

 document.getElementById('headerThemeToggle')?.addEventListener('click', () => {
 const next = getCurrentTheme() === 'dark' ? 'light' : 'dark';
 setTheme(next);
 this.updateHeaderThemeIcon();
 trackThemeChanged(next);
 });

 const isLocalDev = location.hostname === '127.0.0.1';
 if (this.ctx.isDesktopApp || isLocalDev) {
 this.ctx.container.querySelectorAll<HTMLElement>('.variant-option, .mac-variant-pill').forEach(link => {
 link.addEventListener('click', (e) => {
 const variant = link.dataset.variant;
 if (variant && variant !== SITE_VARIANT) {
 e.preventDefault();
 trackVariantSwitch(SITE_VARIANT, variant);
 localStorage.setItem('crystalball-variant', variant);
 window.location.reload();
 }
 });
 });
 }

 const fullscreenBtn = document.getElementById('fullscreenBtn');
 if (!this.ctx.isDesktopApp && fullscreenBtn) {
 fullscreenBtn.addEventListener('click', () => this.toggleFullscreen());
 this.boundFullscreenHandler = () => {
 fullscreenBtn.textContent = document.fullscreenElement ? '\u26F6' : '\u26F6';
 fullscreenBtn.classList.toggle('active', !!document.fullscreenElement);
 };
 document.addEventListener('fullscreenchange', this.boundFullscreenHandler);
 }

 const regionSelect = document.getElementById('regionSelect') as HTMLSelectElement;
 regionSelect?.addEventListener('change', () => {
 this.ctx.map?.setView(regionSelect.value as MapView);
 trackMapViewChange(regionSelect.value);
 });

 // Coalesce rapid resize bursts into one map render per animation frame.
 let resizeRaf: number | null = null;
 this.boundResizeHandler = () => {
 if (resizeRaf !== null) return;
 resizeRaf = requestAnimationFrame(() => {
 resizeRaf = null;
 this.ctx.map?.render();
 });
 };
 window.addEventListener('resize', this.boundResizeHandler);

 this.setupMapResize();
 this.setupMapPin();

 this.boundVisibilityHandler = () => {
 document.body.classList.toggle('animations-paused', document.hidden);
 if (document.hidden) {
 this.callbacks.setHiddenSince(Date.now());
 mlWorker.unloadOptionalModels();
 } else {
 this.resetIdleTimer();
 this.callbacks.flushStaleRefreshes();
 }
 };
 document.addEventListener('visibilitychange', this.boundVisibilityHandler);

 this._unsubActivity = onActivityChange((active) => {
 document.body.classList.toggle('animations-paused', !active);
 if (!active) {
 this.callbacks.setHiddenSince(Date.now());
 mlWorker.unloadOptionalModels();
 } else {
 this.resetIdleTimer();
 this.callbacks.flushStaleRefreshes();
 }
 });

 window.addEventListener('focal-points-ready', () => {
 (this.ctx.panels.cii as CIIPanel)?.refresh(true);
 });

 window.addEventListener('theme-changed', () => {
 this.ctx.map?.render();
 this.updateHeaderThemeIcon();
 });

 if (this.ctx.isDesktopApp) {
 if (this.boundDesktopExternalLinkHandler) {
 document.removeEventListener('click', this.boundDesktopExternalLinkHandler, true);
 }
 this.boundDesktopExternalLinkHandler = (e: MouseEvent) => {
 if (!(e.target instanceof Element)) return;
 const anchor = e.target.closest('a[href]') as HTMLAnchorElement | null;
 if (!anchor) return;
 const href = anchor.href;
 if (!href || href.startsWith('javascript:') || href === '#' || href.startsWith('#')) return;
 try {
 const url = new URL(href, window.location.href);
 if (url.origin === window.location.origin) return;
 e.preventDefault();
 e.stopPropagation();
 void invokeTauri<void>('open_url', { url: url.toString() }).catch((error: unknown) => {
 console.warn('[external-link] Failed to open external URL', {
 url: url.toString(),
 error: error instanceof Error ? error.message : String(error),
 });
 });
 } catch { /* malformed URL -- let browser handle */ }
 };
 document.addEventListener('click', this.boundDesktopExternalLinkHandler, true);
 }

 // Keyboard shortcuts — these route to pure renderer-side actions
 // (CustomEvent dispatch, CSS toggles, clipboard writes) so they work in
 // the web build too. Cmd is e.metaKey on mac browsers and the
 // Windows/Super key elsewhere; preventDefault suppresses the browser
 // default for the rare overlaps (Cmd+S, Cmd+K).
 this.boundKeydownHandler = async (e: KeyboardEvent) => {
 if (e.metaKey && e.key === 's' && !e.shiftKey && !e.altKey) {
 const active = document.activeElement;
 if (active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA') return;
 e.preventDefault();
 const shareUrl = this.getShareUrl();
 if (!shareUrl) return;
 try {
 await this.copyToClipboard(shareUrl);
 this.showShareToast('Link copied');
 } catch {
 this.showShareToast('Copy failed');
 }
 }
 // Cmd+Shift+T — toggle Today view
 if (e.metaKey && e.shiftKey && e.key === 'T' && !e.altKey) {
 const active = document.activeElement;
 if (active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA') return;
 e.preventDefault();
 document.dispatchEvent(new CustomEvent('cb:toggle-today'));
 }
 // Cmd+K is owned by the central shortcut registry installed in
 // panel-layout (services/keyboard/shortcut-bootstrap).
 // Cmd+Shift+W — toggle Watchlist editor. Browsers reserve this for
 // "close all tabs" and will not let preventDefault override it, so
 // desktop-only on purpose.
 if (this.ctx.isDesktopApp && e.metaKey && e.shiftKey && e.key === 'W' && !e.altKey) {
 const active = document.activeElement;
 if (active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA') return;
 e.preventDefault();
 document.dispatchEvent(new CustomEvent('cb:toggle-watchlist'));
 }
 // Cmd+\ — toggle sidebar
 if (e.metaKey && e.key === '\\' && !e.shiftKey && !e.altKey) {
 const active = document.activeElement;
 if (active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA') return;
 e.preventDefault();
 if (!e.repeat) this._toggleSidebar();
 }
 // Native Settings is owned by the desktop menu. The HUD handles its own preferences.
 if (!this.ctx.isDesktopApp && e.metaKey && e.key === ',' && !e.ctrlKey && !e.shiftKey && !e.altKey) {
 const settings = this.ctx.unifiedSettings;
 if (!settings || e.defaultPrevented || e.repeat || e.isComposing
 || isTypingTarget(e.target) || isTypingTarget(document.activeElement) || hasSettingsShortcutOwner()) return;
 e.preventDefault();
 settings.open();
 }
 };
 document.addEventListener('keydown', this.boundKeydownHandler);

 // Wire sidebar collapse button + floating expand tab
 this._initSidebarCollapse();
  }

  private _setSidebarCollapsed(collapsed: boolean): void {
 const sidebar = document.querySelector<HTMLElement>('.mac-sidebar');
 const btn = document.getElementById('sidebarCollapseBtn');
 const active = document.activeElement;
 if (collapsed ? sidebar?.contains(active) : active?.closest('#toolbarSidebarOverflow, #sidebarExpandTab')) {
 btn?.focus({ preventScroll: true });
 }
 document.body.classList.toggle('sidebar-collapsed', collapsed);
 if (sidebar) sidebar.inert = collapsed;
 if (btn) {
 btn.setAttribute('aria-expanded', String(!collapsed));
 btn.title = collapsed ? String.raw`Show sidebar (⌘\)` : String.raw`Hide sidebar (⌘\)`;
 }
  }

  private _toggleSidebar(persist = true): void {
 const collapsed = !document.body.classList.contains('sidebar-collapsed');
 this._setSidebarCollapsed(collapsed);
 if (persist) localStorage.setItem('crystalball-sidebar-collapsed', collapsed ? '1' : '0');
  }

  private _initSidebarCollapse(): void {
 this._unbindSidebar?.();
 this._unbindSidebar = null;
 const onKeyDown = (event: KeyboardEvent) => {
 if (event.repeat && event.key === 'Enter') event.preventDefault();
 };
 const collapsed = localStorage.getItem('crystalball-sidebar-collapsed') === '1';
 if (document.querySelector('.mac-sidebar')) {
 this._setSidebarCollapsed(collapsed);
 const toggle = document.getElementById('sidebarCollapseBtn');
 const expand = document.getElementById('sidebarExpandTab');
 const onClick = () => this._toggleSidebar();
 const onPalette = () => this._toggleSidebar(false);
 toggle?.addEventListener('click', onClick);
 expand?.addEventListener('click', onClick);
 toggle?.addEventListener('keydown', onKeyDown);
 expand?.addEventListener('keydown', onKeyDown);
 document.addEventListener('cb:toggle-sidebar', onPalette);
 this._unbindSidebar = () => {
 toggle?.removeEventListener('click', onClick);
 expand?.removeEventListener('click', onClick);
 toggle?.removeEventListener('keydown', onKeyDown);
 expand?.removeEventListener('keydown', onKeyDown);
 document.removeEventListener('cb:toggle-sidebar', onPalette);
 };
 } else if (collapsed) {
 document.body.classList.add('sidebar-collapsed');
 }

 // Toolbar overflow — Settings button
 this._unbindToolbarSettings?.();
 this._unbindToolbarSettings = null;
 const toolbarSettings = document.getElementById('toolbarSettingsBtn');
 if (this.ctx.isDesktopApp && toolbarSettings) {
 const openSettings = () => this.ctx.unifiedSettings?.open();
 toolbarSettings.addEventListener('click', openSettings);
 toolbarSettings.addEventListener('keydown', onKeyDown);
 this._unbindToolbarSettings = () => {
 toolbarSettings.removeEventListener('click', openSettings);
 toolbarSettings.removeEventListener('keydown', onKeyDown);
 };
 }

 // Toolbar overflow — Theme button
 document.getElementById('toolbarThemeBtn')?.addEventListener('click', () => {
 (document.getElementById('headerThemeToggle') as HTMLElement)?.click();
 });

 // Toolbar overflow — Export Brief button (📄). Both desktop overflow
 // and the web header use the same dynamic-import handler so the
 // jsPDF + briefing modules don't bloat the initial bundle.
 const briefHandler = (btn: HTMLElement | null) => {
 if (!btn) return;
 btn.addEventListener('click', () => { void exportBriefAsPdf(btn); });
 };
 briefHandler(document.getElementById('toolbarBriefBtn'));
 briefHandler(document.getElementById('webBriefBtn'));

 // AI Brief — separate from the PDF export. Lazy-imports the modal +
 // generator + llm-adapter so the chunk only loads when the user clicks.
 const aiBriefHandler = (btn: HTMLElement | null) => {
 if (!btn) return;
 btn.addEventListener('click', () => {
 void (async () => {
 const { getAiBriefModal } = await import('@/components/AiBriefModal');
 await getAiBriefModal().open();
 })();
 });
 };
 aiBriefHandler(document.getElementById('toolbarAiBriefBtn'));
 aiBriefHandler(document.getElementById('webAiBriefBtn'));

 // Toolbar overflow — Mode button now toggles Ghost Mode
 const toolbarModeBtn = document.getElementById('toolbarModeBtn');
 const updateModeBtn = () => {
 if (!toolbarModeBtn) return;
 const mode = getMode();
 toolbarModeBtn.textContent = mode === 'ghost' ? '👻' : mode === 'gods-vision' ? '🌍' : '🔮';
 };
 updateModeBtn();
 toolbarModeBtn?.addEventListener('click', () => {
 setMode(getMode() === 'ghost' ? null : 'ghost');
 setTimeout(updateModeBtn, 50);
 });
 this.boundModeChangedHandler = updateModeBtn;
 document.addEventListener('wm:mode-changed', this.boundModeChangedHandler);

 // Situation Awareness — map focus binding
 this.boundFocusSituationHandler = ((e: CustomEvent<{ situationId: string; center: { lat: number; lon: number }; signals: unknown[] }>) => {
 const { center } = e.detail;
 if (this.ctx.map && (center.lat !== 0 || center.lon !== 0)) {
 this.ctx.map.setCenter(center.lat, center.lon, 6);
 }
 }) as EventListener;
 document.addEventListener('wm:focus-situation', this.boundFocusSituationHandler);
  }

  private showShareToast(message: string): void {
 const existing = document.getElementById('wm-share-toast');
 if (existing) existing.remove();
 const toast = document.createElement('div');
 toast.id = 'wm-share-toast';
 toast.className = 'wm-share-toast';
 toast.textContent = message;
 document.body.append(toast);
 // Trigger fade-in then fade-out
 requestAnimationFrame(() => {
 toast.classList.add('visible');
 setTimeout(() => {
 toast.classList.remove('visible');
 setTimeout(() => toast.remove(), 300);
 }, 1800);
 });
  }

  private setupIdleDetection(): void {
 // Throttle the timer-reset path: clearTimeout + setTimeout are cheap but
 // mousemove fires at frame-rate (60 fps). The DOM class update runs
 // immediately on first call so idle → active transition stays instant.
 let _lastReset = 0;
 this.boundIdleResetHandler = () => {
 // Always run the DOM update — ensures the user is marked active instantly.
 if (this.ctx.isIdle) {
 this.ctx.isIdle = false;
 document.body.classList.remove('animations-paused');
 }
 // Throttle the timer reset to at most once every 250 ms.
 const now = Date.now();
 if (now - _lastReset > 250) {
 _lastReset = now;
 this.resetIdleTimer();
 }
 };

 ['mousedown', 'keydown', 'scroll', 'touchstart', 'mousemove'].forEach(event => {
 document.addEventListener(event, this.boundIdleResetHandler!, { passive: true });
 });

 this.resetIdleTimer();
  }

  resetIdleTimer(): void {
 if (this.idleTimeoutId) {
 clearTimeout(this.idleTimeoutId);
 }
 this.idleTimeoutId = setTimeout(() => {
 if (!document.hidden) {
 this.ctx.isIdle = true;
 document.body.classList.add('animations-paused');
 if (import.meta.env.DEV) console.log('[App] User idle - pausing animations to save resources');  
 }
 }, this.IDLE_PAUSE_MS);
  }

  setupUrlStateSync(): void {
 if (!this.ctx.map) return;

 this.ctx.map.onStateChanged(() => {
 this.debouncedUrlSync();
 const regionSelect = document.getElementById('regionSelect') as HTMLSelectElement;
 if (regionSelect && this.ctx.map) {
 const state = this.ctx.map.getState();
 if (regionSelect.value !== state.view) {
 regionSelect.value = state.view;
 }
 }
 });
 this.debouncedUrlSync();
  }

  syncUrlState(): void {
 this.debouncedUrlSync();
  }

  getShareUrl(): string | null {
 if (!this.ctx.map) return null;
 const state = this.ctx.map.getState();
 const center = this.ctx.map.getCenter();
 const baseUrl = `${window.location.origin}${window.location.pathname}`;
 return buildMapUrl(baseUrl, {
 view: state.view,
 zoom: state.zoom,
 center,
 timeRange: state.timeRange,
 layers: state.layers,
 country: this.ctx.countryBriefPage?.isVisible() ? (this.ctx.countryBriefPage.getCode() ?? undefined) : undefined,
 });
  }

  private async copyToClipboard(text: string): Promise<void> {
 if (navigator.clipboard?.writeText) {
 await navigator.clipboard.writeText(text);
 return;
 }
 const textarea = document.createElement('textarea');
 textarea.value = text;
 textarea.style.position = 'fixed';
 textarea.style.opacity = '0';
 document.body.append(textarea);
 textarea.select();
 document.execCommand('copy');
 textarea.remove();
  }

  private platformLabel(p: Platform): string {
 switch (p) {
 case 'macos-arm64': { return '\uF8FF Silicon';
 }
 case 'macos-x64': { return '\uF8FF Intel';
 }
 case 'macos': { return '\uF8FF macOS';
 }
 case 'windows': { return 'Windows';
 }
 case 'linux': { return 'Linux';
 }
 default: { return t('header.downloadApp');
 }
 }
  }

  private initDownloadDropdown(): void {
 const btn = document.getElementById('downloadBtn');
 const dropdown = document.getElementById('downloadDropdown');
 const label = document.getElementById('downloadBtnLabel');
 if (!btn || !dropdown) return;

 const platform = detectPlatform();
 if (label) label.textContent = this.platformLabel(platform);

 const primary = buttonsForPlatform(platform);
 const all = allButtons();
 const others = all.filter(b => !primary.some(p => p.href === b.href));

 const renderDropdown = () => {
 const primaryHtml = primary.map(b =>
 `<a class="dl-dd-btn ${b.cls} primary" href="${b.href}">${b.label}</a>`
 ).join('');
 const othersHtml = others.map(b =>
 `<a class="dl-dd-btn ${b.cls}" href="${b.href}">${b.label}</a>`
 ).join('');

 dropdown.innerHTML = `
 <div class="dl-dd-tagline">${t('modals.downloadBanner.description')}</div>
 <div class="dl-dd-buttons">${primaryHtml}</div>
 ${others.length ? `<button class="dl-dd-toggle" id="dlDdToggle">${t('modals.downloadBanner.showAllPlatforms')}</button>
 <div class="dl-dd-others" id="dlDdOthers">${othersHtml}</div>` : ''}
 `;

 dropdown.querySelectorAll<HTMLAnchorElement>('.dl-dd-btn').forEach(a => {
 a.addEventListener('click', (e) => {
 e.preventDefault();
 const plat = new URL(a.href, location.origin).searchParams.get('platform') || 'unknown';
 trackDownloadClicked(plat);
 openExternalSafe(a.href);
 dropdown.classList.remove('open');
 });
 });

 const toggle = dropdown.querySelector('#dlDdToggle');
 const othersEl = dropdown.querySelector('#dlDdOthers') as HTMLElement | null;
 if (toggle && othersEl) {
 toggle.addEventListener('click', () => {
 const showing = othersEl.classList.toggle('show');
 toggle.textContent = showing
 ? t('modals.downloadBanner.showLess')
 : t('modals.downloadBanner.showAllPlatforms');
 });
 }
 };

 renderDropdown();

 btn.addEventListener('click', (e) => {
 e.stopPropagation();
 dropdown.classList.toggle('open');
 });

 document.addEventListener('click', (e) => {
 if (!dropdown.contains(e.target as Node) && !btn.contains(e.target as Node)) {
 dropdown.classList.remove('open');
 }
 });

 document.addEventListener('keydown', (e) => {
 if (e.key === 'Escape') dropdown.classList.remove('open');
 });
  }

  private setCopyLinkFeedback(button: HTMLElement | null, message: string): void {
 if (!button) return;
 const originalText = button.textContent ?? '';
 button.textContent = message;
 button.classList.add('copied');
 window.setTimeout(() => {
 button.textContent = originalText;
 button.classList.remove('copied');
 }, 1500);
  }

  toggleFullscreen(): void {
 if (document.fullscreenElement) {
 try { void document.exitFullscreen()?.catch(() => {}); } catch {}
 } else {
 const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
 if (el.requestFullscreen) {
 try { void el.requestFullscreen()?.catch(() => {}); } catch {}
 } else if (el.webkitRequestFullscreen) {
 try { el.webkitRequestFullscreen(); } catch {}
 }
 }
  }

  updateHeaderThemeIcon(): void {
 const btn = document.getElementById('headerThemeToggle');
 if (!btn) return;
 const isDark = getCurrentTheme() === 'dark';
 btn.innerHTML = isDark
 ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>'
 : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/></svg>';
  }

  startHeaderClock(): void {
 const el = document.getElementById('headerClock');
 if (!el) return;
 const tick = () => {
 if (!isAppActive()) return;
 el.textContent = new Date().toUTCString().replace('GMT', 'UTC');
 };
 tick();
 this.clockIntervalId = setInterval(tick, 1000);
  }

  setupMobileWarning(): void {
 if (MobileWarningModal.shouldShow()) {
 this.ctx.mobileWarningModal = new MobileWarningModal();
 this.ctx.mobileWarningModal.show();
 }
  }

  setupStatusPanel(): void {
 this.ctx.statusPanel = new StatusPanel();
  }

  setupPizzIntIndicator(): void {
 if (SITE_VARIANT === 'tech' || SITE_VARIANT === 'finance' || SITE_VARIANT === 'happy') return;

 this.ctx.pizzintIndicator = new PizzIntIndicator();
 const headerLeft = this.ctx.container.querySelector('.header-left');
 if (headerLeft) {
 headerLeft.append(this.ctx.pizzintIndicator.getElement());
 }
  }

  setupExportPanel(): void {
 this.ctx.exportPanel = new ExportPanel(() => ({
 news: this.ctx.latestClusters.length > 0 ? this.ctx.latestClusters : this.ctx.allNews,
 markets: this.ctx.latestMarkets,
 predictions: this.ctx.latestPredictions,
 timestamp: Date.now(),
 }));

 const headerRight = this.ctx.container.querySelector('.header-right');
 if (headerRight) {
 headerRight.insertBefore(this.ctx.exportPanel.getElement(), headerRight.firstChild);
 }
  }

  setupUnifiedSettings(): void {
 this.ctx.unifiedSettings = new UnifiedSettings({
 getPanelSettings: () => this.ctx.panelSettings,
 togglePanel: (key: string) => {
 const config = this.ctx.panelSettings[key];
 if (config) {
 config.enabled = !config.enabled;
 if (SITE_VARIANT === 'full' && !persistFullWorkspaceChoices(localStorage, this.ctx.panelSettings, [key])) {
 config.enabled = !config.enabled;
 this.showToast('Panel settings could not be saved. Existing preferences were kept.');
 return;
 }
 playUiClick(config.enabled ? 'open' : 'close');
 trackPanelToggled(key, config.enabled);
 if (SITE_VARIANT !== 'full') saveToStorage(STORAGE_KEYS.panels, this.ctx.panelSettings);
 this.applyPanelSettings();
 }
 },
 setPanelsEnabled: (keys, enabled) => {
 const changedKeys: string[] = [];
 for (const key of keys) {
 const config = this.ctx.panelSettings[key];
 if (!config || config.enabled === enabled) continue;
 config.enabled = enabled;
 changedKeys.push(key);
 }
 if (!changedKeys.length) return;
 if (SITE_VARIANT === 'full' && !persistFullWorkspaceChoices(localStorage, this.ctx.panelSettings, changedKeys)) {
 for (const key of changedKeys) this.ctx.panelSettings[key]!.enabled = !enabled;
 this.showToast('Panel settings could not be saved. Existing preferences were kept.');
 return;
 }
 for (const key of changedKeys) trackPanelToggled(key, enabled);
 if (SITE_VARIANT !== 'full') saveToStorage(STORAGE_KEYS.panels, this.ctx.panelSettings);
 this.applyPanelSettings();
 },
 getDisabledSources: () => this.ctx.disabledSources,
 toggleSource: (name: string) => this.setSourcesEnabled([name], this.ctx.disabledSources.has(name)),
 setSourcesEnabled: (names, enabled) => this.setSourcesEnabled(names, enabled),
 getAllSourceNames: () => this.getAllSourceNames(),
 getLocalizedPanelName: (key: string, fallback: string) => this.getLocalizedPanelName(key, fallback),
 isDesktopApp: this.ctx.isDesktopApp,
 statusPanel: this.ctx.statusPanel,
 });
 document.addEventListener('wm:open-settings', this.boundOpenSettingsHandler);

 if (this.ctx.statusPanel) {
 this.ctx.statusPanel.onUpdate = () => this.ctx.unifiedSettings?.refreshStatusTab();
 }

 const mount = document.getElementById('unifiedSettingsMount');
 if (mount) {
 mount.append(this.ctx.unifiedSettings.getButton());
 }
  }

  setupPlaybackControl(): void {
 this.ctx.playbackControl = new PlaybackControl();
 this.ctx.playbackControl.onSnapshot((snapshot) => {
 if (snapshot) {
 this.ctx.isPlaybackMode = true;
 this.restoreSnapshot(snapshot);
 } else {
 this.ctx.isPlaybackMode = false;
 this.callbacks.loadAllData();
 }
 });

 const toolbar = this.ctx.container.querySelector('.mac-content-toolbar');
 const headerRight = this.ctx.container.querySelector('.header-right');
 const mount = toolbar ?? headerRight ?? this.ctx.container;
 mount.insertBefore(this.ctx.playbackControl.getElement(), mount.firstChild);
  }

  setupSnapshotSaving(): void {
 const saveCurrentSnapshot = async () => {
 if (this.ctx.isPlaybackMode || this.ctx.isDestroyed) return;

 const marketPrices: Record<string, number> = {};
 this.ctx.latestMarkets.forEach(m => {
 if (m.price !== null) marketPrices[m.symbol] = m.price;
 });

 const watchlistSummary = (
 this.ctx.panels.watchlist as { getReplaySummary?: () => DashboardSnapshot['watchlistSummary'] } | undefined
 )?.getReplaySummary?.() ?? null;

 await saveSnapshot({
 timestamp: Date.now(),
 events: this.ctx.latestClusters,
 marketPrices,
 predictions: this.ctx.latestPredictions.map(p => ({
 title: p.title,
 yesPrice: p.yesPrice
 })),
 hotspotLevels: this.ctx.map?.getHotspotLevels() ?? {},
 watchlistSummary,
 });
 };

 void saveCurrentSnapshot().catch((error) => console.warn('[Snapshot] save failed:', error));
 this.snapshotIntervalId = setInterval(() => void saveCurrentSnapshot().catch((error) => console.warn('[Snapshot] save failed:', error)), 15 * 60 * 1000);
  }

  restoreSnapshot(snapshot: DashboardSnapshot): void {
 const events = snapshot.events as ClusteredEvent[];
 this.ctx.latestClusters = events;

 const predictions = snapshot.predictions.map((p, i) => ({
 id: `snap-${i}`,
 title: p.title,
 yesPrice: p.yesPrice,
 noPrice: 100 - p.yesPrice,
 volume24h: 0,
 liquidity: 0,
 }));
 this.ctx.latestPredictions = predictions;
 (this.ctx.panels.polymarket as PredictionPanel)?.renderPredictions(predictions);

 this.ctx.map?.setHotspotLevels(snapshot.hotspotLevels);
  }

  setupMapLayerHandlers(): void {
 this.ctx.map?.setOnLayerChange((layer, enabled, source) => {
 if (import.meta.env.DEV) console.log(`[App.onLayerChange] ${layer}: ${enabled} (${source})`);  
 trackMapLayerToggle(layer, enabled, source);
 this.ctx.mapLayers[layer] = enabled;
 saveToStorage(STORAGE_KEYS.mapLayers, this.ctx.mapLayers);
 this.syncUrlState();

 const sourceIds = LAYER_TO_SOURCE[layer];
 if (sourceIds) {
 for (const sourceId of sourceIds) {
 dataFreshness.setEnabled(sourceId, enabled);
 }
 }

 if (layer === 'ais') {
 if (enabled) {
 this.ctx.map?.setLayerLoading('ais', true);
 initAisStream();
 this.callbacks.waitForAisData();
 } else {
 disconnectAisStream();
 }
 return;
 }

 if (enabled) {
 this.callbacks.loadDataForLayer(layer);
 }
 });
  }

  setupPanelViewTracking(): void {
 // Store the observer so it can be disconnected in destroy() — an unrooted
 // IntersectionObserver permanently retains all observed panel DOM nodes.
 if (this._panelViewObserver) {
   this._panelViewObserver.disconnect();
   this._panelViewObserver = null;
 }
 const viewedPanels = new Set<string>();
 this._panelViewObserver = new IntersectionObserver((entries) => {
 for (const entry of entries) {
 if (entry.isIntersecting && entry.intersectionRatio >= 0.3) {
 const id = (entry.target as HTMLElement).dataset.panel;
 if (id && !viewedPanels.has(id)) {
 viewedPanels.add(id);
 trackPanelView(id);
 }
 }
 }
 }, { threshold: 0.3 });

 const grid = document.getElementById('panelsGrid');
 if (grid) {
 for (const child of grid.children) {
 if ((child as HTMLElement).dataset.panel) {
 this._panelViewObserver.observe(child);
 }
 }
 }
  }

  showToast(msg: string): void {
 document.querySelector('.toast-notification')?.remove();
 const el = document.createElement('div');
 el.className = 'toast-notification';
 el.textContent = msg;
 document.body.append(el);
 requestAnimationFrame(() => el.classList.add('visible'));
 setTimeout(() => { el.classList.remove('visible'); setTimeout(() => el.remove(), 300); }, 3000);
  }

  shouldShowIntelligenceNotifications(): boolean {
 return !this.ctx.isMobile && !!this.ctx.findingsBadge?.isPopupEnabled();
  }

  setupMapResize(): void {
 const mapSection = document.getElementById('mapSection');
 const resizeHandle = document.getElementById('mapResizeHandle');
 if (!mapSection || !resizeHandle) return;

 const getMinHeight = () => (window.innerWidth >= 2000 ? 320 : 350);
 const getMaxHeight = () => Math.max(getMinHeight(), window.innerHeight - 60);

 const savedHeight = localStorage.getItem('map-height');
 if (savedHeight) {
 const numeric = Number.parseInt(savedHeight, 10);
 if (Number.isFinite(numeric)) {
 const clamped = Math.max(getMinHeight(), Math.min(numeric, getMaxHeight()));
 mapSection.style.height = `${clamped}px`;
 if (clamped !== numeric) {
 localStorage.setItem('map-height', `${clamped}px`);
 }
 } else {
 localStorage.removeItem('map-height');
 }
 }

 let isResizing = false;
 let startY = 0;
 let startHeight = 0;

 const endResize = () => {
 if (!isResizing) return;
 isResizing = false;
 this.ctx.map?.setIsResizing(false);
 this.ctx.map?.render();
 mapSection.classList.remove('resizing');
 document.body.style.cursor = '';
 localStorage.setItem('map-height', mapSection.style.height);
 };

 resizeHandle.addEventListener('mousedown', (e) => {
 isResizing = true;
 startY = e.clientY;
 startHeight = mapSection.offsetHeight;
 this.ctx.map?.setIsResizing(true);
 mapSection.classList.add('resizing');
 document.body.style.cursor = 'ns-resize';
 e.preventDefault();
 });

 this._mapResizeMouseMove = rafSchedule((e: MouseEvent) => {
 if (!isResizing) return;
 const deltaY = e.clientY - startY;
 const newHeight = Math.max(getMinHeight(), Math.min(startHeight + deltaY, getMaxHeight()));
 mapSection.style.height = `${newHeight}px`;
 }) as (e: MouseEvent) => void;
 this._mapResizeMouseUp = endResize;

 document.addEventListener('mousemove', this._mapResizeMouseMove);
 document.addEventListener('mouseup', this._mapResizeMouseUp);
 window.addEventListener('blur', endResize);
 document.addEventListener('visibilitychange', () => {
 if (document.hidden) endResize();
 });
  }

  setupMapPin(): void {
 const mapSection = document.getElementById('mapSection');
 const pinBtn = document.getElementById('mapPinBtn');
 if (!mapSection || !pinBtn) return;

 const isPinned = localStorage.getItem('map-pinned') === 'true';
 if (isPinned) {
 mapSection.classList.add('pinned');
 pinBtn.classList.add('active');
 }

 pinBtn.addEventListener('click', () => {
 const nowPinned = mapSection.classList.toggle('pinned');
 pinBtn.classList.toggle('active', nowPinned);
 localStorage.setItem('map-pinned', String(nowPinned));
 });
  }

  getLocalizedPanelName(panelKey: string, fallback: string): string {
 const key = panelKey.replace(/-([a-z])/g, (_match, group: string) => group.toUpperCase());
 const lookup = `panels.${key}`;
 const localized = t(lookup);
 return localized === lookup ? fallback : localized;
  }

  getAllSourceNames(): string[] {
 const sources = new Set<string>();
 Object.values(FEEDS).forEach(feeds => {
 if (feeds) feeds.forEach(f => sources.add(f.name));
 });
 INTEL_SOURCES.forEach(f => sources.add(f.name));
 return [...sources].sort((a, b) => a.localeCompare(b));
  }

  applyPanelSettings(): void {
 Object.entries(this.ctx.panelSettings).forEach(([key, config]) => {
 if (key === 'map') {
 const mapSection = document.getElementById('mapSection');
 if (mapSection) {
 mapSection.classList.toggle('hidden', !config.enabled);
 }
 return;
 }
 const panel = this.ctx.panels[key];
 panel?.toggle(config.enabled);
 });
  }
}

// ── Export Brief PDF ─────────────────────────────────────────────────────
// Lazy-imports jsPDF + the briefing modules so the initial bundle stays
// lean. Generates a fresh briefing if none is cached, then triggers a
// browser download. Works in both web and Tauri's webview — no fs
// permission scope needed.
async function exportBriefAsPdf(button: HTMLElement): Promise<void> {
  const original = button.textContent;
  const originalTitle = button.title;
  const setBusy = (msg: string) => {
 button.setAttribute('aria-busy', 'true');
 button.title = msg;
 // Briefly show a spinner glyph in place of the icon.
 if (button.id === 'webBriefBtn') {
 const label = button.querySelector('span');
 if (label) label.textContent = msg;
 } else {
 button.textContent = '⏳';
 }
  };
  const reset = () => {
 button.removeAttribute('aria-busy');
 button.title = originalTitle;
 if (button.id === 'webBriefBtn') {
 const label = button.querySelector('span');
 if (label) label.textContent = 'Export Brief';
 } else {
 button.textContent = original;
 }
  };
  try {
 setBusy('Generating brief…');
 const [briefing, brief] = await Promise.all([
 (async () => {
 const { getCachedBriefing, generateBriefing } = await import('@/services/intelligence-briefing');
 const cached = getCachedBriefing();
 if (cached) return cached;
 return generateBriefing();
 })(),
 import('@/services/export/brief-pdf'),
 ]);
 const blob = brief.renderBriefingPdfBlob(briefing);
 const url = URL.createObjectURL(blob);
 const anchor = document.createElement('a');
 anchor.href = url;
 anchor.download = brief.briefPdfFilename(briefing);
 document.body.append(anchor);
 anchor.click();
 anchor.remove();
 // Revoke after the browser has had a chance to start the download.
 setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
 console.error('[brief] Export failed:', error);
 // Lightweight inline notice — using window.alert keeps the wire
 // small; a richer toast would belong in a follow-up.
 window.alert(`Brief export failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
 reset();
  }
}

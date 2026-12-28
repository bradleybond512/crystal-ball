/* eslint-disable unicorn/consistent-function-scoping, @typescript-eslint/no-empty-function, sonarjs/no-selector-parameter, sonarjs/cognitive-complexity, sonarjs/no-try-promise, @typescript-eslint/no-unsafe-return, @typescript-eslint/prefer-nullish-coalescing */
import { isDesktopRuntime, getApiBaseUrl } from '../services/runtime';
import { isFeatureAvailable, type RuntimeFeatureId } from '../services/runtime-config';
import { invokeTauri } from '../services/tauri-bridge';
import { t } from '../services/i18n';
import { h, replaceChildren, safeHtml } from '../utils/dom-utils';
import { safeSetItem } from '@/utils';
import { parseStoredPanelSpans } from '@/app/curated-workspace';
import { formatDurationMinutes } from '@/utils/format-duration';
import { trackPanelResized } from '@/services/analytics';
// `summarization` is statically imported by other panels (GoodThingsDigest,
// Insights, etc.), so it always lands in the panels chunk regardless of
// whether we use a dynamic-import call here. Importing statically silences
// Vite's INEFFECTIVE_DYNAMIC_IMPORT warning without changing bundle behaviour.
import { generateSummary } from '@/services/summarization';
import { getPanelHealthRegistry } from '@/services/diagnostics/diagnostics-state';
import { decideStalledResolution } from './panel-loading-budget';

export interface PanelOptions {
  id: string;
  title: string;
  showCount?: boolean;
  className?: string;
  trackActivity?: boolean;
  infoTooltip?: string;
  presentationRefreshPolicy?: 'visible-only';
}

const PANEL_SPANS_KEY = 'crystalball-panel-spans';

function loadPanelSpans(): Record<string, number> {
  try {
 const stored = localStorage.getItem(PANEL_SPANS_KEY);
 return parseStoredPanelSpans(stored);
  } catch {
 return {};
  }
}

function savePanelSpan(panelId: string, span: number): void {
  const spans = loadPanelSpans();
  spans[panelId] = span;
  safeSetItem(PANEL_SPANS_KEY, JSON.stringify(spans));
}

const PANEL_COL_SPANS_KEY = 'crystalball-panel-col-spans';
const ROW_RESIZE_STEP_PX = 80;
const COL_RESIZE_STEP_PX = 80;
const PANELS_GRID_MIN_TRACK_PX = 280;

function loadPanelColSpans(): Record<string, number> {
  try {
 const stored = localStorage.getItem(PANEL_COL_SPANS_KEY);
 return parseStoredPanelSpans(stored);
  } catch {
 return {};
  }
}

function savePanelColSpan(panelId: string, span: number): void {
  const spans = loadPanelColSpans();
  spans[panelId] = span;
  safeSetItem(PANEL_COL_SPANS_KEY, JSON.stringify(spans));
}

function clearPanelColSpan(panelId: string): void {
  const spans = loadPanelColSpans();
  if (!(panelId in spans)) return;
  delete spans[panelId];
  if (Object.keys(spans).length === 0) {
 localStorage.removeItem(PANEL_COL_SPANS_KEY);
 return;
  }
  safeSetItem(PANEL_COL_SPANS_KEY, JSON.stringify(spans));
}

function getDefaultColSpan(element: HTMLElement): number {
  return element.classList.contains('panel-wide') ? 2 : 1;
}

function getDefaultRowSpan(): number {
  return 2;
}

function getColSpan(element: HTMLElement): number {
  if (element.classList.contains('col-span-3')) return 3;
  if (element.classList.contains('col-span-2')) return 2;
  if (element.classList.contains('col-span-1')) return 1;
  return getDefaultColSpan(element);
}

function getGridColumnCount(element: HTMLElement): number {
  const grid = element.closest('.panels-grid') as HTMLElement | null;
  if (!grid) return 3;
  const style = window.getComputedStyle(grid);
  const template = style.gridTemplateColumns;
  if (!template || template === 'none') return 3;

  if (template.includes('repeat(')) {
 const repeatCountMatch = /repeat\(\s*(\d+)\s*,/i.exec(template);
 if (repeatCountMatch) {
 const parsed = Number.parseInt(repeatCountMatch[1] ?? '0', 10);
 if (Number.isFinite(parsed) && parsed > 0) return parsed;
 }

 // For repeat(auto-fill/auto-fit, minmax(...)), infer count from rendered width.
 const autoRepeatMatch = /repeat\(\s*auto-(fill|fit)\s*,/i.exec(template);
 if (autoRepeatMatch) {
 const gap = Number.parseFloat(style.columnGap || '0') || 0;
 const width = grid.getBoundingClientRect().width;
 if (width > 0) {
 return Math.max(1, Math.floor((width + gap) / (PANELS_GRID_MIN_TRACK_PX + gap)));
 }
 }
  }

  const columns = template.trim().split(/\s+/).filter(Boolean);
  return columns.length > 0 ? columns.length : 3;
}

function getMaxColSpan(element: HTMLElement): number {
  return Math.max(1, Math.min(3, getGridColumnCount(element)));
}

function clampColSpan(span: number, maxSpan: number): number {
  return Math.max(1, Math.min(maxSpan, span));
}

function persistPanelColSpan(panelId: string, element: HTMLElement): void {
  const maxSpan = getMaxColSpan(element);
  const naturalSpan = clampColSpan(getDefaultColSpan(element), maxSpan);
  const currentSpan = clampColSpan(getColSpan(element), maxSpan);
  if (currentSpan === naturalSpan) {
 element.classList.remove('col-span-1', 'col-span-2', 'col-span-3');
 clearPanelColSpan(panelId);
 return;
  }
  setColSpanClass(element, currentSpan);
  savePanelColSpan(panelId, currentSpan);
}

function deltaToColSpan(startSpan: number, deltaX: number, maxSpan = 3): number {
  const spanDelta = deltaX > 0
 ? Math.floor(deltaX / COL_RESIZE_STEP_PX)
 : Math.ceil(deltaX / COL_RESIZE_STEP_PX);
  return clampColSpan(startSpan + spanDelta, maxSpan);
}

function clearColSpanClass(element: HTMLElement): void {
  element.classList.remove('col-span-1', 'col-span-2', 'col-span-3');
}

function setColSpanClass(element: HTMLElement, span: number): void {
  clearColSpanClass(element);
  element.classList.add(`col-span-${span}`);
}

function preventSummaryRepeat(event: KeyboardEvent): void {
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
}

function getRowSpan(element: HTMLElement): number {
  if (element.classList.contains('span-4')) return 4;
  if (element.classList.contains('span-3')) return 3;
  if (element.classList.contains('span-2')) return 2;
  if (element.classList.contains('span-1')) return 1;
  return getDefaultRowSpan();
}

function deltaToRowSpan(startSpan: number, deltaY: number): number {
  const spanDelta = deltaY > 0
 ? Math.floor(deltaY / ROW_RESIZE_STEP_PX)
 : Math.ceil(deltaY / ROW_RESIZE_STEP_PX);
  return Math.max(1, Math.min(4, startSpan + spanDelta));
}

function setSpanClass(element: HTMLElement, span: number): void {
  element.classList.remove('span-1', 'span-2', 'span-3', 'span-4');
  element.classList.add(`span-${span}`, 'resized');
}

export class Panel {
  protected element: HTMLElement;
  protected content: HTMLElement;
  protected header: HTMLElement;
  protected heartbeatEl: HTMLElement | null = null;
  protected narrativeEl: HTMLElement | null = null;
  private lastTickAt = 0;
  private static instances = new Set<Panel>();
  private static nextTooltipId = 0;
  private static closeActiveTooltip: (() => void) | null = null;
  private static tickerStarted = false;
  private static heartbeatTickerId: ReturnType<typeof setInterval> | null = null;
  private static _visibilityHandler: (() => void) | null = null;
  private static _narrativeHandler: ((ev: Event) => void) | null = null;
  private baseDestroyed = false;
  public getPanelId(): string { return this.panelId; }

  /** Returns the panel's content element for external mounting (e.g. embedding in settings modal). */
  public getContentElement(): HTMLElement { return this.content; }

  /** Current one-line narrative text (set via setNarrative). Read by
   *  the home-shell deck to enrich adapter cards. */
  public getNarrative(): string {
    return this.narrativeEl?.textContent?.trim() ?? '';
  }
  protected countEl: HTMLElement | null = null;
  protected statusBadgeEl: HTMLElement | null = null;
  protected newBadgeEl: HTMLElement | null = null;
  protected panelId: string;
  private abortController: AbortController = new AbortController();
  private tooltipCloseHandler: (() => void) | null = null;
  private infoBtnHandler: ((e: Event) => void) | null = null;
  private aiBtnHandler: ((e: Event) => void) | null = null;
  private infoBtnEl: HTMLElement | null = null;
  private aiBtnEl: HTMLElement | null = null;
  private resizeHandle: HTMLElement | null = null;
  private isResizing = false;
  private startY = 0;
  private startRowSpan = 1;
  private onTouchMove: ((e: TouchEvent) => void) | null = null;
  private onTouchEnd: (() => void) | null = null;
  private onTouchCancel: (() => void) | null = null;
  private onDocMouseUp: (() => void) | null = null;
  private onRowMouseMove: ((e: MouseEvent) => void) | null = null;
  private onRowMouseUp: (() => void) | null = null;
  private onRowWindowBlur: (() => void) | null = null;
  private colResizeHandle: HTMLElement | null = null;
  private isColResizing = false;
  private startX = 0;
  private startColSpan = 1;
  private onColMouseMove: ((e: MouseEvent) => void) | null = null;
  private onColMouseUp: (() => void) | null = null;
  private onColWindowBlur: (() => void) | null = null;
  private onColTouchMove: ((e: TouchEvent) => void) | null = null;
  private onColTouchEnd: (() => void) | null = null;
  private onColTouchCancel: (() => void) | null = null;
  private colSpanReconcileRaf: number | null = null;
  private readonly contentDebounceMs = 150;
  private pendingContentHtml: string | null = null;
  private pendingOnRendered: (() => void) | null = null;
  private contentDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private freshFlashRafId: number | null = null;
  // Loading-honesty budget: a spinner may only run while a request is genuinely
  // in flight. showLoading()/showRetrying() start this timer; a resolving state
  // (real content, error, config-error) clears it. On expiry with no data the
  // panel resolves to a truthful, NON-ANIMATED state so a hung/failed source
  // can't leave the radar spinning forever (the idle wall-of-spinners that pins
  // the WebKit compositor). Override loadingBudgetMs to tune; set requiredFeature
  // so a keyed source resolves to "waiting on API key" instead of "unreachable".
  protected loadingBudgetMs = 30_000;
  protected requiredFeature: RuntimeFeatureId | null = null;
  private loadingBudgetTimer: ReturnType<typeof setTimeout> | null = null;
  // Cache the last HTML string we actually wrote to the DOM. Reading
  // `element.innerHTML` forces the browser to serialize the subtree, which is
  // expensive on panels with large or animated content. Keeping a cached copy
  // lets setContent() detect no-op updates without touching the DOM.
  private lastAppliedContentHtml = '';
  // Cached reference to the heartbeat text node — avoids a querySelector on
  // every 5-second heartbeat tick across 473+ panel instances.
  private heartbeatTextEl: HTMLElement | null = null;
  private lastHeartbeatStale = false;
  private lastHeartbeatVeryStale = false;
  // IntersectionObserver state — panels that are scrolled out of view skip DOM
  // writes entirely; the pending HTML is flushed when they scroll back in.
  private panelIntersecting = true;
  private hasIntersectionObservation = false;
  private intersectionObserver: IntersectionObserver | null = null;
  private readonly presentationRefreshPolicy: PanelOptions['presentationRefreshPolicy'];
  private static appVisible = true;
  private aiSummaryOverlay: HTMLElement | null = null;

  /** Panel IDs that should not offer AI Summary (video streams or already-AI panels). */
  private static readonly AI_SUMMARY_EXCLUDED = new Set([
 'live-webcams', 'live-news', 'map', 'stoic-reflections', 'biblical-encouragement',
  ]);

  constructor(options: PanelOptions) {
 this.panelId = options.id;
 this.presentationRefreshPolicy = options.presentationRefreshPolicy;
 // Register with the panel-health registry so the diagnostics surface reflects
 // real mount/render/error lifecycle. Guarded: diagnostics must never be able
 // to break panel construction.
 try {
   const reg = getPanelHealthRegistry();
   reg.register({ panelId: options.id, label: options.title });
   reg.recordMount(options.id);
 } catch { /* diagnostics optional */ }
 this.element = document.createElement('div');
 this.element.className = `panel ${options.className || ''}`;
 this.element.dataset.panel = options.id;

 this.header = document.createElement('div');
 this.header.className = 'panel-header';

 const headerLeft = document.createElement('div');
 headerLeft.className = 'panel-header-left';

 const title = document.createElement('span');
 title.className = 'panel-title';
 title.textContent = options.title;
 headerLeft.append(title);

 if (options.infoTooltip) {
 const tooltipId = `panel-info-tooltip-${++Panel.nextTooltipId}`;
 const infoBtn = h('button', {
 className: 'panel-info-btn',
 type: 'button',
 'aria-label': t('components.panel.showMethodologyInfo'),
 'aria-controls': tooltipId,
 'aria-expanded': 'false',
 }, '?');

 const tooltip = h('div', { className: 'panel-info-tooltip', id: tooltipId });
 tooltip.append(safeHtml(options.infoTooltip));

 const setOpen = (open: boolean) => {
 if (open) {
 Panel.closeActiveTooltip?.();
 Panel.closeActiveTooltip = closeTooltip;
 document.addEventListener('click', closeTooltip);
 } else {
 document.removeEventListener('click', closeTooltip);
 if (Panel.closeActiveTooltip === closeTooltip) Panel.closeActiveTooltip = null;
 }
 tooltip.classList.toggle('visible', open);
 infoBtn.setAttribute('aria-expanded', String(open));
 };
 const closeTooltip = () => setOpen(false);
 this.tooltipCloseHandler = closeTooltip;
 this.infoBtnHandler = (e: Event) => {
 e.stopPropagation();
 setOpen(Panel.closeActiveTooltip !== closeTooltip);
 };
 this.infoBtnEl = infoBtn;
 infoBtn.addEventListener('click', this.infoBtnHandler);

 const infoWrapper = document.createElement('div');
 infoWrapper.className = 'panel-info-wrapper';
 infoWrapper.append(infoBtn);
 infoWrapper.append(tooltip);
 headerLeft.append(infoWrapper);
 }

 // Add "new" badge element (hidden by default)
 if (options.trackActivity !== false) {
 this.newBadgeEl = document.createElement('span');
 this.newBadgeEl.className = 'panel-new-badge';
 this.newBadgeEl.style.display = 'none';
 headerLeft.append(this.newBadgeEl);
 }

 this.header.append(headerLeft);

 this.statusBadgeEl = document.createElement('span');
 this.statusBadgeEl.className = 'panel-data-badge';
 this.statusBadgeEl.style.display = 'none';
 this.header.append(this.statusBadgeEl);

 if (options.showCount) {
 this.countEl = document.createElement('span');
 this.countEl.className = 'panel-count';
 this.countEl.textContent = '0';
 this.header.append(this.countEl);
 }

 // AI Summary button — skip video/live panels and the map
 if (!Panel.AI_SUMMARY_EXCLUDED.has(options.id)) {
 const aiBtn = h('button', {
 className: 'panel-ai-btn',
 onKeyDown: preventSummaryRepeat,
 title: 'AI Summary',
 'aria-label': 'Generate AI summary of this panel',
 }, '✦');
 this.aiBtnHandler = (e: Event) => {
 e.stopPropagation();
 if (aiBtn.hidden || aiBtn.hasAttribute('disabled')) return;
 void this._runAiSummary(aiBtn);
 };
 this.aiBtnEl = aiBtn;
 aiBtn.addEventListener('click', this.aiBtnHandler);
 this.header.append(aiBtn);
 }

 // Heartbeat: pulsing dot + "updated Xs ago"
 this.heartbeatEl = document.createElement('span');
 this.heartbeatEl.className = 'panel-heartbeat';
 const hbDot = document.createElement('span');
 hbDot.className = 'panel-heartbeat-dot';
 const hbText = document.createElement('span');
 hbText.className = 'panel-heartbeat-text';
 hbText.textContent = '—';
 this.heartbeatTextEl = hbText;
 this.heartbeatEl.append(hbDot, hbText);
 this.header.append(this.heartbeatEl);

 this.content = document.createElement('div');
 this.content.className = 'panel-content';
 this.content.id = `${options.id}Content`;

 // Narrative line: 1-sentence LLM summary, hidden until set
 this.narrativeEl = document.createElement('div');
 this.narrativeEl.className = 'panel-narrative';
 this.narrativeEl.style.display = 'none';

 this.element.append(this.header);
 this.element.append(this.narrativeEl);
 this.element.append(this.content);

 Panel.instances.add(this);
 Panel.startHeartbeatTicker();
 this.setupVisibilityTracking();

 // Add resize handle
 this.resizeHandle = document.createElement('div');
 this.resizeHandle.className = 'panel-resize-handle';
 this.resizeHandle.title = t('components.panel.dragToResize');
 this.element.append(this.resizeHandle);
 this.setupResizeHandlers();

 // Right-edge handle for width resizing
 this.colResizeHandle = document.createElement('div');
 this.colResizeHandle.className = 'panel-col-resize-handle';
 this.colResizeHandle.title = t('components.panel.dragToResize');
 this.element.append(this.colResizeHandle);
 this.setupColResizeHandlers();

 // Restore saved span
 const savedSpans = loadPanelSpans();
 const savedSpan = savedSpans[this.panelId];
 if (typeof savedSpan === 'number' && Number.isInteger(savedSpan) && savedSpan >= 1 && savedSpan <= 4) {
 const naturalSpan = getDefaultRowSpan();
 if (savedSpan !== naturalSpan) {
 setSpanClass(this.element, savedSpan);
 }
 }

 // Restore saved col-span
 this.restoreSavedColSpan();
 this.reconcileColSpanAfterAttach();

 this.showLoading();
  }

  private restoreSavedColSpan(): void {
 const savedColSpans = loadPanelColSpans();
 const savedColSpan = savedColSpans[this.panelId];
 if (typeof savedColSpan === 'number' && Number.isInteger(savedColSpan) && savedColSpan >= 1) {
 const naturalSpan = getDefaultColSpan(this.element);
 if (savedColSpan === naturalSpan) {
 clearColSpanClass(this.element);
 clearPanelColSpan(this.panelId);
 return;
 }

 const maxSpan = getMaxColSpan(this.element);
 const clampedSavedSpan = clampColSpan(savedColSpan, maxSpan);
 setColSpanClass(this.element, clampedSavedSpan);
 } else if (savedColSpan !== undefined) {
 clearPanelColSpan(this.panelId);
 }
  }

  private reconcileColSpanAfterAttach(attempts = 3): void {
 if (this.colSpanReconcileRaf !== null) {
 cancelAnimationFrame(this.colSpanReconcileRaf);
 this.colSpanReconcileRaf = null;
 }

 const tryReconcile = (remaining: number) => {
 if (!this.element.isConnected || !this.element.parentElement) {
 if (remaining <= 0) return;
 this.colSpanReconcileRaf = requestAnimationFrame(() => tryReconcile(remaining - 1));
 return;
 }
 this.colSpanReconcileRaf = null;
 this.restoreSavedColSpan();
 };

 tryReconcile(attempts);
  }

  private addRowTouchDocumentListeners(): void {
 if (this.onTouchMove) {
 document.addEventListener('touchmove', this.onTouchMove, { passive: false });
 }
 if (this.onTouchEnd) {
 document.addEventListener('touchend', this.onTouchEnd);
 }
 if (this.onTouchCancel) {
 document.addEventListener('touchcancel', this.onTouchCancel);
 }
  }

  private removeRowTouchDocumentListeners(): void {
 if (this.onTouchMove) {
 document.removeEventListener('touchmove', this.onTouchMove);
 }
 if (this.onTouchEnd) {
 document.removeEventListener('touchend', this.onTouchEnd);
 }
 if (this.onTouchCancel) {
 document.removeEventListener('touchcancel', this.onTouchCancel);
 }
  }

  private setupResizeHandlers(): void {
 if (!this.resizeHandle) return;

 this.onRowMouseMove = (e: MouseEvent) => {
 if (!this.isResizing) return;
 const deltaY = e.clientY - this.startY;
 setSpanClass(this.element, deltaToRowSpan(this.startRowSpan, deltaY));
 };

 this.onRowMouseUp = () => {
 if (!this.isResizing) return;
 this.isResizing = false;
 this.element.classList.remove('resizing');
 delete this.element.dataset.resizing;
 document.body.classList.remove('panel-resize-active');
 this.resizeHandle?.classList.remove('active');
 if (this.onRowMouseMove) {
 document.removeEventListener('mousemove', this.onRowMouseMove);
 }
 if (this.onRowMouseUp) {
 document.removeEventListener('mouseup', this.onRowMouseUp);
 }
 if (this.onRowWindowBlur) {
 window.removeEventListener('blur', this.onRowWindowBlur);
 }

 const currentSpan = getRowSpan(this.element);
 savePanelSpan(this.panelId, currentSpan);
 trackPanelResized(this.panelId, currentSpan);
 };

 this.onRowWindowBlur = () => this.onRowMouseUp?.();

 const onMouseDown = (e: MouseEvent) => {
 e.preventDefault();
 e.stopPropagation();
 this.isResizing = true;
 this.startY = e.clientY;
 this.startRowSpan = getRowSpan(this.element);
 this.element.dataset.resizing = 'true';
 this.element.classList.add('resizing');
 document.body.classList.add('panel-resize-active');
 this.resizeHandle?.classList.add('active');
 if (this.onRowMouseMove) {
 document.addEventListener('mousemove', this.onRowMouseMove);
 }
 if (this.onRowMouseUp) {
 document.addEventListener('mouseup', this.onRowMouseUp);
 }
 if (this.onRowWindowBlur) {
 window.addEventListener('blur', this.onRowWindowBlur);
 }
 };

 this.resizeHandle.addEventListener('mousedown', onMouseDown);

 // Double-click to reset
 this.resizeHandle.addEventListener('dblclick', () => {
 this.resetHeight();
 });

 // Touch support
 this.resizeHandle.addEventListener('touchstart', (e: TouchEvent) => {
 e.preventDefault();
 e.stopPropagation();
 const touch = e.touches[0];
 if (!touch) return;
 this.isResizing = true;
 this.startY = touch.clientY;
 this.startRowSpan = getRowSpan(this.element);
 this.element.classList.add('resizing');
 this.element.dataset.resizing = 'true';
 document.body.classList.add('panel-resize-active');
 this.resizeHandle?.classList.add('active');
 this.removeRowTouchDocumentListeners();
 this.addRowTouchDocumentListeners();
 }, { passive: false });

 // Use bound handlers so they can be removed in destroy()
 this.onTouchMove = (e: TouchEvent) => {
 if (!this.isResizing) return;
 const touch = e.touches[0];
 if (!touch) return;
 const deltaY = touch.clientY - this.startY;
 setSpanClass(this.element, deltaToRowSpan(this.startRowSpan, deltaY));
 };

 this.onTouchEnd = () => {
 if (!this.isResizing) {
 this.removeRowTouchDocumentListeners();
 return;
 }
 this.isResizing = false;
 this.element.classList.remove('resizing');
 delete this.element.dataset.resizing;
 document.body.classList.remove('panel-resize-active');
 this.resizeHandle?.classList.remove('active');
 this.removeRowTouchDocumentListeners();
 const currentSpan = getRowSpan(this.element);
 savePanelSpan(this.panelId, currentSpan);
 trackPanelResized(this.panelId, currentSpan);
 };
 this.onTouchCancel = this.onTouchEnd;

 this.onDocMouseUp = () => {
 if (this.element.dataset.resizing) {
 delete this.element.dataset.resizing;
 }
 if (!this.isResizing && !this.isColResizing) {
 document.body.classList.remove('panel-resize-active');
 }
 };

 document.addEventListener('mouseup', this.onDocMouseUp);
  }

  private addColTouchDocumentListeners(): void {
 if (this.onColTouchMove) {
 document.addEventListener('touchmove', this.onColTouchMove, { passive: false });
 }
 if (this.onColTouchEnd) {
 document.addEventListener('touchend', this.onColTouchEnd);
 }
 if (this.onColTouchCancel) {
 document.addEventListener('touchcancel', this.onColTouchCancel);
 }
  }

  private removeColTouchDocumentListeners(): void {
 if (this.onColTouchMove) {
 document.removeEventListener('touchmove', this.onColTouchMove);
 }
 if (this.onColTouchEnd) {
 document.removeEventListener('touchend', this.onColTouchEnd);
 }
 if (this.onColTouchCancel) {
 document.removeEventListener('touchcancel', this.onColTouchCancel);
 }
  }

  private setupColResizeHandlers(): void {
 if (!this.colResizeHandle) return;

 this.onColMouseMove = (e: MouseEvent) => {
 if (!this.isColResizing) return;
 const deltaX = e.clientX - this.startX;
 const maxSpan = getMaxColSpan(this.element);
 setColSpanClass(this.element, deltaToColSpan(this.startColSpan, deltaX, maxSpan));
 };

 this.onColMouseUp = () => {
 if (!this.isColResizing) return;
 this.isColResizing = false;
 this.element.classList.remove('col-resizing');
 delete this.element.dataset.resizing;
 document.body.classList.remove('panel-resize-active');
 this.colResizeHandle?.classList.remove('active');
 if (this.onColMouseMove) {
 document.removeEventListener('mousemove', this.onColMouseMove);
 }
 if (this.onColMouseUp) {
 document.removeEventListener('mouseup', this.onColMouseUp);
 }
 if (this.onColWindowBlur) {
 window.removeEventListener('blur', this.onColWindowBlur);
 }
 const finalSpan = clampColSpan(getColSpan(this.element), getMaxColSpan(this.element));
 if (finalSpan !== this.startColSpan) {
 persistPanelColSpan(this.panelId, this.element);
 }
 };

 this.onColWindowBlur = () => this.onColMouseUp?.();

 const onMouseDown = (e: MouseEvent) => {
 e.preventDefault();
 e.stopPropagation();
 this.isColResizing = true;
 this.startX = e.clientX;
 this.startColSpan = clampColSpan(getColSpan(this.element), getMaxColSpan(this.element));
 this.element.dataset.resizing = 'true';
 this.element.classList.add('col-resizing');
 document.body.classList.add('panel-resize-active');
 this.colResizeHandle?.classList.add('active');
 if (this.onColMouseMove) {
 document.addEventListener('mousemove', this.onColMouseMove);
 }
 if (this.onColMouseUp) {
 document.addEventListener('mouseup', this.onColMouseUp);
 }
 if (this.onColWindowBlur) {
 window.addEventListener('blur', this.onColWindowBlur);
 }
 };

 this.colResizeHandle.addEventListener('mousedown', onMouseDown);

 // Double-click resets width
 this.colResizeHandle.addEventListener('dblclick', () => this.resetWidth());

 // Touch
 this.colResizeHandle.addEventListener('touchstart', (e: TouchEvent) => {
 e.preventDefault();
 e.stopPropagation();
 const touch = e.touches[0];
 if (!touch) return;
 this.isColResizing = true;
 this.startX = touch.clientX;
 this.startColSpan = clampColSpan(getColSpan(this.element), getMaxColSpan(this.element));
 this.element.dataset.resizing = 'true';
 this.element.classList.add('col-resizing');
 document.body.classList.add('panel-resize-active');
 this.colResizeHandle?.classList.add('active');
 this.removeColTouchDocumentListeners();
 this.addColTouchDocumentListeners();
 }, { passive: false });

 this.onColTouchMove = (e: TouchEvent) => {
 if (!this.isColResizing) return;
 const touch = e.touches[0];
 if (!touch) return;
 const deltaX = touch.clientX - this.startX;
 const maxSpan = getMaxColSpan(this.element);
 setColSpanClass(this.element, deltaToColSpan(this.startColSpan, deltaX, maxSpan));
 };

 this.onColTouchEnd = () => {
 if (!this.isColResizing) {
 this.removeColTouchDocumentListeners();
 return;
 }
 this.isColResizing = false;
 this.element.classList.remove('col-resizing');
 delete this.element.dataset.resizing;
 document.body.classList.remove('panel-resize-active');
 this.colResizeHandle?.classList.remove('active');
 this.removeColTouchDocumentListeners();
 const finalSpan = clampColSpan(getColSpan(this.element), getMaxColSpan(this.element));
 if (finalSpan !== this.startColSpan) {
 persistPanelColSpan(this.panelId, this.element);
 }
 };
 this.onColTouchCancel = this.onColTouchEnd;
  }


  protected setDataBadge(state: 'live' | 'cached' | 'unavailable', detail?: string): void {
 if (!this.statusBadgeEl) return;
 const labels = {
 live: t('common.live'),
 cached: t('common.cached'),
 unavailable: t('common.unavailable'),
 } as const;
 this.statusBadgeEl.textContent = detail ? `${labels[state]} · ${detail}` : labels[state];
 this.statusBadgeEl.className = `panel-data-badge ${state}`;
 this.statusBadgeEl.style.display = 'inline-flex';
  }

  protected clearDataBadge(): void {
 if (!this.statusBadgeEl) return;
 this.statusBadgeEl.style.display = 'none';
  }
  public getElement(): HTMLElement {
 return this.element;
  }

  public showLoading(message = t('common.loading')): void {
 replaceChildren(this.content,
 h('div', { className: 'panel-loading' },
 h('div', { className: 'panel-loading-radar' },
 h('div', { className: 'panel-radar-sweep' }),
 h('div', { className: 'panel-radar-dot' }),
 ),
 h('div', { className: 'panel-loading-text' }, message),
 ),
 );
 // These state methods replace the DOM directly (bypassing setContent's HTML
 // cache), so invalidate that cache — otherwise a later setContent() with the
 // SAME html as before the spinner hits the no-op early-return, never renders,
 // and never clears the loading budget → a resolved panel flips to unreachable.
 this.invalidateContentCache();
 this.startLoadingBudget();
  }

  public showError(message = t('common.failedToLoad')): void {
 this.recordPanelError(message);
 replaceChildren(this.content, h('div', { className: 'error-message' }, message));
 this.invalidateContentCache();
  }

  protected recordPanelError(message: string): void {
 this.clearLoadingBudget();
 try { getPanelHealthRegistry().recordError(this.panelId, message); } catch { /* diagnostics optional */ }
  }

  protected setErrorContent(html: string, message: string, onRendered?: () => void): void {
 this.setContent(html, () => {
   onRendered?.();
   this.recordPanelError(message);
 });
 this.recordPanelError(message);
  }

  public showRetrying(message = t('common.retrying')): void {
 replaceChildren(this.content,
 h('div', { className: 'panel-loading' },
 h('div', { className: 'panel-loading-radar' },
 h('div', { className: 'panel-radar-sweep' }),
 h('div', { className: 'panel-radar-dot' }),
 ),
 h('div', { className: 'panel-loading-text retrying' }, message),
 ),
 );
 this.invalidateContentCache();
 this.startLoadingBudget();
  }

  // ── Loading-honesty budget ────────────────────────────────────────────────

  private startLoadingBudget(): void {
 if (this.loadingBudgetTimer) clearTimeout(this.loadingBudgetTimer);
 if (this.loadingBudgetMs <= 0) return;
 this.loadingBudgetTimer = setTimeout(() => {
 this.loadingBudgetTimer = null;
 // Data arrived but rendering was deferred by the off-screen gate — not a
 // stall; the flush will render it when the panel scrolls in.
 if (this.pendingContentHtml !== null) return;
 // The spinner has already been replaced with real content. Many panels
 // (e.g. the API-keys / settings RuntimeConfigPanel) render by writing
 // this.content directly (replaceChildren / direct markup) rather than
 // through setContent(), which is what clears the budget. If the loading
 // radar is no longer in the DOM the panel is NOT stalled — only one still
 // showing the spinner is genuinely stuck. Without this guard the budget
 // wrongly overwrites a rendered panel (like Settings → API Keys) with
 // "Source unreachable".
 if (!this.content.querySelector('.panel-loading-radar')) return;
 this.resolveStalledLoad();
 }, this.loadingBudgetMs);
  }

  private clearLoadingBudget(): void {
 if (this.loadingBudgetTimer) { clearTimeout(this.loadingBudgetTimer); this.loadingBudgetTimer = null; }
  }

  /**
   * The spinner has run past its budget with no data. Resolve to a truthful,
   * non-animated state: "waiting on API key" when this panel needs a key that is
   * absent, otherwise "source unreachable" with a Retry affordance. Subclasses
   * with a bespoke honest state may override.
   */
  protected resolveStalledLoad(): void {
 let featureAvailable = true;
 if (this.requiredFeature !== null) {
 try { featureAvailable = isFeatureAvailable(this.requiredFeature); } catch { featureAvailable = true; }
 }
 const resolution = decideStalledResolution({
 hasPendingContent: this.pendingContentHtml !== null,
 requiresFeature: this.requiredFeature !== null,
 featureAvailable,
 });
 if (resolution === 'waiting-on-key') { this.showConfigError(t('common.waitingOnKey')); return; }
 if (resolution === 'unreachable') { this.showUnreachable(); }
  }

  /** Static "source unreachable" state with a Retry button — no animation. */
  public showUnreachable(message = t('common.sourceUnreachable')): void {
 this.clearLoadingBudget();
 try { getPanelHealthRegistry().recordError(this.panelId, message); } catch { /* diagnostics optional */ }
 replaceChildren(this.content,
 h('div', { className: 'panel-state panel-state-unreachable' },
 h('div', { className: 'panel-state-text' }, message),
 h('button', {
 type: 'button',
 className: 'panel-state-retry',
 onClick: () => this.retryLoad(),
 }, t('common.retry')),
 ),
 );
 this.invalidateContentCache();
  }

  /** Re-enter loading and ask the data layer to refetch this panel's source. */
  protected retryLoad(): void {
 this.showLoading();
 try {
 document.dispatchEvent(new CustomEvent('cb:panel-retry', { detail: { panelId: this.panelId } }));
 } catch { /* dispatch is best-effort */ }
  }

  public showConfigError(message: string): void {
 this.clearLoadingBudget();
 const msgEl = h('div', { className: 'config-error-message' }, message);
 if (isDesktopRuntime()) {
 msgEl.append(
 h('button', {
 type: 'button',
 className: 'config-error-settings-btn',
 onClick: () => void invokeTauri<void>('open_settings_window_command').catch(() => {}),
 }, t('components.panel.openSettings')),
 );
 }
 replaceChildren(this.content, msgEl);
 this.invalidateContentCache();
  }

  public setCount(count: number): void {
 if (this.countEl) {
 this.countEl.textContent = count.toString();
 }
  }

  public setErrorState(hasError: boolean, tooltip?: string): void {
 this.header.classList.toggle('panel-header-error', hasError);
 if (tooltip) {
 this.header.title = tooltip;
 } else {
 this.header.removeAttribute('title');
 }
  }

  protected setAiSummaryEnabled(enabled: boolean): void {
 if (!this.aiBtnEl) return;
 this.aiBtnEl.hidden = !enabled;
 this.aiBtnEl.toggleAttribute('disabled', !enabled);
 this.aiBtnEl.setAttribute('aria-hidden', enabled ? 'false' : 'true');
 if (!enabled && this.aiSummaryOverlay) {
   this.aiSummaryOverlay.remove();
   this.aiSummaryOverlay = null;
   this.aiBtnEl.classList.remove('panel-ai-btn--active');
 }
  }

  public setContent(html: string, onRendered?: () => void): void {
 if (this.baseDestroyed) return;
 // No-op detection uses only cached strings — avoid reading innerHTML, which
 // forces a full subtree serialization every call.
 if (this.pendingContentHtml === html) { this.noteRenderRefresh(); return; }
 if (this.pendingContentHtml === null && this.lastAppliedContentHtml === html) { this.noteRenderRefresh(); return; }

 this.pendingContentHtml = html;
 this.pendingOnRendered = onRendered ?? null;

 // Panel is off-screen or app is backgrounded — cache the new HTML but do
 // NOT start the debounce timer. The IntersectionObserver / visibilitychange
 // handler will queue the flush when the panel becomes renderable again.
 if (!this.panelIntersecting || !Panel.appVisible) return;

 if (this.contentDebounceTimer) {
 clearTimeout(this.contentDebounceTimer);
 }

 this.contentDebounceTimer = setTimeout(() => {
 if (this.pendingContentHtml !== null) {
 this.setContentImmediate(this.pendingContentHtml);
 }
 }, this.contentDebounceMs);
  }

  protected captureContentFocus?(): (() => void) | undefined;

  protected renderUpdatesData(): boolean {
 return true;
  }

  protected discardPendingContent(): void {
 if (this.contentDebounceTimer !== null) clearTimeout(this.contentDebounceTimer);
 this.contentDebounceTimer = null;
 this.pendingContentHtml = null;
 this.pendingOnRendered = null;
  }

  protected recordContentRendered(hasContent: boolean): void {
 this.clearLoadingBudget();
 const updatesData = this.renderUpdatesData();
 if (updatesData) this.markFresh();
 try { getPanelHealthRegistry().recordRender(this.panelId, { hadData: updatesData && hasContent }); } catch { /* diagnostics optional */ }
  }

  private setContentImmediate(html: string): void {
 if (this.contentDebounceTimer) {
 clearTimeout(this.contentDebounceTimer);
 this.contentDebounceTimer = null;
 }

 this.pendingContentHtml = null;
 if (this.lastAppliedContentHtml === html) {
 this.pendingOnRendered = null;
 } else {
 // Crash-isolate the DOM write so a malformed string from one panel subclass
 // (bad escaping, oversized attribute, CSP blocker) can't abort the debounce
 // timer. On failure we swap in a minimal error card and mark the cache so
 // subsequent identical writes are skipped.
 try {
 const restoreFocus = this.captureContentFocus?.();
 this.content.innerHTML = html;
 restoreFocus?.();
 this.lastAppliedContentHtml = html;
 this.recordContentRendered(html.trim().length > 0);
 const cb = this.pendingOnRendered;
 this.pendingOnRendered = null;
 cb?.();
 } catch (error) {
 // eslint-disable-next-line no-console
 console.warn(`[Panel ${this.panelId}] setContent failed:`, error);
 try { getPanelHealthRegistry().recordError(this.panelId, error instanceof Error ? error.message : String(error)); } catch { /* diagnostics optional */ }
 this.pendingOnRendered = null;
 this.renderErrorFallback(error instanceof Error ? error.message : String(error));
 }
 }
  }

  private renderErrorFallback(message: string): void {
 const safe = message.replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c] ?? c));
 const fallback = `<div class="panel-error-fallback" role="alert">
 <div class="panel-error-fallback-icon">⚠</div>
 <div class="panel-error-fallback-text">This panel failed to render.<br><small>${safe}</small></div>
 </div>`;
 try {
 this.content.innerHTML = fallback;
 this.lastAppliedContentHtml = fallback;
 } catch {
 // DOM truly hostile — give up silently rather than cascade the crash.
 }
  }

  /**
   * Clear the cached last-applied-HTML so the next setContent() call is forced
   * to write to the DOM even if it would otherwise be a no-op. Subclasses that
   * mutate this.content directly (innerHTML, replaceChildren, append) should
   * call this afterwards so the cache does not mask a real update.
   */
  protected invalidateContentCache(): void {
 this.lastAppliedContentHtml = '';
  }

  /** Mark the panel as freshly updated — flashes the content and resets the heartbeat. */
  private noteDataUpdate(): void {
 this.lastTickAt = Date.now();
 try { getPanelHealthRegistry().recordDataUpdate(this.panelId); } catch { /* diagnostics optional */ }
 this.updateHeartbeat();
  }

  private noteRenderRefresh(): void {
 this.lastTickAt = Date.now();
 try { getPanelHealthRegistry().recordRender(this.panelId); } catch { /* diagnostics optional */ }
 this.updateHeartbeat();
  }

  public markFresh(): void {
 this.noteDataUpdate();
 this.content.classList.remove('panel-fresh-flash');
 // Re-add the class on the next animation frame instead of forcing a
 // synchronous layout flush with `void offsetWidth`. The 1-frame (~16 ms)
 // delay is imperceptible but avoids serialising the full-grid layout on
 // every content write across all 473 panel instances.
 // Store the RAF id so destroy() can cancel it and avoid a post-destroy
 // class mutation on a detached element.
 if (this.freshFlashRafId !== null) cancelAnimationFrame(this.freshFlashRafId);
 this.freshFlashRafId = requestAnimationFrame(() => {
 this.freshFlashRafId = null;
 this.content.classList.add('panel-fresh-flash');
 });
  }

  /** Render the LLM-generated narrative line above content. */
  public setNarrative(text: string): void {
 if (!this.narrativeEl) return;
 if (!text) {
 this.narrativeEl.style.display = 'none';
 this.narrativeEl.textContent = '';
 return;
 }
 this.narrativeEl.textContent = text;
 this.narrativeEl.style.display = '';
  }

  private updateHeartbeat(): void {
 if (!this.heartbeatEl || !this.heartbeatTextEl) return;
 if (this.lastTickAt === 0) {
 // Only write if the text isn't already the placeholder.
 if (this.heartbeatTextEl.textContent !== '—') this.heartbeatTextEl.textContent = '—';
 return;
 }
 const ago = Math.max(0, Math.round((Date.now() - this.lastTickAt) / 1000));
 // "45m", "3h 20m", "5d 7h" — never a raw unit dump like "120h".
 const label = ago < 60 ? `${ago}s` : formatDurationMinutes(ago / 60);
 // Only mutate the DOM when the label actually changes to avoid triggering
 // unnecessary text layout on every 5-second heartbeat tick.
 if (this.heartbeatTextEl.textContent !== label) this.heartbeatTextEl.textContent = label;
 // Only call classList.toggle when stale state transitions — each toggle that
 // changes a class invalidates styles for that element.
 const isStale = ago > 300;
 const isVeryStale = ago > 1800;
 if (isStale !== this.lastHeartbeatStale) {
 this.heartbeatEl.classList.toggle('stale', isStale);
 this.lastHeartbeatStale = isStale;
 }
 if (isVeryStale !== this.lastHeartbeatVeryStale) {
 this.heartbeatEl.classList.toggle('very-stale', isVeryStale);
 this.lastHeartbeatVeryStale = isVeryStale;
 }
  }

  /**
   * Set up an IntersectionObserver so that panels outside the viewport skip
   * DOM writes while off-screen. When a panel scrolls back into view any
   * pending HTML is flushed immediately via the normal debounce path.
   * The 200 px rootMargin means rendering starts just before the panel is
   * fully visible, avoiding a blank flash on scroll-in.
   */
  private setupVisibilityTracking(): void {
 if (typeof IntersectionObserver === 'undefined') {
   try { getPanelHealthRegistry().setVisible(this.panelId, true); } catch { /* diagnostics optional */ }
   return;
 }
 this.intersectionObserver = new IntersectionObserver(
 (entries) => {
 if (this.presentationRefreshPolicy === 'visible-only' && this.baseDestroyed) return;
 const entry = entries[entries.length - 1];
 if (!entry) return;
 const wasHidden = !this.panelIntersecting;
 this.panelIntersecting = entry.isIntersecting;
 this.hasIntersectionObservation = true;
 try { getPanelHealthRegistry().setVisible(this.panelId, this.panelIntersecting); } catch { /* diagnostics optional */ }
 // Pause CSS animations (loading spinners, pulse dots) on off-screen panels.
 // The render-gate already skips their JS re-renders, but WebKit keeps
 // advancing their CSS animations and recomputing the compositing overlap
 // map every frame — the dominant idle-CPU cost with ~185 panels. The class
 // drives `animation-play-state: paused` in CSS; animations resume on
 // scroll-in. See .panel-offscreen in main.css.
 this.element.classList.toggle('panel-offscreen', !this.panelIntersecting);
 if (this.panelIntersecting && wasHidden) {
 this.flushPendingIfVisible();
 }
 if (this.presentationRefreshPolicy === 'visible-only') {
 this.flushPendingPresentationRefresh();
 } else if (this.panelIntersecting && wasHidden) {
 // Run the render that was skipped while off-screen (latest wins).
 const pending = this.pendingVisibleRender;
 this.pendingVisibleRender = null;
 if (pending) { try { pending(); } catch { /* isolate */ } }
 }
 },
 { rootMargin: '200px 0px' },
 );
 this.intersectionObserver.observe(this.element);
  }

  /** True when the panel is in (or near) the viewport AND the app is foregrounded. */
  protected isPanelInView(): boolean {
 return this.panelIntersecting && Panel.appVisible;
  }

  private pendingVisibleRender: (() => void) | null = null;

  /**
   * Gate render WORK on visibility. When the panel is on-screen, `render` runs
   * now; when off-screen, it is skipped (data ingestion keeps flowing into the
   * panel's state) and the LATEST render runs once when the panel scrolls back
   * into view. Timer/interval-driven renders should route through this so a
   * dashboard of ~185 panels doesn't rebuild HTML for panels nobody is looking
   * at (the idle-CPU driver).
   */
  protected renderWhenVisible(render: () => void): void {
 if (this.presentationRefreshPolicy === 'visible-only') {
 if (this.baseDestroyed) return;
 if (!this.canRefreshPresentation()) {
 this.pendingVisibleRender = render;
 return;
 }
 this.pendingVisibleRender = null;
 render();
 return;
 }
 if (this.isPanelInView()) { render(); return; }
 this.pendingVisibleRender = render;
  }

  private canRefreshPresentation(): boolean {
 return !this.baseDestroyed
   && document.visibilityState !== 'hidden'
   && !this.element.classList.contains('hidden')
   && (this.intersectionObserver === null || (this.hasIntersectionObservation && this.panelIntersecting));
  }

  private flushPendingPresentationRefresh(): void {
 if (this.presentationRefreshPolicy !== 'visible-only' || !this.canRefreshPresentation()) return;
 const pending = this.pendingVisibleRender;
 this.pendingVisibleRender = null;
 if (pending) { try { pending(); } catch { /* isolate */ } }
  }

  /** Queue the debounce for any HTML that accumulated while the panel was
   *  off-screen, provided the app is also foregrounded. */
  private flushPendingIfVisible(): void {
 if (!this.panelIntersecting || !Panel.appVisible) return;
 if (this.pendingContentHtml === null) return;
 if (this.contentDebounceTimer) clearTimeout(this.contentDebounceTimer);
 this.contentDebounceTimer = setTimeout(() => {
 if (this.pendingContentHtml !== null) this.setContentImmediate(this.pendingContentHtml);
 }, this.contentDebounceMs);
  }

  private static startHeartbeatTicker(): void {
 if (Panel.tickerStarted) return;
 Panel.tickerStarted = true;
 Panel.heartbeatTickerId = window.setInterval(() => {
 for (const p of Panel.instances) p.updateHeartbeat();
 }, 5000) as unknown as ReturnType<typeof setInterval>;
 // Pause DOM writes when the whole app is backgrounded; flush when it returns.
 if (typeof document !== 'undefined') {
 Panel._visibilityHandler = () => {
 Panel.appVisible = document.visibilityState !== 'hidden';
 try {
   const registry = getPanelHealthRegistry();
   for (const p of Panel.instances) {
     const visible = Panel.appVisible && p.panelIntersecting;
     registry.setVisible(p.panelId, visible);
   }
 } catch { /* diagnostics optional */ }
 if (Panel.appVisible) {
 // Flush panels that are currently on-screen immediately.
 // Off-screen panels that were suppressed while hidden will be flushed by
 // the IntersectionObserver when they scroll into view.  However if a
 // panel scrolled out of view while the app was backgrounded the observer
 // won't re-fire on foreground — so also queue a deferred flush for those
 // so they're ready the moment the user scrolls to them.
 for (const p of Panel.instances) {
 p.flushPendingPresentationRefresh();
 if (p.panelIntersecting) {
 p.flushPendingIfVisible();
 } else if (p.pendingContentHtml !== null) {
 // Off-screen with stale content: queue a low-priority debounce so
 // the content is written before the user can scroll to the panel.
 if (p.contentDebounceTimer) clearTimeout(p.contentDebounceTimer);
 p.contentDebounceTimer = setTimeout(() => {
 if (p.pendingContentHtml !== null) p.setContentImmediate(p.pendingContentHtml);
 }, 500);
 }
 }
 }
 };
 document.addEventListener('visibilitychange', Panel._visibilityHandler);
 Panel._narrativeHandler = (ev: Event) => {
 const detail = (ev as CustomEvent<{ panelId: string; text: string }>).detail;
 if (!detail) return;
 for (const p of Panel.instances) {
 if (p.panelId === detail.panelId) p.setNarrative(detail.text);
 }
 };
 document.addEventListener('cb:panel-narrative', Panel._narrativeHandler);
 }
  }

  public static stopHeartbeatTicker(): void {
 if (Panel.heartbeatTickerId !== null) {
 clearInterval(Panel.heartbeatTickerId);
 Panel.heartbeatTickerId = null;
 Panel.tickerStarted = false;
 }
 if (Panel._visibilityHandler) {
 document.removeEventListener('visibilitychange', Panel._visibilityHandler);
 Panel._visibilityHandler = null;
 }
 if (Panel._narrativeHandler) {
 document.removeEventListener('cb:panel-narrative', Panel._narrativeHandler);
 Panel._narrativeHandler = null;
 }
  }

  public show(): void {
 this.element.classList.remove('hidden');
 this.flushPendingPresentationRefresh();
  }

  public hide(): void {
 this.element.classList.add('hidden');
  }

  public toggle(visible: boolean): void {
 if (visible) this.show();
 else this.hide();
  }

  /**
 * Update the "new items" badge
 * @param count Number of new items (0 hides badge)
 * @param pulse Whether to pulse the badge (for important updates)
 */
  public setNewBadge(count: number, pulse = false): void {
 if (!this.newBadgeEl) return;

 if (count <= 0) {
 this.newBadgeEl.style.display = 'none';
 this.newBadgeEl.classList.remove('pulse');
 this.element.classList.remove('has-new');
 return;
 }

 this.newBadgeEl.textContent = count > 99 ? '99+' : `${count} ${t('common.new')}`;
 this.newBadgeEl.style.display = 'inline-flex';
 this.element.classList.add('has-new');

 this.newBadgeEl.classList.toggle('pulse', pulse);
  }

  /**
 * Clear the new items badge
 */
  public clearNewBadge(): void {
 this.setNewBadge(0);
  }

  /**
 * Get the panel ID
 */
  public getId(): string {
 return this.panelId;
  }

  /**
 * Reset panel height to default
 */
  public resetHeight(): void {
 this.element.classList.remove('resized', 'span-1', 'span-2', 'span-3', 'span-4');
 const spans = loadPanelSpans();
 delete spans[this.panelId];
 safeSetItem(PANEL_SPANS_KEY, JSON.stringify(spans));
  }

  public resetWidth(): void {
 clearColSpanClass(this.element);
 clearPanelColSpan(this.panelId);
  }

  protected get signal(): AbortSignal {
 return this.abortController.signal;
  }

  protected isAbortError(error: unknown): boolean {
 return error instanceof DOMException && error.name === 'AbortError';
  }

  /**
 * Extract readable text lines from the panel's current content for AI summarization.
 * Strips UI chrome, keeps only meaningful lines (≥ 20 chars, not pure numbers).
 */
  private _extractSummaryText(): string[] {
 const raw = this.content.textContent || '';
 return raw
 .split(/[\n\r]+/)
 .map(l => l.trim())
 .filter(l => l.length >= 20 && !/^[\d\s%$.,±+\-:]+$/.test(l))
 .slice(0, 20);
  }

  private focusSummaryControl(control: HTMLElement): void {
 if (this.baseDestroyed || !control.isConnected || !this.element.contains(control)) return;
 if (control.closest('[hidden], .hidden, [inert], [aria-hidden="true"]') || control.matches(':disabled')) return;
 if (control.checkVisibility?.({ checkVisibilityCSS: true }) === false) return;
 control.focus({ preventScroll: true });
  }

  private dismissSummary(overlay: HTMLElement, triggerBtn: HTMLElement): void {
 if (this.aiSummaryOverlay !== overlay) return;
 const ownedFocus = overlay.contains(document.activeElement);
 this.aiSummaryOverlay = null;
 triggerBtn.classList.remove('panel-ai-btn--active');
 overlay.remove();
 if (ownedFocus && !this.aiSummaryOverlay && document.activeElement === document.body) {
 this.focusSummaryControl(triggerBtn);
 }
  }

  private createSummaryClose(overlay: HTMLElement, triggerBtn: HTMLElement): HTMLElement {
 return h('button', {
 className: 'panel-ai-close',
 onKeyDown: preventSummaryRepeat,
 'aria-label': 'Close AI summary',
 onClick: () => this.dismissSummary(overlay, triggerBtn),
 }, '×');
  }

  /** Run the AI summary flow: show overlay, call summarization service, display result. */
  private async _runAiSummary(triggerBtn: HTMLElement): Promise<void> {
 // Remove any existing overlay first (toggle behaviour)
 if (this.aiSummaryOverlay) {
 this.dismissSummary(this.aiSummaryOverlay, triggerBtn);
 return;
 }

 const lines = this._extractSummaryText();
 if (lines.length === 0) {
 // Nothing to summarize yet
 triggerBtn.classList.add('panel-ai-btn--no-data');
 setTimeout(() => triggerBtn.classList.remove('panel-ai-btn--no-data'), 1200);
 return;
 }

 // Build overlay
 const overlay = h('div', { className: 'panel-ai-overlay panel-ai-overlay--loading' });
 overlay.innerHTML = '<span class="panel-ai-spinner"></span> Generating AI summary…';
 this.element.append(overlay);
 this.aiSummaryOverlay = overlay;
 triggerBtn.classList.add('panel-ai-btn--active');
 triggerBtn.setAttribute('disabled', '');

 const resetOnFailure = () => this.dismissSummary(overlay, triggerBtn);

 try {
 // ── Step 1: Try Ollama streaming ──────────────────────────────────────
 let ollamaSkipped = false;
 try {
 const streamResp = await fetch(`${getApiBaseUrl()}/api/ollama-stream`, {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify({ headlines: lines, mode: 'brief', geoContext: this.panelId, lang: 'en' }),
 signal: this.abortController.signal,
 });

 if (this.aiSummaryOverlay !== overlay) return;
 const ct = streamResp.headers.get('content-type') ?? '';
 if (ct.includes('text/event-stream')) {
 // Streaming path — takes over the overlay; returns when complete/stopped
 await this._runStreamingDisplay(streamResp, overlay, triggerBtn);
 return;
 }
 // Non-SSE JSON response — check if Ollama is simply not configured
 const data = await streamResp.json() as { skipped?: boolean };
 ollamaSkipped = !!(data && typeof data === 'object' && data.skipped);
 if (!ollamaSkipped) {
 resetOnFailure();
 return;
 }
 } catch (error) {
 if (this.isAbortError(error)) { resetOnFailure(); return; }
 // Network error reaching sidecar → fall through to chain
 ollamaSkipped = true;
 }

 // ── Step 2: Non-streaming fallback (full provider chain) ──────────────
 if (this.aiSummaryOverlay !== overlay) return;
 const result = await generateSummary(lines, undefined, this.panelId);
 if (this.aiSummaryOverlay !== overlay) return;
 overlay.classList.remove('panel-ai-overlay--loading');

 if (result?.summary) {
 const providerLabel = result.cached ? 'cached' : result.provider;
 overlay.innerHTML = '';
 overlay.append(
 h('div', { className: 'panel-ai-result' },
 h('div', { className: 'panel-ai-result-header' },
 h('span', { className: 'panel-ai-provider' }, `AI · ${providerLabel}`),
 this.createSummaryClose(overlay, triggerBtn),
 ),
 h('p', { className: 'panel-ai-text' }, result.summary),
 ),
 );
 } else {
 resetOnFailure();
 }
 } catch {
 resetOnFailure();
 } finally {
 if (!triggerBtn.hidden && (!this.aiSummaryOverlay || this.aiSummaryOverlay === overlay)) {
 triggerBtn.removeAttribute('disabled');
 }
 }
  }

  /**
 * Consume an Ollama SSE stream and render tokens progressively (typewriter effect).
 * Replaces the loading overlay with a live text area + "Stop" button.
 */
  private async _runStreamingDisplay(
 streamResp: Response,
 overlay: HTMLElement,
 triggerBtn: HTMLElement,
  ): Promise<void> {
 overlay.classList.remove('panel-ai-overlay--loading');

 const textEl = document.createElement('p');
 textEl.className = 'panel-ai-text panel-ai-text--streaming';

 // Keep a ref so the stop button can cancel the reader
 let readerRef: ReadableStreamDefaultReader<Uint8Array> | null = null;

 const stopBtn = h('button', {
 className: 'panel-ai-stop',
 onKeyDown: preventSummaryRepeat,
 onClick: () => { try { void readerRef?.cancel().catch(() => undefined); } catch { /* ignore */ } },
 }, '■ Stop');

 const providerSpan = h('span', { className: 'panel-ai-provider' }, 'AI · ollama ⋯');
 const headerEl = h('div', { className: 'panel-ai-result-header' }, providerSpan, stopBtn);
 overlay.innerHTML = '';
 overlay.append(h('div', { className: 'panel-ai-result' }, headerEl, textEl));

 let accumulated = '';
 const reader = (streamResp.body as ReadableStream<Uint8Array>).getReader();
 readerRef = reader;
 const decoder = new TextDecoder();
 let sseBuffer = '';

 try {
 outer: while (true) {
 const { done, value } = await reader.read();
 if (this.aiSummaryOverlay !== overlay) return;
 if (done) break;
 sseBuffer += decoder.decode(value, { stream: true });
 const parts = sseBuffer.split('\n\n');
 sseBuffer = parts.pop() ?? '';

 for (const part of parts) {
 for (const line of part.split('\n')) {
 if (!line.startsWith('data: ')) continue;
 const payload = line.slice(6).trim();
 if (payload === '[DONE]') break outer;
 try {
 const chunk = JSON.parse(payload) as { token?: string; error?: string };
 if (chunk.error) throw new Error(chunk.error);
 if (chunk.token) {
 accumulated += chunk.token;
 textEl.textContent = accumulated;
 // 20ms micro-pause every ~15 chars for natural typewriter pacing
 if (accumulated.length % 15 === 0) {
 await new Promise<void>(r => setTimeout(r, 20));
 }
 }
 } catch (error) {
 if (error instanceof SyntaxError) continue;
 throw error;
 }
 }
 }
 }
 } catch {
 // Stream error or reader cancelled by stop button — keep whatever was accumulated
 } finally {
 readerRef = null;
 try { void reader.cancel().catch(() => undefined); } catch { /* ignore */ }
 }

 if (this.aiSummaryOverlay !== overlay) return;
 if (!accumulated.trim()) {
 if (!triggerBtn.hidden) triggerBtn.removeAttribute('disabled');
 this.dismissSummary(overlay, triggerBtn);
 return;
 }
 // Replace stop button with close button once generation is done/stopped
 providerSpan.textContent = 'AI · ollama';
 textEl.classList.remove('panel-ai-text--streaming');
 const closeBtn = this.createSummaryClose(overlay, triggerBtn);
 const ownedFocus = document.activeElement === stopBtn;
 stopBtn.replaceWith(closeBtn);
 if (ownedFocus && this.aiSummaryOverlay === overlay && document.activeElement === document.body) {
 this.focusSummaryControl(closeBtn);
 }
  }

  public destroy(): void {
 if (this.baseDestroyed) return;
 this.baseDestroyed = true;
 if (this.presentationRefreshPolicy === 'visible-only') this.pendingVisibleRender = null;
 try { getPanelHealthRegistry().recordUnmount(this.panelId); } catch { /* diagnostics optional */ }
 Panel.instances.delete(this);
 if (Panel.instances.size === 0) Panel.stopHeartbeatTicker();
 this.intersectionObserver?.disconnect();
 this.intersectionObserver = null;
 if (this.freshFlashRafId !== null) {
 cancelAnimationFrame(this.freshFlashRafId);
 this.freshFlashRafId = null;
 }
 this.abortController.abort();
 if (this.aiSummaryOverlay) {
 this.aiSummaryOverlay.remove();
 this.aiSummaryOverlay = null;
 }
 if (this.colSpanReconcileRaf !== null) {
 cancelAnimationFrame(this.colSpanReconcileRaf);
 this.colSpanReconcileRaf = null;
 }
 if (this.contentDebounceTimer) {
 clearTimeout(this.contentDebounceTimer);
 this.contentDebounceTimer = null;
 }
 this.clearLoadingBudget();
 this.pendingContentHtml = null;
 this.lastAppliedContentHtml = '';

 if (this.infoBtnHandler && this.infoBtnEl) {
 this.infoBtnEl.removeEventListener('click', this.infoBtnHandler);
 this.infoBtnHandler = null;
 this.infoBtnEl = null;
 }
 if (this.aiBtnHandler && this.aiBtnEl) {
 this.aiBtnEl.removeEventListener('click', this.aiBtnHandler);
 this.aiBtnHandler = null;
 this.aiBtnEl = null;
 }
 if (this.tooltipCloseHandler) {
 this.tooltipCloseHandler();
 this.tooltipCloseHandler = null;
 }
 this.removeRowTouchDocumentListeners();
 if (this.onTouchMove) {
 this.onTouchMove = null;
 }
 if (this.onTouchEnd) {
 this.onTouchEnd = null;
 }
 if (this.onTouchCancel) {
 this.onTouchCancel = null;
 }
 if (this.onDocMouseUp) {
 document.removeEventListener('mouseup', this.onDocMouseUp);
 this.onDocMouseUp = null;
 }
 if (this.onRowMouseMove) {
 document.removeEventListener('mousemove', this.onRowMouseMove);
 this.onRowMouseMove = null;
 }
 if (this.onRowMouseUp) {
 document.removeEventListener('mouseup', this.onRowMouseUp);
 this.onRowMouseUp = null;
 }
 if (this.onRowWindowBlur) {
 window.removeEventListener('blur', this.onRowWindowBlur);
 this.onRowWindowBlur = null;
 }
 if (this.onColMouseMove) {
 document.removeEventListener('mousemove', this.onColMouseMove);
 this.onColMouseMove = null;
 }
 if (this.onColMouseUp) {
 document.removeEventListener('mouseup', this.onColMouseUp);
 this.onColMouseUp = null;
 }
 if (this.onColWindowBlur) {
 window.removeEventListener('blur', this.onColWindowBlur);
 this.onColWindowBlur = null;
 }
 this.removeColTouchDocumentListeners();
 if (this.onColTouchMove) {
 this.onColTouchMove = null;
 }
 if (this.onColTouchEnd) {
 this.onColTouchEnd = null;
 }
 if (this.onColTouchCancel) {
 this.onColTouchCancel = null;
 }
 this.element.classList.remove('resizing', 'col-resizing');
 delete this.element.dataset.resizing;
 document.body.classList.remove('panel-resize-active');
  }

  /** Reusable standard panel header (rescued from PR #64).
   *  Returns a DOM node panels can attach to their content area when
   *  they want a consistent title + subtitle + freshness dot layout.
   *  Title falls back to the `.panel-title` text already rendered by
   *  the Panel constructor. */
  protected buildStandardHeader(opts: {
 title?: string;
 subtitle?: string;
 freshness?: { dotColor?: string; label?: string };
 rightSlot?: HTMLElement;
  }): HTMLElement {
 const header = document.createElement('div');
 header.className = 'cb-panel-header';
 header.style.cssText = `
      display: flex; justify-content: space-between; align-items: flex-start;
      padding: var(--space-3) var(--space-4);
    `;
 const left = document.createElement('div');
 const title = document.createElement('div');
 title.style.cssText = `
      font-size: var(--text-base); font-weight: var(--fw-semibold);
      color: #e5e5e5; letter-spacing: -0.01em;
    `;
 const renderedTitle = this.element.querySelector('.panel-title')?.textContent ?? '';
 title.textContent = opts.title ?? renderedTitle;
 left.append(title);
 if (opts.subtitle) {
 const sub = document.createElement('div');
 sub.style.cssText = 'font-size: var(--text-xs); color: #666; margin-top: 2px;';
 sub.textContent = opts.subtitle;
 left.append(sub);
 }
 header.append(left);
 if (opts.freshness) {
 const right = document.createElement('div');
 right.style.cssText = 'display: flex; align-items: center; gap: 4px;';
 const dot = document.createElement('div');
 dot.style.cssText = `width: 6px; height: 6px; border-radius: 50%; background: ${opts.freshness.dotColor ?? '#22c55e'};`;
 right.append(dot);
 const label = document.createElement('span');
 label.style.cssText = 'font-size: var(--text-2xs); color: #666;';
 label.textContent = opts.freshness.label ?? '';
 right.append(label);
 header.append(right);
 } else if (opts.rightSlot) {
 header.append(opts.rightSlot);
 }
 return header;
  }
}

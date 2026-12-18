/**
 * GlobeSwimlane — multi-lane temporal timeline overlay for God's Eye 4D mode.
 *
 * DOM-based overlay (no Cesium primitives). Receives event blocks from
 * GlobeDataManager and broadcasts time-scrub / event-click / lane-toggle
 * intents back to the orchestrator (Globe4DManager).
 *
 * Spec: docs/superpowers/specs/2026-04-13-gods-eye-4d-design.md
 * Plan: docs/superpowers/plans/2026-04-13-gods-eye-4d.md (Task 4)
 */

import type { EventBlock } from '@/components/GlobeDataManager';
import { replaceNonemptyAngleSpans } from '@/utils/angle-span-text';

interface LaneConfig {
  key: EventBlock['category'];
  label: string;
  color: string;
}

type BlockKey = string | symbol;

interface VisibleBlock {
  el: HTMLButtonElement;
  block: EventBlock;
}

const eventTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function eventLabel(block: EventBlock): string {
  const name = replaceNonemptyAngleSpans(block.name).replace(/\s+/g, ' ').trim() || block.layerName || block.category;
  const date = new Date(block.startMs);
  const time = Number.isFinite(date.getTime()) ? eventTime.format(date) : 'Time unavailable';
  return `${name.slice(0, 120)} — ${block.isForecast ? 'Forecast, ' : ''}${time}`;
}

const LANES: readonly LaneConfig[] = [
  { key: 'conflicts', label: 'CONFLICTS', color: '#ff3333' },
  { key: 'disasters', label: 'DISASTERS', color: '#ffa500' },
  { key: 'military',  label: 'MILITARY',  color: '#00c8ff' },
  { key: 'seismic',   label: 'SEISMIC',   color: '#ffc800' },
  { key: 'cyber',     label: 'CYBER',     color: '#00ffaa' },
  { key: 'weather',   label: 'WEATHER',   color: '#8682ff' },
] as const;

const ZOOM_PRESETS: readonly { key: string; ms: number }[] = [
  { key: '1h',  ms: 3_600_000 },
  { key: '6h',  ms: 21_600_000 },
  { key: '24h', ms: 86_400_000 },
  { key: '7d',  ms: 604_800_000 },
  { key: '30d', ms: 2_592_000_000 },
] as const;

const DEFAULT_ZOOM_KEY = '24h';
const PAST_RATIO = 0.58; // 58% of viewport is past, 42% future

export class GlobeSwimlane {
  private container: HTMLElement;
  private root: HTMLElement | null = null;
  private lanesContainer: HTMLElement | null = null;
  private collapseButton: HTMLButtonElement | null = null;
  private tooltip: HTMLElement | null = null;
  private collapsed = false;
  private zoomKey = DEFAULT_ZOOM_KEY;
  private zoomMs = ZOOM_PRESETS.find(z => z.key === DEFAULT_ZOOM_KEY)?.ms ?? 86_400_000;
  private nowMs = Date.now();
  private blocks: { key: BlockKey; block: EventBlock }[] = [];
  private visible = new Map<BlockKey, VisibleBlock>();
  private heldSpace: HTMLElement | null = null;
  private hovered: VisibleBlock | null = null;
  private endScrubDrag: (() => void) | null = null;
  private zoomPills = new Map<string, HTMLElement>();
  private laneTrackEls = new Map<EventBlock['category'], HTMLElement>();
  private laneLabels = new Map<EventBlock['category'], HTMLElement>();

  private onTimeChangeCb: ((ms: number) => void) | null = null;
  private onEventClickCb: ((block: EventBlock) => void) | null = null;
  private onLaneToggleCb: ((category: EventBlock['category']) => void) | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  setOnTimeChange(cb: (ms: number) => void): void { this.onTimeChangeCb = cb; }
  setOnEventClick(cb: (block: EventBlock) => void): void { this.onEventClickCb = cb; }
  setOnLaneToggle(cb: (category: EventBlock['category']) => void): void { this.onLaneToggleCb = cb; }

  mount(): void {
    if (this.root) return; // idempotent
    this.root = document.createElement('div');
    this.buildHeader();
    this.buildLanes();
    this.syncCollapseState();
    this.buildTooltip();
    this.container.append(this.root);
    this.renderBlocks();
  }

  destroy(): void {
    this.endScrubDrag?.();
    this.hideTooltip();
    this.heldSpace = null;
    this.visible.clear();
    this.blocks = [];
    this.root?.remove();
    this.root = null;
    this.lanesContainer = null;
    this.collapseButton = null;
    this.tooltip?.remove();
    this.tooltip = null;
    this.zoomPills.clear();
    this.laneTrackEls.clear();
    this.laneLabels.clear();
  }

  updateBlocks(blocks: EventBlock[]): void {
    const counts = new Map<string, number>();
    this.blocks = blocks.map(block => {
      const { category, layerName, id } = block;
      if (!layerName || !id) return { key: Symbol(), block };
      const key = JSON.stringify([category, layerName, id]);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { key, block };
    });
    // Ambiguous identities must never carry a pending click to a different event.
    for (const item of this.blocks) {
      if (typeof item.key === 'string' && counts.get(item.key) !== 1) item.key = Symbol();
    }
    this.renderBlocks();
    if (this.hovered) this.updateTooltipText(this.hovered.block);
  }

  updateNow(ms: number): void {
    this.nowMs = ms;
    this.renderBlocks();
  }

  toggleCollapse(): void {
    this.collapsed = !this.collapsed;
    if (this.collapsed) {
      if (this.lanesContainer?.contains(document.activeElement)) this.collapseButton?.focus();
      this.endScrubDrag?.();
      this.hideTooltip();
    }
    this.syncCollapseState();
  }

  private syncCollapseState(): void {
    if (!this.root || !this.collapseButton) return;
    this.root.className = `ge-swimlane ${this.collapsed ? 'collapsed' : 'expanded'}`;
    const label = this.collapsed ? 'Expand swimlane' : 'Collapse swimlane';
    this.collapseButton.title = label;
    this.collapseButton.setAttribute('aria-label', label);
    this.collapseButton.setAttribute('aria-expanded', String(!this.collapsed));
    this.collapseButton.textContent = this.collapsed ? '▲' : '▼';
    if (this.lanesContainer) {
      this.lanesContainer.style.display = this.collapsed ? 'none' : '';
    }
  }

  zoomIn(): void {
    const idx = ZOOM_PRESETS.findIndex(z => z.key === this.zoomKey);
    const next = idx > 0 ? ZOOM_PRESETS[idx - 1] : undefined;
    if (next) this.setZoom(next.key);
  }

  zoomOut(): void {
    const idx = ZOOM_PRESETS.findIndex(z => z.key === this.zoomKey);
    const next = idx !== -1 && idx < ZOOM_PRESETS.length - 1 ? ZOOM_PRESETS[idx + 1] : undefined;
    if (next) this.setZoom(next.key);
  }

  get isCollapsed(): boolean { return this.collapsed; }
  get zoomLabel(): string { return this.zoomKey; }

  private setZoom(key: string): void {
    const preset = ZOOM_PRESETS.find(z => z.key === key);
    if (!preset) return;
    this.zoomKey = key;
    this.zoomMs = preset.ms;
    this.syncZoomPills();
    this.renderBlocks();
  }

  private syncZoomPills(): void {
    for (const [key, pill] of this.zoomPills) {
      const active = key === this.zoomKey;
      pill.classList.toggle('active', active);
      pill.setAttribute('aria-pressed', String(active));
    }
  }

  private buildHeader(): void {
    if (!this.root) return;
    const header = document.createElement('div');
    header.className = 'ge-swimlane-header';

    const left = document.createElement('div');
    left.className = 'ge-swimlane-header-left';
    const title = document.createElement('div');
    title.className = 'ge-swimlane-title';
    title.textContent = '4D TIMELINE';
    const zoomGroup = document.createElement('div');
    zoomGroup.className = 'ge-pill-group';
    for (const preset of ZOOM_PRESETS) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'ge-pill';
      pill.textContent = preset.key;
      pill.addEventListener('click', () => this.setZoom(preset.key));
      zoomGroup.append(pill);
      this.zoomPills.set(preset.key, pill);
    }
    this.syncZoomPills();
    left.append(title, zoomGroup);

    const right = document.createElement('div');
    right.className = 'ge-swimlane-controls';
    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'ge-pill';
    this.collapseButton = collapseBtn;
    collapseBtn.addEventListener('click', () => this.toggleCollapse());
    right.append(collapseBtn);

    header.append(left, right);
    this.root.append(header);
  }

  private buildLanes(): void {
    if (!this.root) return;
    this.lanesContainer = document.createElement('div');
    this.lanesContainer.className = 'ge-swimlane-lanes';

    const nowRail = document.createElement('div');
    nowRail.className = 'ge-now-rail';
    const nowLine = document.createElement('div');
    nowLine.className = 'ge-now-line';
    nowLine.title = 'Drag to scrub time';
    nowLine.style.left = `${PAST_RATIO * 100}%`;
    const nowLabel = document.createElement('div');
    nowLabel.className = 'ge-now-label';
    nowLabel.textContent = 'NOW';
    nowLine.append(nowLabel);
    nowRail.append(nowLine);
    this.lanesContainer.append(nowRail);

    nowLine.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || document.hidden || this.collapsed || !this.lanesContainer?.contains(nowLine)) return;
      const track = this.laneTrackEls.values().next().value;
      if (!track || track.getBoundingClientRect().width <= 0) return;
      e.preventDefault();
      this.beginScrubDrag(track);
    });

    for (const lane of LANES) {
      const row = document.createElement('div');
      row.className = `ge-lane ge-lane-${lane.key}`;
      row.style.setProperty('--ge-lane-color', lane.color);

      const label = document.createElement('div');
      label.className = 'ge-lane-label';
      label.textContent = lane.label;
      label.title = `Toggle ${lane.label.toLowerCase()} layer`;
      label.addEventListener('click', () => this.onLaneToggleCb?.(lane.key));
      this.laneLabels.set(lane.key, label);

      const track = document.createElement('div');
      track.className = 'ge-lane-track';
      track.setAttribute('role', 'toolbar');
      track.setAttribute('aria-label', `${lane.label} events`);
      track.addEventListener('focusin', e => {
        if (!(e.target instanceof HTMLElement)) return;
        const previous = track.querySelector<HTMLElement>('[tabindex="0"]');
        if (previous && previous !== e.target) previous.tabIndex = -1;
        e.target.tabIndex = 0;
        this.updateFocusCue(track, e.target);
      });
      track.addEventListener('keydown', e => this.navigateEvents(e, lane.key));
      track.addEventListener('keyup', e => {
        if (e.key === ' ') this.heldSpace = null;
      });
      track.addEventListener('focusout', () => { this.heldSpace = null; });
      this.laneTrackEls.set(lane.key, track);

      row.append(label, track);
      this.lanesContainer.append(row);
    }

    this.root.append(this.lanesContainer);
  }

  private navigateEvents(e: KeyboardEvent, category: EventBlock['category']): void {
    if (!(e.target instanceof HTMLElement) || e.defaultPrevented || e.isComposing) return;
    if (e.key === ' ') this.heldSpace = e.target;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const row = [...this.visible.values()]
      .filter(item => item.block.category === category)
      .sort((a, b) => a.block.startMs - b.block.startMs);
    const index = row.findIndex(item => item.el === e.target);
    if (index === -1) return;
    e.preventDefault();
    let next = index;
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = row.length - 1;
    if (e.key === 'ArrowLeft') next--;
    if (e.key === 'ArrowRight') next++;
    row[next]?.el.focus();
  }

  private updateFocusCue(track: HTMLElement, el: HTMLElement): void {
    track.style.setProperty('--ge-focus-left', el.style.left);
    track.style.setProperty('--ge-focus-width', el.style.width);
    track.dataset.focusLabel = el.getAttribute('aria-label') ?? '';
  }

  private buildTooltip(): void {
    this.tooltip = document.createElement('div');
    this.tooltip.className = 'ge-swimlane-tooltip';
    this.tooltip.style.display = 'none';
    this.container.append(this.tooltip);
  }

  private beginScrubDrag(track: HTMLElement): void {
    this.endScrubDrag?.();
    const finish = (): void => {
      if (this.endScrubDrag !== finish) return;
      this.endScrubDrag = null;
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp, true);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', finish);
    };
    const onDown = (ev: MouseEvent): void => {
      if (ev.button === 0) finish();
    };
    const onMove = (ev: MouseEvent): void => {
      if (this.endScrubDrag !== finish) return;
      if ((ev.buttons & 1) === 0 || document.hidden) return finish();
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return finish();
      this.scrubFromClientX(ev.clientX, rect);
    };
    const onUp = (ev: MouseEvent): void => {
      if (ev.button === 0 || (ev.buttons & 1) === 0) finish();
    };
    const onVisibility = (): void => {
      if (document.hidden) finish();
    };
    this.endScrubDrag = finish;
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp, true);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', finish);
  }

  private scrubFromClientX(clientX: number, rect: DOMRect): void {
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const windowStart = this.nowMs - this.zoomMs * PAST_RATIO;
    const timeAtPct = windowStart + pct * this.zoomMs;
    this.onTimeChangeCb?.(timeAtPct);
  }

  private renderBlocks(): void {
    const windowStart = this.nowMs - this.zoomMs * PAST_RATIO;
    const windowEnd = windowStart + this.zoomMs;
    const next = new Map<BlockKey, VisibleBlock>();
    const rows = new Map<HTMLElement, VisibleBlock[]>();
    for (const track of this.laneTrackEls.values()) rows.set(track, []);

    for (const { key, block } of this.blocks) {
      if (block.endMs < windowStart || block.startMs > windowEnd) continue;
      const track = this.laneTrackEls.get(block.category);
      if (!track) continue;
      const entry = this.visible.get(key) ?? this.createEntry(key, block);
      this.syncEventLabel(entry, block);
      next.set(key, entry);
      rows.get(track)?.push(entry);

      const leftPct = Math.max(0, ((block.startMs - windowStart) / this.zoomMs) * 100);
      const widthPct = Math.max(0.5, Math.min(100 - leftPct, ((block.endMs - block.startMs) / this.zoomMs) * 100));
      entry.el.className = `ge-event-block ${block.isForecast ? 'forecast' : 'past'}`;
      entry.el.style.left = `${leftPct}%`;
      entry.el.style.width = `${widthPct}%`;
    }

    this.retireEvents(next);
    this.visible = next;
    for (const [track, row] of rows) this.syncRowOrder(track, row);
  }

  private retireEvents(next: Map<BlockKey, VisibleBlock>): void {
    const active = document.activeElement;
    for (const [key, entry] of this.visible) {
      if (next.has(key)) continue;
      if (entry === this.hovered) this.hideTooltip();
      if (entry.el === active) this.collapseButton?.focus();
      entry.el.remove();
    }
  }

  private syncEventLabel(entry: VisibleBlock, block: EventBlock): void {
    if (entry.block.name !== block.name || entry.block.startMs !== block.startMs || entry.block.isForecast !== block.isForecast) {
      entry.el.setAttribute('aria-label', eventLabel(block));
    }
    entry.block = block;
  }

  private syncRowOrder(track: HTMLElement, row: VisibleBlock[]): void {
    const first = row[0];
    if (!first) return;
    if (!row.some(entry => entry.el.tabIndex === 0)) {
      const earliest = row.reduce((a, b) => b.block.startMs < a.block.startMs ? b : a, first);
      earliest.el.tabIndex = 0;
    }
    const focused = document.activeElement;
    const hovered = this.hovered?.el;
    // Preserve native Space activation and held mouse clicks across provider reorders.
    const anchor = focused === this.heldSpace || hovered?.parentElement !== track ? focused : hovered;
    let cursor = track.firstChild;
    for (const entry of row) {
      const { el } = entry;
      if (el === cursor || el === anchor) cursor = el.nextSibling;
      else if (cursor) cursor.before(el);
      else track.append(el);
    }
    if (focused instanceof HTMLElement && focused.parentElement === track) {
      if (document.activeElement !== focused) focused.focus({ preventScroll: true });
      this.updateFocusCue(track, focused);
    }
  }

  private createEntry(key: BlockKey, block: EventBlock): VisibleBlock {
    const el = document.createElement('button');
    el.type = 'button';
    el.tabIndex = -1;
    el.setAttribute('aria-label', eventLabel(block));
    const entry = { el, block };
    el.addEventListener('click', () => {
      if (this.visible.get(key) === entry) this.onEventClickCb?.(entry.block);
    });
    el.addEventListener('mouseenter', e => {
      if (this.visible.get(key) !== entry || !this.tooltip) return;
      this.hovered = entry;
      this.updateTooltipText(entry.block);
      this.tooltip.style.display = '';
      this.tooltip.style.left = `${e.clientX + 12}px`;
      this.tooltip.style.top = `${e.clientY - 24}px`;
    });
    el.addEventListener('mouseleave', () => {
      if (entry === this.hovered) this.hideTooltip();
    });
    return entry;
  }

  private updateTooltipText(block: EventBlock): void {
    if (!this.tooltip) return;
    const name = block.name.length > 50 ? `${block.name.slice(0, 47)}...` : block.name;
    const start = new Date(block.startMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const end = new Date(block.endMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    this.tooltip.textContent = `${name} — ${start} to ${end}`;
  }

  private hideTooltip(): void {
    this.hovered = null;
    if (this.tooltip) this.tooltip.style.display = 'none';
  }
}

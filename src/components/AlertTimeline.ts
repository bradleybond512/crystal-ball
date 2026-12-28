 
/**
 * AlertTimeline — 6h bar-chart strip showing unified alert arrival density.
 * Each bar is a 5min bucket; height = count, color tinted by max severity
 * in the bucket. Clicking a bar pops a dropdown of that bucket's alerts.
 */

import { unifiedAlertStore, type UnifiedAlert } from '@/services/unified-alerts';
import { panelForAlert } from '@/services/alert-routing';
import { formatDurationMinutes } from '@/utils/format-duration';
import { jumpToPanel, flashPanel, pulseAlertOnMap } from '@/services/alert-reactions';

const WINDOW_MS = 6 * 60 * 60_000;
const BUCKET_MS = 5 * 60_000;
const BUCKETS = Math.floor(WINDOW_MS / BUCKET_MS); // 72
const REFRESH_MS = 30_000;
const SEV_RANK: Record<UnifiedAlert['severity'], number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };

interface Bucket { count: number; maxSev: number; items: UnifiedAlert[] }

function isComposing(ev: { isComposing: boolean; keyCode: number }): boolean {
  return ev.isComposing || ev.keyCode === 229;
}

function isVisible(control: HTMLElement): boolean {
  return control.isConnected && !control.closest('[hidden], [inert], [aria-hidden="true"]')
    && document.defaultView?.getComputedStyle(control).visibility !== 'hidden';
}

export class AlertTimeline {
  private element: HTMLElement;
  private timer: number | null = null;
  private unsub: (() => void) | null = null;
  private destroyed = false;
  private openDropdown: {
    element: HTMLElement;
    alertId: string;
    launcher: HTMLElement | null;
    dismiss: (ev: MouseEvent) => void;
  } | null = null;

  constructor() {
    this.element = document.createElement('div');
    this.element.className = 'alert-timeline';
    this.element.id = 'alertTimeline';
  }

  mount(parent: HTMLElement): void {
    if (this.destroyed || this.timer !== null) return;
    parent.append(this.element);
    this.element.addEventListener('keydown', this.onKeydown);
    this.render();
    this.timer = window.setInterval(() => this.render(), REFRESH_MS);
    this.unsub = unifiedAlertStore.subscribe(() => this.render());
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.closeDropdown();
    if (this.timer != null) window.clearInterval(this.timer);
    this.timer = null;
    this.unsub?.();
    this.unsub = null;
    this.element.removeEventListener('keydown', this.onKeydown);
    this.element.remove();
  }

  getElement(): HTMLElement { return this.element; }

  private readonly onKeydown = (ev: KeyboardEvent): void => {
    if (ev.defaultPrevented || isComposing(ev)) return;
    if (ev.key === 'Enter') {
      ev.stopPropagation();
      if (ev.repeat) ev.preventDefault();
      return;
    }
    const dropdown = this.openDropdown;
    if (!dropdown) return;
    if (ev.key !== 'Escape' || ev.currentTarget !== dropdown.element
      || !dropdown.element.contains(document.activeElement) || !isVisible(dropdown.element)) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.repeat) return;
    this.closeDropdown();
    if (dropdown.launcher && isVisible(dropdown.launcher)) dropdown.launcher.focus({ preventScroll: true });
  };

  private render(): void {
    if (this.destroyed) return;
    const active = document.activeElement;
    const focusedId = this.element.contains(active) ? active?.getAttribute('data-alert-id') : null;
    const { buckets, focusedIndex, launcherIndex } = this.collectBuckets(focusedId);
    const maxCount = Math.max(1, ...buckets.map(b => b.count));

    if (this.openDropdown) this.openDropdown.launcher = null;
    this.element.textContent = '';
    const label = document.createElement('span');
    label.className = 'at-label';
    label.textContent = '6h';
    this.element.append(label);
    const strip = document.createElement('div');
    strip.className = 'at-strip';
    for (let i = 0; i < BUCKETS; i++) {
      const bar = this.createBar(buckets[i]!, maxCount, i);
      if (this.openDropdown && i === launcherIndex) {
        this.openDropdown.launcher = bar;
        bar.setAttribute('aria-expanded', 'true');
      }
      strip.append(bar);
    }
    this.element.append(strip);
    if (focusedIndex >= 0 && focusedId != null && document.activeElement === document.body) {
      const replacement = strip.children[focusedIndex] as HTMLElement;
      replacement.dataset.alertId = focusedId;
      if (isVisible(replacement)) replacement.focus({ preventScroll: true });
    }
  }

  private collectBuckets(focusedId: string | null | undefined) {
    const cutoff = Date.now() - WINDOW_MS;
    const alerts = unifiedAlertStore.getAll().filter(a => a.timestamp >= cutoff);
    const buckets: Bucket[] =
      Array.from({ length: BUCKETS }, () => ({ count: 0, maxSev: 0, items: [] }));
    const launcherId = this.openDropdown?.alertId ?? null;
    let focusedIndex = -1;
    let launcherIndex = -1;
    for (const a of alerts) {
      const idx = Math.min(BUCKETS - 1, Math.floor((a.timestamp - cutoff) / BUCKET_MS));
      if (a.id === focusedId) focusedIndex = idx;
      if (a.id === launcherId) launcherIndex = idx;
      const b = buckets[idx]!;
      b.count += 1;
      const r = SEV_RANK[a.severity] ?? 0;
      if (r > b.maxSev) b.maxSev = r;
      if (b.items.length < 20) b.items.push(a);
    }
    return { buckets, focusedIndex, launcherIndex };
  }

  private createBar(b: Bucket, maxCount: number, index: number): HTMLElement {
    const bar: HTMLElement = document.createElement(b.count > 0 ? 'button' : 'div');
    bar.className = `at-bar at-sev-${b.maxSev}`;
    const h = b.count === 0 ? 2 : Math.round((b.count / maxCount) * 100);
    bar.style.height = `${h}%`;
    const agoMin = (BUCKETS - index) * BUCKET_MS / 60_000;
    const agoLabel = `${formatDurationMinutes(agoMin)} ago`;
    bar.title = b.count === 0 ? `${agoLabel}: quiet` : `${agoLabel}: ${b.count} alerts`;
    if (b.count > 0) {
      bar.setAttribute('type', 'button');
      bar.dataset.alertId = b.items[0]!.id;
      bar.setAttribute('aria-label', bar.title);
      bar.setAttribute('aria-expanded', 'false');
      bar.addEventListener('click', (ev) => {
        if (this.destroyed || !this.element.contains(bar) || !isVisible(bar)) return;
        ev.stopPropagation();
        this.showDropdown(bar, b.items, ev.detail === 0 && document.activeElement === bar);
      });
    }
    return bar;
  }

  private closeDropdown(): void {
    const dropdown = this.openDropdown;
    if (!dropdown) return;
    this.openDropdown = null;
    document.removeEventListener('mousedown', dropdown.dismiss);
    dropdown.launcher?.setAttribute('aria-expanded', 'false');
    dropdown.element.removeEventListener('keydown', this.onKeydown);
    dropdown.element.remove();
  }

  private showDropdown(launcher: HTMLElement, items: UnifiedAlert[], focusFirst: boolean): void {
    this.closeDropdown();
    const dd = document.createElement('div');
    dd.className = 'at-dropdown';
    const bottom = window.innerHeight - this.element.getBoundingClientRect().top + 4;
    dd.style.bottom = `${bottom}px`;
    dd.style.right = '12px';
    dd.style.maxWidth = 'min(360px, 100vw - 24px)';
    dd.style.maxHeight = `min(300px, 100dvh - ${bottom + 8}px)`;
    dd.style.overflowWrap = 'anywhere';
    const isCurrentRow = (row: HTMLElement) => this.openDropdown?.element === dd && dd.isConnected && dd.contains(row) && isVisible(row);
    for (const a of items) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `at-row at-row-${a.severity}`;
      const src = document.createElement('span'); src.className = 'at-row-src'; src.textContent = a.source;
      const t = document.createElement('span'); t.className = 'at-row-title'; t.textContent = a.title;
      row.append(src, t);

      // Expand/collapse explanation when clicking a row that has one
      if (a.explanation) {
        const exp = a.explanation;
        let expanded = false;
        row.setAttribute('aria-expanded', 'false');
        const expandEl = document.createElement('span');
        expandEl.className = 'at-row-explain';
        expandEl.style.display = 'none';
        Object.assign(expandEl.style, {
          padding: '4px 6px 6px',
          borderTop: '1px solid rgba(255,255,255,0.08)',
          fontSize: '11px',
          color: 'rgba(255,255,255,0.6)',
          lineHeight: '1.5',
        });

        const whyEl = document.createElement('span');
        whyEl.style.fontStyle = 'italic';
        whyEl.textContent = exp.why;
        expandEl.append(whyEl);

        if (exp.context) {
          const ctxEl = document.createElement('span');
          ctxEl.style.marginTop = '3px';
          ctxEl.textContent = exp.context;
          expandEl.append(ctxEl);
        }

        if (exp.relatedEvents.length > 0) {
          const relEl = document.createElement('span');
          relEl.style.marginTop = '3px';
          relEl.style.color = 'rgba(255,255,255,0.45)';
          relEl.textContent = `Related: ${exp.relatedEvents.slice(0, 3).join(', ')}`;
          expandEl.append(relEl);
        }

        const confEl = document.createElement('span');
        confEl.style.marginTop = '3px';
        confEl.style.opacity = '0.5';
        confEl.textContent = `Confidence: ${exp.confidence} · Sources: ${exp.sources.join(', ')}`;
        expandEl.append(confEl);

        row.append(expandEl);

        const expandToggle = document.createElement('span');
        expandToggle.className = 'at-row-expand-toggle';
        expandToggle.textContent = '▸';
        expandToggle.setAttribute('aria-hidden', 'true');
        Object.assign(expandToggle.style, {
          marginLeft: '4px',
          fontSize: '10px',
          opacity: '0.5',
          cursor: 'pointer',
        });
        t.append(expandToggle);

        row.addEventListener('click', (ev) => {
          if (!isCurrentRow(row)) return;
          ev.stopPropagation();
          expanded = !expanded;
          row.setAttribute('aria-expanded', String(expanded));
          expandEl.style.display = expanded ? 'block' : 'none';
          expandToggle.textContent = expanded ? '▾' : '▸';
        });
      } else {
        row.addEventListener('click', (ev) => {
          if (!isCurrentRow(row)) return;
          const returnTarget = ev.detail === 0 && document.activeElement === row ? this.openDropdown?.launcher : null;
          this.closeDropdown();
          const pid = panelForAlert(a);
          jumpToPanel(pid); flashPanel(pid);
          if (a.location) {
            document.dispatchEvent(new CustomEvent('cb:focus-map', {
              detail: { lat: a.location.lat, lon: a.location.lon, zoom: 5 },
            }));
            pulseAlertOnMap(a);
          }
          if (returnTarget && !this.openDropdown && document.activeElement === document.body && isVisible(returnTarget)) {
            returnTarget.focus({ preventScroll: true });
          }
        });
      }

      dd.append(row);
    }
    document.body.append(dd);
    const dismiss = (ev: MouseEvent): void => {
      if (this.openDropdown?.element === dd && !dd.contains(ev.target as Node)) this.closeDropdown();
    };
    launcher.setAttribute('aria-expanded', 'true');
    this.openDropdown = { element: dd, alertId: launcher.dataset.alertId!, launcher, dismiss };
    dd.addEventListener('keydown', this.onKeydown);
    document.addEventListener('mousedown', dismiss);
    if (focusFirst) dd.querySelector('button')?.focus({ preventScroll: true });
  }
}

 
/**
 * EntityHeatRail — shows the top-entities mentioned across all feeds in the
 * last 6h as compact buttons. Activating one filters to alerts mentioning
 * that entity via the `cb:entity-filter` event.
 */

import { unifiedAlertStore } from '@/services/unified-alerts';
import { computeEntityHeat, type EntityMention } from '@/services/entity-heat';
import { getAnomalies } from '@/services/anomaly-baselines';

const MAX_CHIPS = 8;
const REFRESH_MS = 30_000;

function isComposing(ev: { isComposing: boolean; keyCode: number }): boolean {
  return ev.isComposing || ev.keyCode === 229;
}

export class EntityHeatRail {
  private element: HTMLElement;
  private entities: EntityMention[] = [];
  private timer: number | null = null;
  private unsub: (() => void) | null = null;

  constructor() {
    this.element = document.createElement('div');
    this.element.className = 'entity-heat-rail';
    this.element.id = 'entityHeatRail';
  }

  mount(parent: HTMLElement): void {
    parent.append(this.element);
    this.element.addEventListener('keydown', this.onKeydown);
    this.render();
    this.timer = window.setInterval(() => this.render(), REFRESH_MS);
    this.unsub = unifiedAlertStore.subscribe(() => this.render());
  }

  destroy(): void {
    if (this.timer != null) window.clearInterval(this.timer);
    this.unsub?.();
    this.element.removeEventListener('keydown', this.onKeydown);
    this.element.remove();
  }

  getElement(): HTMLElement { return this.element; }

  private readonly onKeydown = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Enter' || ev.defaultPrevented || isComposing(ev)) return;
    const chip = ev.target;
    if (!(chip instanceof HTMLButtonElement) || chip.parentElement !== this.element || !chip.classList.contains('ehr-chip')) return;
    ev.stopPropagation();
    if (ev.repeat) ev.preventDefault();
  };

  private render(): void {
    const active = document.activeElement;
    this.entities = computeEntityHeat().slice(0, MAX_CHIPS);
    const anomalies = getAnomalies().slice(0, 3);
    const retained = active instanceof HTMLButtonElement && active.parentElement === this.element
      && this.entities.some(e => e.name === active.dataset.entity) && active.getClientRects().length
      ? active : null;
    // Detaching a focused button cancels a pending native Space activation.
    if (retained) {
      while (retained.previousSibling) retained.previousSibling.remove();
      while (retained.nextSibling) retained.nextSibling.remove();
    } else this.element.replaceChildren();
    this.element.hidden = this.entities.length === 0 && anomalies.length === 0;

    if (this.entities.length) this.renderEntities(retained);
    this.appendAnomalies(anomalies);
    retained?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private renderEntities(retained: HTMLButtonElement | null): void {
    const label = document.createElement('span');
    label.className = 'ehr-label';
    label.textContent = 'Who';
    this.element.insertBefore(label, retained);
    let anchor = retained;
    for (const e of this.entities) {
      const chip = anchor?.dataset.entity === e.name ? anchor : this.buildEntityChip(e.name);
      chip.querySelector('.ehr-count')!.textContent = String(e.count);
      chip.title = `${e.count} mentions across ${e.alertIds.length} alerts (last 6h)`;
      if (chip === anchor) anchor = null;
      else this.element.insertBefore(chip, anchor);
    }
  }

  private appendAnomalies(anomalies: ReturnType<typeof getAnomalies>): void {
    if (anomalies.length === 0) return;
    const label = document.createElement('span');
    label.className = 'ehr-label ehr-anomaly-label';
    label.textContent = 'Anomaly';
    this.element.append(label);
    for (const a of anomalies) {
      const chip = document.createElement('span');
      chip.className = `ehr-chip ehr-anomaly ehr-anomaly-${a.status}`;
      const dot = document.createElement('span'); dot.className = 'ehr-dot';
      const name = document.createElement('span'); name.className = 'ehr-name'; name.textContent = a.source;
      const count = document.createElement('span'); count.className = 'ehr-count';
      count.textContent = a.status === 'burst' ? `↑${a.current}` : '○';
      chip.title = `${a.source}: ${a.current}/hr vs ${a.mean.toFixed(1)}/hr baseline (z=${a.zScore.toFixed(1)})`;
      chip.append(dot, name, count);
      this.element.append(chip);
    }
  }

  private buildEntityChip(entity: string): HTMLButtonElement {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'ehr-chip';
    chip.dataset.entity = entity;
    const dot = document.createElement('span'); dot.className = 'ehr-dot';
    const name = document.createElement('span'); name.className = 'ehr-name'; name.textContent = entity;
    const count = document.createElement('span'); count.className = 'ehr-count';
    chip.append(dot, name, count);
    chip.addEventListener('click', () => {
      if (chip.parentElement !== this.element || !chip.getClientRects().length) return;
      const current = this.entities.find(e => e.name === entity);
      if (current) document.dispatchEvent(new CustomEvent('cb:entity-filter', { detail: { entity, alertIds: current.alertIds } }));
    });
    return chip;
  }
}

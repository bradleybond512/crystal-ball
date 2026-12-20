import { Panel } from './Panel';
import { escapeHtml } from '@/utils/sanitize';
import type { UnhcrSummary, CountryDisplacement } from '@/services/displacement';
import { formatPopulation } from '@/services/displacement';
import { t } from '@/services/i18n';

type DisplacementTab = 'origins' | 'hosts';

function validPosition(lat?: number, lon?: number): boolean {
  return typeof lat === 'number' && Math.abs(lat) <= 90
    && typeof lon === 'number' && Math.abs(lon) <= 180;
}

function displacementBadge(total: number): string {
  if (total >= 1_000_000) return 'crisis';
  if (total >= 500_000) return 'high';
  if (total >= 100_000) return 'elevated';
  return '';
}

export class DisplacementPanel extends Panel {
  private data: UnhcrSummary | null = null;
  private activeTab: DisplacementTab = 'origins';
  private onCountryClick?: (lat: number, lon: number) => void;

  constructor() {
 super({
 id: 'displacement',
 title: t('panels.displacement'),
 showCount: true,
 trackActivity: true,
 infoTooltip: t('components.displacement.infoTooltip'),
 });
 this.showLoading(t('common.loadingDisplacement'));
 this.content.addEventListener('click', (event) => {
 if (!(event.target instanceof Element)) return;
 const tab = event.target.closest<HTMLElement>('.disp-tab')?.dataset.tab;
 if (tab === 'origins' || tab === 'hosts') {
 this.activeTab = tab;
 this.renderContent();
 return;
 }
 const row = event.target.closest<HTMLElement>('.disp-row');
 if (!row?.dataset.lat?.trim() || !row.dataset.lon?.trim()) return;
 const lat = Number(row.dataset.lat);
 const lon = Number(row.dataset.lon);
 if (validPosition(lat, lon)) this.onCountryClick?.(lat, lon);
 }, { signal: this.signal });
  }

  public setCountryClickHandler(handler: (lat: number, lon: number) => void): void {
 this.onCountryClick = handler;
  }

  public setData(data: UnhcrSummary): void {
 this.data = data;
 this.setCount(data.countries.length);
 this.renderContent();
  }

  protected override captureContentFocus(): (() => void) | undefined {
    const active = document.activeElement;
    if (!active || !this.content.contains(active)) return;
    const key = active.getAttribute('data-country-key');
    if (key) {
      const uniqueCountry = () => {
        const matches = [...this.content.querySelectorAll<HTMLButtonElement>('.disp-name > button')]
          .filter(button => button.dataset.countryKey === key);
        return matches.length === 1 ? matches[0] : undefined;
      };
      const unique = uniqueCountry()?.isSameNode(active);
      return () => {
        const country = unique ? uniqueCountry() : undefined;
        (country ?? this.content.querySelector<HTMLButtonElement>('.disp-tab-active'))?.focus();
      };
    }
    if (!active.matches('.disp-tab')) return;
    const tab = active.getAttribute('data-tab');
    if (tab !== 'origins' && tab !== 'hosts') return;
    return () => this.content.querySelector<HTMLElement>(`.disp-tab[data-tab="${tab}"]`)?.focus({ preventScroll: true });
  }

  private renderContent(): void {
 if (!this.data) return;

 const g = this.data.globalTotals;

 const stats = [
 { label: t('components.displacement.refugees'), value: formatPopulation(g.refugees), cls: 'disp-stat-refugees' },
 { label: t('components.displacement.asylumSeekers'), value: formatPopulation(g.asylumSeekers), cls: 'disp-stat-asylum' },
 { label: t('components.displacement.idps'), value: formatPopulation(g.idps), cls: 'disp-stat-idps' },
 { label: t('components.displacement.total'), value: formatPopulation(g.total), cls: 'disp-stat-total' },
 ];

 const statsHtml = stats.map(s =>
 `<div class="disp-stat-box ${s.cls}">
 <span class="disp-stat-value">${s.value}</span>
 <span class="disp-stat-label">${s.label}</span>
 </div>`
 ).join('');

 const tabsHtml = `
 <div class="disp-tabs">
 <button type="button" class="disp-tab ${this.activeTab === 'origins' ? 'disp-tab-active' : ''}" data-tab="origins" aria-pressed="${this.activeTab === 'origins'}">${t('components.displacement.origins')}</button>
 <button type="button" class="disp-tab ${this.activeTab === 'hosts' ? 'disp-tab-active' : ''}" data-tab="hosts" aria-pressed="${this.activeTab === 'hosts'}">${t('components.displacement.hosts')}</button>
 </div>
 `;

 const countries: CountryDisplacement[] = this.activeTab === 'origins' ? [...this.data.countries]
 .filter(c => c.refugees + c.asylumSeekers > 0)
 .sort((a, b) => (b.refugees + b.asylumSeekers) - (a.refugees + a.asylumSeekers)) : [...this.data.countries]
 .filter(c => (c.hostTotal || 0) > 0)
 .sort((a, b) => (b.hostTotal || 0) - (a.hostTotal || 0));

 const displayed = countries.slice(0, 30);
 let tableHtml: string;

 if (displayed.length === 0) {
 tableHtml = `<div class="panel-empty">${t('common.noDataShort')}</div>`;
 } else {
 const rows = displayed.map(c => {
 const hostTotal = c.hostTotal || 0;
 const count = this.activeTab === 'origins' ? c.refugees + c.asylumSeekers : hostTotal;
 const total = this.activeTab === 'origins' ? c.totalDisplaced : hostTotal;
 const badge = displacementBadge(total);
 const badgeLabel = badge && t(`components.displacement.badges.${badge}`);
 const badgeHtml = badgeLabel
 ? `<span class="disp-badge disp-${badge}">${badgeLabel}</span>`
 : '';

 const positioned = validPosition(c.lat, c.lon);
 const coordinates = positioned ? ` data-lat="${c.lat}" data-lon="${c.lon}"` : '';
 const name = escapeHtml(c.name);
 const country = positioned
 ? `<button type="button" data-country-key="${escapeHtml(JSON.stringify([c.code, c.name, c.lat, c.lon]))}">${name}</button>`
 : name;
 return `<tr class="disp-row"${coordinates}>
 <td class="disp-name">${country}</td>
 <td class="disp-status">${badgeHtml}</td>
 <td class="disp-count">${formatPopulation(count)}</td>
 </tr>`;
 }).join('');

 tableHtml = `
 <table class="disp-table">
 <thead>
 <tr>
 <th>${t('components.displacement.country')}</th>
 <th>${t('components.displacement.status')}</th>
 <th>${t('components.displacement.count')}</th>
 </tr>
 </thead>
 <tbody>${rows}</tbody>
 </table>`;
 }

 this.setContent(`
 <div class="disp-panel-content">
 <div class="disp-stats-grid">${statsHtml}</div>
 ${tabsHtml}
 ${tableHtml}
 </div>
 `);
  }
}

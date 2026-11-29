import { Panel } from './Panel';
import type { TropicalCyclone, TropicalCycloneSnapshot } from '@/services/tropical-cyclones';
import { tcSeverityClass, tcCategoryLabel } from '@/services/tropical-cyclones';
import { escapeHtml } from '@/utils/sanitize';

export class TropicalCyclonesPanel extends Panel {
  private snapshot: TropicalCycloneSnapshot | null = null;

  constructor() {
 super({
 id: 'tropical-cyclones',
 title: 'Tropical Cyclones',
 showCount: true,
 trackActivity: true,
 infoTooltip: 'NHC cyclone observations and retained history. JTWC observation coverage is unavailable.',
 });
 this.showLoading('Fetching tropical cyclone data...');
  }

  public update(snapshot: TropicalCycloneSnapshot | null): void {
 this.snapshot = snapshot;
 this.render();
  }

  private render(): void {
 const snapshot = this.snapshot;
 const historical = snapshot?.nhcStatus === 'unavailable';
 const storms = historical ? snapshot.retained : snapshot?.current ?? [];
 this.setCount(storms.length);
 if (storms.length === 0) {
 this.setContent(snapshot?.nhcStatus === 'success'
   ? '<div class="panel-empty">No NHC cyclone observations in the latest response. JTWC observation coverage unavailable.</div>'
   : '<div class="panel-empty">Tropical cyclone data unavailable or incomplete.</div>');
 return;
 }
 const retrieval = snapshot?.nhcSucceededAt === null || snapshot?.nhcSucceededAt === undefined
   ? 'Last successful NHC retrieval unknown.'
   : `Last successful NHC retrieval ${timeAgo(new Date(snapshot.nhcSucceededAt))}.`;
 const coverage = historical
   ? 'Historical NHC observations; current status unconfirmed. JTWC observation coverage unavailable.'
   : 'Incomplete cyclone coverage: JTWC observations unavailable.';

 const rows = storms.map(s => {
 const rowClass = tcSeverityClass(s.severity);
 const catLabel = tcCategoryLabel(s.category);
 const windCell = s.windKts === null ? '—' : `${s.windKts} kt`;
 const movCell = s.movement ? escapeHtml(s.movement) : '—';
 const basinLabel = escapeHtml(basinName(s.basin));
 return `<tr class="${rowClass}">
 <td class="tc-cat">${escapeHtml(catLabel)}</td>
 <td class="tc-name">${escapeHtml(s.name)}</td>
 <td class="tc-basin">${basinLabel}</td>
 <td class="tc-wind">${windCell}</td>
 <td class="tc-movement">${movCell}</td>
 <td class="tc-date">${timeAgo(s.advisoryTime)}</td>
 </tr>`;
 }).join('');

 this.setContent(`
 <div class="tc-panel-content">
 <div class="panel-empty">${coverage} ${retrieval}</div>
 <table class="eq-table">
 <thead>
 <tr>
 <th>Cat</th>
 <th>Name</th>
 <th>Basin</th>
 <th>Wind</th>
 <th>Movement</th>
 <th>Age</th>
 </tr>
 </thead>
 <tbody>${rows}</tbody>
 </table>
 <div class="fires-footer">
 <span class="fires-source">NHC · ${storms.length} ${historical ? 'historical observations' : 'reported observations'} · JTWC unavailable</span>
 </div>
 </div>
 `);
  }
}

function basinName(basin: TropicalCyclone['basin']): string {
  const names: Record<string, string> = {
 atlantic: 'Atlantic',
 east_pacific: 'E. Pacific',
 central_pacific: 'C. Pacific',
 west_pacific: 'W. Pacific',
 north_indian: 'N. Indian',
 south_indian: 'S. Indian',
 south_pacific: 'S. Pacific',
  };
  return names[basin] ?? basin;
}

function timeAgo(d: Date): string {
  const secs = Math.floor((Date.now() - d.getTime()) / 1000);
  if (secs < 60) return 'just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

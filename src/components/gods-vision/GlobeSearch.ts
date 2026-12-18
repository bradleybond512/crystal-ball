import type { Viewer } from 'cesium';
import { Cartesian3 } from 'cesium';

interface NominatimResult {
  lat: string;
  lon: string;
  display_name: string;
}

export class GlobeSearch {
  private root: HTMLDivElement | null = null;
  private input: HTMLInputElement | null = null;
  private results: HTMLDivElement | null = null;
  private debounceId: number | null = null;
  private revision = 0;

  constructor(private viewer: Viewer, private container: HTMLElement) {}

  mount(): void {
 const root = document.createElement('div');
 root.className = 'ge-search-root';

 const input = document.createElement('input');
 input.type = 'text';
 input.className = 'ge-search-input';
 input.placeholder = 'Search location\u2026';
 input.setAttribute('aria-label', 'Search location');
 input.setAttribute('autocomplete', 'off');
 input.addEventListener('input', () => this.onInput(input));
 input.addEventListener('keydown', (e) => {
 if (this.input === input && e.key === 'Escape') { input.value = ''; this.invalidateSearch(); }
 });

 const results = document.createElement('div');
 results.className = 'ge-search-results';

 root.append(input, results);
 this.container.append(root);
 this.root = root;
 this.input = input;
 this.results = results;
  }

  destroy(): void {
 this.invalidateSearch();
 this.root?.remove();
 this.root = null;
 this.input = null;
 this.results = null;
  }

  private invalidateSearch(): void {
 this.revision++;
 if (this.debounceId != null) clearTimeout(this.debounceId);
 this.debounceId = null;
 this.clearResults();
  }

  private isCurrent(input: HTMLInputElement, revision: number): boolean {
 return this.input === input && this.revision === revision;
  }

  private onInput(input: HTMLInputElement): void {
 if (this.input !== input) return;
 this.invalidateSearch();
 const q = input.value.trim();
 if (q.length < 2) return;
 const revision = this.revision;
 this.debounceId = window.setTimeout(() => {
 if (!this.isCurrent(input, revision)) return;
 this.debounceId = null;
 void this.search(q, input, revision);
 }, 400);
  }

  private async search(q: string, input: HTMLInputElement, revision: number): Promise<void> {
 try {
 const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=5`;
 const res = await fetch(url, { headers: { 'Accept-Language': 'en' } });
 if (!this.isCurrent(input, revision)) return;
 const data = await res.json() as NominatimResult[];
 if (!this.isCurrent(input, revision)) return;
 if (!Array.isArray(data)) { this.clearResults(); return; }
 this.renderResults(data);
 } catch {
 if (this.isCurrent(input, revision)) this.clearResults();
 }
  }

  private renderResults(data: NominatimResult[]): void {
 if (!this.results) return;
 this.results.replaceChildren();
 for (const r of data) {
 const item = document.createElement('button');
 item.className = 'ge-search-result-item';
 item.textContent = r.display_name;
 item.addEventListener('click', (event) => {
 if (!this.results?.contains(item)) return;
 const lat = Number(r.lat);
 const lon = Number(r.lon);
 this.viewer.camera.flyTo({
 destination: Cartesian3.fromDegrees(lon, lat, 300_000),
 duration: 2,
 });
 const restoreFocus = event.detail === 0 && document.activeElement === item;
 if (this.input) this.input.value = '';
 this.invalidateSearch();
 if (restoreFocus) this.input?.focus({ preventScroll: true });
 });
 this.results.append(item);
 }
  }

  private clearResults(): void {
 this.results?.replaceChildren();
  }
}

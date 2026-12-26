import { getSnapshots, type DashboardSnapshot } from '@/services/storage';
import { buildReplayNarrative } from '@/services/replay-narrative';
import { t } from '@/services/i18n';
import { escapeHtml } from '@/utils/sanitize';

export class PlaybackControl {
  private element: HTMLElement;
  private selectedTimestamp: number | null = null;
  private selectedNarrative: ReturnType<typeof buildReplayNarrative> | null = null;
  private loadGeneration = 0;
  private snapshots: DashboardSnapshot[] = [];
  private currentIndex = 0;
  private isPlaying = false;
  private playbackTimer: ReturnType<typeof setInterval> | null = null;
  private onSnapshotChange: ((snapshot: DashboardSnapshot | null) => void) | null = null;

  constructor() {
 this.element = document.createElement('div');
 this.element.className = 'playback-control';
 this.element.innerHTML = `
 <button class="playback-toggle" title="${t('components.playback.toggleMode')}">
 <span class="playback-icon">⏪</span>
 </button>
 <div class="playback-panel hidden">
 <div class="playback-header">
 <span>${t('components.playback.historicalPlayback')}</span>
 <button class="playback-close">×</button>
 </div>
 <div class="playback-slider-container">
 <div class="playback-dots"></div>
 <input type="range" class="playback-slider" min="0" max="0" value="0">
 <div class="playback-time" role="status">${t('components.playback.live')}</div>
 </div>
 <div class="playback-narrative">
 <div class="playback-narrative-title">Replay idle</div>
 <div class="playback-narrative-summary">Move the timeline to replay saved watchlist and escalation state.</div>
 <div class="playback-narrative-bullets"></div>
 </div>
 <div class="playback-controls">
 <button class="playback-btn" data-action="start">⏮</button>
 <button class="playback-btn" data-action="prev">◀</button>
 <button class="playback-btn playback-play" data-action="play">Play</button>
 <button class="playback-btn playback-live active" data-action="live">${t('components.playback.live')}</button>
 <button class="playback-btn" data-action="next">▶</button>
 <button class="playback-btn" data-action="end">⏭</button>
 </div>
 </div>
 `;

 this.setupEventListeners();
  }

  private setupEventListeners(): void {
 const toggle = this.element.querySelector('.playback-toggle')!;
 const panel = this.element.querySelector<HTMLElement>('.playback-panel')!;
 const closeBtn = this.element.querySelector('.playback-close')!;
 const slider = this.element.querySelector('.playback-slider') as HTMLInputElement;

 toggle.addEventListener('click', () => {
 panel.classList.toggle('hidden');
 if (panel.classList.contains('hidden')) {
 this.loadGeneration++;
 this.stopPlayback();
 } else {
 void this.loadSnapshots();
 }
 });

 closeBtn.addEventListener('click', () => {
 panel.classList.add('hidden');
 this.goLive();
 });

 slider.addEventListener('input', () => {
 if (slider.disabled) return;
 this.stopPlayback();
 this.currentIndex = Number.parseInt(slider.value, 10);
 this.loadSnapshot(this.currentIndex);
 });

 panel.addEventListener('keydown', (event) => {
 if (event.key === 'Enter' && event.repeat && event.target instanceof Element && event.target.matches('button.playback-dot')) {
 event.preventDefault();
 }
 });

 panel.addEventListener('click', (event) => {
 const btn = (event.target as HTMLElement | null)?.closest<HTMLElement>('.playback-btn, .playback-dot');
 if (!btn) return;
 if (btn.dataset.action) {
 this.handleAction(btn.dataset.action);
 return;
 }
 const index = Number.parseInt(btn.dataset.index ?? '', 10);
 if (!Number.isFinite(index)) return;
 this.stopPlayback();
 this.currentIndex = index;
 slider.value = String(index);
 this.loadSnapshot(index);
 });
  }

  private async loadSnapshots(): Promise<void> {
 const generation = ++this.loadGeneration;
 this.snapshots = [];
 this.currentIndex = 0;
 this.updateNavigation();
 this.element.querySelector('.playback-dots')!.replaceChildren();
 this.updateTimeDisplay(t('common.loading'));
 this.renderNarrative(true);

 let snapshots: DashboardSnapshot[];
 try {
 snapshots = await getSnapshots();
 } catch {
 if (generation !== this.loadGeneration) return;
 this.updateTimeDisplay(t('common.failedToLoad'));
 return;
 }
 if (generation !== this.loadGeneration) return;
 snapshots.sort((a, b) => a.timestamp - b.timestamp);
 const index = this.selectedTimestamp === null
 ? Math.max(0, snapshots.length - 1)
 : snapshots.findIndex(snapshot => snapshot.timestamp === this.selectedTimestamp);
 if (index < 0) {
 this.updateTimeDisplay(t('common.noDataAvailable'));
 return;
 }

 this.snapshots = snapshots;
 this.currentIndex = index;
 this.updateNavigation();
 this.renderDots();
 this.updateTimeDisplay();
 this.renderNarrative();
  }

  private updateNavigation(): void {
 const slider = this.element.querySelector('.playback-slider') as HTMLInputElement;
 slider.max = String(Math.max(0, this.snapshots.length - 1));
 slider.value = String(this.currentIndex);
 slider.disabled = this.snapshots.length === 0;
 this.element.querySelectorAll<HTMLButtonElement>('.playback-btn:not(.playback-live)').forEach(btn => {
 btn.disabled = slider.disabled;
 });
  }

  private loadSnapshot(index: number): void {
 if (index < 0 || index >= this.snapshots.length) {
 this.goLive();
 return;
 }

 const snapshot = this.snapshots[index];
 if (!snapshot) {
 this.goLive();
 return;
 }

 this.selectedTimestamp = snapshot.timestamp;
 this.selectedNarrative = buildReplayNarrative(snapshot.watchlistSummary, this.snapshots[index - 1]?.watchlistSummary, snapshot.timestamp);
 this.updateTimeDisplay();
 this.updateActiveDot();
 this.renderNarrative();
 this.onSnapshotChange?.(snapshot);

 document.body.classList.add('playback-mode');
 this.element.querySelector('.playback-live')?.classList.remove('active');
  }

  private goLive(): void {
 this.loadGeneration++;
 this.stopPlayback();
 this.selectedTimestamp = null;
 this.selectedNarrative = null;
 this.currentIndex = Math.max(0, this.snapshots.length - 1);

 const slider = this.element.querySelector('.playback-slider') as HTMLInputElement;
 slider.value = slider.max;

 this.updateTimeDisplay();
 this.updateActiveDot();
 this.renderNarrative();
 this.onSnapshotChange?.(null);

 document.body.classList.remove('playback-mode');
 this.element.querySelector('.playback-live')?.classList.add('active');
  }

  private handleAction(action: string): void {
 if (action !== 'live' && this.snapshots.length === 0) return;
 switch (action) {
 case 'start': {
 this.currentIndex = 0;
 break;
 }
 case 'prev': {
 this.currentIndex = Math.max(0, this.currentIndex - 1);
 break;
 }
 case 'next': {
 this.currentIndex = Math.min(this.snapshots.length - 1, this.currentIndex + 1);
 break;
 }
 case 'end': {
 this.currentIndex = Math.max(0, this.snapshots.length - 1);
 break;
 }
 case 'play': {
 this.togglePlayback();
 return;
 }
 case 'live': {
 this.goLive();
 return;
 }
 }

 const slider = this.element.querySelector('.playback-slider') as HTMLInputElement;
 slider.value = String(this.currentIndex);
 this.loadSnapshot(this.currentIndex);
  }

  private togglePlayback(): void {
 if (this.isPlaying) {
 this.stopPlayback();
 return;
 }
 if (this.snapshots.length === 0) return;
 if (this.currentIndex >= this.snapshots.length - 1) {
 this.currentIndex = 0;
 }

 this.isPlaying = true;
 this.updatePlayButton();

 const slider = this.element.querySelector('.playback-slider') as HTMLInputElement;
 slider.value = String(this.currentIndex);
 this.loadSnapshot(this.currentIndex);

 this.playbackTimer = setInterval(() => {
 if (this.currentIndex >= this.snapshots.length - 1) {
 this.stopPlayback();
 return;
 }
 this.currentIndex += 1;
 slider.value = String(this.currentIndex);
 this.loadSnapshot(this.currentIndex);
 }, 1200);
  }

  private stopPlayback(): void {
 if (this.playbackTimer) {
 clearInterval(this.playbackTimer);
 this.playbackTimer = null;
 }
 this.isPlaying = false;
 this.updatePlayButton();
  }

  private updatePlayButton(): void {
 const playBtn = this.element.querySelector('.playback-play');
 if (playBtn) {
 playBtn.textContent = this.isPlaying ? 'Pause' : 'Play';
 }
  }

  private updateActiveDot(): void {
 const index = String(this.currentIndex);
 this.element.querySelectorAll<HTMLElement>('.playback-dot').forEach((dot) => {
 dot.classList.toggle('active', dot.dataset.index === index);
 });
  }

  private renderDots(): void {
 const dotsEl = this.element.querySelector('.playback-dots');
 if (!dotsEl) return;

 if (this.snapshots.length === 0) {
 dotsEl.innerHTML = '<span class="playback-dots-empty">No saved snapshots yet.</span>';
 return;
 }

 const step = Math.max(1, Math.ceil(this.snapshots.length / 18));
 const dotIndexes = this.snapshots
 .map((_, index) => index)
 .filter((index) => index === 0 || index === this.snapshots.length - 1 || index % step === 0);

 dotsEl.innerHTML = dotIndexes.map((index) => `
 <button
 class="playback-dot ${index === this.currentIndex ? 'active' : ''}"
 data-index="${index}"
 title="${new Date(this.snapshots[index]!.timestamp).toLocaleString()}"
 ></button>
 `).join('');
  }

  private renderNarrative(pending = false): void {
 const titleEl = this.element.querySelector('.playback-narrative-title');
 const summaryEl = this.element.querySelector('.playback-narrative-summary');
 const bulletsEl = this.element.querySelector('.playback-narrative-bullets');
 if (!titleEl || !summaryEl || !bulletsEl) return;

 const container = this.element.querySelector('.playback-narrative')!;
 container.removeAttribute('data-severity');
 if (pending) {
 titleEl.textContent = '';
 summaryEl.textContent = '';
 bulletsEl.replaceChildren();
 return;
 }
 if (!this.selectedNarrative) {
 titleEl.textContent = 'Replay idle';
 summaryEl.textContent = 'Move the timeline to replay saved watchlist and escalation state.';
 bulletsEl.innerHTML = '';
 return;
 }

 const narrative = this.selectedNarrative;

 titleEl.textContent = narrative.headline;
 summaryEl.textContent = narrative.summary;
 bulletsEl.innerHTML = narrative.bullets.map((bullet) => `<div class="playback-bullet">${escapeHtml(bullet)}</div>`).join('');
 container.setAttribute('data-severity', narrative.severity);
  }

  private updateTimeDisplay(status?: string): void {
 const display = this.element.querySelector('.playback-time')!;

 if (this.selectedTimestamp === null) {
 display.textContent = status ?? t('components.playback.live');
 display.classList.remove('historical');
 return;
 }

 const date = new Date(this.selectedTimestamp);
 const time = date.toLocaleString('en-US', {
 month: 'short',
 day: 'numeric',
 hour: '2-digit',
 minute: '2-digit',
 });
 display.textContent = status ? `${time} · ${status}` : time;
 display.classList.add('historical');
  }

  public onSnapshot(callback: (snapshot: DashboardSnapshot | null) => void): void {
 this.onSnapshotChange = callback;
  }

  public getElement(): HTMLElement {
 return this.element;
  }

  public isInPlaybackMode(): boolean {
 return this.selectedTimestamp !== null;
  }
}

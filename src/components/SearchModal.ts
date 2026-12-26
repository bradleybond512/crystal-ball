import { escapeHtml } from '@/utils/sanitize';
import { t } from '@/services/i18n';
import { trackSearchUsed } from '@/services/analytics';
import { COMMANDS, type Command } from '@/config/commands';

interface CommandResult {
  command: Command;
  score: number;
}

const CATEGORY_KEYS: Record<string, string> = {
  navigate: 'commands.categories.navigate',
  layers: 'commands.categories.layers',
  panels: 'commands.categories.panels',
  view: 'commands.categories.view',
  actions: 'commands.categories.actions',
  country: 'commands.categories.country',
};

function kebabToCamel(s: string): string {
  return s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

function resolveCommandLabel(cmd: Command): string {
  const colonIdx = cmd.id.indexOf(':');
  if (colonIdx === -1) return cmd.label;
  const prefix = cmd.id.slice(0, colonIdx);
  const action = cmd.id.slice(colonIdx + 1);

  switch (prefix) {
 case 'nav': {
 return `${t('commands.prefixes.map')}: ${t('commands.regions.' + action, { defaultValue: cmd.label })}`;
 }
 case 'country-map': {
 return `${t('commands.prefixes.map')}: ${cmd.label}`;
 }
 case 'panel': {
 const panelName = t('panels.' + kebabToCamel(action), { defaultValue: cmd.label });
 return `${t('commands.prefixes.panel')}: ${panelName}`;
 }
 case 'country': {
 return `${t('commands.prefixes.brief')}: ${cmd.label}`;
 }
 default: {
 return cmd.label;
 }
  }
}

function resolveCategoryLabel(cmd: Command): string {
  const key = CATEGORY_KEYS[cmd.category];
  return key ? t(key, { defaultValue: cmd.category }) : cmd.category;
}

export type SearchResultType = 'country' | 'place' | 'news' | 'hotspot' | 'market' | 'prediction' | 'conflict' | 'base' | 'pipeline' | 'cable' | 'datacenter' | 'earthquake' | 'outage' | 'nuclear' | 'irradiator' | 'techcompany' | 'ailab' | 'startup' | 'techevent' | 'techhq' | 'accelerator' | 'exchange' | 'financialcenter' | 'centralbank' | 'commodityhub';

export interface SearchResult {
  type: SearchResultType;
  id: string;
  title: string;
  subtitle?: string;
  data: unknown;
}

interface SearchableSource {
  type: SearchResultType;
  items: { id: string; title: string; subtitle?: string; data: unknown }[];
}

const RECENT_SEARCHES_KEY = 'crystalball_recent_searches';
const MAX_RECENT = 8;
const MAX_RESULTS = 24;
const MAX_COMMANDS = 5;

interface SearchModalOptions {
  placeholder?: string;
}

export class SearchModal {
  private container: HTMLElement;
  private overlay: HTMLElement | null = null;
  private input: HTMLInputElement | null = null;
  private resultsList: HTMLElement | null = null;
  private resultsObserver: ResizeObserver | null = null;
  private revealUntil = 0;
  private sources: SearchableSource[] = [];
  private results: SearchResult[] = [];
  private commandResults: CommandResult[] = [];
  private selectedIndex = 0;
  private recentSearches: string[] = [];
  private onSelect?: (result: SearchResult) => void;
  private onCommand?: (command: Command) => void;
  private onCancel?: () => void;
  private placeholder: string;
  private activePanelIds = new Set<string>();

  constructor(container: HTMLElement, options?: SearchModalOptions) {
 this.container = container;
 const placeholder = options?.placeholder ?? '';
 this.placeholder = placeholder.length ? placeholder : t('modals.search.placeholder');
 this.loadRecentSearches();
  }

  public registerSource(type: SearchResultType, items: SearchableSource['items']): void {
 const existingIndex = this.sources.findIndex(s => s.type === type);
 if (existingIndex === -1) {
 this.sources.push({ type, items });
 } else {
 this.sources[existingIndex] = { type, items };
 }
  }

  public setOnSelect(callback: (result: SearchResult) => void): void {
 this.onSelect = callback;
  }

  public setOnCommand(callback: (command: Command) => void): void {
 this.onCommand = callback;
  }

  public setActivePanels(panelIds: string[]): void {
 this.activePanelIds = new Set(panelIds);
  }

  public open(onCancel?: () => void): void {
 if (this.overlay) return;
 this.onCancel = onCancel;
 this.createModal();
 this.input?.focus();
 this.showRecentOrEmpty();
  }

  public close(): void {
 this.onCancel = undefined;
 this.revealUntil = 0;
 this.resultsObserver?.disconnect();
 this.resultsObserver = null;
 if (this.overlay) {
 this.overlay.remove();
 this.overlay = null;
 this.input = null;
 this.resultsList = null;
 this.results = [];
 this.commandResults = [];
 this.selectedIndex = 0;
 }
  }

  private cancel(): void {
 const active = document.activeElement;
 const onCancel = active === document.body || this.overlay?.contains(active) ? this.onCancel : undefined;
 this.close();
 if (!this.overlay && document.activeElement === document.body) onCancel?.();
  }

  public isOpen(): boolean {
 return this.overlay !== null;
  }

  private createModal(): void {
 this.overlay = document.createElement('div');
 this.overlay.className = 'search-overlay';
 this.overlay.innerHTML = `
 <div class="search-modal">
 <div class="search-header">
 <span class="search-icon">⌘</span>
 <input type="text" class="search-input" placeholder="${this.placeholder}" autofocus />
 <kbd class="search-kbd">ESC</kbd>
 </div>
 <div class="search-results" tabindex="-1"></div>
 <div class="search-footer">
 <span><kbd>↑↓</kbd> ${t('modals.search.navigate')}</span>
 <span><kbd>↵</kbd> ${t('modals.search.select')}</span>
 <span><kbd>esc</kbd> ${t('modals.search.close')}</span>
 </div>
 </div>
 `;

 this.overlay.addEventListener('click', (e) => {
 if (e.target === this.overlay) this.cancel();
 });

 this.input = this.overlay.querySelector('.search-input');
 this.resultsList = this.overlay.querySelector('.search-results');

 this.input?.addEventListener('input', e => {
 if (e.currentTarget === this.input && this.input?.isConnected) this.handleSearch();
 });
 this.input?.addEventListener('focus', e => {
 if (e.currentTarget === this.input && this.resultsList) this.resultsList.tabIndex = -1;
 });
 this.input?.addEventListener('keydown', (e) => this.handleKeydown(e));
 this.resultsList?.addEventListener('keydown', e => this.handleKeydown(e));

 this.container.append(this.overlay);
 const list = this.resultsList;
 if (list) {
 const stopReveal = () => {
 if (list === this.resultsList) this.revealUntil = 0;
 };
 this.input?.addEventListener('blur', stopReveal);
 list.addEventListener('pointerdown', stopReveal);
 list.addEventListener('wheel', stopReveal, { passive: true });
 list.addEventListener('scroll', () => {
 if (window.performance.now() < this.revealUntil) this.revealAfterResize(list);
 });
 }
 if (list && typeof ResizeObserver !== 'undefined') {
 this.resultsObserver = new ResizeObserver(() => this.revealAfterResize(list));
 this.resultsObserver.observe(list);
 }
  }

  private revealAfterResize(list: HTMLElement): void {
 if (list !== this.resultsList || !list.isConnected || document.activeElement !== this.input) return;
 const selected = list.querySelector('.search-result-item.selected');
 if (!selected) return;
 const bounds = list.getBoundingClientRect();
 const row = selected.getBoundingClientRect();
 if (bounds.height <= 0 || row.height <= 0) return;
 if (row.top < bounds.top || row.height > bounds.height) {
 list.scrollTop += Math.floor(row.top - bounds.top);
 } else if (row.bottom > bounds.bottom) {
 list.scrollTop += Math.ceil(row.bottom - bounds.bottom);
 }
  }

  private matchCommands(query: string): CommandResult[] {
 if (query.length < 2) return [];
 const matched: CommandResult[] = [];
 for (const cmd of COMMANDS) {
 if (cmd.id.startsWith('panel:') && this.activePanelIds.size > 0) {
 const panelId = cmd.id.slice(6);
 if (!this.activePanelIds.has(panelId)) continue;
 }
 const keyword = cmd.keywords.find(word => word.includes(query) || (word.length >= 3 && query.includes(word)));
 if (keyword === undefined) continue;
 let score = 1;
 if (keyword === query) score = 3;
 else if (keyword.startsWith(query)) score = 2;
 matched.push({ command: cmd, score });
 }
 matched.sort((a, b) => b.score - a.score);
 return matched.slice(0, MAX_COMMANDS);
  }

  private groupMatches(query: string) {
 const byType = new Map<SearchResultType, (SearchResult & { _score: number })[]>();

 for (const source of this.sources) {
 for (const item of source.items) {
 const titleLower = item.title.toLowerCase();
 const subtitleLower = item.subtitle?.toLowerCase() ?? '';

 if (titleLower.includes(query) || subtitleLower.includes(query)) {
 const isPrefix = titleLower.startsWith(query) || subtitleLower.startsWith(query);
 const result = {
 type: source.type,
 id: item.id,
 title: item.title,
 subtitle: item.subtitle,
 data: item.data,
 _score: isPrefix ? 2 : 1,
 } as SearchResult & { _score: number };

 if (!byType.has(source.type)) byType.set(source.type, []);
 byType.get(source.type)!.push(result);
 }
 }
 }

 return byType;
  }

  private handleSearch(): void {
 const query = this.input?.value.trim().toLowerCase() ?? '';
 this.selectedIndex = 0;
 if (this.resultsList) this.resultsList.scrollTop = 0;

 if (!query) {
 this.commandResults = [];
 this.showRecentOrEmpty();
 return;
 }

 this.commandResults = this.matchCommands(query);

 const byType = this.groupMatches(query);
 const priority: SearchResultType[] = [
 'news', 'prediction', 'market', 'earthquake', 'outage',
 'conflict', 'hotspot', 'place', 'country',
 'base', 'pipeline', 'cable', 'datacenter', 'nuclear', 'irradiator',
 'techcompany', 'ailab', 'startup', 'techevent', 'techhq', 'accelerator'
 ];

 this.results = [];
 for (const type of priority) {
 const matches = byType.get(type) ?? [];
 matches.sort((a, b) => b._score - a._score);
 let limit = 3;
 if (type === 'news') limit = 6;
 else if (type === 'country' || type === 'place') limit = 4;
 this.results.push(...matches.slice(0, limit));
 if (this.results.length >= MAX_RESULTS) break;
 }
 this.results = this.results.slice(0, MAX_RESULTS);

 trackSearchUsed(query.length, this.results.length + this.commandResults.length);
 this.renderResults();
  }

  private showRecentOrEmpty(): void {
 this.results = [];

 if (this.recentSearches.length > 0) {
 this.renderRecent();
 } else {
 this.renderEmpty();
 }
  }

  private renderRecent(): void {
 if (!this.resultsList) return;

 this.resultsList.innerHTML = `<div class="search-section-header">${t('modals.search.recent')}</div>`;

 this.recentSearches.forEach((term, i) => {
 const item = document.createElement('div');
 item.className = `search-result-item recent${i === this.selectedIndex ? ' selected' : ''}`;
 item.dataset.recent = term;

 const icon = document.createElement('span');
 icon.className = 'search-result-icon';
 icon.textContent = '🕐';

 const title = document.createElement('span');
 title.className = 'search-result-title';
 title.textContent = term;

 item.append(icon);
 item.append(title);

 item.addEventListener('click', () => this.refill(item, term));

 this.resultsList!.append(item);
 });
  }

  private renderEmpty(): void {
 if (!this.resultsList) return;

 const tips: { icon: string; key: string; example: string }[] = [
 { icon: '\u{1F30D}', key: 'commands.tips.map', example: 'iran' },
 { icon: '\u{1F4CB}', key: 'commands.tips.panel', example: 'news' },
 { icon: '\u{1F4C4}', key: 'commands.tips.brief', example: 'brief china' },
 { icon: '\u{1F6E1}\uFE0F', key: 'commands.tips.layers', example: 'military layers' },
 { icon: '\u23F1\uFE0F', key: 'commands.tips.time', example: '24h' },
 { icon: '\u2699\uFE0F', key: 'commands.tips.settings', example: 'dark mode' },
 ];

 const random = window.crypto.getRandomValues(new Uint32Array(tips.length));
 for (let i = tips.length - 1; i > 0; i--) {
 const j = random[i]! % (i + 1);
 [tips[i], tips[j]] = [tips[j]!, tips[i]!];
 }
 const shuffled = tips.slice(0, 4);

 let html = `<div class="search-section-header">${t('modals.search.empty')}</div>`;
 shuffled.forEach((tip, i) => {
 html += `
 <div class="search-result-item tip-item${i === 0 ? ' selected' : ''}" data-tip-example="${escapeHtml(tip.example)}">
 <span class="search-result-icon">${tip.icon}</span>
 <div class="search-result-content">
 <div class="search-result-title">${escapeHtml(t(tip.key))}</div>
 </div>
 <kbd class="search-tip-example">${escapeHtml(tip.example)}</kbd>
 </div>`;
 });

 this.resultsList.innerHTML = html;

 this.resultsList.querySelectorAll<HTMLElement>('.tip-item').forEach((el) => {
 el.addEventListener('click', () => this.refill(el, el.dataset.tipExample ?? ''));
 });
  }

  private refill(row: HTMLElement, term: string): void {
 const input = this.input;
 if (!input || !row.isConnected || !this.resultsList?.contains(row)) return;
 input.value = term;
 this.handleSearch();
 if (input !== this.input || !input.isConnected) return;
 if (document.activeElement === document.body || this.overlay?.contains(document.activeElement)) {
 input.focus({ preventScroll: true });
 }
  }

  private get totalResultCount(): number {
 return this.commandResults.length + this.results.length;
  }

  private get selectableCount(): number {
 return this.input?.value.trim() === '' ? this.recentSearches.length : this.totalResultCount;
  }

  private renderResults(): void {
 if (!this.resultsList) return;

 if (this.totalResultCount === 0) {
 this.resultsList.innerHTML = `
 <div class="search-empty">
 <div class="search-empty-icon">\u2205</div>
 <div>${t('modals.search.noResults')}</div>
 </div>
 `;
 return;
 }

 const icons: Record<SearchResultType, string> = {
 country: '\u{1F3F3}\uFE0F',
 place: '\u{1F4CD}',
 news: '\u{1F4F0}',
 hotspot: '\u{1F4CD}',
 market: '\u{1F4C8}',
 prediction: '\u{1F3AF}',
 conflict: '\u2694\uFE0F',
 base: '\u{1F3DB}\uFE0F',
 pipeline: '\u{1F6E2}',
 cable: '\u{1F310}',
 datacenter: '\u{1F5A5}\uFE0F',
 earthquake: '\u{1F30D}',
 outage: '\u{1F4E1}',
 nuclear: '\u2622\uFE0F',
 irradiator: '\u269B\uFE0F',
 techcompany: '\u{1F3E2}',
 ailab: '\u{1F9E0}',
 startup: '\u{1F680}',
 techevent: '\u{1F4C5}',
 techhq: '\u{1F984}',
 accelerator: '\u{1F680}',
 exchange: '\u{1F3DB}\uFE0F',
 financialcenter: '\u{1F4B0}',
 centralbank: '\u{1F3E6}',
 commodityhub: '\u{1F4E6}',
 };

 let html = '';
 let globalIndex = 0;

 if (this.commandResults.length > 0) {
 html += '<div class="search-section-header">Commands</div>';
 for (const { command } of this.commandResults) {
 html += `
 <div class="search-result-item command-item ${globalIndex === this.selectedIndex ? 'selected' : ''}" data-index="${globalIndex}" data-command="${command.id}">
 <span class="search-result-icon">${command.icon}</span>
 <div class="search-result-content">
 <div class="search-result-title">${escapeHtml(resolveCommandLabel(command))}</div>
 </div>
 <span class="search-result-type">${escapeHtml(resolveCategoryLabel(command))}</span>
 </div>`;
 globalIndex++;
 }
 if (this.results.length > 0) {
 html += '<div class="search-section-header">Results</div>';
 }
 }

 for (const result of this.results) {
 html += `
 <div class="search-result-item ${globalIndex === this.selectedIndex ? 'selected' : ''}" data-index="${globalIndex}">
 <span class="search-result-icon">${icons[result.type]}</span>
 <div class="search-result-content">
 <div class="search-result-title">${this.highlightMatch(result.title)}</div>
 ${result.subtitle ? `<div class="search-result-subtitle">${escapeHtml(result.subtitle)}</div>` : ''}
 </div>
 <span class="search-result-type">${escapeHtml(t(`modals.search.types.${result.type}`) || result.type)}</span>
 </div>`;
 globalIndex++;
 }

 this.resultsList.innerHTML = html;

 this.resultsList.querySelectorAll('.search-result-item').forEach((el) => {
 el.addEventListener('click', () => {
 if (!el.isConnected || !this.resultsList?.contains(el)) return;
 const value = (el as HTMLElement).dataset.index ?? '';
 const index = Number.parseInt(value.length ? value : '0');
 this.selectResult(index);
 });
 });
  }

  private highlightMatch(text: string): string {
 const query = this.input?.value.trim() ?? '';
 const escapedText = escapeHtml(text);
 if (!query) return escapedText;

 const escapedQuery = escapeHtml(query);
 const pattern = escapedQuery.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
 const regex = new RegExp(`(${pattern})`, 'gi');
 return escapedText.replace(regex, '<mark>$1</mark>');
  }

  private cycleFocus(list: HTMLElement, fromInput: boolean): void {
 if (fromInput && list.scrollHeight > list.clientHeight) {
 list.tabIndex = 0;
 list.focus({ preventScroll: true });
 return;
 }
 this.input?.focus({ preventScroll: true });
 // Native End or PageDown scrolling can continue after Tab moves focus.
 if (!fromInput && document.activeElement === this.input) this.revealUntil = window.performance.now() + 400;
 this.revealAfterResize(list);
  }

  private handleKeydown(e: KeyboardEvent): void {
 const input = this.input;
 const list = this.resultsList;
 if (!input?.isConnected || !list?.isConnected || e.defaultPrevented || e.isComposing) return;
 if (e.currentTarget !== input && e.currentTarget !== list) return;
 if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
 e.preventDefault();
 e.stopPropagation();
 this.cycleFocus(list, e.currentTarget === input);
 return;
 }
 if (e.key === 'Escape') {
 e.preventDefault();
 e.stopPropagation();
 if (!e.repeat) this.cancel();
 return;
 }
 if (e.currentTarget === list) {
 const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
 if (plain || e.key === 'Enter' || e.key === 'ArrowUp' || e.key === 'ArrowDown') e.stopPropagation();
 return;
 }
 this.handleInputKey(e);
  }

  private handleInputKey(e: KeyboardEvent): void {
 switch (e.key) {
 case 'ArrowDown': {
 e.preventDefault();
 this.moveSelection(1);
 break;
 }
 case 'ArrowUp': {
 e.preventDefault();
 this.moveSelection(-1);
 break;
 }
 case 'Enter': {
 e.preventDefault();
 if (e.repeat && this.onCancel) return;
 this.selectResult(this.selectedIndex);
 break;
 }
 }
  }

  private moveSelection(delta: number): void {
 const max = this.selectableCount;
 if (max === 0) return;

 this.selectedIndex = (this.selectedIndex + delta + max) % max;
 this.updateSelection();
  }

  private updateSelection(): void {
 if (!this.resultsList) return;

 this.resultsList.querySelectorAll('.search-result-item').forEach((el, i) => {
 el.classList.toggle('selected', i === this.selectedIndex);
 });

 const selected = this.resultsList.querySelector('.selected');
 selected?.scrollIntoView({ block: 'nearest' });
  }

  private selectResult(index: number): void {
 if (index < 0 || index >= this.selectableCount) return;
 if (this.totalResultCount === 0) {
 const term = this.recentSearches[index];
 if (term && this.input) {
 this.input.value = term;
 this.handleSearch();
 }
 return;
 }

 if (index < this.commandResults.length) {
 const cmd = this.commandResults[index]?.command;
 if (cmd) {
 this.close();
 this.onCommand?.(cmd);
 return;
 }
 }

 const entityIndex = index - this.commandResults.length;
 const result = this.results[entityIndex];
 if (!result) return;

 this.saveRecentSearch(this.input?.value.trim() ?? '');
 this.close();
 this.onSelect?.(result);
  }

  private loadRecentSearches(): void {
 try {
 const stored = localStorage.getItem(RECENT_SEARCHES_KEY);
 const recent: unknown = stored ? JSON.parse(stored) : [];
 this.recentSearches = Array.isArray(recent) && recent.every(term => typeof term === 'string') ? recent : [];
 } catch {
 this.recentSearches = [];
 }
  }

  private saveRecentSearch(term: string): void {
 if (!term || term.length < 2) return;

 this.recentSearches = [
 term,
 ...this.recentSearches.filter(t => t !== term)
 ].slice(0, MAX_RECENT);

 try {
 localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(this.recentSearches));
 } catch {
 // Storage full, ignore
 }
  }
}

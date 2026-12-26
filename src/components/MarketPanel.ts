import { Panel } from './Panel';
import { t } from '@/services/i18n';
import type { MarketData, CryptoData } from '@/types';
import { formatPrice, formatChange, getChangeClass, getHeatmapClass } from '@/utils';
import { escapeHtml } from '@/utils/sanitize';

function miniSparkline(data: number[] | undefined, change: number | null, w = 50, h = 16): string {
  if (!data || data.length < 2) return '';
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const color = change != undefined && change >= 0 ? 'var(--green)' : 'var(--red)';
  const points = data.map((v, i) => {
 const x = (i / (data.length - 1)) * w;
 const y = h - ((v - min) / range) * (h - 2) - 1;
 return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" class="mini-sparkline"><polyline points="${points}" fill="none" stroke="${color}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function hasPrice<T extends { price: number | null }>(quote: T): quote is T & { price: number } {
  return Number.isFinite(quote.price);
}

function quoteChange({ change, sparkline }: Pick<MarketData, 'change' | 'sparkline'>, width?: number, height?: number) {
  if (change === null || !Number.isFinite(change)) return { direction: '', text: '—', chart: '' };
  return {
    direction: ' ' + getChangeClass(change),
    text: formatChange(change),
    chart: miniSparkline(sparkline, change, width, height),
  };
}

export class MarketPanel extends Panel {
  constructor() {
    const title = t('panels.markets');
    super({ id: 'markets', title });
    this.content.classList.add('markets-scroll');
    this.content.tabIndex = 0;
    this.content.setAttribute('role', 'region');
    this.content.setAttribute('aria-label', title);
  }

  public renderMarkets(data: MarketData[], rateLimited?: boolean): void {
 const validData = data.filter(quote => hasPrice(quote));
 if (validData.length === 0) {
 this.discardPendingContent();
 this.showError(rateLimited ? t('common.rateLimitedMarket') : t('common.failedMarketData'));
 return;
 }

 const html = validData
 .map((stock) => {
 const change = quoteChange(stock);
 return `
 <div class="market-item">
 <div class="market-info">
 <span class="market-name">${escapeHtml(stock.name)}</span>
 <span class="market-symbol">${escapeHtml(stock.display)}</span>
 </div>
 <div class="market-data">
 ${change.chart}
 <span class="market-price">${formatPrice(stock.price)}</span>
 <span class="market-change${change.direction}">${change.text}</span>
 </div>
 </div>
 `;
 })
 .join('');

 this.setContent(html);
  }
}

abstract class MarketGridPanel extends Panel {
  public override showError(message?: string): void {
 if (this.signal.aborted) return;
 this.discardPendingContent();
 super.showError(message);
  }
}

export class HeatmapPanel extends MarketGridPanel {
  constructor() {
 super({ id: 'heatmap', title: t('panels.heatmap') });
  }

  public renderHeatmap(data: { name: string; change: number | null }[]): void {
 const validData = data.filter((sector): sector is { name: string; change: number } => Number.isFinite(sector.change));

 if (validData.length === 0) {
 this.showError(t('common.failedSectorData'));
 return;
 }

 const html =
 '<div class="heatmap">' +
 validData
 .map(
 (sector) => `
 <div class="heatmap-cell ${getHeatmapClass(sector.change)}">
 <div class="sector-name">${escapeHtml(sector.name)}</div>
 <div class="sector-change ${getChangeClass(sector.change)}">${formatChange(sector.change)}</div>
 </div>
 `
 )
 .join('') +
 '</div>';

 this.setContent(html);
  }
}

export class CommoditiesPanel extends MarketGridPanel {
  constructor() {
 super({ id: 'commodities', title: t('panels.commodities') });
  }

  public renderCommodities(data: { display: string; price: number | null; change: number | null; sparkline?: number[] }[]): void {
 const validData = data.filter(quote => hasPrice(quote));

 if (validData.length === 0) {
 this.showError(t('common.failedCommodities'));
 return;
 }

 const html =
 '<div class="commodities-grid">' +
 validData
 .map((c) => {
 const change = quoteChange(c, 60, 18);
 return `
 <div class="commodity-item">
 <div class="commodity-name">${escapeHtml(c.display)}</div>
 ${change.chart}
 <div class="commodity-price">${formatPrice(c.price)}</div>
 <div class="commodity-change${change.direction}">${change.text}</div>
 </div>
 `;
 })
 .join('') +
 '</div>';

 this.setContent(html);
  }
}

export class CryptoPanel extends Panel {
  constructor() {
 super({ id: 'crypto', title: t('panels.crypto') });
  }

  public renderCrypto(data: CryptoData[]): void {
 if (data.length === 0) {
 this.showError(t('common.failedCryptoData'));
 return;
 }

 const html = data
 .map(
 (coin) => `
 <div class="market-item">
 <div class="market-info">
 <span class="market-name">${escapeHtml(coin.name)}</span>
 <span class="market-symbol">${escapeHtml(coin.symbol)}</span>
 </div>
 <div class="market-data">
 ${miniSparkline(coin.sparkline, coin.change)}
 <span class="market-price">$${coin.price.toLocaleString()}</span>
 <span class="market-change ${getChangeClass(coin.change)}">${formatChange(coin.change)}</span>
 </div>
 </div>
 `
 )
 .join('');

 this.setContent(html);
  }
}

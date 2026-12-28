import { Panel } from './Panel';
import { t } from '@/services/i18n';
import { h, replaceChildren } from '@/utils/dom-utils';
import type { TelegramFeedResponse } from '@/services/telegram-intel';

export class TelegramIntelPanel extends Panel {
  constructor() {
    super({
      id: 'telegram-intel',
      title: t('panels.telegramIntel'),
      showCount: true,
      trackActivity: false,
      infoTooltip: t('components.telegramIntel.disabled'),
    });
    this.showUnavailable();
  }

  // Preserve the existing panel and its layout, but never display cached or live data.
  public setData(response: TelegramFeedResponse): void;
  public setData(): void {
    this.showUnavailable();
  }

  private showUnavailable(): void {
    this.setCount(0);
    replaceChildren(this.content,
      h('div', { className: 'empty-state' }, t('components.telegramIntel.disabled')),
    );
  }
}

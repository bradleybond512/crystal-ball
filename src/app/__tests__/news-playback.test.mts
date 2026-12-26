import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test, { after, mock, type TestContext } from 'node:test';
import ts from 'typescript';
import '../../../tests/panels/register-hook.mjs';
import { getFetchCalls, happyWindow, POST_MOUNT_ERRORS } from '../../../tests/panels/setup-dom.mts';
import type { NewsItem } from '../../types';
import type { AppContext } from '../app-context';
import type { EventHandlerCallbacks } from '../event-handlers';

// The services barrel registers unrelated cache cleanup intervals on import.
mock.timers.enable({ apis: ['setInterval'] });
const { NewsPanel } = await import('../../components/NewsPanel');
const { analysisWorker } = await import('../../services');
const { getPanelHealthRegistry } = await import('../../services/diagnostics/diagnostics-state');
mock.timers.reset();
after(() => happyWindow.close());

const storage = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier !== '@/services/storage' || !context.parentURL?.endsWith('/PlaybackControl.ts')) {
      return nextResolve(specifier, context);
    }
    const source = `export async function getSnapshots() {
      return [1,2].map(timestamp => ({ timestamp, events: [{id: String(timestamp)}], predictions: [], hotspotLevels: {} }));
    }`;
    return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
  },
});
const { PlaybackControl } = await import('../../components/PlaybackControl');
storage.deregister();

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const styles = document.createElement('style');
styles.textContent = read('../../styles/main.css').replace(/^@import.*$/gm, '');
document.head.append(styles);
const handlers = {} as typeof import('../event-handlers');
const dependencies: Record<string, unknown> = { '@/components': { PlaybackControl }, '@/utils': { debounce: () => () => {} } };
const compiled = ts.transpileModule(read('../event-handlers.ts').replace(/import\.meta\.env/g, 'viteEnv'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
new Function('require', 'exports', 'viteEnv', compiled)((id: string) => dependencies[id] ?? {}, handlers, {});

async function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const container = document.createElement('main');
  document.body.append(container);
  const panel = new NewsPanel('world', 'World');
  container.append(panel.getElement());
  t.after(() => {
    panel.destroy();
    container.remove();
    document.body.classList.remove('playback-mode');
    assert.equal(getFetchCalls().length, 0);
    assert.deepEqual(POST_MOUNT_ERRORS, []);
  });
  const ctx = { container, newsPanels: { world: panel }, panels: {} } as unknown as AppContext;
  const reload = t.mock.fn(async () => {});
  const owner = new handlers.EventHandlerManager(ctx, { loadAllData: reload } as unknown as EventHandlerCallbacks);
  owner.setupPlaybackControl();
  const press = (name: string) => container.querySelector<HTMLButtonElement>('.playback-' + name)!.click();
  const flush = async () => {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(200);
  };
  const content = panel.getContentElement();
  const notice = (visible: boolean) => {
    const notices = panel.getElement().querySelectorAll('.news-playback-notice');
    assert.equal(notices.length, 1);
    assert.equal(content.contains(notices[0]!), false);
    assert.equal(notices[0]!.textContent, 'components.newsPanel.playbackNotice');
    // Happy DOM caches descendant styles when only the body class changes.
    notices[0]!.toggleAttribute('data-recalculate');
    assert.equal(getComputedStyle(notices[0]!).display !== 'none', visible);
  };
  press('toggle');
  await flush();
  return { panel, content, ctx, press, flush, reload, notice };
}

test('snapshot selection preserves settled news without starting a false 30 second source timeout', async t => {
  const { panel, content, ctx, press, flush, reload } = await fixture(t);
  panel.renderFilteredEmpty('No matching articles');
  await flush();
  const prior = getPanelHealthRegistry().get('world')?.lastError;
  press('dot');
  assert.equal(ctx.isPlaybackMode, true);
  assert.equal(ctx.latestClusters[0]?.id, '1');
  assert.ok(!content.querySelector('.panel-loading-radar'));
  t.mock.timers.tick(30000);
  assert.ok(!content.querySelector('.panel-state-unreachable'));
  assert.equal(content.querySelector('.panel-empty')?.textContent, 'No matching articles');
  assert.equal(getPanelHealthRegistry().get('world')?.lastError, prior);
  assert.equal(reload.mock.callCount(), 0);
});

test('a real request retains its original timeout, and source errors and disabled notices survive playback', async t => {
  const { panel, content, press } = await fixture(t);
  panel.showLoading('Existing request');
  t.mock.timers.tick(29000);
  press('dot');
  assert.equal(content.querySelector('.panel-loading-text')?.textContent, 'Existing request');
  t.mock.timers.tick(1000);
  assert.ok(content.querySelector('.panel-state-unreachable'));
  for (const message of ['Source unavailable', 'common.allSourcesDisabled']) {
    panel.showError(message);
    press('btn[data-action="next"]');
    assert.equal(content.querySelector('.error-message')?.textContent, message);
    assert.equal(getPanelHealthRegistry().get('world')?.lastError, message);
  }
});

test('one localized notice survives late news, filtering, repeated snapshots and collapse until Live or Close', async t => {
  const { panel, content, ctx, press, flush, notice, reload } = await fixture(t);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(analysisWorker, 'clusterNews', async (items: NewsItem[]) => {
    await pending;
    return items.map(item => ({
      id: item.title, primaryTitle: item.title, primarySource: item.source, primaryLink: item.link,
      firstSeen: item.pubDate, lastUpdated: item.pubDate, sourceCount: 1, topSources: [], allItems: [item], isAlert: false,
    }));
  });
  panel.renderNews([{ title: 'Current article', link: 'https://example.org/story', source: 'Fixture', pubDate: new Date(), isAlert: false }]);
  await flush();
  notice(false);
  press('dot');
  assert.equal(content.querySelector('.item-title')?.textContent, 'Current article');
  notice(true);
  release();
  await flush();
  assert.equal(content.querySelector('.item.clustered .item-title')?.textContent, 'Current article');
  notice(true);
  press('btn[data-action="next"]');
  assert.equal(ctx.latestClusters[0]?.id, '2');
  panel.renderFilteredEmpty('Filtered');
  await flush();
  assert.equal(content.querySelector('.panel-empty')?.textContent, 'Filtered');
  press('toggle');
  notice(true);
  assert.equal(reload.mock.callCount(), 0);
  press('toggle');
  await flush();
  press('live');
  notice(false);
  assert.equal(reload.mock.callCount(), 1);
  press('dot');
  notice(true);
  press('close');
  notice(false);
  assert.equal(ctx.isPlaybackMode, false);
  assert.equal(reload.mock.callCount(), 2);
});

test('English states that news can change independently of replay', () => {
  const english = JSON.parse(read('../../locales/en.json'));
  assert.equal(english.components.newsPanel.playbackNotice, 'This panel doesn’t follow playback. News may update.');
});

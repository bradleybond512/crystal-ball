import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import '../../../tests/panels/register-hook.mjs';
import '../../../tests/panels/setup-dom.mts';

const { GenericIntelFeedPanel } = await import('../GenericIntelFeedPanel.ts');
const { isDesktopRuntime } = await import('../../services/runtime.ts');
const title = 'Report <img src=x> & "details"';
const summary = 'Summary <b>literal</b>';
const badge = '<i>Agency</i>';
const https = 'https://NEWS.example.org:443/report?a=1&b=2%20words#section';
const http = 'http://news.example.org/article';

function mount(t: TestContext, desktop = false) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  if (desktop) {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
    t.after(() => { Reflect.deleteProperty(window, '__TAURI_INTERNALS__'); });
  }
  assert.equal(isDesktopRuntime(), desktop);
  const panel = new GenericIntelFeedPanel({ id: 'feed-links', title: 'Articles', showCount: true });
  const root = panel.getElement();
  document.body.append(root);
  t.after(() => { panel.destroy(); root.remove(); });
  return (links: (string | null)[]) => {
    panel.update(links.map(link => ({ link, title, date: null, source: 'Agency', badge, summary })));
    t.mock.timers.tick(200);
    const rows = Array.from(root.querySelectorAll<HTMLElement>('.intel-feed-row'));
    assert.equal(rows.length, links.length);
    assert.equal(root.querySelector('.panel-count')?.textContent, String(links.length));
    for (const row of rows) {
      assert.equal(row.querySelector('.sev-badge')?.textContent, badge);
      assert.ok(row.textContent.includes(title));
      assert.ok(row.textContent.includes(summary));
      assert.ok(!row.querySelector('img, b, i'));
    }
    return rows;
  };
}

for (const desktop of [false, true]) {
  test(`feed links preserve usable public destinations on ${desktop ? 'desktop' : 'web'}`, t => {
    const render = mount(t, desktop);
    const links = [https, 'https://bücher.example.org/?a=1&a=2&amp;literal=3'];
    if (!desktop) links.push(http);
    render(links).forEach((row, index) => {
      const anchor = row.querySelector('a');
      assert.ok(anchor);
      assert.equal(anchor.getAttribute('href'), new URL(links[index]!).href);
      assert.equal(anchor.textContent, title);
      assert.ok(!anchor.hasAttribute('tabindex') || anchor.tabIndex >= 0);
      assert.equal(anchor.target, '_blank');
      assert.ok(anchor.relList.contains('noopener'));
      assert.ok(anchor.relList.contains('noreferrer'));
      anchor.focus();
      assert.ok(document.activeElement === anchor);
    });
    if (desktop) {
      const prefix = 'https://news.example.org/';
      const limit = prefix.padEnd(4096, 'a');
      const rows = render([http, limit, limit + 'x', limit.slice(0, -1) + 'é']);
      assert.deepEqual(rows.map(row => Boolean(row.querySelector('a'))), [false, true, false, false]);
    }
  });
}

test('unsupported article destinations retain plain text and never leave a stale link', t => {
  const render = mount(t);
  assert.ok(render([https])[0]!.querySelector('a'));
  const rejected = [
    null, '', 'javascript:void(0)', 'data:text/plain,example', 'file:///example', 'ftp://news.example.org',
    '/article', '//news.example.org', '#section', '?article', 'https:news.example.org', 'https:///news.example.org',
    'https://user:pass@news.example.org', 'https://user@news.example.org', 'https://news.example.org:99999',
    'https://news.example.org/\narticle', 'https://news.example.org/\\article',
    'https://@news.example.org', 'https://host.lan', 'https://host.internal', 'https://host.home.arpa',
    'https://news.example.org:/path', 'https://bad..example.org', 'https://-bad.example.org',
    'https://intranet', 'https://localhost', 'https://dev.localhost.', 'https://printer.local.',
    'https://127.1', 'https://0x7f000001', 'https://192.168.1.2', 'https://100.64.0.1',
    'https://[::1]', 'https://[::ffff:192.168.1.2]', 'https://8.8.8.8', 'https://[2001:db8::1]',
  ];
  render(rejected).forEach((row, index) => assert.ok(!row.querySelector('a'), String(rejected[index])));
  assert.ok(render([https])[0]!.querySelector('a'));
});

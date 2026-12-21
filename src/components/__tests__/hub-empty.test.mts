import assert from 'node:assert/strict';
import test from 'node:test';
import type { GeoHubActivity } from '../../services/geo-activity';
import type { TechHubActivity } from '../../services/tech-activity';
import '../../../tests/panels/register-hook.mjs';
import '../../../tests/panels/setup-dom.mts';

const { GeoHubsPanel } = await import('../GeoHubsPanel.ts');
const { TechHubsPanel } = await import('../TechHubsPanel.ts');
const { getPanelHealthRegistry } = await import('../../services/diagnostics/diagnostics-state.ts');

const hub: GeoHubActivity & TechHubActivity = {
  hubId: 'first', name: 'First', city: 'First', country: 'UK', region: 'Europe', type: 'capital', tier: 'major',
  lat: 51, lon: 0, activityLevel: 'high', score: 50, newsCount: 1, hasBreaking: false,
  trend: 'stable', matchedKeywords: [], topStories: [{ title: 'Story', link: 'https://example.invalid/story' }],
};

for (const [HubPanel, id, message] of [
  [GeoHubsPanel, 'geo-hubs', 'common.noActiveGeoHubs'],
  [TechHubsPanel, 'tech-hubs', 'common.noActiveTechHubs'],
] as const) {
  for (const stage of ['debounce', 'offscreen', 'background']) {
    test(`${id} retires stories pending during ${stage} when an empty update arrives`, t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const original = globalThis.IntersectionObserver;
      let intersect!: (visible: boolean) => void;
      globalThis.IntersectionObserver = class extends original {
        constructor(private callback: IntersectionObserverCallback) { super(callback); }
        override observe(target: Element): void {
          intersect = isIntersecting => this.callback([{ target, isIntersecting } as IntersectionObserverEntry], this);
        }
      };
      t.after(() => { globalThis.IntersectionObserver = original; });
      let hidden = false;
      t.mock.getter(document, 'visibilityState', () => hidden ? 'hidden' : 'visible');
      function background(value: boolean) {
        hidden = value;
        document.dispatchEvent(new Event('visibilitychange'));
      }

      const registry = getPanelHealthRegistry();
      registry.clear();
      const panel = new HubPanel();
      const root = panel.getElement();
      document.body.append(root);
      t.after(() => { background(false); panel.destroy(); root.remove(); });
      const fresh = t.mock.method(panel, 'markFresh');
      const empty = () => {
        assert.equal(root.querySelector('.panel-count')?.textContent, '0');
        assert.equal(root.querySelector('.error-message')?.textContent, message);
        assert.ok(!root.querySelector('.hub-name, a.hub-top-story'));
        assert.equal(registry.get(id)?.lastError, message);
        assert.equal(registry.get(id)?.lastDataUpdateAt, undefined);
        assert.equal(fresh.mock.callCount(), 0);
      };

      if (stage === 'offscreen') intersect(false);
      if (stage === 'background') background(true);
      panel.setActivities([hub]);
      panel.setActivities([]);
      empty();
      if (stage === 'offscreen') intersect(true);
      if (stage === 'background') background(false);
      t.mock.timers.tick(600);
      empty();

      panel.setActivities([hub]);
      t.mock.timers.tick(200);
      assert.equal(root.querySelector('.panel-count')?.textContent, '1');
      assert.equal(root.querySelector('.hub-name')?.textContent, hub.name);
      assert.equal(root.querySelector('a.hub-top-story')?.getAttribute('href'), hub.topStories[0]!.link);
      assert.ok(!root.querySelector('.error-message'));
      assert.equal(registry.get(id)?.lastError, undefined);
      assert.ok(registry.get(id)?.lastDataUpdateAt);
      assert.equal(fresh.mock.callCount(), 1);
    });
  }
}

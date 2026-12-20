import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { GeoHubActivity } from '../../services/geo-activity';
import type { TechHubActivity } from '../../services/tech-activity';
import '../../../tests/panels/register-hook.mjs';
import '../../../tests/panels/setup-dom.mts';

const { GeoHubsPanel } = await import('../GeoHubsPanel.ts');
const { TechHubsPanel } = await import('../TechHubsPanel.ts');

function hub(id: string): GeoHubActivity & TechHubActivity {
  return {
    hubId: id, name: id, city: id, country: 'UK', region: 'Europe', type: 'capital', tier: 'major',
    lat: 51, lon: 0, activityLevel: 'high', score: 50, newsCount: 1, hasBreaking: false,
    trend: 'stable', matchedKeywords: [],
    topStories: [{ title: 'Story', link: 'https://example.org/story' }],
  };
}

for (const HubPanel of [GeoHubsPanel, TechHubsPanel]) {
  function mount(t: TestContext) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const panel = new HubPanel();
    const root = panel.getElement();
    document.body.append(root);
    t.after(() => { panel.destroy(); root.remove(); });
    const clicks: (GeoHubActivity | TechHubActivity)[] = [];
    panel.setOnHubClick(activity => clicks.push(activity));
    const render = () => t.mock.timers.tick(200);
    const first = hub('First');
    panel.setActivities([first]);
    render();
    function find(selector: string) {
      const element = root.querySelector<HTMLElement>(selector);
      assert.ok(element, selector);
      return element;
    }
    assert.equal(find('.hub-name').textContent, first.name);
    return { panel, first, clicks, render, find };
  }

  test(`${HubPanel.name} selects a nested hub label on first render`, t => {
    const { clicks, first, find } = mount(t);
    find('.hub-name').click();
    assert.deepEqual(clicks, [first]);
  });

  test(`${HubPanel.name} leaves top story clicks to their links`, t => {
    const { clicks, find } = mount(t);
    const link = find('a.hub-top-story');
    assert.equal(link.getAttribute('href'), 'https://example.org/story');
    link.addEventListener('click', event => event.preventDefault(), { once: true });
    link.click();
    assert.deepEqual(clicks, []);
  });

  test(`${HubPanel.name} identical markup calls the latest handler once with current metadata`, t => {
    const { panel, first, clicks, render, find } = mount(t);
    panel.setActivities([first]);
    render();
    const latest = { ...first, lat: 53 };
    panel.setActivities([latest]);
    render();
    const current: (GeoHubActivity | TechHubActivity)[] = [];
    panel.setOnHubClick(activity => current.push(activity));
    find('.hub-score').click();
    assert.deepEqual(current, [latest]);
    assert.deepEqual(clicks, []);
  });

  test(`${HubPanel.name} ignores removed hubs during redraw and selects the replacement`, t => {
    const { panel, clicks, render, find } = mount(t);
    const next = hub('Second');
    panel.setActivities([next]);
    find('.hub-name').click();
    assert.deepEqual(clicks, []);
    render();
    assert.equal(find('.hub-name').textContent, next.name);
    find('.hub-name').click();
    assert.deepEqual(clicks, [next]);
  });
}

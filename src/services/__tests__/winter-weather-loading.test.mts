import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const snow = `<kml><Document><Folder><Folder><name>Day 1</name>
  <Placemark><name>High</name><MultiGeometry><Polygon><outerBoundaryIs><LinearRing>
    <coordinates>-97,34 -96,34 -97,35 -97,34</coordinates>
  </LinearRing></outerBoundaryIs></Polygon></MultiGeometry></Placemark>
</Folder></Folder></Document></kml>`;

test('winter weather loads on demand, retries a failed module load and caches parsed outlooks', async (t) => {
  const barrel = new URL('../index.ts', import.meta.url).href;
  const winter = new URL('../wpc-winter-weather.ts', import.meta.url).href;
  const unavailable = new Error('winter module unavailable');
  const loads: string[] = [];
  let attempts = 0;
  const hook = registerHooks({
    resolve(id, context, next) {
      if (context.parentURL === barrel && id.startsWith('./')) {
        if (id !== './wpc-winter-weather') {
          return {
            shortCircuit: true,
            url: 'data:text/javascript,export const analysisWorker=null,activityTracker=null,generateSummary=null,translateText=null;',
          };
        }
        if (++attempts === 1) throw unavailable;
      }
      if (context.parentURL === winter && id === '@/services/data-freshness') {
        return { shortCircuit: true, url: 'data:text/javascript,export const dataFreshness={recordUpdate(){}};' };
      }
      if (id === 'fast-xml-parser') loads.push('parser');
      return next(id, context);
    },
    load(url, context, next) {
      if (url === winter) loads.push('winter');
      return next(url, context);
    },
  });
  t.after(() => hook.deregister());
  const requests = t.mock.method(globalThis, 'fetch', async (url: unknown) =>
    String(url).endsWith('psnow_gt_08_latest.kml') ? new Response(snow) : new Response(null, { status: 404 }));

  const { fetchWinterWeatherOutlooks } = await import('../index.ts');
  assert.equal(attempts, 0);
  assert.deepEqual(loads, []);
  await assert.rejects(fetchWinterWeatherOutlooks(), (error) => error === unavailable);
  assert.equal(requests.mock.callCount(), 0);

  const outlooks = await fetchWinterWeatherOutlooks();
  assert.deepEqual(loads, ['winter', 'parser']);
  assert.deepEqual(outlooks.map(({ day, threshold, probabilityPercent }) => [day, threshold, probabilityPercent]), [[1, '8in', 70]]);
  assert.equal(requests.mock.callCount(), 4);
  assert.equal(await fetchWinterWeatherOutlooks(), outlooks);
  assert.equal(requests.mock.callCount(), 4);
});

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

test('Google directions retain surrounding text and fall back on malformed instructions', async (t) => {
  const engine = new URL('../routing-engine.ts', import.meta.url).href;
  const hook = registerHooks({
    resolve(id, context, next) {
      if (context.parentURL === engine && id === '@/services/runtime-config') {
        return {
          shortCircuit: true,
          url: 'data:text/javascript,export const getRuntimeConfigSnapshot=()=>({secrets:{GOOGLE_MAPS_API_KEY:{value:"fixture"}}})',
        };
      }
      return next(id, context);
    },
  });
  t.after(() => hook.deregister());
  t.mock.method(console, 'warn', () => {});

  const hosts: string[] = [];
  const instructions: unknown[] = [
    '  Turn <b>le<i>ft</i></b><>  \n',
    'A<one<two\nthree>B\nC',
    'Past <b>Main</b> <<unfinished ',
    null,
    undefined,
  ];
  t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const host = new URL(String(input)).hostname;
    hosts.push(host);
    if (host === 'maps.googleapis.com') {
      const steps = instructions.map(html_instructions => ({ html_instructions, polyline: {}, distance: {}, duration: {} }));
      const leg = { steps, distance: {}, duration: {} };
      return Response.json({ routes: [{ legs: [leg], overview_polyline: {} }] });
    }
    if (host === 'valhalla1.openstreetmap.de') {
      return Response.json({ trip: { legs: [{ maneuvers: [{ instruction: 'Continue' }] }], summary: {} } });
    }
    return new Response(null, { status: 404 });
  });

  const { computeRoute } = await import('../routing-engine.ts');
  const from = { lat: 0, lon: 0 };
  const to = { lat: 1, lon: 1 };
  const route = await computeRoute(from, to);
  assert.ok(route);
  assert.equal(route.provider, 'Google');
  assert.deepEqual(route.steps.map(s => s.instruction), ['  Turn left  \n', 'AB\nC', 'Past Main <<unfinished ', '', '']);

  instructions.push(['unexpected array']);
  const fallback = await computeRoute(from, to);
  assert.ok(fallback);
  assert.equal(fallback.provider, 'Valhalla');
  assert.equal(fallback.steps[0]?.instruction, 'Continue');
  assert.deepEqual(hosts, ['maps.googleapis.com', 'maps.googleapis.com', 'valhalla1.openstreetmap.de']);
});

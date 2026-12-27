import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fetchDiseaseOutbreaks } from '../disease-outbreak.ts';

test('country extraction respects explicit fields, trailing parentheses and title delimiters', async t => {
  const date = '2026-12-25T12:00:00Z';
  const relief = [
    { title: 'Alpha in Peru (Japan)', country: [{ name: 'Canada' }] },
    { title: 'Bravo in Peru (Japan)  ' },
    { title: 'Charlie (Inner(Outer)' },
    { title: 'Delta ( A )' },
    { title: 'Echo (x) (y)' },
  ];
  const cases = [
    ['Foxtrot in Bad7 in New Zealand – note', 'New Zealand'],
    ['Golf in Rome in Italy-', 'Rome in Italy'],
    ['Hotel in X', 'Unknown'],
    ['India in X ', 'X'],
    ['Juliet in Peru,', 'Unknown'],
    ['Kilo in Peru.', 'Unknown'],
    ['Lima in Peru—note', 'Unknown'],
    ['Mike in Peru - note ()', 'Peru'],
    ['November in United\nStates', 'United\nStates'],
    ['Oscar within Peru', 'Unknown'],
  ];
  const requests = t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const url = String(input);
    if (url.includes('api.reliefweb.int/')) return Response.json({
      data: relief.map((fields, id) => ({ id: String(id), fields: { ...fields, date: { created: date } } })),
    });
    if (url.includes('www.who.int/')) return Response.json([
      ...cases.map(([Title]) => ({ Title, Date: date })),
      { Title: 'Papa in Peru', Country: '', Date: date },
      { title: 'Quebec (France)', country: 'Mexico', date },
      { Title: relief[1]!.title, Date: '2026-12-26T12:00:00Z' },
      { Title: relief[2]!.title, Date: date },
    ]);
    if (url.endsWith('/api/promed')) return Response.json({ alerts: [] });
    return new Response(null, { status: 404 });
  });
  const rows = await fetchDiseaseOutbreaks();
  assert.deepEqual(rows.map(r => r.title), [
    relief[1]!.title, relief[0]!.title, ...relief.slice(2).map(r => r.title),
    ...cases.map(([title]) => title), 'Papa in Peru', 'Quebec (France)',
  ]);
  assert.deepEqual(rows.filter(r => r.source === 'ReliefWeb').map(r => r.country), [
    'Canada', 'Inner(Outer', ' A ', 'y',
  ]);
  assert.deepEqual(rows.filter(r => r.source === 'WHO').map(r => [r.title, r.country]), [
    [relief[1]!.title, 'Japan'], ...cases, ['Papa in Peru', ''], ['Quebec (France)', 'Mexico'],
  ]);
  assert.equal(await fetchDiseaseOutbreaks(), rows);
  assert.equal(requests.mock.callCount(), 3);
});

for (const [label, run] of [['unmatched parentheses', '('], ['invalid country candidates', 'in A ']] as const) {
  test(`WHO country extraction recovers after a long run of ${label} within a bounded time`, () => {
    const service = new URL('../disease-outbreak.ts', import.meta.url);
    const code = `
      import assert from 'node:assert/strict';
      import { fetchDiseaseOutbreaks } from ${JSON.stringify(service.href)};
      const run = ${JSON.stringify(run)};
      const Title = 'Fixture ' + run.repeat(200_000 / run.length) + '! in France';
      globalThis.fetch = async url => {
        if (url.includes('www.who.int/')) return Response.json([{ Title }]);
        return Response.json(url.endsWith('/api/promed') ? { alerts: [] } : { data: [] });
      };
      const start = performance.now();
      const items = await fetchDiseaseOutbreaks();
      assert.ok(performance.now() - start < 2000, 'WHO ${label} processing exceeded 2s');
      assert.deepEqual(items.map(i => [i.source, i.country]), [['WHO', 'France']]);`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
      encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  });
}

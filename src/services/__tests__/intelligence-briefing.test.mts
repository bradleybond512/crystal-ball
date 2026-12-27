import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import type * as Briefing from '../intelligence-briefing.ts';

const source = readFileSync(new URL('../intelligence-briefing.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

function fixture(response: string) {
  const providers = new Map<string, unknown>([
    ['./situation-engine', { situationEngine: { getSituations: () => [] } }],
    ['./unified-alerts', { unifiedAlertStore: { getAll: () => [] } }],
    ['./ema-forecast', { forecastRegions: () => [] }],
    ['./weather-threat-convergence', { getActiveConvergences: () => [] }],
    ['./correlation-matrix', { getHotspots: () => [] }],
    ['./claude-agent', { runClaudeAgent: async () => ({ response }) }],
    ['./summarization', { generateSummary: () => assert.fail('unexpected fallback') }],
  ]);
  const storage = new Map<string, string>();
  const api = {} as typeof Briefing;
  runInNewContext(outputText, {
    exports: api,
    require(id: string) {
      assert.ok(providers.has(id), id);
      return providers.get(id);
    },
    localStorage: { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) },
    crypto: { randomUUID: () => 'fixture-id' },
  });
  return api;
}

if (process.argv[2] === 'unclosed-tag') {
  const title = '**[HIGH]' + ' '.repeat(200_000) + 'unclosed';
  const api = fixture('## ACTIVE THREATS\n- ' + title);
  const start = performance.now();
  const { sections } = await api.generateBriefing();
  assert.ok(performance.now() - start < 2000, 'briefing processing exceeded 2s');
  assert.equal(sections[0]?.severity, 'high');
  assert.equal(sections[0]?.items?.length, 1);
  const item = sections[0]?.items?.[0];
  assert.equal(item?.title, title);
  assert.equal(item?.detail, '');
  assert.equal(item?.severity, undefined);
} else {
  test('generated threats preserve list order, first severity, multiline whitespace and plain fallbacks', async () => {
    const raw = [
      '## ACTIVE THREATS',
      '- **[LOW] First**: detail',
      '* **[CRITICAL] Second** without colon',
      '- plain item',
      '- **[HIGH]**: ignored detail',
      '- **[MEDIUM] unfinished',
      '- **[LOW] Across**:',
      '* next bullet becomes detail',
      '- **[HIGH]',
      '  Wrapped title**: wrapped detail',
      '## ECONOMIC OUTLOOK',
      '- plain text',
    ].join('\n');
    const api = fixture(raw);
    const notifications: Briefing.IntelligenceBriefing[] = [];
    const unsubscribe = api.subscribeBriefing(b => notifications.push(b));
    const briefing = await api.generateBriefing();
    unsubscribe();
    assert.equal(briefing.raw, raw);
    assert.equal(briefing.provider, 'claude');
    assert.equal(briefing.sections.length, 2);
    const first = briefing.sections[0]!;
    assert.equal(first.type, 'active-threats');
    assert.equal(first.severity, 'low');
    assert.deepEqual(Array.from(first.items!, item => [item.title, item.detail, item.severity]), [
      ['First', 'detail', 'low'],
      ['Second', 'without colon', 'critical'],
      ['plain item', '', undefined],
      ['', '', 'high'],
      ['**[MEDIUM] unfinished', '', undefined],
      ['Across', '* next bullet becomes detail', 'low'],
      ['Wrapped title', 'wrapped detail', 'high'],
    ]);
    assert.equal(briefing.sections[1]?.items, undefined);
    assert.deepEqual(notifications, [briefing]);
    assert.equal(JSON.stringify(api.getCachedBriefing()), JSON.stringify(briefing));
  });

  test('an unclosed severity tag with a long whitespace run falls back to plain text in bounded time', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), 'unclosed-tag'], {
      encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  });
}

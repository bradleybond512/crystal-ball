import '../helpers/loopback-only.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { graphRequire, ownedRuntimeFixture, websocketExchange } from '../helpers/dependency-runtime-fixture.mjs';

test('scripts installed dependency graph', { timeout: 20_000 }, async (t) => {
  ownedRuntimeFixture(t);
  const require = graphRequire('scripts');
  await t.test('ws exchanges messages on an owned loopback server', { timeout: 5000 }, async (child) => {
    const reply = await websocketExchange(child, require('ws'), 'scripts-fixture-response');
    assert.equal(reply, 'scripts-fixture-response');
  });
  await t.test('retired Telegram chain is absent from the actual scripts graph', () => {
    const retiredPackages = ['telegram', 'htmlparser2', 'domutils'];
    for (const name of retiredPackages) {
      assert.throws(() => require(name), /dependency must appear in the installed graph lock/);
      assert.equal(existsSync(new URL('../../scripts/node_modules/' + name, import.meta.url)), false);
    }
  });
});

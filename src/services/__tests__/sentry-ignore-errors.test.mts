import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function servicePattern(): RegExp {
  const source = readFileSync(new URL('../../main.ts', import.meta.url), 'utf8');
  const file = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true);
  const matches: string[] = [];
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement)) continue;
    const call = statement.expression;
    if (!ts.isCallExpression(call) || call.expression.getText(file) !== 'Sentry.init') continue;
    const options = call.arguments[0];
    assert.ok(options && ts.isObjectLiteralExpression(options));
    for (const property of options.properties) {
      if (!ts.isPropertyAssignment(property) || property.name.getText(file) !== 'ignoreErrors') continue;
      assert.ok(ts.isArrayLiteralExpression(property.initializer));
      for (const entry of property.initializer.elements) {
        if (ts.isRegularExpressionLiteral(entry) && entry.text.includes(String.raw`\/uv\/service\/`)) {
          matches.push(entry.text);
        }
      }
    }
  }
  assert.equal(matches.length, 1, 'expected one UV service pattern in Sentry.init ignoreErrors');
  const literal = matches[0]!;
  const end = literal.lastIndexOf('/');
  return new RegExp(literal.slice(1, end), literal.slice(end + 1));
}

test('Sentry ignores the UV service marker only after a same-line function error', () => {
  const pattern = servicePattern();
  for (const message of [
    'TypeError: obj.long_name9 is not a function at /uv/service/worker.js',
    '_ is not a function/uv/service/',
    '9 is not a functionality/uv/service/',
    'x is not a function ! is not a function /uv/service/',
    'x is not a function y is not a function /uv/service/',
    '/uv/service/ x is not a function /uv/service/',
  ]) assert.equal(pattern.test(message), true, message);
  for (const message of [
    ' is not a function /uv/service/',
    'é is not a function /uv/service/',
    'x  is not a function /uv/service/',
    'x is NOT a function /uv/service/',
    'x is not a function /UV/service/',
    'x is not a function /uv/service',
    '/uv/service/ x is not a function',
  ]) assert.equal(pattern.test(message), false, message);
  for (const separator of ['\n', '\r', '\r\n', '\u2028', '\u2029']) {
    assert.equal(pattern.test(`x is not a function${separator}/uv/service/`), false);
    assert.equal(pattern.test(`other${separator}x is not a function /uv/service/`), true);
  }
});

for (const [label, token, count] of [
  ['long identifier', 'a', 200_000],
  ['repeated markers', 'x is not a function ', 30_000],
] as const) {
  test(`Sentry bounds UV service matching for ${label} input`, () => {
    const pattern = servicePattern();
    const code = `
      import assert from 'node:assert/strict';
      const pattern = new RegExp(${JSON.stringify(pattern.source)}, ${JSON.stringify(pattern.flags)});
      const input = ${JSON.stringify(token)}.repeat(${count});
      const start = performance.now();
      assert.equal(pattern.test(input), false);
      assert.equal(pattern.test(input + 'x is not a function /uv/service/'), true);
      assert.ok(performance.now() - start < 2000, 'UV service matching exceeded 2s');`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  });
}

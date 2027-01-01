import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateVerdict, requiredReviewers, reviewerModelAllowed } from '../scripts/verify-review-verdict.mjs';
import {
  OVERRIDES,
  deriveScriptIndex,
  selectScripts,
  ciVerdict,
  isRunnerAllowlisted,
  commandToStages,
  prDeclaredOverrides,
  mergeOverrides,
} from '../scripts/targeted-tests.mjs';
import { parseVerdictLine, codexExecArgs, codexMayReview, CI_REVIEW_MODEL } from '../scripts/ci-codex-review.mjs';
import { expectedReviewer, verdictAdvice } from '../scripts/cross-agent-check.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

// ── verify-review-verdict: pure validation ──

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

function goodVerdict(overrides = {}) {
  return JSON.stringify({
    reviewedSha: SHA_A,
    reviewer: 'codex',
    model: 'gpt-6.1-sol',
    verdict: 'approve',
    blockingFindings: 0,
    reviewedAt: '2026-08-01T00:00:00.000Z',
    evidence: 'Confirmed. The repair is sound and complete. No blocking findings remain after inspection.',
    ...overrides,
  });
}

function verdictEntry(status = 'A', file = `.agentic/reviews/${SHA_A}.json`) {
  return { status, file };
}

test('non-agent branches require no verdict', () => {
  assert.equal(requiredReviewers('dependabot/npm_and_yarn/foo'), null);
  const r = validateVerdict({ branch: 'dependabot/npm_and_yarn/foo', headEntries: [{ status: 'M', file: 'package.json' }], headParent: SHA_A, verdictJson: '' });
  assert.equal(r.ok, true);
});

test('a code tip on an agent branch fails with recording instructions', () => {
  const r = validateVerdict({
    branch: 'claude/feature',
    headEntries: [{ status: 'M', file: 'src/app/data-loader.ts' }],
    headParent: SHA_A,
    verdictJson: '',
  });
  assert.equal(r.ok, false);
  assert.match(r.failures[0], /not a verdict-only commit/);
  assert.match(r.failures[0], /--record/);
});

test('a valid codex verdict commit on claude/* passes', () => {
  const r = validateVerdict({
    branch: 'claude/feature',
    headEntries: [verdictEntry()],
    headParent: SHA_A,
    verdictJson: goodVerdict(),
  });
  assert.equal(r.ok, true, JSON.stringify(r.failures ?? []));
});

test('self-review is rejected: claude reviewing claude/*', () => {
  const r = validateVerdict({
    branch: 'claude/feature',
    headEntries: [verdictEntry()],
    headParent: SHA_A,
    verdictJson: goodVerdict({ reviewer: 'claude' }),
  });
  assert.equal(r.ok, false);
  assert.ok(r.failures.some((f) => /Self-review does not count/.test(f)));
});

test('a verdict pinning the wrong sha is rejected', () => {
  const r = validateVerdict({
    branch: 'claude/feature',
    headEntries: [verdictEntry()],
    headParent: SHA_A,
    verdictJson: goodVerdict({ reviewedSha: SHA_B }),
  });
  assert.equal(r.ok, false);
  assert.ok(r.failures.some((f) => /pins b{40}.*reviewed commit is a{40}/.test(f)));
});

test('a verdict commit smuggling a code file is rejected', () => {
  const r = validateVerdict({
    branch: 'claude/feature',
    headEntries: [verdictEntry(), { status: 'M', file: 'src/services/weather/weather.ts' }],
    headParent: SHA_A,
    verdictJson: goodVerdict(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.failures.some((f) => /Offending entries.*weather\.ts/.test(f)));
});

test('rename smuggling decomposes to a delete and is rejected', () => {
  // `git mv src/x.ts .agentic/reviews/<sha>.json` under --no-renames shows
  // D src/x.ts + A .agentic/reviews/<sha>.json — the D must fail the commit.
  const r = validateVerdict({
    branch: 'claude/feature',
    headEntries: [{ status: 'D', file: 'src/services/weather/weather.ts' }, verdictEntry()],
    headParent: SHA_A,
    verdictJson: goodVerdict(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.failures.some((f) => /Offending entries.*D src\/services\/weather\/weather\.ts/.test(f)));
});

test('a delete inside the protocol dir is still rejected', () => {
  const r = validateVerdict({
    branch: 'claude/feature',
    headEntries: [verdictEntry(), { status: 'D', file: `.agentic/reviews/${SHA_B}.json` }],
    headParent: SHA_A,
    verdictJson: goodVerdict(),
  });
  assert.equal(r.ok, false);
});

test('non-approve verdicts, nonzero blocking counts, and thin evidence are rejected', () => {
  for (const [overrides, pattern] of [
    [{ verdict: 'request_changes' }, /not "approve"/],
    [{ blockingFindings: 2 }, /blockingFindings is 2/],
    [{ evidence: 'looks good' }, /quote the reviewer's actual concluding output/],
  ]) {
    const r = validateVerdict({
      branch: 'codex/feature',
      headEntries: [verdictEntry()],
      headParent: SHA_A,
      verdictJson: goodVerdict({ reviewer: 'claude', ...overrides }),
    });
    assert.equal(r.ok, false, JSON.stringify(overrides));
    assert.ok(r.failures.some((f) => pattern.test(f)), `${pattern} not found in ${JSON.stringify(r.failures)}`);
  }
});

// ── verify-review-verdict: end-to-end against a fixture repo ──

function fixtureRepo(branch) {
  const dir = mkdtempSync(join(tmpdir(), 'verdict-fixture-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', branch);
  git('config', 'user.name', 'fixture');
  git('config', 'user.email', 'fixture@invalid.test');
  writeFileSync(join(dir, 'code.txt'), 'v1\n');
  git('add', 'code.txt');
  git('commit', '-q', '-m', 'feat: code');
  return { dir, git };
}

function runVerify(dir) {
  const env = { ...process.env };
  delete env.GITHUB_HEAD_REF; // branch must come from the fixture repo
  return spawnSync(process.execPath, [join(root, 'scripts/verify-review-verdict.mjs')], { cwd: dir, encoding: 'utf8', env });
}

test('end-to-end: --record produces a tip that verifies, and a later code push breaks it', () => {
  const { dir, git } = fixtureRepo('claude/e2e');
  const evidencePath = join(dir, 'evidence.txt');
  writeFileSync(evidencePath, 'Confirmed sound and complete after full inspection of the diff. No blocking findings.');

  assert.equal(runVerify(dir).status, 1, 'code tip must fail before recording');

  const env = { ...process.env };
  delete env.GITHUB_HEAD_REF;
  const rec = spawnSync(
    process.execPath,
    [join(root, 'scripts/verify-review-verdict.mjs'), '--record', '--reviewer', 'codex', '--model', 'gpt-6.1-sol', '--evidence-file', evidencePath],
    { cwd: dir, encoding: 'utf8', env },
  );
  assert.equal(rec.status, 0, rec.stderr);
  assert.equal(runVerify(dir).status, 0, 'verdict tip must verify');

  // Stacking a second verdict on a verdict tip must refuse.
  const rec2 = spawnSync(
    process.execPath,
    [join(root, 'scripts/verify-review-verdict.mjs'), '--record', '--reviewer', 'codex', '--model', 'gpt-6.1-sol', '--evidence-file', evidencePath],
    { cwd: dir, encoding: 'utf8', env },
  );
  assert.equal(rec2.status, 1);
  assert.match(`${rec2.stderr}`, /do not stack verdicts/);

  // The #1601 scenario: code pushed after approval must invalidate the check.
  writeFileSync(join(dir, 'code.txt'), 'v2\n');
  git('add', 'code.txt');
  git('commit', '-q', '-m', 'feat: sneak in more code');
  const after = runVerify(dir);
  assert.equal(after.status, 1, 'stale approval must not survive a new push');
  assert.match(`${after.stderr}`, /not a verdict-only commit/);
});

// ── reviewer model policy (Codex: newest Sol; Claude: Sonnet only) ──

test('reviewer models: Codex needs gpt-6.1-sol or newer, Claude needs Sonnet', () => {
  for (const id of ['gpt-6.1-sol', 'GPT-6.1-Sol', 'gpt-6.2-sol', 'gpt-7-sol', 'gpt-10.0-sol']) {
    assert.equal(reviewerModelAllowed('codex', id), true, id);
  }
  for (const id of ['gpt-6-sol', 'gpt-5.6-sol', 'gpt-6.1-sol-mini', 'gpt-6.1-luna', 'gpt-6.1', 'gpt-06.1-sol', 'gpt-6.01-sol', '', undefined, 'claude-sonnet-4-6']) {
    assert.equal(reviewerModelAllowed('codex', id), false, String(id));
  }
  for (const id of ['claude-sonnet-4-6', 'sonnet', 'claude-sonnet-5', 'claude-sonnet-4-5-20250929', 'claude-sonnet-4-20250514', 'claude-sonnet-4-6[1m]', 'sonnet[1m]']) {
    assert.equal(reviewerModelAllowed('claude', id), true, id);
  }
  for (const id of ['claude-opus-5-5', 'opus', 'claude-haiku-4-5', 'sonnet-evil', 'gpt-6.1-sol', '', undefined,
    'sonnet-4-opus', 'sonnet-4..', 'claude-sonnet-4-6-evil', 'claude-sonnet-4.6', 'claude-sonnet-', 'sonnet-4', 'claude-sonnet-4-6[2m]', 'claude-3-5-sonnet-20241022']) {
    assert.equal(reviewerModelAllowed('claude', id), false, String(id));
  }
});

test('a verdict without an allowed model is rejected', () => {
  for (const model of [undefined, 'gpt-6-sol', 'claude-sonnet-4-6']) {
    const r = validateVerdict({
      branch: 'claude/feature', headEntries: [verdictEntry()], headParent: SHA_A, verdictJson: goodVerdict({ model }),
    });
    assert.equal(r.ok, false, String(model));
    assert.match(r.failures.join('\n'), /Review model/);
  }
});

test('a Sonnet verdict on codex/* passes; an Opus one is rejected', () => {
  const base = { branch: 'codex/feature', headEntries: [verdictEntry()], headParent: SHA_A };
  const ok = validateVerdict({ ...base, verdictJson: goodVerdict({ reviewer: 'claude', model: 'claude-sonnet-4-6' }) });
  assert.equal(ok.ok, true, JSON.stringify(ok.failures ?? []));
  const r = validateVerdict({ ...base, verdictJson: goodVerdict({ reviewer: 'claude', model: 'claude-opus-5-5' }) });
  assert.equal(r.ok, false);
  assert.match(r.failures.join('\n'), /Sonnet/);
});

test('--record refuses a missing or disallowed model and commits nothing', () => {
  const { dir, git } = fixtureRepo('claude/model-policy');
  const evidencePath = join(dir, 'evidence.txt');
  writeFileSync(evidencePath, 'Confirmed sound and complete after full inspection of the diff. No blocking findings.');
  const env = { ...process.env };
  delete env.GITHUB_HEAD_REF;
  const tip = git('rev-parse', 'HEAD');
  const run = (...extra) => spawnSync(
    process.execPath,
    [join(root, 'scripts/verify-review-verdict.mjs'), '--record', '--reviewer', 'codex', ...extra, '--evidence-file', evidencePath],
    { cwd: dir, encoding: 'utf8', env },
  );
  assert.equal(run().status, 2, 'no --model');
  const old = run('--model', 'gpt-6-sol');
  assert.notEqual(old.status, 0);
  assert.match(old.stderr, /not allowed for codex/);
  assert.equal(git('rev-parse', 'HEAD'), tip, 'nothing may be committed');
  assert.equal(existsSync(join(dir, '.agentic')), false);
});

test('CI Sol review applies only where a Codex reviewer may approve', () => {
  for (const branch of ['claude/x', 'codex/x', 'copilot/x', 'feature/x', 'main', 'unknown-branch']) {
    assert.equal(codexMayReview(branch), requiredReviewers(branch)?.includes('codex') ?? false, branch);
  }
  // Even if the workflow misroutes codex/* here, the script refuses before reviewing.
  const r = spawnSync(process.execPath, [join(root, 'scripts/ci-codex-review.mjs')], {
    cwd: mkdtempSync(join(tmpdir(), 'ci-route-')), encoding: 'utf8',
    env: { ...process.env, GITHUB_HEAD_REF: 'codex/x' },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /needs a Sonnet verdict/);
});

/** The workflow's Review gate script, dedented, so its routing can run against stubs. */
function reviewGateScript() {
  const lines = readFileSync(join(root, '.github/workflows/cross-agent-review.yml'), 'utf8').split('\n');
  const start = lines.findIndex((l) => l.trim() === '- name: Review gate');
  const runAt = lines.findIndex((l, i) => i > start && /^\s+run: \|$/.test(l));
  const indent = lines[runAt].search(/\S/);
  const body = [];
  for (const line of lines.slice(runAt + 1)) {
    if (line.trim() !== '' && line.search(/\S/) <= indent) break;
    body.push(line);
  }
  const pad = Math.min(...body.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  return body.map((l) => l.slice(pad)).join('\n');
}

function reviewGateFixture(t, { npmExit = 0, codexExit = 0, missingMain = '', omitCodex = false } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'review-gate-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  const checkout = join(dir, 'untrusted-checkout');
  const runnerTemp = join(dir, 'runner-temp');
  const trusted = join(dir, 'trusted-main');
  for (const folder of [bin, checkout, runnerTemp, trusted]) mkdirSync(folder);
  const calls = join(dir, 'calls.jsonl');
  writeFileSync(calls, '');
  const writeTool = (name, body) => writeFileSync(join(bin, name), `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  const fixtures = {
    'package.json': existsSync(join(root, '.github/tools/codex/package.json')) ? readFileSync(join(root, '.github/tools/codex/package.json'), 'utf8') : '{"dependencies":{"@openai/codex":"0.146.0"}}',
    'package-lock.json': existsSync(join(root, '.github/tools/codex/package-lock.json')) ? readFileSync(join(root, '.github/tools/codex/package-lock.json'), 'utf8') : '{"lockfileVersion":3,"packages":{}}',
    '.npmrc': 'ignore-scripts=true\nregistry=https://registry.npmjs.org/\n',
    'ci-codex-review.mjs': readFileSync(join(root, 'scripts/ci-codex-review.mjs'), 'utf8'),
    'verify-review-verdict.mjs': 'console.log("fixture verifier");\n',
  };
  for (const [file, body] of Object.entries(fixtures)) writeFileSync(join(trusted, file), body);
  mkdirSync(join(checkout, 'scripts'));
  writeFileSync(join(checkout, 'scripts/ci-codex-review.mjs'), 'throw new Error("PR-controlled reviewer executed");\n');
  writeFileSync(join(checkout, '.npmrc'), 'registry=https://untrusted.example.invalid/\nignore-scripts=false\n');
  const logPrefix = `const fs = require('node:fs'); const path = require('node:path'); const log = (row) => fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(row) + '\\n');\n`;
  writeTool('git', logPrefix + `
const args = process.argv.slice(2);
log({tool:'git',args});
if (args[0] === 'show' || args[0] === 'cat-file') {
  const ref = args.at(-1);
  if (!ref.startsWith('origin/main:')) process.exit(74);
  const name = path.basename(ref);
  if (name === ${JSON.stringify(missingMain)}) process.exit(75);
  if (args[0] === 'show') process.stdout.write(fs.readFileSync(path.join(${JSON.stringify(trusted)}, name)));
} else if (args[0] === 'diff') process.stdout.write('diff --git a/source b/source\\n+changed\\n');
`);
  const fakeCodex = logPrefix + `
const args = process.argv.slice(2);
log({tool:'codex',args,cwd:process.cwd(),keyPresent:!!process.env.OPENAI_API_KEY});
if (${codexExit}) process.exit(${codexExit});
process.stdin.resume();
process.stdin.on('end', () => console.log('{"blockingFindings":0,"findings":[]}'));
`;
  writeTool('npm', logPrefix + `
const args = process.argv.slice(2);
log({tool:'npm',args,cwd:process.cwd(),env:Object.keys(process.env),config:fs.existsSync('.npmrc') ? fs.readFileSync('.npmrc','utf8') : null,manifest:fs.existsSync('package.json') ? fs.readFileSync('package.json','utf8') : null,lock:fs.existsSync('package-lock.json') ? fs.readFileSync('package-lock.json','utf8') : null});
if (args.includes('ci') && !${omitCodex}) {
  const dest = path.join(process.cwd(),'node_modules/.bin');
  fs.mkdirSync(dest,{recursive:true});
  fs.writeFileSync(path.join(dest,'codex'), ${JSON.stringify(`#!${process.execPath}\n${fakeCodex}`)}, {mode:0o755});
}
if (${npmExit}) process.exit(${npmExit});
`);
  writeTool('codex', logPrefix + "log({tool:'ambient-codex'}); process.exit(76);");
  writeTool('node', logPrefix + `
const args = process.argv.slice(2);
log({tool:'node',args,path:process.env.PATH,keyPresent:!!process.env.OPENAI_API_KEY});
const {spawnSync} = require('node:child_process');
const result=spawnSync(${JSON.stringify(process.execPath)},args,{stdio:'inherit',env:process.env});
process.exit(result.status ?? 1);
`);
  const after = join(dir, 'after-review.mjs');
  writeFileSync(after, 'console.log("fixture subsequent child");\n');
  return {
    checkout, runnerTemp, fixtures,
    run({ branch = 'claude/x', mode = 'on', sameRepo = 'true', key = 'fixture-key-not-a-credential' } = {}) {
      writeFileSync(calls, '');
      const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', `${reviewGateScript()}\nnode "$AFTER_SCRIPT"\n`], {
        cwd: checkout, encoding: 'utf8',
        env: { PATH: `${bin}:/usr/bin:/bin`, RUNNER_TEMP: runnerTemp, TMPDIR: tmpdir(), GITHUB_HEAD_REF: branch, CI_CODEX_MODE: mode, IS_SAME_REPO: sameRepo, OPENAI_API_KEY: key, AFTER_SCRIPT: after, NODE_OPTIONS: '--conditions=fixture', NPM_TOKEN: 'fixture-npm-token', NODE_AUTH_TOKEN: 'fixture-node-auth', NPM_CONFIG_REGISTRY: 'https://untrusted.example.invalid/', npm_config_userconfig: join(checkout, '.npmrc'), NPM_CONFIG_OMIT: 'optional' },
      });
      const events = readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
      assert.equal(`${result.stdout}${result.stderr}`.includes('fixture-key-not-a-credential'), false, 'API key is never output');
      return { result, events };
    },
  };
}

function reviewCalls(events) {
  return events.filter((e) => e.tool === 'node' && /(?:ci-codex-review|verify-review-verdict)\.mjs$/.test(e.args[0]));
}

test('workflow routing keeps Codex/Sonnet, fork and mode boundaries under strict bash', (t) => {
  const fixture = reviewGateFixture(t);
  for (const [branch, mode, sameRepo, expected] of [
    ['codex/x', 'on', 'true', 'verify-review-verdict.mjs'],
    ['claude/x', 'on', 'true', 'ci-codex-review.mjs'],
    ['copilot/x', 'on', 'true', 'ci-codex-review.mjs'],
    ['claude/x', 'off', 'true', 'verify-review-verdict.mjs'],
    ['claude/x', 'on', 'false', 'verify-review-verdict.mjs'],
    ['feature/x', 'on', 'true', null],
  ]) {
    const { result, events } = fixture.run({ branch, mode, sameRepo });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(reviewCalls(events).map((e) => e.args[0].split('/').at(-1)).at(0) ?? null, expected);
    assert.equal(events.filter((e) => e.tool === 'npm').length, expected === 'ci-codex-review.mjs' ? 1 : 0);
  }
});

test('workflow installs only main-locked Codex without keys/config inheritance and scopes its PATH', (t) => {
  const fixture = reviewGateFixture(t);
  const { result, events } = fixture.run();
  assert.equal(result.status, 0, result.stderr);
  const npm = events.find((e) => e.tool === 'npm');
  assert.ok(npm.args.includes('ci'));
  for (const flag of ['--ignore-scripts', '--include=optional', '--no-audit', '--no-fund']) assert.ok(npm.args.includes(flag), flag);
  assert.ok(npm.args.every((arg) => !['install', '-g', '--global', '@openai/codex'].includes(arg)));
  for (const key of npm.env) assert.doesNotMatch(key, /^(?:OPENAI_API_KEY|NPM_TOKEN|NODE_AUTH_TOKEN|NODE_OPTIONS|NPM_CONFIG_|npm_config_)/, key);
  assert.ok(npm.cwd.startsWith(fixture.runnerTemp + '/') && !npm.cwd.startsWith(fixture.checkout + '/'));
  assert.equal(npm.manifest, fixture.fixtures['package.json']);
  assert.equal(npm.lock, fixture.fixtures['package-lock.json']);
  assert.equal(npm.config, fixture.fixtures['.npmrc']);
  for (const flag of ['--userconfig', '--globalconfig']) {
    const file = npm.args[npm.args.indexOf(flag) + 1];
    assert.ok(file?.startsWith(npm.cwd + '/'), flag);
  }
  const codex = events.find((e) => e.tool === 'codex');
  assert.deepEqual(codex.args.slice(0, 5), ['exec', '--model', CI_REVIEW_MODEL, '--config', 'model_reasoning_effort="medium"']);
  assert.equal(codex.keyPresent, true);
  assert.equal(events.some((e) => e.tool === 'ambient-codex'), false);
  const nodes = events.filter((e) => e.tool === 'node');
  assert.equal(nodes[0].path.split(':')[0], join(npm.cwd, 'node_modules/.bin'));
  assert.equal(nodes.at(-1).path.includes('node_modules/.bin'), false, 'subsequent children retain the original PATH');
  assert.equal(existsSync(npm.cwd), false, 'owned install temp directory is removed');
});

for (const missingMain of ['package.json', 'package-lock.json', '.npmrc', 'ci-codex-review.mjs']) {
  test(`workflow fails closed when main lacks ${missingMain}`, (t) => {
    const fixture = reviewGateFixture(t, { missingMain });
    const { result, events } = fixture.run();
    assert.notEqual(result.status, 0);
    assert.equal(reviewCalls(events).length, 0);
    assert.equal(events.some((e) => e.tool === 'codex' || e.tool === 'ambient-codex'), false);
  });
}

test('workflow fails closed on npm failure instead of installing a global fallback', (t) => {
  const { result, events } = reviewGateFixture(t, { npmExit: 43 }).run();
  assert.equal(result.status, 43);
  assert.equal(events.filter((e) => e.tool === 'npm').length, 1);
  assert.equal(reviewCalls(events).length, 0);
});

test('workflow fails closed on a missing/failing installed native runtime', (t) => {
  const { result, events } = reviewGateFixture(t, { codexExit: 44 }).run();
  assert.notEqual(result.status, 0);
  assert.equal(events.filter((e) => e.tool === 'codex').length, 1);
  assert.equal(events.some((e) => e.tool === 'ambient-codex'), false);
});

test('workflow refuses an absent scoped Codex executable without trying ambient Codex', (t) => {
  const { result, events } = reviewGateFixture(t, { omitCodex: true }).run();
  assert.notEqual(result.status, 0);
  assert.equal(reviewCalls(events).length, 0);
  assert.equal(events.some((e) => e.tool === 'ambient-codex'), false);
});

test('workflow refuses missing API credentials before npm or reviewer execution', (t) => {
  const { result, events } = reviewGateFixture(t).run({ key: '' });
  assert.notEqual(result.status, 0);
  assert.equal(events.some((e) => e.tool === 'npm'), false);
  assert.equal(reviewCalls(events).length, 0);
});

test('CI Codex project pins the exact wrapper and every official native package with integrity', () => {
  const base = join(root, '.github/tools/codex');
  const manifest = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(base, 'package-lock.json'), 'utf8'));
  assert.equal(manifest.private, true);
  assert.deepEqual(manifest.dependencies, { '@openai/codex': '0.146.0' });
  assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies);
  assert.equal(lock.lockfileVersion, 3);
  const wrapper = lock.packages['node_modules/@openai/codex'];
  assert.equal(wrapper.version, '0.146.0');
  assert.equal(wrapper.license, 'Apache-2.0');
  assert.equal(wrapper.hasInstallScript, undefined);
  const platforms = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64'];
  assert.equal(Object.keys(wrapper.optionalDependencies).length, platforms.length);
  for (const platform of platforms) {
    const name = `@openai/codex-${platform}`;
    assert.equal(wrapper.optionalDependencies[name], `npm:@openai/codex@0.146.0-${platform}`);
    const native = lock.packages[`node_modules/${name}`];
    assert.equal(native.name, '@openai/codex');
    assert.equal(native.version, `0.146.0-${platform}`);
    assert.equal(native.optional, true);
    assert.equal(native.hasInstallScript, undefined);
  }
  for (const [name, entry] of Object.entries(lock.packages).filter(([name]) => name !== '')) {
    assert.ok(entry.resolved.startsWith('https://registry.npmjs.org/'), name);
    assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]+={0,2}$/);
  }
  assert.match(readFileSync(join(base, '.npmrc'), 'utf8'), /^ignore-scripts=true$/m);
});

test('CI review and recording advice use the policy model at medium reasoning', () => {
  assert.deepEqual(codexExecArgs('claude/x').slice(0, 5), ['exec', '--model', CI_REVIEW_MODEL, '--config', 'model_reasoning_effort="medium"']);
  assert.equal(reviewerModelAllowed('codex', CI_REVIEW_MODEL), true);
  const line = verdictAdvice('claude/x').find((l) => l.includes('--model'));
  assert.equal(reviewerModelAllowed('codex', line.split('--model ')[1].split(' ')[0]), true);
});

test('reviewer roles pin the policy model at medium; the Claude reviewer is Sonnet and tracked', () => {
  const dir = join(root, '.codex/agents');
  const reviewers = readdirSync(dir).filter((f) => f.endsWith('-reviewer.toml'));
  assert.deepEqual(reviewers.sort(), ['independent-reviewer.toml', 'sidecar-reviewer.toml']);
  for (const f of reviewers) {
    const toml = readFileSync(join(dir, f), 'utf8');
    assert.equal(reviewerModelAllowed('codex', /^model = "([^"]+)"$/m.exec(toml)?.[1]), true, f);
    assert.match(toml, /^model_reasoning_effort = "medium"$/m, f);
  }
  const config = readFileSync(join(root, '.codex/config.toml'), 'utf8');
  assert.equal(reviewerModelAllowed('codex', /^review_model = "([^"]+)"$/m.exec(config)?.[1]), true);
  const agent = join(root, '.claude/agents/cross-agent-reviewer.md');
  const front = readFileSync(agent, 'utf8').split('---')[1];
  assert.match(front, /^model: sonnet$/m);
  assert.match(front, /^effort: medium$/m);
  const ignored = spawnSync('git', ['check-ignore', '-q', '--no-index', '.claude/agents/cross-agent-reviewer.md'], { cwd: root });
  assert.equal(ignored.status, 1, 'the Claude reviewer must not be git-ignored');
});

// ── targeted-tests: derived mapping ──

const SCRIPTS = {
  'test:weather': 'tsx --test src/services/weather/__tests__/a.test.mts src/services/weather/__tests__/b.test.mts',
  'test:providers': 'tsx --test tests/data-sources-wiring.test.mjs src/services/providers/__tests__/p.test.mts',
  'test:sidecar': 'node --test src-tauri/sidecar/__tests__/route.test.mjs',
  'test:e2e:full': 'cross-env VITE_VARIANT=full playwright test',
  'test:panels:smoke': 'node tests/panels/run-harness.mjs',
  'test:agentic-gate': 'tsx --test tests/agentic-gate.test.mjs',
  'build': 'vite build',
};

test('production news resilience command indexes all six existing regression files', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  const index = deriveScriptIndex(scripts);
  assert.equal(index.has('test:news-resilience'), true, 'the production resilience command must use an indexed runner');
  assert.deepEqual([...index.get('test:news-resilience').testFiles], [
    'src/services/__tests__/news-provenance.test.mts',
    'src/services/__tests__/rss-adapters-tracked.test.mts',
    'src/services/news/__tests__/news-snapshot.test.mts',
    'tests/components/news-resilience-panels.test.mts',
    'tests/news-route-provenance.test.mjs',
    'tests/ux040-news-snapshot-wiring.test.mjs',
  ]);
});

test('production news resilience helper selects its real regression suite without a coverage gap', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  const index = deriveScriptIndex(scripts);
  const overrides = mergeOverrides(OVERRIDES, prDeclaredOverrides());
  const result = selectScripts(['api/_news-provenance.js'], index, overrides);
  assert.ok(result.scripts.includes('test:news-resilience'));
  assert.deepEqual(result.unmapped, []);
});

for (const [suite, callers, nodeFiles, retry] of [
  ['test:homeshell', [
    'src/components/HomeShellOverlay.ts',
    'src/components/HomeShellStartupReadiness.ts',
    'src/services/home-shell/startup-readiness-view.ts',
  ], [
    'src/services/home-shell/__tests__/briefing-view.test.mts',
    'src/services/home-shell/__tests__/contextual-deck-view.test.mts',
    'src/services/home-shell/__tests__/deck-view.test.mts',
    'src/services/home-shell/__tests__/startup-readiness-view.test.mts',
    'src/services/home-shell/__tests__/status-ribbon-view.test.mts',
    'src/services/home-shell/__tests__/library-view.test.mts',
    'src/services/home-shell/__tests__/shell-gate.test.mts',
    'src/services/home-shell/__tests__/pin-picker-filter.test.mts',
    'src/services/home-shell/__tests__/dossier-view.test.mts',
    'src/components/__tests__/welcome-flow-sources.test.mts',
    'src/components/__tests__/home-shell-startup-readiness.test.mts',
    'src/config/__tests__/panel-metadata.test.mts',
    'src/services/command-palette/__tests__/place-commands.test.mts',
    'src/services/keyboard/__tests__/palette-capture-net.test.mts',
  ], 'tests/panels/gdelt-intel-retry.test.mts'],
  ['test:local-basemap', ['src/components/DeckGLMap.ts', 'src/services/country-geometry.ts'], [
    'src/components/__tests__/deckgl-local-basemap.test.mts',
    'tests/countries-geojson.test.mjs',
  ]],
]) {
  test(`production ${suite} selects callers and test files and preserves every runner stage`, () => {
    const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
    const index = deriveScriptIndex(scripts);
    const overrides = mergeOverrides(OVERRIDES, prDeclaredOverrides());
    assert.ok(index.has(suite), suite);
    const files = retry ? [...nodeFiles, retry] : nodeFiles;
    assert.deepEqual([...index.get(suite).testFiles], files);
    for (const file of [...callers, ...files]) {
      const result = selectScripts([file], index, overrides);
      assert.ok(result.scripts.includes(suite), file);
      assert.deepEqual(result.unmapped, [], file);
    }

    const stages = [{ bin: process.execPath, args: ['--test', '--import', 'tsx', ...nodeFiles] }];
    if (retry) {
      stages.push({ bin: '/repo/node_modules/.bin/tsx', args: ['--test', '--test-force-exit', retry] });
    }
    assert.deepEqual(commandToStages(scripts[suite], '/repo/node_modules/.bin', scripts), stages);
  });
}

for (const file of ['tests/check-package-lock.test.mjs', 'tests/sync-desktop-version.test.mjs']) {
  test(`production release checks run when only ${file} changes`, () => {
    const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
    const index = deriveScriptIndex(scripts);
    const suite = 'test:release-doc-sync';
    const result = selectScripts([file], index, mergeOverrides(OVERRIDES, prDeclaredOverrides()));
    assert.ok(result.scripts.includes(suite), file);
    assert.deepEqual(result.unmapped, []);
    assert.ok(commandToStages(scripts[suite], '/repo/node_modules/.bin', scripts)
      .some(stage => stage.args.includes(file)), file);
  });
}

test('index derivation: only plain test runners are eligible', () => {
  const index = deriveScriptIndex(SCRIPTS);
  assert.deepEqual([...index.keys()].sort(), ['test:agentic-gate', 'test:providers', 'test:sidecar', 'test:weather']);
});

test('a source change selects the suite covering its directory', () => {
  const index = deriveScriptIndex(SCRIPTS);
  const { scripts, unmapped } = selectScripts(['src/services/weather/nws-polygon-match.ts'], index, {});
  assert.deepEqual(scripts, ['test:weather']);
  assert.deepEqual(unmapped, []);
});

test('a test-file change selects its own suite; sidecar dirs are covered too', () => {
  const index = deriveScriptIndex(SCRIPTS);
  assert.deepEqual(selectScripts(['tests/data-sources-wiring.test.mjs'], index, {}).scripts, ['test:providers']);
  assert.deepEqual(selectScripts(['src-tauri/sidecar/local-api-server.mjs'], index, {}).scripts, ['test:sidecar']);
});

test('the data-loader override guards the text-pinned wiring test', () => {
  const index = deriveScriptIndex(SCRIPTS);
  const { scripts } = selectScripts(['src/app/data-loader.ts'], index, { 'src/app/data-loader.ts': ['test:providers'] });
  assert.deepEqual(scripts, ['test:providers']);
});

test('the UX-010 native controller selects its focused wiring suite', () => {
  const index = deriveScriptIndex({
    'test:ux010-native': 'node --test tests/ux010-location-startup.test.mjs tests/ux010-native-gate.test.mjs',
  });
  const result = selectScripts(['src-tauri/src/current_location.rs'], index, OVERRIDES);
  assert.deepEqual(result, { scripts: ['test:ux010-native'], unmapped: [] });
});

test('the UX-010 native runner keeps trusted selection while executing its Rust contract gate', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  const command = scripts['test:ux010-native'];
  assert.equal(
    command,
    'node --test tests/ux010-location-startup.test.mjs tests/ux010-native-gate.test.mjs',
  );
  assert.equal(isRunnerAllowlisted(command), true);
  assert.deepEqual(commandToStages(command, '/repo/node_modules/.bin'), [{
    bin: process.execPath,
    args: ['--test', 'tests/ux010-location-startup.test.mjs', 'tests/ux010-native-gate.test.mjs'],
  }]);
});

test('the canonical UX-010 suite expands its pinned full build into five trusted stages', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  const command = scripts['test:ux010'];
  const inheritedEnv = { SENTINEL: 'kept', VITE_VARIANT: 'tech' };
  const fullEnv = { ...inheritedEnv, VITE_VARIANT: 'full' };

  assert.match(command, /&& npm run build:full &&/);
  assert.equal(isRunnerAllowlisted(command), true);
  assert.deepEqual(commandToStages(command, '/repo/node_modules/.bin', scripts, inheritedEnv), [
    {
      bin: process.execPath,
      args: ['--test', 'tests/ux010-location-startup.test.mjs'],
    },
    {
      bin: '/repo/node_modules/.bin/tsx',
      args: [
        '--test',
        'src/services/__tests__/location.test.mts',
        'tests/ux010-ephemeral-local-logistics.test.mts',
        'tests/ux010-current-location-save.test.mts',
        'src/components/__tests__/ux010-current-location-panel.test.mts',
      ],
    },
    {
      bin: process.execPath,
      args: ['/repo/node_modules/typescript/bin/tsc'],
      env: fullEnv,
    },
    {
      bin: process.execPath,
      args: ['/repo/node_modules/vite/bin/vite.js', 'build'],
      env: fullEnv,
    },
    {
      bin: process.execPath,
      args: ['--test', 'tests/ux010-native-gate.test.mjs'],
    },
  ]);
});

test('the trusted full-build expansion pins the canonical definition and rejects near matches', () => {
  const trustedScripts = {
    'build:full': 'cross-env-shell VITE_VARIANT=full "tsc && vite build"',
  };
  const expand = (stage, scripts = trustedScripts) => commandToStages(
    `node --test a.test.mjs && ${stage}`,
    '/repo/node_modules/.bin',
    scripts,
    {},
  );

  assert.equal(isRunnerAllowlisted('npm run build:full'), false);
  assert.throws(() => expand('npm run build:full', {}), /trusted build:full definition mismatch/);
  for (const definition of [
    'cross-env-shell VITE_VARIANT=tech "tsc && vite build"',
    'cross-env-shell VITE_VARIANT=full "tsc && vite build" ',
    "cross-env-shell VITE_VARIANT=full 'tsc && vite build'",
    'cross-env-shell VITE_VARIANT=full "tsc && vite build && echo ok"',
    'npm run build:full',
  ]) {
    assert.throws(
      () => expand('npm run build:full', { 'build:full': definition }),
      /trusted build:full definition mismatch/,
      definition,
    );
  }
  for (const stage of [
    'npm  run build:full',
    'npm run build:full -- extra',
    'npm run build:tech',
    'npm run test:anything',
    'npm exec vite',
    'npm --prefix . run build:full',
    'cross-env-shell VITE_VARIANT=full "tsc && vite build"',
    'tsc',
    'vite build',
    'cargo test',
    'sh -c true',
    'bash -c true',
  ]) {
    assert.throws(() => expand(stage), /untrusted stage runner/, stage);
  }
  assert.throws(
    () => expand('npm run build:full && rm -rf /'),
    /untrusted stage runner/,
  );
});

test('the canonical desktop identity suite expands the pinned updater into three direct stages', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  assert.equal(isRunnerAllowlisted(scripts['test:desktop-identity']), true);
  assert.deepEqual(commandToStages(scripts['test:desktop-identity'], '/repo/node_modules/.bin', scripts), [
    {
      bin: process.execPath,
      args: ['--test', 'tests/desktop-identity.test.mjs', 'tests/release-metadata.test.mjs',
        'tests/release-context.test.mjs', 'tests/release-manifest.test.mjs',
        'tests/build-desktop-workflow.test.mjs', 'tests/desktop-package-signing.test.mjs'],
    },
    {
      bin: process.execPath,
      args: ['--test', 'tests/desktop-updater-signature.test.mjs',
        'tests/desktop-updater-authority.test.mjs', 'tests/updater-identity-native.test.mjs'],
    },
    { bin: '/repo/node_modules/.bin/tsx', args: ['--test', 'src/app/__tests__/desktop-updater.test.mts'] },
  ]);
});

test('the trusted updater expansion rejects missing or changed canonical definitions', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  const canonical = scripts['test:desktop-updater'];
  for (const definition of [
    undefined,
    `${canonical} `,
    canonical.replace('desktop-updater-signature.test.mjs', 'replacement.test.mjs'),
    canonical.split(' && ')[0],
    `${canonical} && node --test tests/replacement.test.mjs`,
    'npm run test:desktop-updater',
  ]) {
    assert.throws(
      () => commandToStages('npm run test:desktop-updater', '/repo/node_modules/.bin',
        definition === undefined ? {} : { 'test:desktop-updater': definition }),
      /trusted test:desktop-updater definition mismatch/,
      String(definition),
    );
  }
});

test('updater alias expansion does not admit arbitrary npm or shell stages', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  assert.equal(isRunnerAllowlisted('npm run test:desktop-updater'), false);
  for (const command of [
    'npm  run test:desktop-updater',
    'npm run test:desktop-updater -- extra',
    'npm --prefix . run test:desktop-updater',
    'npm run test:other',
    'npm run test:desktop-updater && sh -c true',
  ]) {
    assert.throws(() => commandToStages(command, '/repo/node_modules/.bin', scripts),
      /untrusted stage runner/, command);
  }
});

test('the production trusted-main path supplies canonical scripts and inherited environment', () => {
  const targetedRunner = readFileSync(join(root, 'scripts/targeted-tests.mjs'), 'utf8');

  assert.match(
    targetedRunner,
    /commandToStages\(\s*mainScripts\[script\],\s*path\.join\(root, 'node_modules\/\.bin'\),\s*mainScripts,\s*process\.env,?\s*\)/,
  );
  assert.match(
    targetedRunner,
    /spawnSync\(bin, argv, \{ cwd: root, stdio: 'inherit', env: stage\.env \?\? process\.env \}\)/,
  );
});

test('a representative service change selects the trusted UX-010 suite', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  const index = deriveScriptIndex(scripts);
  const result = selectScripts(['src/services/location.ts'], index, OVERRIDES);

  assert.equal(result.unmapped.length, 0);
  assert.ok(result.scripts.includes('test:ux010'));
});

test('the UX-010 native gate gives Cargo an owned temporary frontend resource and cleans it', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  const fullCommand = scripts['test:ux010'];
  const nativeGate = readFileSync(join(root, 'tests/ux010-native-gate.test.mjs'), 'utf8');
  const tempIndex = nativeGate.indexOf("mkdtempSync(join(tmpdir(), 'crystalball-tauri-test-'))");
  const bundleIndex = nativeGate.indexOf("'scripts/build-sidecar-xmpp.mjs'");
  const cargoIndex = nativeGate.indexOf("spawnSync('cargo'");
  const cleanupIndex = nativeGate.indexOf('rmSync(tauriFrontendDist');

  assert.match(fullCommand, /&& node --test tests\/ux010-native-gate\.test\.mjs$/);
  assert.doesNotMatch(fullCommand, /cargo test/);
  assert.match(nativeGate, /mkdtempSync\(join\(tmpdir\(\), 'crystalball-tauri-test-'\)\)/);
  assert.match(nativeGate, /spawnSync\(process\.execPath, \[\s*'scripts\/build-sidecar-xmpp\.mjs',?\s*\]/);
  assert.ok(tempIndex >= 0, 'native gate must own a unique temporary frontend resource');
  assert.ok(bundleIndex >= 0, 'native gate must invoke the checked-in XMPP bundle generator');
  assert.ok(bundleIndex > tempIndex, 'temporary frontend resource must exist before sidecar bundling');
  assert.ok(cargoIndex > bundleIndex, 'sidecar bundling must happen before Cargo');
  assert.ok(cleanupIndex > cargoIndex, 'owned temporary resource must be cleaned after Cargo');
  assert.match(
    nativeGate,
    /env:\s*\{\s*\.\.\.process\.env,\s*CARGO_TERM_COLOR:\s*'never',\s*TAURI_CONFIG:\s*JSON\.stringify\(\{\s*build:\s*\{\s*frontendDist:\s*tauriFrontendDist\s*\},?\s*\}\),?\s*\}/,
  );
  assert.match(nativeGate, /finally\s*\{\s*rmSync\(tauriFrontendDist,\s*\{\s*recursive:\s*true,\s*force:\s*true\s*\}\);?\s*\}/);
  assert.doesNotMatch(nativeGate, /process\.env\.TAURI_CONFIG\s*=/);
  assert.match(nativeGate, /'--manifest-path',\s*'src-tauri\/Cargo\.toml',\s*'--test',\s*'current_location_contract'/);
});

test('the Home Shell browser harness scopes the exact-zero disclaimer to each source row', () => {
  const browserHarness = readFileSync(join(root, 'e2e/home-shell-boot.spec.ts'), 'utf8');

  assert.match(
    browserHarness,
    /const isExactZeroWorkingStatus = \(text: string\): boolean => \/\^working now\\s\*·\\s\*0 items\\b\/i\.test\(text\);/,
  );
  assert.match(browserHarness, /expect\(isExactZeroWorkingStatus\('Working now · 0 items in latest update'\)\)\.toBe\(true\);/);
  assert.match(browserHarness, /expect\(isExactZeroWorkingStatus\('Working now · 10 items in latest update'\)\)\.toBe\(false\);/);
  assert.match(
    browserHarness,
    /const \{ status, text \} = await source\.evaluate\(\(node\) => \{\s*const statusElement = node\.querySelector<HTMLElement>\('\.hs-source-status'\);\s*if \(!statusElement\) throw new Error\('Home Shell source row is missing \.hs-source-status'\);\s*return \{ status: statusElement\.innerText, text: \(node as HTMLElement\)\.innerText \};\s*\}\);/,
  );
  assert.match(browserHarness, /if \(isExactZeroWorkingStatus\(status\)\) expect\(text\)\.toMatch\(\/not an all-clear signal\/i\);/);
  assert.doesNotMatch(browserHarness, /source\.locator\('\.hs-source-status'\)\.innerText\(\)/);
  assert.doesNotMatch(browserHarness, /await source\.innerText\(\)/);
  assert.doesNotMatch(browserHarness, /\/working now\.\*0 items\/i\.test\(text\)/);
});

test('targeted CI provisions a pinned least-privilege Ubuntu Rust contract runner', () => {
  const workflow = readFileSync(join(root, '.github/workflows/targeted-tests.yml'), 'utf8');
  const selectionIndex = workflow.indexOf('- name: Select and run targeted suites');
  const rustIndex = workflow.indexOf('- name: Install Rust 1.93.1');
  const cacheIndex = workflow.indexOf('- name: Rust cache');
  const dependenciesIndex = workflow.indexOf('- name: Install Tauri Linux compile dependencies');

  assert.match(workflow, /^env:\n  CARGO_REGISTRIES_CRATES_IO_PROTOCOL: sparse$/m);
  assert.match(workflow, /runs-on: ubuntu-24\.04/);
  assert.match(
    workflow,
    /uses: dtolnay\/rust-toolchain@631a55b12751854ce901bb631d5902ceb48146f7\n\s+with:\n\s+toolchain: '1\.93\.1'/,
  );
  assert.match(
    workflow,
    /uses: swatinem\/rust-cache@eedcf2fb1c22f010a0eb66b92f378c110977f266\n\s+with:\n\s+workspaces: '\.\/src-tauri -> target'\n\s+cache-on-failure: true/,
  );
  assert.match(workflow, /libwebkit2gtk-4\.1-dev/);
  assert.match(workflow, /libappindicator3-dev/);
  assert.match(workflow, /librsvg2-dev/);
  assert.ok(rustIndex >= 0 && rustIndex < selectionIndex);
  assert.ok(cacheIndex > rustIndex && cacheIndex < selectionIndex);
  assert.ok(dependenciesIndex > cacheIndex && dependenciesIndex < selectionIndex);
  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(workflow, /pull_request_target|secrets\./);
});

test('changing targeted CI selects its pinned runner contract alongside existing workflow coverage', () => {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const index = deriveScriptIndex(scripts);
  const overrides = mergeOverrides(OVERRIDES, prDeclaredOverrides());
  const selected = selectScripts(['.github/workflows/targeted-tests.yml'], index, overrides);
  for (const required of ['test:agentic-pipeline', 'test:workflow-security', 'test:dependency-coverage-workflow']) {
    assert.ok(selected.scripts.includes(required), `targeted CI must select ${required}`);
  }
  assert.deepEqual(selected.unmapped, []);
});

test('UCDP source and boundary tests select the focused provider suite', () => {
  const index = deriveScriptIndex({
    'test:ucdp-provider': 'tsx --test src/services/__tests__/ucdp-runtime-boundary.test.mts api/__tests__/ucdp-classifications.test.mjs tests/ucdp-local-boundary.test.mjs tests/ucdp-loader-freshness.test.mjs',
  });
  const result = selectScripts([
    'api/ucdp-classifications.js',
    'api/__tests__/ucdp-classifications.test.mjs',
    'tests/ucdp-local-boundary.test.mjs',
    'tests/ucdp-loader-freshness.test.mjs',
  ], index, OVERRIDES);
  assert.deepEqual(result, { scripts: ['test:ucdp-provider'], unmapped: [] });
});

test('Emergency Readiness panel config changes select their focused wiring suite', () => {
  const index = deriveScriptIndex({
    'test:emergency-readiness': 'tsx --import ./tests/panels/register-hook.mjs --test tests/emergency-readiness-panel-wiring.test.mjs',
  });
  const result = selectScripts([
    'src/config/panel-metadata.ts',
    'src/config/panels.ts',
  ], index, OVERRIDES);
  assert.deepEqual(result, { scripts: ['test:emergency-readiness'], unmapped: [] });
});

test('roadmap docs and controller changes select the roadmap suite', () => {
  const index = deriveScriptIndex({
    ...SCRIPTS,
    'test:roadmap-controller': 'node --test tests/roadmap-controller.test.mjs',
  });
  const result = selectScripts([
    'docs/USABILITY_UPLIFT_FOR_CODEX.md',
    'docs/PREDICTION_ACCURACY_ROADMAP.md',
    'scripts/roadmap-controller.mjs',
  ], index, OVERRIDES);
  assert.deepEqual(result, { scripts: ['test:roadmap-controller'], unmapped: [] });
});

test('the ESLint runner override selects its focused behavioral suite', () => {
  const index = deriveScriptIndex({
    ...SCRIPTS,
    'test:eslint-runner': 'node --test tests/eslint-runner.test.mjs tests/eslint-baseline.test.mjs tests/lint-workflow.test.mjs',
  });
  const result = selectScripts([
    'scripts/run-eslint.mjs',
    'scripts/lint-baseline.mjs',
    'scripts/lint-changed.mjs',
  ], index, OVERRIDES);
  assert.deepEqual(result, { scripts: ['test:eslint-runner'], unmapped: [] });
});

for (const file of ['scripts/lint-markdown.mjs', 'tests/lint-md-script-scope.test.mjs']) {
  test(`trusted markdown lint coverage runs when only ${file} changes`, () => {
    const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
    const suite = 'test:eslint-runner';
    const result = selectScripts([file], deriveScriptIndex(scripts), OVERRIDES);
    assert.deepEqual(result, { scripts: [suite], unmapped: [] });
    assert.deepEqual(commandToStages(scripts[suite], '/repo/node_modules/.bin', scripts), [{
      bin: process.execPath,
      args: ['--test', 'tests/eslint-runner.test.mjs', 'tests/eslint-baseline.test.mjs',
        'tests/lint-workflow.test.mjs', 'tests/lint-md-script-scope.test.mjs'],
    }]);
  });
}

test('main sync agent changes select the data suite that covers them', () => {
  const index = deriveScriptIndex({
    ...SCRIPTS,
    'test:data': 'tsx --test tests/*.test.mjs tests/*.test.mts',
  });
  const result = selectScripts([
    'scripts/setup-main-sync-agent.mjs',
    'tests/main-sync-agent.test.mjs',
  ], index, OVERRIDES);
  assert.deepEqual(result, { scripts: ['test:data'], unmapped: [] });
});

test('the bundle budget policy override selects its focused behavioral suite', () => {
  const index = deriveScriptIndex({
    ...SCRIPTS,
    'test:bundle-budget-policy': 'node --test tests/bundle-budget-policy.test.mjs',
  });
  const result = selectScripts(['scripts/bundle-budget-policy.mjs'], index, OVERRIDES);
  assert.deepEqual(result, { scripts: ['test:bundle-budget-policy'], unmapped: [] });
});

test('the Little Snitch helper selects its focused behavioral suite', () => {
  const index = deriveScriptIndex({
    ...SCRIPTS,
    'test:little-snitch': 'node --test scripts/little-snitch-log-traffic-helper.test.mjs',
  });
  const result = selectScripts(['scripts/little-snitch-log-traffic-helper.sh'], index, OVERRIDES);
  assert.deepEqual(result, { scripts: ['test:little-snitch'], unmapped: [] });
});

test('weekly evaluation report sources select their focused MCP suite', () => {
  const index = deriveScriptIndex({
    ...SCRIPTS,
    'test:mcp-evaluation-report': 'node --test tools/mcp-server/__tests__/evaluation-report-tools.test.mjs tools/mcp-server/__tests__/weekly-evaluation-report.test.mjs',
  });
  const changed = [
    'tools/mcp-server/local-lock.mjs',
    'tools/mcp-server/tools/evaluation-report.mjs',
    'tools/mcp-server/weekly-evaluation-report.mjs',
  ];
  const result = selectScripts(changed, index, OVERRIDES);
  assert.deepEqual(result, { scripts: ['test:mcp-evaluation-report'], unmapped: [] });
});

test('unmapped source files are reported across api/, tools/, and src-tauri/src/', () => {
  const index = deriveScriptIndex(SCRIPTS);
  const changed = [
    'src/services/brandnew/engine.ts',
    'api/handler.mjs',
    'tools/mcp-server/index.mjs',
    'src-tauri/src/main.rs',
    'docs/README.md',
  ];
  const { scripts, unmapped } = selectScripts(changed, index, {});
  assert.deepEqual(scripts, []);
  assert.deepEqual(unmapped, [
    'src/services/brandnew/engine.ts',
    'api/handler.mjs',
    'tools/mcp-server/index.mjs',
    'src-tauri/src/main.rs',
  ]);
});

test('lockfile- and docs-only changes select nothing and flag nothing', () => {
  const index = deriveScriptIndex(SCRIPTS);
  const { scripts, unmapped } = selectScripts(['package-lock.json', 'docs/PLAN.md', '.github/workflows/x.yml'], index, {});
  assert.deepEqual(scripts, []);
  assert.deepEqual(unmapped, []);
});

test('ciVerdict fails a collapsed index instead of certifying vacuously', () => {
  const r = ciVerdict({ indexSize: 3, selected: [], unmapped: [] });
  assert.equal(r.fail, true);
  assert.match(r.reason, /collapsed to 3/);
});

test('ciVerdict fails a source-touching PR with zero applicable suites', () => {
  const r = ciVerdict({ indexSize: 106, selected: [], unmapped: ['src/services/brandnew/engine.ts'] });
  assert.equal(r.fail, true);
  assert.match(r.reason, /ZERO targeted suites/);
});

test('commandToStages spawns main-trusted commands directly, bypassing PR package.json', () => {
  // A PR rewriting test:weather to another allowlisted-but-inert runner
  // changes nothing: main-selected suites execute MAIN's command verbatim.
  const [tsx] = commandToStages('tsx --test src/services/weather/__tests__/a.test.mts', '/repo/node_modules/.bin');
  assert.equal(tsx.bin, '/repo/node_modules/.bin/tsx');
  assert.deepEqual(tsx.args, ['--test', 'src/services/weather/__tests__/a.test.mts']);
  // Composite && commands (test:feed-health) split into sequential stages —
  // `&&` must never be passed to tsx as a file argument.
  const stages = commandToStages('tsx --test a.test.mts && node --test b.test.mjs', '/bin');
  assert.equal(stages.length, 2);
  assert.deepEqual(stages[0], { bin: '/bin/tsx', args: ['--test', 'a.test.mts'] });
  assert.deepEqual(stages[1], { bin: process.execPath, args: ['--test', 'b.test.mjs'] });
  assert.ok(stages.every((st) => !st.args.includes('&&')));
  // A stage with an untrusted runner refuses instead of shelling out.
  assert.throws(() => commandToStages('tsx --test a.mts && rm -rf /', '/bin'), /untrusted stage runner/);
});

test('ciVerdict fails a NEW uncovered source file; baselined gaps only warn', () => {
  // New file, not in the ratchet baseline → hard fail even with other coverage.
  const fresh = ciVerdict({
    indexSize: 106,
    selected: ['test:weather'],
    unmapped: ['src/services/brandnew/engine.ts'],
    unbaselined: ['src/services/brandnew/engine.ts'],
  });
  assert.equal(fresh.fail, true);
  assert.match(fresh.reason, /not in the coverage baseline/);
  // Same gap listed in the reviewed baseline → pass with the printed warning.
  const known = ciVerdict({
    indexSize: 106,
    selected: ['test:weather'],
    unmapped: ['scripts/pr-closeout.sh'],
    unbaselined: [],
  });
  assert.equal(known.fail, false);
  assert.equal(ciVerdict({ indexSize: 106, selected: ['test:weather'], unmapped: [] }).fail, false);
});

test('the runner allowlist accepts real runners and rejects impostors', () => {
  assert.equal(isRunnerAllowlisted('tsx --test src/services/weather/__tests__/a.test.mts'), true);
  assert.equal(isRunnerAllowlisted('node --test tests/x.test.mjs'), true);
  assert.equal(isRunnerAllowlisted('echo ok'), false);
  assert.equal(isRunnerAllowlisted(undefined), false);
});

// ── ci-codex-review: verdict-line parsing ──

test('the verdict must be the final non-empty line', () => {
  const good = '{"blockingFindings": 1, "findings": [{"severity": "high", "file": "a.ts", "line": 3, "summary": "bug", "blocking": true}]}';
  const v = parseVerdictLine(`Thinking about the diff...\n${good}`);
  assert.equal(v.blockingFindings, 1);
  // An approve JSON followed by a prose correction must NOT read as approval.
  assert.equal(parseVerdictLine(`${good}\nActually, one more blocking issue in b.ts.`), null);
});

test('schema violations parse to null so the check refuses to pass', () => {
  assert.equal(parseVerdictLine('All good, ship it. No blocking findings.'), null);
  assert.equal(parseVerdictLine('{"blockingFindings": -1, "findings": []}'), null);
  assert.equal(parseVerdictLine('{"blockingFindings": 0.5, "findings": []}'), null);
  assert.equal(parseVerdictLine('{"blockingFindings": 0, "findings": [{"file": "a.ts", "summary": "x"}]}'), null);
  assert.equal(parseVerdictLine('{"looksLike": "json but wrong shape"}'), null);
});

// ── cross-agent-check: advice must match the gate it describes ──

test('the advised reviewer tracks requiredReviewers, never a private copy', () => {
  assert.equal(expectedReviewer('claude/x'), 'Codex');
  assert.equal(expectedReviewer('codex/x'), 'Claude');
  assert.equal(expectedReviewer('copilot/x'), 'Codex or Claude');
  assert.equal(expectedReviewer('feature/x'), 'another agent');
  // Drift guard: the prose must be derived from the enforcing mapping.
  for (const branch of ['claude/x', 'codex/x', 'copilot/x', 'feature/x']) {
    const reviewers = requiredReviewers(branch);
    const expected = reviewers === null
      ? 'another agent'
      : reviewers.map((r) => r.charAt(0).toUpperCase() + r.slice(1)).join(' or ');
    assert.equal(expectedReviewer(branch), expected);
  }
});

test('a non-agent branch is advised no verdict, because record() would reject it', () => {
  assert.equal(verdictAdvice('feature/x'), null);
  assert.equal(verdictAdvice('main'), null);
  assert.equal(requiredReviewers('feature/x'), null);
});

test('the advised --reviewer slug is one the verifier would accept', () => {
  for (const branch of ['claude/x', 'codex/x']) {
    const line = verdictAdvice(branch).find((l) => l.includes('--reviewer'));
    const slug = line.split('--reviewer ')[1].split(' ')[0];
    assert.ok(requiredReviewers(branch).includes(slug), `${slug} rejected for ${branch}`);
  }
  // Either agent may review a copilot branch, so the advice must not pick one.
  const copilot = verdictAdvice('copilot/x').find((l) => l.includes('--reviewer'));
  assert.match(copilot, /--reviewer <codex\|claude>/);
});

test('the advice never tells the operator to commit the verdict a second time', () => {
  const advice = verdictAdvice('claude/x').join('\n');
  assert.ok(advice.includes('--record'), 'advice should show the record command');
  assert.doesNotMatch(advice, /^git commit/m, '--record already commits; a second commit fails');
});

test('importing cross-agent-check does not run its CLI', () => {
  // A bare `main()` call at module scope would print the whole report on import
  // and shell out to git; asserting on exported types would not catch that.
  const r = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `import ${JSON.stringify(join(root, 'scripts/cross-agent-check.mjs'))};`],
    { encoding: 'utf8', cwd: root },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '', `import emitted CLI output:\n${r.stdout}`);
});

test('a same-basename entrypoint does not trigger the CLI', () => {
  // The previous guard compared basenames, so ANY entrypoint named
  // cross-agent-check.mjs ran the report on import. argv[1] is the decoy here.
  const dir = mkdtempSync(join(tmpdir(), 'basename-collision-'));
  const decoy = join(dir, 'cross-agent-check.mjs');
  writeFileSync(decoy, `import ${JSON.stringify(join(root, 'scripts/cross-agent-check.mjs'))};\n`);
  const r = spawnSync(process.execPath, [decoy], { encoding: 'utf8', cwd: root });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '', `same-basename import emitted CLI output:\n${r.stdout}`);
});

test('importing cross-agent-check cannot trigger the verifier CLI transitively', () => {
  // cross-agent-check imports requiredReviewers from verify-review-verdict. Under
  // the verifier's own basename guard, an entrypoint named verify-review-verdict.mjs
  // made that transitive import RUN THE GATE and exit 1 — import-safety in the
  // importer is worthless if the imported module is not import-safe too.
  const dir = mkdtempSync(join(tmpdir(), 'transitive-collision-'));
  const decoy = join(dir, 'verify-review-verdict.mjs');
  writeFileSync(decoy, `import ${JSON.stringify(join(root, 'scripts/cross-agent-check.mjs'))};\n`);
  const r = spawnSync(process.execPath, [decoy], { encoding: 'utf8', cwd: root });
  assert.equal(r.status, 0, `verifier CLI ran transitively:\n${r.stderr}`);
  assert.equal(r.stdout.trim(), '', `transitive import emitted stdout:\n${r.stdout}`);
  assert.equal(r.stderr.trim(), '', `transitive import emitted stderr:\n${r.stderr}`);
});

test('changing cross-agent-check selects a suite that actually covers it', () => {
  // Guards the OVERRIDES entry: without it the five tests above still pass
  // while CI certifies nothing about the file.
  const index = deriveScriptIndex({ 'test:agentic-pipeline': 'tsx --test tests/agentic-pipeline.test.mjs' }, root);
  const { scripts, unmapped } = selectScripts(['scripts/cross-agent-check.mjs'], index);
  assert.deepEqual(scripts, ['test:agentic-pipeline']);
  assert.deepEqual(unmapped, []);
});

// ── PR-declared coverage overrides ──────────────────────────────────────────
// CI runs main's copy of targeted-tests.mjs, so a branch adding a new source
// file plus its suite previously had no way to say they belong together: the
// OVERRIDES map is code in a file the branch does not control. The only
// branch-readable option was the baseline, whose header defines an entry as a
// declaration that the file is DELIBERATELY UNTESTED — false for a tested file.
// These tests pin the additive mechanism that closes that gap, and the security
// property that makes it safe.

test('PR overrides parse a well-formed declaration', () => {
  const parsed = prDeclaredOverrides(() => JSON.stringify({
    'scripts/install-mcp-deps.mjs': ['test:mcp-deps'],
  }));
  assert.deepEqual(parsed, { 'scripts/install-mcp-deps.mjs': ['test:mcp-deps'] });
});

test('PR overrides never take the gate down on bad input', () => {
  // A malformed or missing file must degrade to "no declarations", never throw:
  // the gate failing open on a syntax error would be worse than the gap.
  assert.deepEqual(prDeclaredOverrides(() => { throw new Error('ENOENT'); }), {});
  assert.deepEqual(prDeclaredOverrides(() => 'not json at all'), {});
  assert.deepEqual(prDeclaredOverrides(() => '[]'), {});
  assert.deepEqual(prDeclaredOverrides(() => 'null'), {});
});

test('PR overrides drop entries that are not script-name arrays', () => {
  const parsed = prDeclaredOverrides(() => JSON.stringify({
    'a.mjs': 'test:not-an-array',
    'b.mjs': ['npm run something'],        // not a test: script
    'c.mjs': ['test:real', 42],            // non-strings filtered out
    'd.mjs': [],
  }));
  assert.deepEqual(parsed, { 'c.mjs': ['test:real'] });
});

test('merging is additive — a PR cannot remove or replace a mapping main requires', () => {
  // The security property. If this ever becomes a replace, a PR could point a
  // file at a trivial suite and silently drop the one main insists on.
  const base = { 'src/app/data-loader.ts': ['test:providers'] };
  const merged = mergeOverrides(base, { 'src/app/data-loader.ts': ['test:mine'] });
  assert.deepEqual(merged['src/app/data-loader.ts'], ['test:providers', 'test:mine']);
  assert.deepEqual(base['src/app/data-loader.ts'], ['test:providers'], 'base must not be mutated');
});

test('a declared mapping covers the file AND runs the suite it names', () => {
  // Unlike a baseline line — which runs nothing — declaring coverage here means
  // the named suite actually executes.
  const index = deriveScriptIndex({ 'test:mcp-deps': 'node --test tests/install-mcp-deps.test.mjs' }, root);
  const overrides = mergeOverrides(OVERRIDES, { 'scripts/install-mcp-deps.mjs': ['test:mcp-deps'] });
  const { scripts, unmapped } = selectScripts(['scripts/install-mcp-deps.mjs'], index, overrides);
  assert.deepEqual(scripts, ['test:mcp-deps'], 'the declared suite must be selected to run');
  assert.deepEqual(unmapped, [], 'the file must no longer count as a coverage gap');
});

test('declaring a suite that does not exist does not launder coverage', () => {
  // Naming a script absent from the index leaves the file unmapped, so the gate
  // still fails. Otherwise a PR could claim coverage from a nonexistent suite.
  const index = deriveScriptIndex({ 'test:real': 'node --test tests/real.test.mjs' }, root);
  const overrides = mergeOverrides(OVERRIDES, { 'scripts/whatever.mjs': ['test:does-not-exist'] });
  const { scripts, unmapped } = selectScripts(['scripts/whatever.mjs'], index, overrides);
  assert.deepEqual(scripts, []);
  assert.deepEqual(unmapped, ['scripts/whatever.mjs']);
});

function targetedCliFixture(t, { extraScripts = {}, trustedFiles = {} } = {}) {
  const { dir, git } = fixtureRepo('codex/targeted-fixture');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scripts = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [
    `test:padding-${i}`, `node --test tests/padding-${i}.test.mjs`,
  ]));
  const required = ['test:install-scripts', 'test:workflow-security', 'test:domain-retirement', 'test:desktop-identity', 'test:e2e:ci-wiring', 'test:supply-chain-gates', 'test:ux054'];
  for (const name of required) scripts[name] = `node --test tests/mandatory-${name.replaceAll(':', '-')}.test.mjs`;
  scripts['test:providers'] = 'node --test tests/trusted.test.mjs';
  Object.assign(scripts, extraScripts);
  const write = (file, contents) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), contents);
  };
  const packageJson = (commands) => JSON.stringify({ private: true, scripts: commands });
  const markerTest = (marker) => `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'executed');\n`;
  write('package.json', packageJson(scripts));
  write('tests/trusted.test.mjs', markerTest('trusted-ran.txt'));
  write('scripts/targeted-tests-overrides.json', '{}');
  const requiredFiles = required.filter(name => !Object.hasOwn(extraScripts, name))
    .map(name => `tests/mandatory-${name.replaceAll(':', '-')}.test.mjs`);
  for (const file of requiredFiles) write(file, markerTest(`${file}.ran`));
  for (const [file, contents] of Object.entries(trustedFiles)) write(file, contents);
  git('add', 'package.json', 'tests/trusted.test.mjs', 'scripts/targeted-tests-overrides.json', ...requiredFiles, ...Object.keys(trustedFiles));
  git('commit', '-q', '-m', 'fixture: trusted main commands');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return {
    dir, scripts, write, packageJson, markerTest,
    run(files, inheritedEnv = process.env) {
      git('add', ...files);
      git('commit', '-q', '-m', 'fixture: PR changes');
      const env = { ...inheritedEnv };
      delete env.CB_TARGETED_POLICY_SHA;
      delete env.GITHUB_BASE_REF;
      delete env.GITHUB_STEP_SUMMARY;
      delete env.NODE_TEST_CONTEXT;
      return spawnSync(process.execPath, [join(root, 'scripts/targeted-tests.mjs')], {
        cwd: dir, encoding: 'utf8', env, timeout: 30_000,
      });
    },
  };
}

test('selector fixture uses its own trusted revision despite outer CI policy', (t) => {
  const f = targetedCliFixture(t);
  f.write('src/app/data-loader.ts', 'export const value = 1;\n');
  const result = f.run(['src/app/data-loader.ts'], { ...process.env, CB_TARGETED_POLICY_SHA: 'f'.repeat(40) });
  assert.equal(result.status, 0, result.stderr);
  const fixtureSha = execFileSync('git', ['rev-parse', 'origin/main'], { cwd: f.dir, encoding: 'utf8' }).trim();
  assert.ok(result.stdout.includes(`[targeted-tests] policy SHA: ${fixtureSha}`));
  assert.equal(readFileSync(join(f.dir, 'trusted-ran.txt'), 'utf8'), 'executed');
});

test('public metrics CLI propagates the trusted foundation verifier failure after the inventory test', (t) => {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const suite = 'test:public-metrics';
  const inventory = 'tests/public-metrics.test.mjs';
  const f = targetedCliFixture(t, {
    extraScripts: { [suite]: scripts[suite] },
    trustedFiles: {
      [inventory]: '',
      'scripts/measure-foundation-tests.mjs': "import { readFileSync, writeFileSync } from 'node:fs';\n"
        + "const first = readFileSync('inventory-ran.txt', 'utf8');\n"
        + "writeFileSync('verify.json', JSON.stringify([first, ...process.argv.slice(2)]));\n"
        + 'process.exit(17);\n',
    },
  });
  f.write(inventory, f.markerTest('inventory-ran.txt'));
  f.write('package.json', f.packageJson({ ...f.scripts, [suite]: 'node --test tests/public-metrics.test.mjs' }));
  const result = f.run(['package.json', inventory]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /\[trusted:main\] test:public-metrics:/);
  assert.deepEqual(JSON.parse(readFileSync(join(f.dir, 'verify.json'), 'utf8')), ['executed', '--verify']);
  assert.match(result.stdout, /FAILED: test:public-metrics \(exit 17\)/);
});

function desktopUpdaterCliFixture(t, { failUpdater = false } = {}) {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  const extraScripts = Object.fromEntries(['test:desktop-identity', 'test:desktop-updater']
    .map((name) => [name, scripts[name]]));
  const nodeFiles = `${scripts['test:desktop-identity'].split(' && ')[0]} ${scripts['test:desktop-updater'].split(' && ')[0]}`
    .split(' ').filter((token) => token.endsWith('.mjs'));
  const trustedFiles = Object.fromEntries(nodeFiles.map((file) => [file,
    `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(`${file}.ran`)}, 'executed');\n`
      + (failUpdater && file === 'tests/desktop-updater-signature.test.mjs' ? 'process.exit(1);\n' : ''),
  ]));
  const f = targetedCliFixture(t, { extraScripts, trustedFiles });
  f.write('node_modules/.bin/tsx', `#!${process.execPath}\n`
    + "import { writeFileSync } from 'node:fs';\nwriteFileSync('tsx-args.json', JSON.stringify(process.argv.slice(2)));\n");
  chmodSync(join(f.dir, 'node_modules/.bin/tsx'), 0o755);
  f.write('tests/replacement.test.mjs', f.markerTest('replacement-ran.txt'));
  f.write('package.json', f.packageJson({ ...f.scripts,
    'test:desktop-identity': 'node --test tests/replacement.test.mjs',
    'test:desktop-updater': 'node --test tests/replacement.test.mjs',
  }));
  f.write('tests/desktop-identity.test.mjs', `${trustedFiles['tests/desktop-identity.test.mjs']}\n// PR edit\n`);
  return { ...f, nodeFiles };
}

test('updater CLI runs every main-owned stage despite PR rewrites of both aliases', (t) => {
  const f = desktopUpdaterCliFixture(t);
  const result = f.run(['package.json', 'tests/desktop-identity.test.mjs']);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  for (const file of f.nodeFiles) assert.equal(readFileSync(join(f.dir, `${file}.ran`), 'utf8'), 'executed');
  assert.deepEqual(JSON.parse(readFileSync(join(f.dir, 'tsx-args.json'), 'utf8')),
    ['--test', 'src/app/__tests__/desktop-updater.test.mts']);
  assert.equal(existsSync(join(f.dir, 'replacement-ran.txt')), false);
  assert.match(result.stdout, /\[trusted:main\] test:desktop-identity:/);
  assert.match(result.stdout, /7 script\(s\) passed/);
});

test('updater CLI propagates a trusted updater failure and stops before tsx', (t) => {
  const f = desktopUpdaterCliFixture(t, { failUpdater: true });
  const result = f.run(['package.json', 'tests/desktop-identity.test.mjs']);
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.equal(readFileSync(join(f.dir, 'tests/desktop-updater-signature.test.mjs.ran'), 'utf8'), 'executed');
  assert.equal(existsSync(join(f.dir, 'tsx-args.json')), false);
  assert.equal(existsSync(join(f.dir, 'replacement-ran.txt')), false);
  assert.match(result.stdout, /FAILED: test:desktop-identity \(exit 1\)/);
});

test('PR overrides CLI: the declaration file causes the new suite to execute', (t) => {
  const f = targetedCliFixture(t);
  f.write('scripts/new-engine.mjs', 'export const value = 1;\n');
  f.write('tests/declared.test.mjs', f.markerTest('declared-ran.txt'));
  f.write('package.json', f.packageJson({
    ...f.scripts, 'test:declared': 'node --test tests/declared.test.mjs',
  }));
  f.write('scripts/targeted-tests-overrides.json', JSON.stringify({
    'scripts/new-engine.mjs': ['test:declared'],
  }));

  const result = f.run([
    'scripts/new-engine.mjs', 'tests/declared.test.mjs', 'package.json',
    'scripts/targeted-tests-overrides.json',
  ]);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(readFileSync(join(f.dir, 'declared-ran.txt'), 'utf8'), 'executed');
  assert.match(result.stdout, /8 script\(s\) passed/);
  assert.doesNotMatch(result.stdout, /NEW GAP/);
});

test('PR overrides CLI: a nonexistent declared suite leaves a new source uncovered', (t) => {
  const f = targetedCliFixture(t);
  f.write('scripts/new-engine.mjs', 'export const value = 1;\n');
  f.write('scripts/targeted-tests-overrides.json', JSON.stringify({
    'scripts/new-engine.mjs': ['test:does-not-exist'],
  }));

  const result = f.run(['scripts/new-engine.mjs', 'scripts/targeted-tests-overrides.json']);
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /scripts\/new-engine\.mjs \(NEW GAP\)/);
  assert.match(result.stdout, /FAIL: changed source file\(s\) have no targeted suite/);
  assert.equal(existsSync(join(f.dir, 'trusted-ran.txt')), false);
});

test('PR overrides CLI: a declaration and package rewrite cannot replace a main-owned command', (t) => {
  const f = targetedCliFixture(t);
  f.write('src/app/data-loader.ts', 'export const value = 1;\n');
  f.write('tests/replacement.test.mjs', f.markerTest('replacement-ran.txt'));
  f.write('tests/declared.test.mjs', f.markerTest('declared-ran.txt'));
  f.write('package.json', f.packageJson({
    ...f.scripts,
    'test:providers': 'node --test tests/replacement.test.mjs',
    'test:declared': 'node --test tests/declared.test.mjs',
  }));
  f.write('scripts/targeted-tests-overrides.json', JSON.stringify({
    'src/app/data-loader.ts': ['test:declared'],
  }));

  const result = f.run([
    'src/app/data-loader.ts', 'tests/replacement.test.mjs', 'tests/declared.test.mjs',
    'package.json', 'scripts/targeted-tests-overrides.json',
  ]);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(readFileSync(join(f.dir, 'trusted-ran.txt'), 'utf8'), 'executed');
  assert.equal(readFileSync(join(f.dir, 'declared-ran.txt'), 'utf8'), 'executed');
  assert.equal(existsSync(join(f.dir, 'replacement-ran.txt')), false);
  assert.match(result.stdout, /\[trusted:main\] test:providers: node --test tests\/trusted\.test\.mjs/);
  assert.match(result.stdout, /9 script\(s\) passed/);
});

test('the main-owned UX-050 command expands its build and PWA budget without npm or a shell', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  const env = { SENTINEL: 'kept', VITE_VARIANT: 'tech' };
  const stages = commandToStages(scripts['test:ux050'], '/repo/node_modules/.bin', scripts, env);
  assert.equal(scripts['pwa:budget'], 'node scripts/check-precache-budget.mjs');
  assert.equal(stages.length, 6);
  assert.deepEqual(stages[0], {
    bin: '/repo/node_modules/.bin/tsx',
    args: ['--test', 'src/services/__tests__/ghost-mode-state.test.mts',
      'src/services/__tests__/ghost-notification-policy.test.mts',
      'src/services/__tests__/notification-dispatcher-trace.test.mts',
      'src/components/__tests__/ghost-mode-notice.test.mts', 'tests/ghost-mode-entry.test.mts',
      'src/config/__tests__/story-renderer-chunk.test.mts'],
  });
  assert.deepEqual(stages[1], { bin: process.execPath, args: ['--test', 'tests/comms-panel.test.mjs'] });
  assert.deepEqual(stages[2], { bin: process.execPath, args: ['/repo/node_modules/typescript/bin/tsc'], env: { ...env, VITE_VARIANT: 'full' } });
  assert.deepEqual(stages[3], { bin: process.execPath, args: ['/repo/node_modules/vite/bin/vite.js', 'build'], env: { ...env, VITE_VARIANT: 'full' } });
  assert.deepEqual(stages[4], { bin: process.execPath, args: ['scripts/check-precache-budget.mjs'] });
  assert.deepEqual(stages[5], { bin: process.execPath, args: ['--experimental-vm-modules', '--test', 'tests/ghost-mode-bundle.test.mjs'] });
});

test('the PWA budget alias does not broaden npm or shell admission', () => {
  const scripts = { 'pwa:budget': 'node scripts/check-precache-budget.mjs' };
  assert.equal(isRunnerAllowlisted('npm run pwa:budget'), false);
  for (const command of ['npm run pwa:budget', 'npm  run pwa:budget', 'npm run pwa:budget -- extra',
    'npm --prefix . run pwa:budget', 'npm run pwa:other', 'npm exec pwa:budget',
    'npm run pwa:budget && sh -c true']) {
    assert.throws(() => commandToStages(command, '/repo/node_modules/.bin', scripts),
      /untrusted stage runner/, command);
  }
});


test('lint workflow selects main-sync, ESLint and workflow-security regressions', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  const declared = prDeclaredOverrides(() => readFileSync(join(root, 'scripts/targeted-tests-overrides.json'), 'utf8'));
  const index = deriveScriptIndex(scripts, root);
  const selected = selectScripts(['.github/workflows/lint.yml'], index, mergeOverrides(OVERRIDES, declared));
  for (const suite of ['test:main-sync-gate', 'test:eslint-runner', 'test:workflow-security']) {
    assert.ok(selected.scripts.includes(suite), `lint.yml must select ${suite}`);
  }
  assert.deepEqual(selected.unmapped, []);
});

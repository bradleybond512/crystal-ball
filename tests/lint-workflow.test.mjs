import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..');
const workflow = readFileSync(
  path.join(repoRoot, '.github', 'workflows', 'lint.yml'),
  'utf8',
);
const markdownStep = parse(workflow).jobs['static-lint'].steps.find(
  (step) => step.name === 'Lint changed markdown files',
);
const eslintWorkflow = readFileSync(
  path.join(repoRoot, '.github', 'workflows', 'eslint.yml'),
  'utf8',
);
const packageJson = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

test('markdown lint workflow only lints markdown files changed in the pull request', () => {
  assert.match(
 workflow,
 /actions\/checkout@[a-f0-9]{40}[\s\S]*fetch-depth: 0/,
 'lint workflow should fetch enough history to diff against the base branch',
  );
  assert.equal(markdownStep.if, "github.event_name == 'pull_request'");
  assert.equal(markdownStep.env.BASE_SHA, '${{ github.event.pull_request.base.sha }}');
  assert.doesNotMatch(markdownStep.run, /git fetch/);
  assert.match(
    markdownStep.run,
    /git diff --name-only --diff-filter=ACMRT "\$BASE_SHA" HEAD -- '\*\.md'/,
    'lint workflow must compare the tested tree against its recorded base',
  );
  assert.match(
 workflow,
 /xargs -0 node scripts\/lint-markdown\.mjs < "\$RUNNER_TEMP\/markdown-files\.txt"/,
 'lint workflow should lint only the changed markdown files',
  );
  assert.match(
 workflow,
 /if: github\.event_name == 'merge_group'\s+run: npm run lint:md/,
 'merge groups should lint the complete repository after combining changes',
  );
});

test('Markdown lint stays scoped to the tested change after main advances', (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'lint-workflow-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', RUNNER_TEMP: cwd };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const lint = (base) => spawnSync('bash', ['-e', '-c', markdownStep.run], {
    cwd, encoding: 'utf8', env: { ...env, BASE_SHA: base, BASE_REF: 'main' },
  });

  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(path.join(cwd, 'deleted.md'), 'original');
  git('add', 'deleted.md');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  git('rm', '-q', 'deleted.md');
  writeFileSync(path.join(cwd, 'PR notes.md'), 'new');
  writeFileSync(path.join(cwd, 'other.txt'), 'ignore');
  git('add', 'PR notes.md', 'other.txt');
  git('commit', '-qm', 'tested change');
  const tested = git('rev-parse', 'HEAD');
  writeFileSync(path.join(cwd, 'later.md'), 'unrelated');
  git('add', 'later.md');
  git('commit', '-qm', 'main advances');
  git('remote', 'add', 'origin', cwd);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-q', '--detach', tested);
  mkdirSync(path.join(cwd, 'scripts'));
  writeFileSync(path.join(cwd, 'scripts/lint-markdown.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)))');

  const changed = lint(base);
  assert.equal(changed.status, 0, changed.stderr);
  assert.deepEqual(JSON.parse(changed.stdout), ['PR notes.md']);
  const empty = lint(tested);
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout.trim(), 'No markdown files changed');
  assert.notEqual(lint('HEAD').status, 0, 'a symbolic ref cannot substitute for the event SHA');
  assert.notEqual(lint('f'.repeat(40)).status, 0, 'an unavailable base must fail the step');
});

test('ESLint workflow has a bounded completion time', () => {
  assert.match(
 eslintWorkflow,
 /eslint:[\s\S]*timeout-minutes: 12/,
 'ESLint workflow should stop a stuck lint process before consuming an entire runner allocation',
  );
});

test('ESLint CI tests and runs the repository-wide debt ratchet', () => {
  assert.match(packageJson.scripts.lint, /lint-baseline\.mjs/);
  assert.match(packageJson.scripts['lint:ci'], /npm run lint/);
  assert.match(
 eslintWorkflow,
 /npm run test:eslint-runner[\s\S]*npm run lint:ci/,
 'ESLint workflow should test the lint infrastructure before enforcing the full-repository ratchet',
  );
});

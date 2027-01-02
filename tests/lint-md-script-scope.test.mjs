import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { shouldLintMarkdown } from '../scripts/lint-markdown.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const lintScript = resolve(repoRoot, 'scripts/lint-markdown.mjs');
const packageJson = JSON.parse(readFileSync(resolve(__dirname, '../package.json'), 'utf-8'));
const lintMdScript = packageJson.scripts?.['lint:md'] ?? '';

describe('markdown lint script scope', () => {
  it('excludes non-product markdown trees from lint target', () => {
 assert.equal(lintMdScript, 'node scripts/lint-markdown.mjs');

 const excluded = [
   '.agent/instructions.md',
   '.agents/skills/review.md',
   '.claude/instructions.md',
   '.claude.local.md',
   '.factory/instructions.md',
   '.windsurf/instructions.md',
   'CLAUDE.md',
   'docs/Docs_To_Review/draft.md',
   'docs/archive/retired.md',
   'docs/internal/notes.md',
   'node_modules/package/README.md',
   'packages/example/node_modules/package/README.md',
   'skills/review/SKILL.md',
   'src-tauri/target/report.md',
   'test-results/report.md',
   'tests/panels/.last-run.md',
   'tools/mcp-server/README.md',
 ];

 for (const file of excluded) {
   assert.equal(shouldLintMarkdown(file), false, file);
 }
 assert.equal(shouldLintMarkdown('README.md'), true);
 assert.equal(shouldLintMarkdown('docs/architecture/overview.md'), true);
  });
});

describe('markdown lint CLI', () => {
  let dir;
  let relativeDir;

  // The linter ignores files outside the repository, so fixtures live inside it.
  beforeEach(() => {
    dir = mkdtempSync(join(repoRoot, 'tests/.lint-md-'));
    relativeDir = `tests/${basename(dir)}`;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function runNode(...args) {
    return spawnSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8' });
  }

  function diagnostics(result) {
    return result.stderr.split('\n').filter((line) => line.startsWith('- '));
  }

  it('exits successfully for a valid file', () => {
    writeFileSync(join(dir, 'valid.md'), '# Title\n\nText.\n');

    const result = runNode(lintScript, `${relativeDir}/valid.md`);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '[lint:md] Checked 1 Markdown file(s).\n');
    assert.equal(result.stderr, '');
  });

  it('exits nonzero and names the file, line and rule for an invalid file', () => {
    writeFileSync(join(dir, 'invalid.md'), '# Title\n\nText.\n\n#Missing space\n');

    const result = runNode(lintScript, `${relativeDir}/invalid.md`);

    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    const [diagnostic, ...rest] = diagnostics(result);
    assert.deepEqual(rest, []);
    assert.ok(diagnostic.startsWith(`- ${relativeDir}/invalid.md:5:`), diagnostic);
    assert.match(diagnostic, / MD018\//);
  });

  it('reports one diagnostic when the same file is passed more than once', () => {
    const file = join(dir, 'invalid.md');
    writeFileSync(file, '#Missing space\n');

    const result = runNode(
      lintScript,
      `${relativeDir}/invalid.md`,
      `./${relativeDir}/invalid.md`,
      file,
    );

    assert.equal(result.status, 1);
    assert.equal(diagnostics(result).length, 1, result.stderr);
  });

  it('does nothing when it is imported', () => {
    writeFileSync(join(dir, 'invalid.md'), '#Missing space\n');
    const code = `await import(${JSON.stringify(pathToFileURL(lintScript).href)});`;

    // With --eval the extra argument is argv[1], as a caller's own file would be.
    const result = runNode('--input-type=module', '--eval', code, join(dir, 'invalid.md'));

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  });
});

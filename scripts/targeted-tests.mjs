#!/usr/bin/env node
/* eslint-disable sonarjs/cognitive-complexity, sonarjs/no-os-command-from-path -- dev-tooling CLI: git/npm on PATH is intentional */
// Changed-path-scoped test selection for the merge gate.
//
// Branch protection's required checks run no unit tests at all — a PR that
// breaks every suite merges green. Running the full ~11k-test sweep per PR is
// not viable, so this selects the targeted `test:*` scripts whose files (or
// covered source directories) intersect the PR's changed paths and runs ALL
// of them — no cap: a silently dropped suite is a suite that cannot block a
// merge, which defeats the gate.
//
// The mapping is DERIVED from package.json: each eligible script lists its
// test files explicitly, and a test file at src/<area>/__tests__/x.test.mts
// covers src/<area>/. Hand-maintained mappings drift; derived ones cannot.
// Only plain node/tsx --test runners are eligible (allowlist, never a
// denylist): playwright and bespoke harnesses are never auto-selected. During
// execution, exact main-owned build/updater aliases are translated to direct
// runner stages without allowing npm or a shell to run.
//
// CI runs the copy of this script from origin/main (a PR must not control its
// own gate), so paths resolve from the working directory, not this file.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();

// The derived index currently holds ~106 scripts. If a package.json change
// collapses it below this floor, the gate is being starved (runner formats
// rewritten, scripts deleted) — refuse to certify instead of passing vacuously.
const INDEX_FLOOR = 40;

// Read from the working tree so a branch can declare coverage for files it adds.
const PR_OVERRIDES_FILE = 'scripts/targeted-tests-overrides.json';

// Cross-file guards the derived map cannot see: tests that assert against the
// TEXT of another file, and scripts exercised by a suite that does not live
// beside them.
export const OVERRIDES = {
  'scripts/dependency-test-runner.mjs': ['test:dependency-coverage'],
  'api/_bounded-json.js': ['test:lifelines'],
  'api/grid-outages.js': ['test:lifelines-grid'],
  'api/osrm-route.js': ['test:lifelines-map'],
  'api/ucdp-classifications.js': ['test:ucdp-provider'],
  'api/usgs-water-proxy.js': ['test:lifelines'],
  'src-tauri/src/current_location.rs': ['test:ux010-native'],
  'src/app/data-loader.ts': ['test:providers'],
  'src/config/panel-metadata.ts': ['test:emergency-readiness'],
  'src/config/panels.ts': ['test:emergency-readiness'],
  'scripts/agentic-validate.sh': ['test:agentic-gate'],
  'scripts/roadmap-controller.mjs': ['test:roadmap-controller'],
  'scripts/check-docs-freshness.mjs': ['test:agentic-gate'],
  'scripts/setup-main-sync-agent.mjs': ['test:data'],
  'scripts/verify-review-verdict.mjs': ['test:agentic-pipeline'],
  'scripts/cross-agent-check.mjs': ['test:agentic-pipeline'],
  'scripts/targeted-tests.mjs': ['test:agentic-pipeline'],
  'scripts/ci-codex-review.mjs': ['test:agentic-pipeline'],
  'scripts/lint-baseline.mjs': ['test:eslint-runner'],
  'scripts/lint-changed.mjs': ['test:eslint-runner'],
  'scripts/lint-markdown.mjs': ['test:eslint-runner'],
  'scripts/little-snitch-log-traffic-helper.sh': ['test:little-snitch'],
  'scripts/run-eslint.mjs': ['test:eslint-runner'],
  'scripts/bundle-budget-policy.mjs': ['test:bundle-budget-policy'],
  'tests/main-sync-agent.test.mjs': ['test:data'],
  'docs/USABILITY_UPLIFT_FOR_CODEX.md': ['test:roadmap-controller'],
  'docs/PREDICTION_ACCURACY_ROADMAP.md': ['test:roadmap-controller'],
  'tools/mcp-server/local-lock.mjs': ['test:mcp-evaluation-report'],
  'tools/mcp-server/tools/evaluation-report.mjs': ['test:mcp-evaluation-report'],
  'tools/mcp-server/weekly-evaluation-report.mjs': ['test:mcp-evaluation-report'],
};

export const DEPENDENCY_POLICY_VERSION = 1;
export const DEPENDENCY_GRAPHS = ['cb-control', 'codex', 'fixtures', 'marketing', 'mcp', 'root', 'scripts'];
const GRAPH_DIRS = { root: '.', codex: '.github/tools/codex', marketing: 'marketing-site', scripts: 'scripts', 'cb-control': 'tools/cb-control', mcp: 'tools/mcp-server' };
const GRAPH_PATHS = new Map(Object.entries(GRAPH_DIRS).flatMap(([graph, dir]) =>
  ['package.json', 'package-lock.json', '.npmrc'].map(name => [path.posix.join(dir, name), graph])));
GRAPH_PATHS.set('vendor/texture-compressor-safe/package.json', 'root');
GRAPH_PATHS.set('marketing-site/vendor/braces/package.json', 'marketing');
GRAPH_PATHS.set('src-tauri/sidecar/package.json', 'root');
const DEPENDENCY_FILE = /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.(?:toml|lock)|requirements(?:[-.][^/]*)?\.txt|pyproject\.toml)$/i;
const GOVERNANCE = ['test:supply-chain-gates', 'test:ux054'];
const ROOT_MANDATORY = ['test:install-scripts', 'test:workflow-security', 'test:domain-retirement', 'test:desktop-identity', 'test:e2e:ci-wiring', ...GOVERNANCE];

export function dependencySelection(files) {
  const graphs = new Set();
  const scripts = new Set();
  const gaps = new Set();
  const add = names => { for (const name of names) scripts.add(name); };
  for (const file of files) {
    const graph = GRAPH_PATHS.get(file);
    if (graph) {
      graphs.add(graph);
      add(GOVERNANCE);
      if (graph === 'root') add(ROOT_MANDATORY);
      if (graph === 'codex') add(['test:agentic-pipeline', 'test:install-scripts']);
      if (graph === 'mcp') add(['test:mcp-companion', 'test:mcp-untrusted']);
    } else if (['src-tauri/Cargo.toml', 'src-tauri/Cargo.lock'].includes(file)) {
      add(['test:node-pinning', 'test:install-scripts']);
      gaps.add('Cargo runtime coverage is reported separately by UX-071 Native tests');
    } else if (['.node-version', '.nvmrc'].includes(file)) {
      add(['test:node-pinning', 'test:workflow-security', 'test:install-scripts']);
    } else if (['.mcp.json', '.github/mcp.json'].includes(file)) {
      add(['test:workflow-security', 'test:mcp-companion', 'test:mcp-untrusted']);
    } else if (file === '.github/tools/zizmor/requirements.txt' || file === '.github/dependabot.yml') {
      add(['test:workflow-security']);
    } else if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(file)) {
      add(['test:workflow-security']);
      if (file === '.github/workflows/dependency-coverage.yml') for (const id of DEPENDENCY_GRAPHS) graphs.add(id);
    } else if (file === 'scripts/dependency-test-runner.mjs' || file === 'scripts/targeted-tests.mjs') {
      for (const id of DEPENDENCY_GRAPHS) graphs.add(id);
      add(['test:dependency-coverage']);
    } else if (file.startsWith('tests/dependency-runtime/') || file === 'tests/helpers/dependency-runtime-fixture.mjs' || file === 'scripts/dependency-runtime-mutations.mjs') {
      if (!file.endsWith('/cb-control.test.mjs')) graphs.add('scripts');
      if (!file.endsWith('/scripts.test.mjs')) graphs.add('cb-control');
      add(['test:dependency-runtime-contracts', 'test:dependency-coverage']);
    } else if (DEPENDENCY_FILE.test(path.posix.basename(file))) {
      throw new Error(`unclassified dependency path: ${JSON.stringify(file)}`);
    }
  }
  return { graphs: [...graphs].sort(), scripts: [...scripts].sort(), gaps: [...gaps].sort() };
}

export function mandatoryDependencyScripts(files, index, trustedOverrides) {
  const selection = dependencySelection(files);
  const required = new Set(selection.scripts);
  for (const file of files) {
    if (dependencySelection([file]).scripts.length === 0) continue;
    for (const name of trustedOverrides[file] ?? []) required.add(name);
  }
  for (const name of required) {
    if (!index.has(name)) throw new Error(`mandatory dependency suite unavailable: ${name}`);
  }
  return [...required].sort();
}

export function parseChangedPaths(output) {
  if (output !== '' && !output.endsWith('\0')) throw new Error('changed paths require NUL termination');
  return output === '' ? [] : output.slice(0, -1).split('\0');
}

export function changedFilesBetween(repo, baseSha, executionSha) {
  if (![baseSha, executionSha].every(value => /^[a-f0-9]{40}$/.test(value))) throw new Error('changed paths require exact commit SHAs');
  return parseChangedPaths(execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', `${baseSha}...${executionSha}`], {
    cwd: repo, encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
  }));
}

export function readTrustedPolicy(repo, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('trusted policy requires an exact SHA');
  try {
    const read = file => JSON.parse(execFileSync('git', ['show', `${sha}:${file}`], {
      cwd: repo, encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    }));
    const scripts = read('package.json').scripts;
    const overrides = read(PR_OVERRIDES_FILE);
    if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)
        || !overrides || typeof overrides !== 'object' || Array.isArray(overrides)
        || Object.values(overrides).some(value => !Array.isArray(value) || value.some(name => typeof name !== 'string'))) {
      throw new Error('invalid trusted metadata');
    }
    return { scripts, overrides, sha };
  } catch {
    throw new Error(`trusted policy unavailable at ${sha}`);
  }
}

const RUNNER_ALLOWLIST = [
  /^tsx --test /,
  /^node --test /,
  /^tsx --import \.\/tests\/panels\/register-hook\.mjs --test /,
];

// Anything source-shaped that maps to no suite is a visible coverage gap.
const SOURCE_SHAPED = /^(src|src-tauri\/(sidecar|src)|scripts|tests|api|tools)\//;
const SOURCE_EXT = /\.(ts|mts|tsx|mjs|js|rs|sh)$/;

function isPathToken(token) {
  return token.includes('/') && /\.(mjs|mts|ts|js)$/.test(token) && !token.startsWith('--');
}

/**
 * Coverage mappings a PR may declare for itself, read from the working tree
 * (NOT from this script, which CI takes from origin/main).
 *
 * Why this exists: OVERRIDES above lives inside this file, so a branch adding a
 * new source file plus its suite could not tell the gate they belong together —
 * CI evaluates main's copy, which has never heard of either. The only
 * branch-readable escape was scripts/targeted-tests-baseline.txt, whose own
 * header defines an entry as "a reviewed declaration that the file is
 * deliberately untested". Baselining a file that *is* tested records something
 * false, so the gate pushed correct work toward a misleading declaration.
 *
 * This is strictly weaker than it looks, and strictly safer than the baseline:
 *   - merging is ADDITIVE (mergeOverrides), so a PR can add suites to a file's
 *     mapping but can never remove or replace one main requires;
 *   - it feeds only the `prSel` pass, so main's mapping still decides what MUST
 *     run;
 *   - a declared script must exist in the PR's index, and naming it *runs* it
 *     (it joins `prOnly` → `selected`). A baseline line, by contrast, runs
 *     nothing at all.
 *
 * Shape: { "<repo-relative source path>": ["test:script", ...] }. Malformed
 * entries are ignored rather than throwing — a broken file must not take the
 * gate down.
 */
export function prDeclaredOverrides(readFile = () => readFileSync(path.join(root, PR_OVERRIDES_FILE), 'utf8')) {
  let parsed;
  try {
    parsed = JSON.parse(readFile());
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const clean = {};
  for (const [file, scripts] of Object.entries(parsed)) {
    if (typeof file !== 'string' || !Array.isArray(scripts)) continue;
    const names = scripts.filter((n) => typeof n === 'string' && n.startsWith('test:'));
    if (names.length > 0) clean[file] = names;
  }
  return clean;
}

/** Union the two maps per file. Never drops a script the base already required. */
export function mergeOverrides(base, extra) {
  const merged = { ...base };
  for (const [file, scripts] of Object.entries(extra)) {
    merged[file] = [...new Set([...(merged[file] ?? []), ...scripts])];
  }
  return merged;
}

export function deriveScriptIndex(scripts) {
  const index = new Map(); // script -> { testFiles: Set, coveredDirs: Set }
  for (const [name, command] of Object.entries(scripts)) {
    if (!name.startsWith('test:')) continue;
    if (!RUNNER_ALLOWLIST.some((re) => re.test(command))) continue;
    const testFiles = new Set(command.split(/\s+/).filter((token) => isPathToken(token)));
    if (testFiles.size === 0) continue;
    const coveredDirs = new Set();
    for (const f of testFiles) {
      const m = f.match(/^(src\/.+?|src-tauri\/sidecar)\/__tests__\//);
      if (m) coveredDirs.add(`${m[1]}/`);
    }
    index.set(name, { testFiles, coveredDirs });
  }
  return index;
}

export function selectScripts(changedFiles, index, overrides = OVERRIDES) {
  const selected = new Set();
  const unmapped = [];
  for (const file of changedFiles) {
    let mapped = false;
    for (const script of overrides[file] ?? []) {
      if (index.has(script)) {
        selected.add(script);
        mapped = true;
      }
    }
    for (const [script, { testFiles, coveredDirs }] of index) {
      if (testFiles.has(file)) {
        selected.add(script);
        mapped = true;
        continue;
      }
      for (const dir of coveredDirs) {
        if (file.startsWith(dir)) {
          selected.add(script);
          mapped = true;
        }
      }
    }
    if (!mapped && SOURCE_SHAPED.test(file) && SOURCE_EXT.test(file)) {
      unmapped.push(file);
    }
  }
  return { scripts: [...selected].sort(), unmapped };
}

export function isRunnerAllowlisted(command) {
  return typeof command === 'string' && RUNNER_ALLOWLIST.some((re) => re.test(command));
}

// Turn a trusted (origin/main) runner command into directly-spawnable stages,
// so a main-selected suite executes MAIN's definition even if the PR rewrote
// its package.json entry to another allowlisted-but-inert command. Commands
// may chain runners with `&&` (e.g. test:feed-health); each stage must itself
// be a plain tsx/node invocation or the whole command is refused. Alias
// expansions are pinned to exact main-owned definitions and never execute
// npm, a shell, or a PR-controlled package script.
const TRUSTED_FULL_BUILD = 'cross-env-shell VITE_VARIANT=full "tsc && vite build"';
const TRUSTED_DESKTOP_UPDATER = 'node --test tests/desktop-updater-signature.test.mjs tests/desktop-updater-authority.test.mjs tests/updater-identity-native.test.mjs && tsx --test src/app/__tests__/desktop-updater.test.mts';

export function commandToStages(
  command,
  binDir = 'node_modules/.bin',
  trustedScripts = {},
  inheritedEnv = process.env,
) {
  return command.split('&&').flatMap((stage) => {
    const trimmed = stage.trim();
    if (trimmed === 'npm run test:desktop-updater') {
      if (trustedScripts['test:desktop-updater'] !== TRUSTED_DESKTOP_UPDATER) {
        throw new Error('trusted test:desktop-updater definition mismatch; refusing alias expansion');
      }
      return commandToStages(TRUSTED_DESKTOP_UPDATER, binDir, trustedScripts, inheritedEnv);
    }
    if (trimmed === 'npm run build:full') {
      if (trustedScripts['build:full'] !== TRUSTED_FULL_BUILD) {
        throw new Error('trusted build:full definition mismatch; refusing alias expansion');
      }
      const nodeModulesDir = path.dirname(binDir);
      const env = { ...inheritedEnv, VITE_VARIANT: 'full' };
      return [
        {
          bin: process.execPath,
          args: [path.join(nodeModulesDir, 'typescript/bin/tsc')],
          env,
        },
        {
          bin: process.execPath,
          args: [path.join(nodeModulesDir, 'vite/bin/vite.js'), 'build'],
          env,
        },
      ];
    }
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    const [runner, ...rest] = tokens;
    if (runner === 'node') return [{ bin: process.execPath, args: rest }];
    if (runner === 'tsx') return [{ bin: path.join(binDir, 'tsx'), args: rest }];
    throw new Error(`untrusted stage runner "${runner}" in: ${command}`);
  });
}

// Pure gate decision, unit-testable without git or npm.
// indexSize/selected derive from ORIGIN/MAIN's package.json — the PR's copy
// only ADDS suites, so a PR cannot fabricate a compliant index of no-op
// scripts or starve the floor. `unbaselined` lists unmapped
// source files absent from the coverage-ratchet baseline: pre-existing gaps
// are listed there and warn; NEW uncovered files fail until covered or
// explicitly baselined in a reviewable diff.
export function ciVerdict({ indexSize, selected, unmapped, unbaselined = [] }) {
  if (indexSize < INDEX_FLOOR) {
    return {
      fail: true,
      reason: `derived index collapsed to ${indexSize} script(s) (floor ${INDEX_FLOOR}) — `
        + 'package.json runner formats changed or scripts were mass-removed; refusing to certify.',
    };
  }
  if (unbaselined.length > 0) {
    return {
      fail: true,
      reason: 'changed source file(s) have no targeted suite and are not in the coverage baseline: '
        + `${unbaselined.join(', ')} — add a suite, an OVERRIDES entry, or a reviewed baseline line `
        + '(scripts/targeted-tests-baseline.txt).',
    };
  }
  if (unmapped.length > 0 && selected.length === 0) {
    return {
      fail: true,
      reason: 'source files changed but ZERO targeted suites apply — this gate would certify nothing. '
        + 'Add or map a suite for at least one changed area (see OVERRIDES in scripts/targeted-tests.mjs).',
    };
  }
  return { fail: false, reason: '' };
}

function changedFilesFromGit() {
  const baseRef = process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : 'origin/main';
  const mergeBase = execFileSync('git', ['merge-base', baseRef, 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const executionSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  return changedFilesBetween(root, mergeBase, executionSha);
}

function summarize(lines) {
  for (const line of lines) console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n\n')}\n`);
  }
}

function baselinePaths() {
  try {
    return new Set(
      readFileSync(path.join(root, 'scripts/targeted-tests-baseline.txt'), 'utf8')
        .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')),
    );
  } catch {
    return new Set();
  }
}

function main() {
  const args = new Set(process.argv.slice(2));
  const prScripts = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts ?? {};
  const policySha = process.env.CB_TARGETED_POLICY_SHA
    ?? execFileSync('git', ['rev-parse', 'origin/main'], { cwd: root, encoding: 'utf8' }).trim();
  const policy = readTrustedPolicy(root, policySha);
  const mainScripts = policy.scripts;
  const mainIndex = deriveScriptIndex(mainScripts);
  const prIndex = deriveScriptIndex(prScripts);
  const changed = changedFilesFromGit();

  const mainSel = selectScripts(changed, mainIndex);
  mainSel.scripts = [...new Set([...mainSel.scripts, ...mandatoryDependencyScripts(changed, mainIndex, policy.overrides)])].sort();
  const prSel = selectScripts(changed, prIndex, mergeOverrides(OVERRIDES, prDeclaredOverrides()));
  // Main's mapping decides what MUST run; the PR's copy may only add suites
  // (new tests shipped alongside new code).
  const prOnly = prSel.scripts.filter((s) => !mainSel.scripts.includes(s));
  const selected = [...new Set([...mainSel.scripts, ...prOnly])].sort();
  // A file is a coverage gap only if NEITHER mapping covers it; the baseline
  // ratchet decides whether the gap is pre-existing (warn) or new (fail).
  const unmapped = mainSel.unmapped.filter((f) => prSel.unmapped.includes(f));
  const baseline = baselinePaths();
  const unbaselined = unmapped.filter((f) => !baseline.has(f));

  summarize([
    `[targeted-tests] policy SHA: ${policy.sha}`,
    `[targeted-tests] ${changed.length} changed file(s) → ${selected.length} test script(s): ${selected.join(', ') || '(none)'}`,
    ...(unmapped.length > 0 ? [
      [
        `[targeted-tests] WARNING — ${unmapped.length} changed source file(s) map to no targeted suite; this gate proves nothing about them:`,
        ...unmapped.map((f) => `  - ${f}${baseline.has(f) ? ' (baselined)' : ' (NEW GAP)'}`),
      ].join('\n'),
    ] : []),
  ]);

  const gate = ciVerdict({ indexSize: mainIndex.size, selected, unmapped, unbaselined });
  if (gate.fail) {
    summarize([`[targeted-tests] FAIL: ${gate.reason}`]);
    process.exit(1);
  }
  if (unmapped.length > 0 && args.has('--strict')) {
    console.error('[targeted-tests] --strict: unmapped source changes are a failure.');
    process.exit(1);
  }
  if (args.has('--list')) return;

  const failures = [];
  for (const script of selected) {
    // Main-selected suites run MAIN's command verbatim — a PR rewriting the
    // script to another allowlisted-but-inert runner changes nothing here.
    // PR-only (new) suites run via the PR's npm.
    if (mainSel.scripts.includes(script)) {
      console.log(`\n==> [trusted:main] ${script}: ${mainScripts[script]}`);
      for (const stage of commandToStages(
        mainScripts[script],
        path.join(root, 'node_modules/.bin'),
        mainScripts,
        process.env,
      )) {
        const { bin, args: argv } = stage;
        const r = spawnSync(bin, argv, { cwd: root, stdio: 'inherit', env: stage.env ?? process.env });
        if (r.status !== 0) {
          failures.push(`${script} (exit ${r.status})`);
          break;
        }
      }
    } else {
      console.log(`\n==> npm run ${script}`);
      const r = spawnSync('npm', ['run', script], { cwd: root, stdio: 'inherit' });
      if (r.status !== 0) failures.push(`${script} (exit ${r.status})`);
    }
  }
  if (failures.length > 0) {
    summarize([`[targeted-tests] FAILED: ${failures.join(', ')}`]);
    process.exit(1);
  }
  console.log(`\n[targeted-tests] ${selected.length} script(s) passed.`);
}

const isDirectRun = process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]));
if (isDirectRun) main();

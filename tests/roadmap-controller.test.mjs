import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import {
  compareRoadmaps,
  parseRoadmaps,
  reconcileRoadmaps,
  renderWatchdog,
  RoadmapWatchdogIssues,
  validateSnapshot,
} from '../scripts/roadmap-controller.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

const UX = `
# Usability

- **Status:** ACTIVE

### UX-000 — First run

Exit condition: Packaged verification passes.
Review after: 2026-09-01

### UX-001 — Home shell

### UX-002 — Blocked lens

Exit condition: Identity design is approved.
Review after: 2026-09-02

## Progress Tracker

| ID | Task | Status | PR |
|---|---|---|---|
| UX-000 | First run | MONITOR | #1660 |
| UX-001 | Home shell | NOT STARTED | — |
| UX-002 | Blocked lens | BLOCKED — HIGH ASSURANCE | — |
`;

const ACC = `
# Accuracy

> Status: ACTIVE

## Phase 0 — Spine

| ID | Status | Work | Evidence |
|---|---|---|---|
| ACC-001 | DONE | Spine | PR #10 |

## Phase 5 — Correlation

| ID | Status | Work | Depends on |
|---|---|---|---|
| ACC-501 | DONE | Benchmark | ACC-001 |
| ACC-502 | TODO | Reliability | ACC-501 (DONE) |
| ACC-503 | WAITING | Tunables | ACC-502 |

### ACC-501 — Benchmark

Status: \`DONE\`
Evidence: PR #20
Dependencies: ACC-001

### ACC-502 — Reliability

Status: \`TODO\`
Dependencies: ACC-501 (DONE)

### ACC-503 — Tunables

Status: \`WAITING\`
Dependencies: ACC-502
Exit condition: ACC-502 is DONE.
Review after: 2026-09-03
`;

const PRIORITY_UX = `
# Usability

- **Status:** ACTIVE

### UX-004 — Fourth

### UX-002 — Second

### UX-003 — Third

### UX-001 — First

## Progress Tracker

| ID | Task | Status | PR |
|---|---|---|---|
| UX-004 | Fourth | NOT STARTED | — |
| UX-002 | Second | NOT STARTED | — |
| UX-003 | Third | NOT STARTED | — |
| UX-001 | First | NOT STARTED | — |
`;

const PRIORITY_ACC = `
# Accuracy

> Status: ACTIVE

## Phase 0 — Spine

| ID | Status | Work | Evidence |
|---|---|---|---|
| ACC-001 | DONE | Spine | PR #10 |

## Phase 5 — Correlation

| ID | Status | Work | Depends on |
|---|---|---|---|
| ACC-503 | TODO | Third | — |
| ACC-502 | TODO | Second | — |
| ACC-501 | TODO | First | — |

### ACC-503 — Third

Status: \`TODO\`

### ACC-502 — Second

Status: \`TODO\`

### ACC-501 — First

Status: \`TODO\`
`;

function withPriorities(markdown, priorities) {
  for (const [id, priority] of Object.entries(priorities)) {
    const heading = new RegExp(`^### ${id} — .+$`, 'm');
    assert.match(markdown, heading);
    markdown = markdown.replace(heading, (line) => `${line}\n\nPriority: ${priority}`);
  }
  return markdown;
}

function parse(ux = UX, acc = ACC) {
  return parseRoadmaps({
    'docs/USABILITY_UPLIFT_FOR_CODEX.md': ux,
    'docs/PREDICTION_ACCURACY_ROADMAP.md': acc,
  });
}

function snapshot(pullRequests = []) {
  return {
    schemaVersion: 1,
    complete: true,
    truncated: false,
    baseBranch: 'main',
    eventType: 'schedule',
    candidatePrNumbers: [],
    generatedAt: '2026-08-24T12:00:00.000Z',
    pullRequests,
  };
}

function pr(number, state, text, extra = {}) {
  return {
    number,
    state,
    base: 'main',
    draft: state === 'OPEN',
    title: text,
    body: '',
    updatedAt: '2026-08-24T11:00:00.000Z',
    mergedAt: state === 'MERGED' ? '2026-08-24T11:00:00.000Z' : null,
    ...extra,
  };
}

function workflowPr(number, {
  state = 'open',
  base = 'main',
  mergedAt = null,
  title = `PR ${number}`,
  body = '',
} = {}) {
  return {
    number,
    state,
    merged_at: mergedAt,
    base: { ref: base },
    head: { sha: `head-${number}` },
    draft: state === 'open',
    title,
    body,
    updated_at: '2026-08-24T11:00:00.000Z',
  };
}

function metadataResponse(pull) {
  return { repository: { pullRequest: {
    number: pull.number,
    state: pull.merged_at ? 'MERGED' : pull.state.toUpperCase(),
    baseRefName: pull.base.ref,
    isDraft: pull.draft,
    title: pull.title,
    body: pull.body,
    updatedAt: pull.updated_at,
    mergedAt: pull.merged_at,
  } } };
}

function snapshotScript(job) {
  const workflow = readFileSync(join(root, '.github/workflows/roadmap-controller.yml'), 'utf8');
  const jobSource = job === 'validate'
    ? workflow.slice(0, workflow.indexOf('\n  watchdog:'))
    : workflow.slice(workflow.indexOf('\n  watchdog:'));
  const match = jobSource.match(
    /      - name: Build bounded PR snapshot[\s\S]*?          script: \|\n([\s\S]*?)(?=\n      - name:)/,
  );
  assert.ok(match, `${job}-job snapshot script was not found`);
  return match[1].split('\n').map((line) => line.slice(12)).join('\n');
}

async function runSnapshotScript({
  job = 'validate',
  referenced = [],
  open = [],
  currentByNumber = new Map(),
  responses = new Map(),
  compareStatuses = new Map(),
  eventName = job === 'watchdog' ? 'schedule' : 'pull_request',
  eventPull = workflowPr(1),
  metadataCalls = [],
  listCalls = [],
  writes = [],
} = {}) {
  let written;
  const compareCalls = [];
  const fs = {
    readFileSync(path) {
      assert.equal(path, '/tmp/roadmap-references.json');
      return JSON.stringify(referenced);
    },
    writeFileSync(path, contents) {
      assert.equal(path, '/tmp/roadmap-snapshot.json');
      writes.push(path);
      written = contents;
    },
  };
  const github = {
    async graphql(query, variables) {
      metadataCalls.push(variables.number);
      assert.equal(variables.owner, 'owner');
      assert.equal(variables.name, 'repo');
      const fields = query.match(/pullRequest\(number: \$number\)\s*\{([^}]+)\}/)?.[1].trim().split(/\s+/);
      assert.deepEqual(fields?.sort(), [
        'baseRefName', 'body', 'isDraft', 'mergedAt', 'number', 'state', 'title', 'updatedAt',
      ]);
      const number = variables.number;
      const value = responses.has(number) ? responses.get(number) : currentByNumber.get(number);
      if (value instanceof Error) throw value;
      if (responses.has(number)) return value;
      assert.ok(value, `missing mocked current PR #${number}`);
      return metadataResponse(value);
    },
    rest: {
      pulls: {
        async list({ owner, repo, state, base, per_page, page }) {
          assert.deepEqual({ owner, repo, state, base, per_page }, {
            owner: 'owner', repo: 'repo', state: 'open', base: 'main', per_page: 100,
          });
          listCalls.push(page);
          return { data: open.slice((page - 1) * per_page, page * per_page) };
        },
        async get() {
          throw new Error('REST single-PR lookup forbidden: HTTP 422 too many files changed');
        },
      },
      repos: {
        async compareCommits({ owner, repo, base, head }) {
          assert.deepEqual({ owner, repo, head }, { owner: 'owner', repo: 'repo', head: 'merge-head' });
          compareCalls.push(base);
          assert.ok(compareStatuses.has(base), `unexpected comparison ${base}`);
          return { data: { status: compareStatuses.get(base) } };
        },
      },
    },
  };
  const context = {
    eventName,
    repo: { owner: 'owner', repo: 'repo' },
    payload: eventName === 'pull_request'
      ? { pull_request: eventPull }
      : { merge_group: { head_sha: 'merge-head' } },
  };

  await runInNewContext(`(async () => {\n${snapshotScript(job)}\n})()`, {
    require(name) {
      assert.equal(name, 'fs');
      return fs;
    },
    process: {
      env: {
        ROADMAP_REFERENCES_PATH: '/tmp/roadmap-references.json',
        SNAPSHOT_PATH: '/tmp/roadmap-snapshot.json',
      },
    },
    github,
    context,
  });

  return {
    snapshot: written === undefined ? undefined : JSON.parse(written),
    metadataCalls,
    listCalls,
    compareCalls,
    writes,
  };
}

test('parses UX, Phase 0, and Phase 5 tasks into one normalized state', () => {
  const state = parse();
  assert.deepEqual(state.errors, []);
  assert.deepEqual(state.programs, { accuracy: 'ACTIVE', usability: 'ACTIVE' });
  assert.equal(state.tasks.length, 7);
  assert.deepEqual(
    state.tasks.map(({ id, status, highAssurance }) => ({ id, status, highAssurance })),
    [
      { id: 'ACC-001', status: 'DONE', highAssurance: false },
      { id: 'ACC-501', status: 'DONE', highAssurance: false },
      { id: 'ACC-502', status: 'TODO', highAssurance: false },
      { id: 'ACC-503', status: 'WAITING', highAssurance: false },
      { id: 'UX-000', status: 'MONITOR', highAssurance: false },
      { id: 'UX-001', status: 'TODO', highAssurance: false },
      { id: 'UX-002', status: 'BLOCKED', highAssurance: true },
    ],
  );
  assert.deepEqual(state.tasks.find(({ id }) => id === 'ACC-502').dependencies, ['ACC-501']);
  assert.deepEqual(state.tasks.find(({ id }) => id === 'ACC-502').dependencyAnyOf, []);
  assert.deepEqual(state.tasks.find(({ id }) => id === 'UX-000').evidencePrs, [1660]);
});

test('missing Priority defaults every task, including Phase 0, to C', () => {
  const state = parse();
  assert.deepEqual(state.errors, []);
  assert.ok(state.tasks.every(({ priority }) => priority === 'C'));
  assert.equal(state.tasks.find(({ id }) => id === 'ACC-001').priority, 'C');
  const report = reconcileRoadmaps(state, null);
  assert.deepEqual(report.blocking, []);
  assert.equal(report.nextEligible.id, 'UX-001');
  assert.equal(report.nextEligible.priority, 'C');
});

test('normalizes lowercase and padded Priority metadata and exposes the tier in every report format', () => {
  const state = parse(
    withPriorities(UX, { 'UX-000': ' c ', 'UX-001': ' \ts\t ' }),
    withPriorities(ACC, { 'ACC-501': ' b ', 'ACC-502': ' a ' }),
  );
  assert.deepEqual(state.errors, []);
  for (const [id, priority] of [['UX-000', 'C'], ['UX-001', 'S'], ['ACC-501', 'B'], ['ACC-502', 'A']]) {
    assert.equal(state.tasks.find((task) => task.id === id).priority, priority);
  }
  const report = reconcileRoadmaps(state, null);
  assert.deepEqual(report.blocking, []);
  assert.equal(JSON.parse(JSON.stringify(report)).nextEligible.priority, 'S');
  assert.ok(report.advisory.includes('Next eligible task is UX-001 [S]: Home shell'));
  assert.ok(renderWatchdog(report).split('\n').includes('**Next eligible task:** UX-001 [S] — Home shell'));
});

test('invalid enumerants and present empty or whitespace Priority metadata block reconciliation', () => {
  for (const id of ['UX-001', 'ACC-502']) {
    for (const priority of ['D', 'P1', 'SS', 'S/A', '', ' \t ']) {
      const state = id.startsWith('UX')
        ? parse(withPriorities(UX, { [id]: priority }))
        : parse(UX, withPriorities(ACC, { [id]: priority }));
      const error = `${id} has unrecognized priority ${priority.trim().toUpperCase() || '(empty)'}`;
      assert.ok(state.errors.includes(error), `${id} accepted invalid Priority ${JSON.stringify(priority)}`);
      assert.ok(reconcileRoadmaps(state, null).blocking.includes(error));
    }
  }
});

test('selects S before A before B before C, ahead of an earlier numeric ID', () => {
  let ux = withPriorities(PRIORITY_UX, {
    'UX-001': 'C', 'UX-002': 'B', 'UX-003': 'A', 'UX-004': 'S',
  });
  for (const [id, priority, title] of [
    ['UX-004', 'S', 'Fourth'],
    ['UX-003', 'A', 'Third'],
    ['UX-002', 'B', 'Second'],
    ['UX-001', 'C', 'First'],
  ]) {
    const report = reconcileRoadmaps(parse(ux), null);
    assert.deepEqual(report.blocking, []);
    assert.equal(report.nextEligible.id, id);
    assert.equal(report.nextEligible.priority, priority);
    ux = ux.replace(
      `| ${id} | ${title} | NOT STARTED |`,
      `| ${id} | ${title} | IN PROGRESS |`,
    );
  }
});

test('an eligible ACC S outranks UX A, while UX wins within the same tier', () => {
  for (const [uxPriority, expected] of [['A', 'ACC-502'], ['S', 'UX-001']]) {
    const state = parse(
      withPriorities(UX, { 'UX-001': uxPriority }),
      withPriorities(ACC, { 'ACC-502': 'S' }),
    );
    const report = reconcileRoadmaps(state, null);
    assert.deepEqual(report.blocking, []);
    assert.equal(report.nextEligible.id, expected);
    assert.equal(report.nextEligible.priority, 'S');
  }
});

test('dependency-blocked and open-claimed S tasks are skipped before tier ranking', () => {
  const ux = withPriorities(PRIORITY_UX, {
    'UX-001': 'C', 'UX-002': 'A', 'UX-003': 'S', 'UX-004': 'S',
  }).replace('### UX-004 — Fourth\n', '### UX-004 — Fourth\n\nDependencies: UX-001\n');
  const state = parse(ux);
  assert.deepEqual(state.errors, []);
  assert.equal(reconcileRoadmaps(state, null).nextEligible.id, 'UX-003');
  const report = reconcileRoadmaps(state, snapshot([
    pr(10, 'MERGED', 'ACC-001'),
    pr(20, 'MERGED', 'ACC-501'),
    pr(30, 'OPEN', 'Roadmap task: UX-003'),
  ]), { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  assert.deepEqual(report.blocking, []);
  assert.equal(report.nextEligible.id, 'UX-002');
  assert.equal(report.nextEligible.priority, 'A');
});

test('same-tier numeric ties use ascending IDs despite unordered headings, trackers, and mirrors', () => {
  const ux = withPriorities(PRIORITY_UX, {
    'UX-004': 'S', 'UX-002': 'S', 'UX-003': 'S', 'UX-001': 'S',
  });
  const uxReport = reconcileRoadmaps(parse(ux), null);
  assert.deepEqual(uxReport.blocking, []);
  assert.equal(uxReport.nextEligible.id, 'UX-001');

  const acc = withPriorities(PRIORITY_ACC, {
    'ACC-503': 'S', 'ACC-502': 'S', 'ACC-501': 'S',
  });
  const accReport = reconcileRoadmaps(parse(PRIORITY_UX, acc), null);
  assert.deepEqual(accReport.blocking, []);
  assert.equal(accReport.nextEligible.id, 'ACC-501');
});

test('rejects incomplete program structure and COMPLETE programs with unfinished tasks', () => {
  const duplicateUx = UX.replace(
    '### UX-001 — Home shell\n\n',
    '### UX-001 — Home shell\n\n### UX-001 — Duplicate shell\n\n',
  );
  assert.ok(parse(duplicateUx).errors.some((message) => /UX-001.*defined more than once/.test(message)));

  const trackerOnly = UX.replace('### UX-001 — Home shell\n\n', '');
  assert.ok(parse(trackerOnly).errors.some((message) => /UX-001.*Progress Tracker.*heading/.test(message)));

  const missingMirror = ACC.replace('| ACC-502 | TODO | Reliability | ACC-501 (DONE) |\n', '');
  assert.ok(parse(UX, missingMirror).errors.some((message) => /ACC-502.*missing from the Phase 5 mirror/.test(message)));

  const complete = parse(UX.replace('**Status:** ACTIVE', '**Status:** COMPLETE'));
  assert.ok(complete.errors.some((message) => /usability program is COMPLETE.*unfinished/i.test(message)));
});

test('reports duplicate definitions, mirror drift, unknown status, and missing wait metadata', () => {
  const badAcc = ACC
    .replace('| ACC-502 | TODO | Reliability |', '| ACC-502 | DONE | Reliability |')
    .replace('Exit condition: ACC-502 is DONE.\nReview after: 2026-09-03\n', '')
    + '\n### ACC-502 — Duplicate\n\nStatus: `TODO`\n'
    + '\n### ACC-504 — Unknown\n\nStatus: `PAUSED`\n';
  const state = parse(UX, badAcc);
  assert.ok(state.errors.some((message) => /ACC-502.*defined more than once/.test(message)));
  assert.ok(state.errors.some((message) => /ACC-502.*mirror status DONE.*heading status TODO/.test(message)));
  assert.ok(state.errors.some((message) => /ACC-504.*unrecognized status PAUSED/.test(message)));
  assert.ok(state.errors.some((message) => /ACC-503.*Exit condition/.test(message)));
  assert.ok(state.errors.some((message) => /ACC-503.*Review after/.test(message)));
});

test('rejects oversized roadmap documents and terminal tasks without evidence', () => {
  const oversized = parse(`${UX}\n${'x'.repeat(2_097_152)}`, ACC);
  assert.ok(oversized.errors.some((message) => /USABILITY_UPLIFT_FOR_CODEX.*2 MiB/.test(message)));

  const missingEvidence = parse(UX, ACC.replace('Evidence: PR #20\n', ''));
  assert.ok(missingEvidence.errors.some((message) => /ACC-501.*terminal.*evidence/.test(message)));

  const placeholderEvidence = parse(UX, ACC.replace('Evidence: PR #20', 'Evidence: pending'));
  assert.ok(placeholderEvidence.errors.some((message) => /ACC-501.*terminal.*evidence/.test(message)));

  const fakeMainEvidence = parse(UX, ACC.replace('Evidence: PR #20', 'Evidence: main deadbee'));
  assert.ok(fakeMainEvidence.errors.some((message) => /ACC-501.*terminal.*evidence/.test(message)));

  const monitorWithoutEvidence = parse(UX.replace('| UX-000 | First run | MONITOR | #1660 |', '| UX-000 | First run | MONITOR | — |'));
  assert.ok(monitorWithoutEvidence.errors.some((message) => /UX-000.*MONITOR.*evidence/.test(message)));
});

test('baseline comparison blocks task deletion and terminal-state mutation', () => {
  const baseline = parse();
  const deleted = parse(UX.replace('| UX-001 | Home shell | NOT STARTED | — |\n', '')
    .replace('### UX-001 — Home shell\n\n', ''), ACC);
  assert.ok(compareRoadmaps(baseline, deleted).some((message) => /UX-001.*deleted/.test(message)));

  const reopened = parse(UX, ACC.replace('| ACC-001 | DONE | Spine |', '| ACC-001 | TODO | Spine |'));
  assert.ok(compareRoadmaps(baseline, reopened).some((message) => /ACC-001.*terminal.*DONE.*TODO/.test(message)));
});

test('baseline comparison permits priority-only edits, including terminal tasks', () => {
  const candidate = parse(
    withPriorities(UX, { 'UX-000': 'A', 'UX-001': 'S' }),
    withPriorities(ACC, { 'ACC-501': 'B', 'ACC-502': 'S' }),
  );
  assert.deepEqual(candidate.errors, []);
  assert.deepEqual(compareRoadmaps(parse(), candidate), []);
});

test('the live posture sequence is machine-blocked behind UX-000 monitoring', () => {
  const live = parseRoadmaps({
    'docs/USABILITY_UPLIFT_FOR_CODEX.md': readFileSync(
      join(root, 'docs/USABILITY_UPLIFT_FOR_CODEX.md'), 'utf8',
    ),
    'docs/PREDICTION_ACCURACY_ROADMAP.md': readFileSync(
      join(root, 'docs/PREDICTION_ACCURACY_ROADMAP.md'), 'utf8',
    ),
  });
  assert.deepEqual(live.tasks.find(({ id }) => id === 'UX-001').dependencies, ['UX-000']);
  assert.deepEqual(live.tasks.find(({ id }) => id === 'UX-002').dependencies, ['UX-001']);
  const nextEligible = reconcileRoadmaps(live, null, {
    now: '2026-08-25T12:00:00.000Z', baseBranch: 'main',
  }).nextEligible?.id;
  assert.notEqual(nextEligible, 'UX-001');
  assert.notEqual(nextEligible, 'UX-002');
});

test('validates a bounded, complete, main-only token-free snapshot', () => {
  assert.deepEqual(validateSnapshot(snapshot([pr(10, 'MERGED', 'ACC-001')])), []);
  assert.match(validateSnapshot({ ...snapshot(), complete: false })[0], /complete/);
  assert.match(validateSnapshot({ ...snapshot(), truncated: true })[0], /truncated/);
  assert.match(validateSnapshot({ ...snapshot(), baseBranch: 'release' })[0], /baseBranch/);
  assert.match(validateSnapshot({ ...snapshot(), token: 'secret' })[0], /unknown field token/);
  assert.ok(validateSnapshot({ ...snapshot(), generatedAt: 'August 24' })
    .some((message) => /generatedAt/.test(message)));
  assert.ok(validateSnapshot(snapshot(Array.from({ length: 513 }, (_, index) => pr(index + 1, 'OPEN', 'x'))))
    .some((message) => /at most 512/.test(message)));
  assert.ok(validateSnapshot(snapshot([{ ...pr(1, 'OPEN', 'x'), base: 'release' }]))
    .some((message) => /base main/.test(message)));
});

test('rejects impossible review dates instead of allowing Date normalization', () => {
  const state = parse(UX.replace('Review after: 2026-09-02', 'Review after: 2026-02-30'));
  assert.ok(state.errors.some((message) => /UX-002.*invalid Review after date 2026-02-30/.test(message)));
});

test('reconciliation accepts merged terminal evidence and monitored merged work', () => {
  const state = parse();
  const report = reconcileRoadmaps(state, snapshot([
    pr(10, 'MERGED', 'ACC-001'),
    pr(20, 'MERGED', 'ACC-501'),
    pr(1660, 'MERGED', 'UX-000'),
  ]), { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  assert.deepEqual(report.blocking, []);
  assert.equal(report.nextEligible.id, 'UX-001');
});

test('the candidate PR may provisionally supply terminal evidence, but an unrelated open PR may not', () => {
  const state = parse();
  const pulls = [
    pr(10, 'OPEN', 'ACC-001 evidence'),
    pr(20, 'MERGED', 'ACC-501 evidence'),
    pr(1660, 'MERGED', 'UX-000'),
  ];
  const candidate = reconcileRoadmaps(state, {
    ...snapshot(pulls),
    eventType: 'pull_request',
    candidatePrNumbers: [10],
  }, { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  assert.ok(!candidate.blocking.some((message) => /ACC-001.*not merged/.test(message)));

  const unrelated = reconcileRoadmaps(state, snapshot(pulls), {
    now: '2026-08-24T12:00:00.000Z', baseBranch: 'main',
  });
  assert.ok(unrelated.blocking.some((message) => /ACC-001.*not merged/.test(message)));
});

test('post-merge pull_request reruns snapshot current state without provisional candidacy', async () => {
  const current = workflowPr(77, {
    state: 'closed',
    mergedAt: '2026-08-24T11:30:00.000Z',
  });
  const { snapshot: result, metadataCalls } = await runSnapshotScript({
    eventPull: workflowPr(77),
    currentByNumber: new Map([[77, current]]),
  });

  assert.deepEqual(metadataCalls, [77]);
  assert.deepEqual(result.candidatePrNumbers, []);
  assert.deepEqual(result.pullRequests.map(({ number, state }) => ({ number, state })), [
    { number: 77, state: 'MERGED' },
  ]);
});

test('an open pull_request event remains a current main candidate', async () => {
  const current = workflowPr(76);
  const { snapshot: result, metadataCalls } = await runSnapshotScript({
    eventPull: workflowPr(76, { state: 'closed', base: 'release' }),
    currentByNumber: new Map([[76, current]]),
  });

  assert.deepEqual(metadataCalls, [76]);
  assert.deepEqual(result.candidatePrNumbers, [76]);
  assert.deepEqual(result.pullRequests.map(({ number, state, base }) => ({ number, state, base })), [
    { number: 76, state: 'OPEN', base: 'main' },
  ]);
});

test('a referenced closed-unmerged event PR is evidence but is not provisional evidence', async () => {
  const current = workflowPr(10, { state: 'closed' });
  const { snapshot: result, metadataCalls } = await runSnapshotScript({
    referenced: [10],
    eventPull: workflowPr(10),
    currentByNumber: new Map([[10, current]]),
  });

  assert.deepEqual(metadataCalls, [10]);
  assert.deepEqual(result.candidatePrNumbers, []);
  assert.equal(result.pullRequests.find(({ number }) => number === 10)?.state, 'CLOSED');
  const report = reconcileRoadmaps(parse(), result, {
    now: '2026-08-24T12:00:00.000Z', baseBranch: 'main',
  });
  assert.ok(report.blocking.some((message) => /ACC-001.*evidence PR #10.*not merged/.test(message)));
});

test('a retargeted pull_request event is excluded using its current metadata base', async () => {
  const current = workflowPr(88, { base: 'release' });
  const { snapshot: result, metadataCalls } = await runSnapshotScript({
    referenced: [88],
    open: [workflowPr(88)],
    eventPull: workflowPr(88),
    currentByNumber: new Map([[88, current]]),
  });

  assert.deepEqual(metadataCalls, [88]);
  assert.deepEqual(result.candidatePrNumbers, []);
  assert.deepEqual(result.pullRequests, []);
});

test('a pull_request metadata lookup failure writes no partial snapshot', async () => {
  const writes = [];
  await assert.rejects(runSnapshotScript({
    eventPull: workflowPr(89),
    currentByNumber: new Map([[89, new Error('current PR lookup failed')]]),
    writes,
  }), /current PR lookup failed/);
  assert.deepEqual(writes, []);
});

for (const number of [0, '90', 1.5, Number.MAX_SAFE_INTEGER + 1]) {
  test(`validate rejects malformed event PR number ${JSON.stringify(number)} before metadata lookup`, async () => {
    const metadataCalls = [];
    const writes = [];
    await assert.rejects(runSnapshotScript({
      eventPull: workflowPr(number), metadataCalls, writes,
    }), /^Error: invalid PR metadata number$/);
    assert.deepEqual(metadataCalls, []);
    assert.deepEqual(writes, []);
  });
}

for (const job of ['validate', 'watchdog']) {
  test(`${job} includes every referenced PR using metadata despite oversized diffs`, async () => {
    const merged = workflowPr(1533, {
      state: 'closed', mergedAt: '2026-07-28T04:05:19Z', title: 'ACC-001 evidence',
    });
    const closed = workflowPr(1534, { state: 'closed' });
    const open = workflowPr(1535);
    const result = await runSnapshotScript({
      job, eventName: 'workflow_dispatch', referenced: [1535, 1534, 1533], open: [open],
      currentByNumber: new Map([[1533, merged], [1534, closed]]),
    });
    assert.deepEqual(result.metadataCalls, [1534, 1533]);
    assert.deepEqual(result.snapshot.pullRequests, [merged, closed, open].map((pull) => ({
      number: pull.number, state: pull.merged_at ? 'MERGED' : pull.state.toUpperCase(),
      base: pull.base.ref, draft: pull.draft, title: pull.title, body: pull.body,
      updatedAt: pull.updated_at, mergedAt: pull.merged_at,
    })));
    assert.deepEqual(result.snapshot.candidatePrNumbers, []);
    assert.deepEqual(validateSnapshot(result.snapshot), []);
    assert.equal(result.writes.length, 1);
  });

  test(`${job} excludes references currently targeting another base`, async () => {
    const result = await runSnapshotScript({
      job, eventName: 'workflow_dispatch', referenced: [90],
      currentByNumber: new Map([[90, workflowPr(90, { base: 'release' })]]),
    });
    assert.deepEqual(result.metadataCalls, [90]);
    assert.deepEqual(result.snapshot.pullRequests, []);
  });

  const valid = metadataResponse(workflowPr(90));
  const malformed = [
    ['null response', null],
    ['missing repository', {}],
    ['null repository', { repository: null }],
    ['missing PR', { repository: {} }],
    ['null PR', { repository: { pullRequest: null } }],
    ['partial errors', { ...valid, errors: [{ message: 'partial response' }] }],
    ['transport failure', new Error('metadata transport failure')],
    ['GraphQL partial error', Object.assign(new Error('GraphQL query failed'), { data: valid })],
  ];
  for (const [field, value] of [
    ['number', 91], ['number', '90'], ['state', 'UNKNOWN'], ['state', 'open'],
    ['baseRefName', null], ['baseRefName', ''], ['isDraft', 'false'], ['isDraft', null],
    ['title', null], ['title', 12], ['title', 'x'.repeat(513)],
    ['body', null], ['body', {}], ['body', 'x'.repeat(131073)],
    ['updatedAt', null], ['updatedAt', 'yesterday'], ['updatedAt', '2026-02-30T11:00:00Z'],
    ['mergedAt', 'bad'], ['mergedAt', '2026-08-24T11:00:00Z'], ['state', 'MERGED'],
  ]) {
    malformed.push([`invalid ${field} ${String(value).slice(0, 30)}`, {
      repository: { pullRequest: { ...valid.repository.pullRequest, [field]: value } },
    }]);
  }
  for (const field of Object.keys(valid.repository.pullRequest)) {
    const pull = { ...valid.repository.pullRequest };
    delete pull[field];
    malformed.push([`missing ${field}`, { repository: { pullRequest: pull } }]);
  }
  for (const [label, response] of malformed) {
    test(`${job} rejects ${label} without writing a partial snapshot`, async () => {
      const writes = [];
      await assert.rejects(runSnapshotScript({
        job, eventName: 'workflow_dispatch', referenced: [89, 90],
        currentByNumber: new Map([[89, workflowPr(89)]]),
        responses: new Map([[90, response]]), writes,
      }), response instanceof Error ? (error) => error === response : /metadata/);
      assert.deepEqual(writes, []);
    });
  }

  test(`${job} accepts exact metadata field limits and preserves text as data`, async () => {
    const pull = workflowPr(90, {
      title: 'x'.repeat(512), body: '${{ secrets.GITHUB_TOKEN }}; `exit 1`'.padEnd(131072, 'x'),
    });
    const result = await runSnapshotScript({
      job, eventName: 'workflow_dispatch', referenced: [90], currentByNumber: new Map([[90, pull]]),
    });
    assert.equal(result.snapshot.pullRequests[0].title, pull.title);
    assert.equal(result.snapshot.pullRequests[0].body, pull.body);
  });

  test(`${job} paginates 256 open PRs and rejects a 257th before writing`, async () => {
    const open = Array.from({ length: 257 }, (_, index) => workflowPr(index + 1));
    const result = await runSnapshotScript({ job, eventName: 'workflow_dispatch', open: open.slice(0, 256) });
    assert.deepEqual(result.listCalls, [1, 2, 3]);
    assert.equal(result.snapshot.pullRequests.length, 256);
    assert.deepEqual(result.metadataCalls, []);
    const writes = [];
    await assert.rejects(runSnapshotScript({ job, eventName: 'workflow_dispatch', open, writes }), /256-PR/);
    assert.deepEqual(writes, []);
  });

  test(`${job} rejects malformed and excessive reference exports without writing`, async () => {
    for (const referenced of [null, {}, [0], [-1], ['90'], [1.5], [Number.MAX_SAFE_INTEGER + 1], Array(257).fill(90)]) {
      const writes = [];
      await assert.rejects(runSnapshotScript({ job, eventName: 'workflow_dispatch', referenced, writes }), /reference/);
      assert.deepEqual(writes, []);
    }
  });

  for (const size of [257, 260, 320, 321, 512]) {
    test(`${job} retains exact metadata for ${size} distinct evidence PRs`, async () => {
      const referenced = Array.from({ length: size }, (_, i) => i + 1000);
      const currentByNumber = new Map(referenced.map((number) => [number, workflowPr(number, {
        state: 'closed', mergedAt: '2026-08-24T11:00:00.000Z', body: `Evidence #${number}`,
      })]));
      const result = await runSnapshotScript({ job, eventName: 'workflow_dispatch', referenced, currentByNumber });
      assert.deepEqual(result.metadataCalls, referenced);
      assert.deepEqual(result.snapshot.pullRequests, referenced.map((number) =>
        pr(number, 'MERGED', `PR ${number}`, { body: `Evidence #${number}` })));
      assert.deepEqual(validateSnapshot(result.snapshot), []);
      assert.equal(result.writes.length, 1);
    });
  }

  for (const size of [2, 256, 257, 320, 512]) {
    test(`${job} rejects ${size} nonunique references before any PR requests`, async () => {
      const referenced = Array.from({ length: size }, (_, i) => i + 1);
      referenced[size - 1] = 1;
      const listCalls = [];
      const metadataCalls = [];
      const writes = [];
      await assert.rejects(runSnapshotScript({
        job, eventName: 'workflow_dispatch', referenced, listCalls, metadataCalls, writes,
      }), /reference/);
      assert.deepEqual({ listCalls, metadataCalls, writes }, { listCalls: [], metadataCalls: [], writes: [] });
    });
  }

  test(`${job} rejects 513 distinct references before any PR requests`, async () => {
    const referenced = Array.from({ length: 513 }, (_, i) => i + 1);
    const listCalls = [];
    const metadataCalls = [];
    const writes = [];
    await assert.rejects(runSnapshotScript({
      job, eventName: 'workflow_dispatch', referenced, listCalls, metadataCalls, writes,
    }), /reference/);
    assert.deepEqual({ listCalls, metadataCalls, writes }, { listCalls: [], metadataCalls: [], writes: [] });
  });

  test(`${job} writes nothing if the final metadata request of 512 fails`, async () => {
    const referenced = Array.from({ length: 512 }, (_, i) => i + 1);
    const currentByNumber = new Map(referenced.map((number) => [number, workflowPr(number, { state: 'closed' })]));
    const metadataCalls = [];
    const writes = [];
    const failure = new Error('final metadata lookup failed');
    await assert.rejects(runSnapshotScript({
      job, eventName: 'workflow_dispatch', referenced, currentByNumber, metadataCalls, writes,
      responses: new Map([[512, failure]]),
    }), (error) => error === failure);
    assert.deepEqual(metadataCalls, referenced);
    assert.deepEqual(writes, []);
  });

  test(`${job} admits 321 evidence references and 23 open PRs with one overlap without losing evidence`, async () => {
    const referenced = Array.from({ length: 321 }, (_, i) => i + 1);
    const open = Array.from({ length: 23 }, (_, i) => workflowPr(i + 321));
    const currentByNumber = new Map(referenced.map((number) => [number, workflowPr(number, { state: 'closed', mergedAt: '2026-08-24T11:00:00.000Z' })]));
    const result = await runSnapshotScript({ job, eventName: 'workflow_dispatch', referenced, open, currentByNumber });
    assert.deepEqual(result.metadataCalls, referenced.slice(0, -1));
    assert.deepEqual(result.snapshot.pullRequests.map(({ number }) => number), Array.from({ length: 343 }, (_, i) => i + 1));
    assert.equal(result.snapshot.complete, true);
    assert.equal(result.snapshot.truncated, false);
    assert.deepEqual(validateSnapshot(result.snapshot), []);
  });

  test(`${job} rejects invalid or duplicated open PR numbers before metadata lookups`, async () => {
    for (const open of [[workflowPr(0)], [workflowPr('1')], [workflowPr(1), workflowPr(1)]]) {
      const metadataCalls = [];
      const writes = [];
      await assert.rejects(runSnapshotScript({ job, eventName: 'workflow_dispatch', open, referenced: [90], metadataCalls, writes }), /open main PR/);
      assert.deepEqual(metadataCalls, []);
      assert.deepEqual(writes, []);
    }
  });

  test(`${job} keeps the combined limit at 512 with 320 disjoint references`, async () => {
    const open = Array.from({ length: 193 }, (_, i) => workflowPr(i + 1));
    const referenced = Array.from({ length: 320 }, (_, i) => i + 194);
    const currentByNumber = new Map(referenced.map((number) => [number, workflowPr(number, { state: 'closed' })]));
    const options = { job, eventName: 'workflow_dispatch', referenced, currentByNumber };
    const result = await runSnapshotScript({ ...options, open: open.slice(0, 192) });
    assert.deepEqual(result.metadataCalls, referenced);
    assert.deepEqual(result.snapshot.pullRequests.map(({ number }) => number),
      [...open.slice(0, 192).map(({ number }) => number), ...referenced]);
    assert.deepEqual(validateSnapshot(result.snapshot), []);
    assert.equal(result.writes.length, 1);
    const writes = [];
    const metadataCalls = [];
    await assert.rejects(runSnapshotScript({ ...options, open, metadataCalls, writes }), /512/);
    assert.deepEqual(metadataCalls, []);
    assert.deepEqual(writes, []);
    // Even a reference that now targets another base spends lookup capacity.
    currentByNumber.set(513, workflowPr(513, { base: 'release' }));
    await assert.rejects(runSnapshotScript({ ...options, open, metadataCalls, writes }), /512/);
    assert.deepEqual(metadataCalls, []);
    assert.deepEqual(writes, []);
  });

  test(`${job} preserves the 512-entry combined snapshot boundary`, async () => {
    const open = Array.from({ length: 256 }, (_, index) => workflowPr(index + 1));
    const referenced = Array.from({ length: 256 }, (_, index) => index + 257);
    const currentByNumber = new Map(referenced.map((number) => [number, workflowPr(number, { state: 'closed' })]));
    const result = await runSnapshotScript({ job, eventName: 'workflow_dispatch', referenced, open, currentByNumber });
    assert.equal(result.snapshot.pullRequests.length, 512);
    assert.equal(result.metadataCalls.length, 256);
  });
}

test('validate rejects a 513-entry snapshot created by the current event without writing', async () => {
  const open = Array.from({ length: 256 }, (_, index) => workflowPr(index + 1));
  const referenced = Array.from({ length: 256 }, (_, index) => index + 257);
  const currentByNumber = new Map([...referenced, 513].map((number) => [number, workflowPr(number)]));
  const writes = [];
  const metadataCalls = [];
  await assert.rejects(runSnapshotScript({ referenced, open, currentByNumber, eventPull: workflowPr(513), metadataCalls, writes }), /512/);
  assert.deepEqual(metadataCalls, []);
  assert.deepEqual(writes, []);
  currentByNumber.set(513, workflowPr(513, { base: 'release' }));
  await assert.rejects(runSnapshotScript({ referenced, open, currentByNumber, eventPull: workflowPr(513), metadataCalls, writes }), /512/);
  assert.deepEqual(metadataCalls, []);
  assert.deepEqual(writes, []);
  const result = await runSnapshotScript({ referenced, open, currentByNumber, eventPull: workflowPr(512) });
  assert.equal(result.snapshot.pullRequests.length, 512);
  assert.equal(result.metadataCalls.filter(number => number === 512).length, 1);
  assert.deepEqual(result.snapshot.candidatePrNumbers, [512]);
});

test('merge-group candidacy still uses head comparisons and metadata for closed references', async () => {
  const result = await runSnapshotScript({
    eventName: 'merge_group', open: [workflowPr(1), workflowPr(2), workflowPr(3)], referenced: [90],
    currentByNumber: new Map([[90, workflowPr(90, { state: 'closed' })]]),
    compareStatuses: new Map([['head-1', 'ahead'], ['head-2', 'identical'], ['head-3', 'diverged']]),
  });
  assert.deepEqual(result.compareCalls, ['head-1', 'head-2', 'head-3']);
  assert.deepEqual(result.snapshot.candidatePrNumbers, [1, 2]);
  assert.deepEqual(result.metadataCalls, [90]);
  assert.equal(result.snapshot.pullRequests.length, 4);
});

test('candidate PR claims are one-to-one and synchronized with roadmap state', () => {
  const state = parse();
  const todoClaim = reconcileRoadmaps(state, {
    ...snapshot([pr(40, 'OPEN', 'Roadmap task: ACC-502')]),
    eventType: 'pull_request',
    candidatePrNumbers: [40],
  }, { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  assert.ok(todoClaim.blocking.some((message) => /ACC-502.*candidate PR #40.*IN_REVIEW/.test(message)));

  const multiClaim = reconcileRoadmaps(state, {
    ...snapshot([pr(41, 'OPEN', 'ACC-502 and UX-001')]),
    eventType: 'pull_request',
    candidatePrNumbers: [41],
  }, { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  assert.ok(multiClaim.blocking.some((message) => /candidate PR #41.*exactly one.*ACC-502.*UX-001/.test(message)));

  const twoCompletions = parse(UX
    .replace('| UX-001 | Home shell | NOT STARTED | — |', '| UX-001 | Home shell | DONE | #42 |')
    .replace('| UX-002 | Blocked lens | BLOCKED — HIGH ASSURANCE | — |', '| UX-002 | Blocked lens | DONE | #42 |'));
  const extraCompletion = reconcileRoadmaps(twoCompletions, {
    ...snapshot([
      pr(10, 'MERGED', 'ACC-001'),
      pr(20, 'MERGED', 'ACC-501'),
      pr(1660, 'MERGED', 'UX-000'),
      pr(42, 'OPEN', 'Roadmap task: UX-001'),
    ]),
    eventType: 'pull_request',
    candidatePrNumbers: [42],
  }, { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  assert.ok(extraCompletion.blocking.some((message) => /UX-002.*evidence PR #42.*does not claim UX-002/.test(message)));
});

test('an unrelated branch-only claim status mismatch is advisory to the candidate PR', () => {
  const candidateState = parse(UX.replace(
    '| UX-001 | Home shell | NOT STARTED | — |',
    '| UX-001 | Home shell | IN PROGRESS | #50 |',
  ));
  const report = reconcileRoadmaps(candidateState, {
    ...snapshot([
      pr(10, 'MERGED', 'ACC-001'),
      pr(20, 'MERGED', 'ACC-501'),
      pr(40, 'OPEN', 'Roadmap task: ACC-502'),
      pr(50, 'OPEN', 'Roadmap task: UX-001'),
      pr(1660, 'MERGED', 'UX-000'),
    ]),
    eventType: 'pull_request',
    candidatePrNumbers: [50],
  }, { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });

  assert.ok(!report.blocking.some((message) => /ACC-502.*#40.*IN_REVIEW/.test(message)), report.blocking.join('\n'));
  assert.ok(report.advisory.some((message) => /ACC-502.*#40.*IN_REVIEW/.test(message)), report.advisory.join('\n'));
  assert.ok(!report.blocking.some((message) => /UX-001.*#50/.test(message)), report.blocking.join('\n'));
});

test('the owning candidate PR may move its task to evidence-backed MONITOR', () => {
  const monitored = parse(UX
    .replace('### UX-001 — Home shell\n\n', '### UX-001 — Home shell\n\nExit condition: Packaged verification passes.\nReview after: 2026-09-04\n\n')
    .replace('| UX-001 | Home shell | NOT STARTED | — |', '| UX-001 | Home shell | MONITOR | #43 |'));
  const report = reconcileRoadmaps(monitored, {
    ...snapshot([
      pr(10, 'MERGED', 'ACC-001'),
      pr(20, 'MERGED', 'ACC-501'),
      pr(1660, 'MERGED', 'UX-000'),
      pr(43, 'OPEN', 'Roadmap task: UX-001'),
    ]),
    eventType: 'pull_request',
    candidatePrNumbers: [43],
  }, { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  assert.ok(!report.blocking.some((message) => /UX-001/.test(message)), report.blocking.join('\n'));
});

test('reconciliation catches merged active work, unmerged evidence, and duplicate claims', () => {
  const activeUx = UX.replace('| UX-000 | First run | MONITOR |', '| UX-000 | First run | IN PROGRESS |');
  const state = parse(activeUx);
  const report = reconcileRoadmaps(state, snapshot([
    pr(10, 'OPEN', 'ACC-001 evidence'),
    pr(20, 'MERGED', 'ACC-501 evidence'),
    pr(1660, 'MERGED', 'UX-000 claim'),
    pr(30, 'OPEN', 'Roadmap task: ACC-502'),
    pr(31, 'OPEN', 'ACC-502 alternate claim'),
  ]), { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  assert.ok(report.blocking.some((message) => /UX-000.*active.*#1660.*merged/.test(message)));
  assert.ok(report.blocking.some((message) => /ACC-001.*evidence PR #10.*not merged/.test(message)));
  assert.ok(report.blocking.some((message) => /ACC-502.*multiple open claims.*#30.*#31/.test(message)));
});

test('an orphan claim blocks its candidate PR but is advisory to the scheduled watchdog', () => {
  const state = parse();
  const pull = pr(32, 'OPEN', 'Roadmap task: ACC-999');
  const candidate = reconcileRoadmaps(state, {
    ...snapshot([pull]),
    eventType: 'pull_request',
    candidatePrNumbers: [32],
  }, { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  assert.ok(candidate.blocking.some((message) => /ACC-999.*missing from the roadmaps/.test(message)));

  const scheduled = reconcileRoadmaps(state, snapshot([pull]), {
    now: '2026-08-24T12:00:00.000Z', baseBranch: 'main',
  });
  assert.ok(!scheduled.blocking.some((message) => /ACC-999/.test(message)));
  assert.ok(scheduled.advisory.some((message) => /ACC-999.*missing from the roadmaps/.test(message)));
});

test('reconciliation advises on claims stalled beyond 72 hours and names the next eligible task', () => {
  const state = parse();
  const report = reconcileRoadmaps(state, snapshot([
    pr(10, 'MERGED', 'ACC-001'),
    pr(20, 'MERGED', 'ACC-501'),
    pr(1660, 'MERGED', 'UX-000'),
    pr(30, 'OPEN', 'Roadmap task: ACC-502', { updatedAt: '2026-08-20T11:59:59.000Z' }),
  ]), { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  assert.ok(report.advisory.some((message) => /ACC-502.*#30.*stalled.*72 hours/.test(message)));
  assert.equal(report.nextEligible.id, 'UX-001');
});

test('reconciliation reports overdue wait reviews and supports OR dependencies', () => {
  const overdue = parse(UX.replace('Review after: 2026-09-02', 'Review after: 2026-08-20'));
  const overdueReport = reconcileRoadmaps(overdue, null, {
    now: '2026-08-24T12:00:00.000Z', baseBranch: 'main',
  });
  assert.ok(overdueReport.advisory.some((message) => /UX-002.*review overdue since 2026-08-20/.test(message)));

  const anyOfAcc = ACC
    .replace('| ACC-503 | WAITING | Tunables | ACC-502 |', '| ACC-503 | TODO | Tunables | ACC-502 or ACC-501 |')
    .replace('Status: `WAITING`\nDependencies: ACC-502\nExit condition: ACC-502 is DONE.\nReview after: 2026-09-03', 'Status: `TODO`\nDependencies: ACC-502 or ACC-501');
  const completedUx = UX.replace(
    '| UX-001 | Home shell | NOT STARTED | — |',
    '| UX-001 | Home shell | DONE | #21 |',
  );
  const anyOf = parse(completedUx, anyOfAcc);
  assert.deepEqual(anyOf.tasks.find(({ id }) => id === 'ACC-503').dependencyAnyOf, ['ACC-502', 'ACC-501']);
  const report = reconcileRoadmaps(anyOf, snapshot([
    pr(10, 'MERGED', 'ACC-001'),
    pr(20, 'MERGED', 'ACC-501'),
    pr(21, 'MERGED', 'UX-001'),
    pr(1660, 'MERGED', 'UX-000'),
    pr(30, 'OPEN', 'Roadmap task: ACC-502'),
  ]), { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  assert.equal(report.nextEligible.id, 'ACC-503');
});

test('task IDs mentioned incidentally in a PR body are not treated as claims', () => {
  const state = parse(UX.replace(
    '| UX-001 | Home shell | NOT STARTED | — |',
    '| UX-001 | Home shell | DONE | #21 |',
  ));
  const report = reconcileRoadmaps(state, snapshot([
    pr(10, 'MERGED', 'ACC-001'),
    pr(20, 'MERGED', 'ACC-501'),
    pr(21, 'MERGED', 'UX-001'),
    pr(1660, 'MERGED', 'UX-000'),
    pr(30, 'OPEN', 'Unrelated docs', {
      body: 'The next eligible task remains ACC-502, but this PR does not claim it.',
    }),
  ]), { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  assert.equal(report.nextEligible.id, 'ACC-502');
});

test('watchdog Markdown is deterministic, marked, and carries a body digest', () => {
  const state = parse();
  const report = reconcileRoadmaps(state, snapshot([
    pr(10, 'MERGED', 'ACC-001'),
    pr(20, 'MERGED', 'ACC-501'),
    pr(1660, 'MERGED', 'UX-000'),
  ]), { now: '2026-08-24T12:00:00.000Z', baseBranch: 'main' });
  const first = renderWatchdog(report);
  const second = renderWatchdog(report);
  assert.equal(first, second);
  assert.match(first, /<!-- crystal-ball-roadmap-controller:v1 -->/);
  assert.match(first, /<!-- roadmap-body-sha256:[a-f0-9]{64} -->/);
  assert.match(first, /Next eligible task:.*UX-001/);
});

test('CLI exits 0 offline, 1 for policy drift, and 2 for invalid snapshot input', () => {
  const clean = spawnSync(process.execPath, ['scripts/roadmap-controller.mjs'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(clean.status, 0, `${clean.stdout}${clean.stderr}`);

  const dir = mkdtempSync(join(tmpdir(), 'roadmap-controller-'));
  const invalidPath = join(dir, 'invalid.json');
  writeFileSync(invalidPath, '{ nope');
  const invalid = spawnSync(process.execPath, ['scripts/roadmap-controller.mjs', '--snapshot', invalidPath], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(invalid.status, 2);
  assert.match(`${invalid.stdout}${invalid.stderr}`, /invalid snapshot JSON/i);

  const policyPath = join(dir, 'policy.json');
  writeFileSync(policyPath, JSON.stringify(snapshot([
    pr(1659, 'OPEN', 'UX-006 evidence'),
  ])));
  const policy = spawnSync(process.execPath, ['scripts/roadmap-controller.mjs', '--snapshot', policyPath], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(policy.status, 1);
  assert.match(`${policy.stdout}${policy.stderr}`, /Blocking/);
});

test('CLI accepts every valid priority tier and exits 1 for invalid or empty Priority metadata', () => {
  const dir = mkdtempSync(join(tmpdir(), 'roadmap-priority-'));
  mkdirSync(join(dir, 'docs'));
  writeFileSync(join(dir, 'docs/PREDICTION_ACCURACY_ROADMAP.md'), ACC);
  for (const priority of ['S', 'A', 'B', 'C', 'D', '', ' \t ']) {
    writeFileSync(
      join(dir, 'docs/USABILITY_UPLIFT_FOR_CODEX.md'),
      withPriorities(UX, { 'UX-001': priority }),
    );
    const result = spawnSync(process.execPath, [
      join(root, 'scripts/roadmap-controller.mjs'), '--format', 'json',
    ], { cwd: dir, encoding: 'utf8' });
    const valid = ['S', 'A', 'B', 'C'].includes(priority);
    assert.equal(result.status, valid ? 0 : 1, `${result.stdout}${result.stderr}`);
    const report = JSON.parse(result.stdout);
    if (valid) {
      assert.deepEqual(report.blocking, []);
      assert.equal(report.nextEligible.id, 'UX-001');
      assert.equal(report.nextEligible.priority, priority);
    } else {
      assert.ok(report.blocking.some((message) => /UX-001.*priority/i.test(message)));
    }
  }
});

test('CLI exports every PR reference parsed from the real roadmaps for the workflow snapshot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'roadmap-references-'));
  const output = join(dir, 'references.json');
  const result = spawnSync(process.execPath, [
    'scripts/roadmap-controller.mjs', '--references-output', output,
  ], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const references = JSON.parse(readFileSync(output, 'utf8'));
  assert.ok(references.includes(1596));
  assert.ok(references.includes(1624));
  assert.ok(references.includes(1665));
});

test('workflow is pinned, least-privileged, token-free at the Node boundary, and main-only for writes', () => {
  const workflow = readFileSync(join(root, '.github/workflows/roadmap-controller.yml'), 'utf8');
  assert.doesNotMatch(workflow, /pull_request_target/);
  for (const match of workflow.matchAll(/uses:\s*([^\s]+)/g)) {
    assert.match(match[1], /@[a-f0-9]{40}$/);
  }
  assert.match(workflow, /pull_request:\s*\n\s*branches:\s*\n\s*- main/);
  assert.match(workflow, /merge_group:/);
  assert.match(workflow, /pull-requests: read/);
  assert.match(workflow, /issues: write/);
  assert.match(workflow, /github\.event_name == 'schedule'.*github\.ref == 'refs\/heads\/main'/s);
  assert.match(workflow, /git show origin\/main:scripts\/roadmap-controller\.mjs/);
  assert.match(workflow, /git show origin\/main:docs\/USABILITY_UPLIFT_FOR_CODEX\.md/);
  assert.match(workflow, /--baseline-ux/);
  assert.match(workflow, /--references-output/);
  assert.equal([...workflow.matchAll(/--references-output/g)].length, 3);
  assert.match(workflow, /ROADMAP_REFERENCES_PATH/);
  assert.doesNotMatch(workflow, /docs\.matchAll/);
  assert.doesNotMatch(workflow, /github\.paginate/);
  assert.match(workflow, /limit \+ 1/);
  assert.match(workflow, /concurrency:\s*\n\s*group: roadmap-controller-watchdog/);
  assert.doesNotMatch(workflow, /node scripts\/roadmap-controller\.mjs[^\n]*\$\{\{ secrets\.GITHUB_TOKEN \}\}/);
  assert.match(workflow, /crystal-ball-roadmap-controller:v1/);
  assert.match(workflow, /await RoadmapWatchdogIssues\.reconcile\(\{ github, \.\.\.context\.repo, issues, body \}\)/);
  const planner = readFileSync(join(root, 'scripts/roadmap-controller.mjs'), 'utf8');
  assert.match(planner, /state_reason: 'duplicate'/);
  assert.doesNotMatch(workflow, /multiple roadmap watchdog issues found/);
});

function tracker(number, overrides = {}) {
  return {
    number, state: 'open', title: '[Roadmap Controller] Program status',
    user: { id: 41898282, login: 'github-actions[bot]' },
    body: `${RoadmapWatchdogIssues.marker}\nold report`,
    ...overrides,
  };
}

const watchdogBody = `${RoadmapWatchdogIssues.marker}\ncurrent report`;

function watchdogApi(initial, { comments = [], failClose = false, failCanonical = false, getTransform } = {}) {
  const current = new Map(initial.map(issue => [issue.number, structuredClone(issue)]));
  const events = [];
  const savedComments = structuredClone(comments);
  let closeFails = failClose;
  const api = {
    get: async ({ issue_number }) => {
      events.push(['get', issue_number]);
      const issue = structuredClone(current.get(issue_number));
      return { data: getTransform ? getTransform(issue, events) : issue };
    },
    update: async (args) => {
      events.push(['update', args.issue_number, args.state ?? 'body']);
      if (args.body && failCanonical) throw new Error('canonical update failed');
      if (args.state && closeFails) {
        closeFails = false;
        throw new Error('close failed');
      }
      Object.assign(current.get(args.issue_number), args);
      return { data: structuredClone(current.get(args.issue_number)) };
    },
    listComments: async ({ issue_number, page, per_page }) => {
      events.push(['comments', issue_number, page]);
      return { data: savedComments.filter(comment => comment.issue_number === issue_number).slice((page - 1) * per_page, page * per_page) };
    },
    createComment: async ({ issue_number, body }) => {
      events.push(['comment', issue_number]);
      savedComments.push({ issue_number, body, user: { id: 41898282, login: 'github-actions[bot]' } });
      return { data: savedComments.at(-1) };
    },
    create: async (args) => { events.push(['create', args]); return { data: tracker(2000, args) }; },
  };
  return { github: { rest: { issues: api } }, events, current, savedComments };
}

const runWatchdog = (fixture, issues) => RoadmapWatchdogIssues.reconcile({
  github: fixture.github, owner: 'fixture', repo: 'fixture', issues, body: watchdogBody,
});

test('watchdog keeps trusted #1680 and ignores copied markers, PRs and closed issues', () => {
  assert.deepEqual(RoadmapWatchdogIssues.plan([]), {
    action: 'create', canonicalNumber: null, closeNumbers: [],
  });
  const invalid = [
    null, tracker(0), tracker(-1), tracker(1.5), tracker(9, { user: null }),
    tracker(1, { title: 'Bug quoting a report' }),
    tracker(2, { user: { id: 42, login: 'someone' } }),
    tracker(3, { user: { id: 41898282, login: 'someone' } }),
    tracker(4, { user: { id: 42, login: 'github-actions[bot]' } }),
    tracker(5, { body: `quoted\n${RoadmapWatchdogIssues.marker}` }),
    tracker(6, { state: 'closed' }),
    tracker(7, { pull_request: {} }),
    tracker(8, { body: `${RoadmapWatchdogIssues.marker}copied` }),
  ];
  assert.deepEqual(RoadmapWatchdogIssues.plan(invalid), { action: 'create', canonicalNumber: null, closeNumbers: [] });
  assert.deepEqual(RoadmapWatchdogIssues.plan([...invalid, tracker(1719), tracker(1680), tracker(100)]), {
    action: 'update', canonicalNumber: 1680, closeNumbers: [100, 1719],
  });
  assert.deepEqual(RoadmapWatchdogIssues.plan([tracker(1719), tracker(1800)]), {
    action: 'update', canonicalNumber: 1719, closeNumbers: [1800],
  });
  assert.throws(() => RoadmapWatchdogIssues.plan(null), /watchdog issue list is invalid/);
  assert.throws(() => RoadmapWatchdogIssues.plan([tracker(1680), tracker(1680)]), /duplicate issue number/);
});

test('watchdog revalidates targets, updates canonical first and is stable on reruns', async () => {
  const issues = [tracker(1719), tracker(1680)];
  const fixture = watchdogApi(issues);
  await runWatchdog(fixture, issues);
  assert.equal(fixture.current.get(1680).body, watchdogBody);
  assert.equal(fixture.current.get(1680).state, 'open');
  assert.equal(fixture.current.get(1719).state, 'closed');
  assert.equal(fixture.current.get(1719).state_reason, 'duplicate');
  const writes = fixture.events.filter(event => ['update', 'comment', 'create'].includes(event[0]));
  assert.deepEqual(writes, [['update', 1680, 'body'], ['comment', 1719], ['update', 1719, 'closed']]);
  assert.ok(fixture.events.findIndex(event => event[0] === 'get' && event[1] === 1719) < fixture.events.findIndex(event => event[0] === 'update'));
  await runWatchdog(fixture, issues); // Stale open snapshot: fresh state must prevent a second comment/close.
  await runWatchdog(fixture, [fixture.current.get(1680)]);
  assert.equal(fixture.savedComments.length, 1);
  assert.equal(fixture.events.filter(event => event[0] === 'update').length, 2);
});

test('watchdog refuses changed identities before making any writes', async () => {
  for (const number of [1680, 1719]) {
    for (const replacement of [{ title: 'Changed title' }, { state: 'closed' }, { number: 88 }, { user: { id: 42, login: 'someone' } }]) {
      if (number === 1719 && replacement.state === 'closed') continue; // Trusted closed duplicate is a safe rerun.
      const issues = [tracker(1680), tracker(1719)];
      const fixture = watchdogApi(issues, { getTransform: issue => issue.number === number ? { ...issue, ...replacement } : issue });
      await assert.rejects(runWatchdog(fixture, issues), /watchdog target changed/);
      assert.deepEqual(fixture.events.filter(event => ['update', 'comment', 'create'].includes(event[0])), []);
    }
  }
});

test('canonical update failure leaves duplicates untouched', async () => {
  const issues = [tracker(1680), tracker(1719)];
  const fixture = watchdogApi(issues, { failCanonical: true });
  await assert.rejects(runWatchdog(fixture, issues), /canonical update failed/);
  assert.equal(fixture.current.get(1719).state, 'open');
  assert.deepEqual(fixture.events.filter(event => ['update', 'comment', 'create'].includes(event[0])), [['update', 1680, 'body']]);
});

test('comment success followed by close failure does not duplicate comments on retry', async () => {
  const issues = [tracker(1680), tracker(1719)];
  const fixture = watchdogApi(issues, { failClose: true });
  await assert.rejects(runWatchdog(fixture, issues), /close failed/);
  await runWatchdog(fixture, issues);
  assert.equal(fixture.savedComments.length, 1);
  assert.equal(fixture.current.get(1719).state, 'closed');
});

test('duplicate comment scan is paginated, bot-owned, and bounded before closure', async () => {
  const issues = [tracker(1680), tracker(1719)];
  const marker = '<!-- crystal-ball-roadmap-duplicate:1680 -->';
  const human = { issue_number: 1719, body: marker, user: { id: 42, login: 'someone' } };
  const bot = { ...human, user: { id: 41898282, login: 'github-actions[bot]' } };
  const fixture = watchdogApi(issues, { comments: [...Array.from({ length: 100 }, () => human), bot] });
  await runWatchdog(fixture, issues);
  assert.equal(fixture.savedComments.length, 101);
  assert.ok(fixture.events.some(event => event[0] === 'comments' && event[2] === 2));
  const humanOnly = watchdogApi(issues, { comments: [human] });
  await runWatchdog(humanOnly, issues);
  assert.equal(humanOnly.savedComments.length, 2, 'a human copy is not a bot receipt');
  const bounded = watchdogApi(issues, { comments: Array.from({ length: 513 }, () => human) });
  await assert.rejects(runWatchdog(bounded, issues), /comment scan exceeds 512/);
  assert.equal(bounded.current.get(1719).state, 'open');
  assert.equal(bounded.savedComments.length, 513);
});

test('watchdog rechecks identity after comment scans and refuses malformed reports', async () => {
  const issues = [tracker(1680), tracker(1719)];
  const fixture = watchdogApi(issues, { getTransform: (issue, events) => events.some(event => event[0] === 'comments') && issue.number === 1719 ? { ...issue, title: 'Changed meanwhile' } : issue });
  await assert.rejects(runWatchdog(fixture, issues), /watchdog target changed/);
  assert.equal(fixture.savedComments.length, 0);
  assert.equal(fixture.current.get(1719).state, 'open');
  await assert.rejects(RoadmapWatchdogIssues.reconcile({ github: fixture.github, owner: 'fixture', repo: 'fixture', issues, body: 'bad report' }), /report marker/);
});


test('watchdog creates a tracker only when no trusted open tracker exists', async () => {
  const fixture = watchdogApi([]);
  await runWatchdog(fixture, [tracker(10, { title: 'Unrelated' })]);
  assert.deepEqual(fixture.events, [['create', { owner: 'fixture', repo: 'fixture', title: '[Roadmap Controller] Program status', body: watchdogBody }]]);
});

test('watchdog rechecks canonical and duplicate identities after commenting before closing', async () => {
  for (const number of [1680, 1719]) {
    const issues = [tracker(1680), tracker(1719)];
    const fixture = watchdogApi(issues, { getTransform: (issue, events) => events.some(event => event[0] === 'comment') && issue.number === number ? { ...issue, title: 'Changed after comment' } : issue });
    await assert.rejects(runWatchdog(fixture, issues), /watchdog target changed/);
    assert.equal(fixture.current.get(1719).state, 'open');
    assert.equal(fixture.events.some(event => event[0] === 'update' && event[2] === 'closed'), false);
  }
});

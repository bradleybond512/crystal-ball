// The daemon needs the Node version in package.json engines (better-sqlite3
// 13 needs 22+). Check the exact executable the agent will run, before
// anything about the installed agent changes.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const engines = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).engines.node;
export const MIN_NODE_MAJOR = Number(engines.match(/^>=(\d+)$/)[1]);

const reportVersion = (node) => execFileSync(node, ['-p', 'process.versions.node'], { encoding: 'utf8', timeout: 10_000 });

/** Returns why `node` cannot run the daemon, or null when it can. */
export function nodeRuntimeProblem(node, run = reportVersion) {
  let version;
  try { version = run(node).trim(); } catch (err) { return `Could not run ${node}: ${err.message}`; }
  if (!(Number(version.split('.')[0]) >= MIN_NODE_MAJOR)) {
    return `${node} is Node ${version || '(unknown)'}; cb-control needs Node ${MIN_NODE_MAJOR}+`;
  }
  return null;
}

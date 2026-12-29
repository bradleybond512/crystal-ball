#!/usr/bin/env node
import { closeSync, constants, fstatSync, lstatSync, mkdtempSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serializeScorecard } from './civilian-reliability-scorecard.mjs';

const MAX_REPORT_BYTES = 64 * 1024;
// The only file is the known, repository-owned scorecard. No input file or data source.
const parent = fileURLToPath(new URL('../docs/validation/', import.meta.url));
const output = path.join(parent, 'civilian-reliability-scorecard.json');
function checkParent() {
  const root = realpathSync(new URL('../', import.meta.url));
  if (realpathSync(parent) !== path.join(root, 'docs', 'validation')) throw new Error('Unsafe scorecard directory');
}
function checkRegularFile() {
  const stat = lstatSync(output, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_REPORT_BYTES)) throw new Error('Unsafe scorecard path');
  return stat;
}
function readReport(stat) {
  const fd = openSync(output, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = fstatSync(fd);
    if (!actual.isFile() || actual.nlink !== 1 || actual.dev !== stat.dev || actual.ino !== stat.ino || actual.size > MAX_REPORT_BYTES) {
      throw new Error('Unsafe scorecard file');
    }
    const bytes = Buffer.alloc(MAX_REPORT_BYTES + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (n === 0) break;
      offset += n;
    }
    if (offset > MAX_REPORT_BYTES) throw new Error('Scorecard exceeds report limit');
    return bytes.subarray(0, offset).toString('utf8');
  } finally {
    closeSync(fd);
  }
}
function writeReport(expected) {
  const temporaryDir = mkdtempSync(path.join(parent, '.scorecard-'));
  try {
    const pending = path.join(temporaryDir, 'report.json');
    writeFileSync(pending, expected, { flag: 'wx' });
    checkParent();
    checkRegularFile();
    // Atomic replacement does not follow an existing file symlink.
    renameSync(pending, output);
  } finally {
    rmSync(temporaryDir, { recursive: true, force: true });
  }
}
function main() {
  const [mode = '--check', ...extra] = process.argv.slice(2);
  if (extra.length || !['--check', '--write'].includes(mode)) throw new Error('Use --check or --write');
  const expected = serializeScorecard();
  checkParent();
  const stat = checkRegularFile();
  if (mode === '--write') {
    writeReport(expected);
    console.log('[civilian-reliability] Generated unavailable-only report.');
    return;
  }
  if (!stat || readReport(stat) !== expected) throw new Error('Scorecard is missing or differs from the deterministic template');
  console.log('[civilian-reliability] Repository scorecard matches the unavailable-only template.');
}
try {
  main();
} catch {
  console.error('[civilian-reliability] Invalid command, unsafe path or report mismatch; use --check or --write.');
  process.exitCode = 1;
}

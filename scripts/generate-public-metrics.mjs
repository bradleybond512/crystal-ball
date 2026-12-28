#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import {
  derivePublicMetrics, readPublicMetricsInputs, renderMetricsJson,
  renderMetricsBlock, replaceMetricsBlock, checkMetricsFiles, publicMetricsPaths,
} from './public-metrics.mjs';

function main() {
  const [mode = '--check', ...extra] = process.argv.slice(2);
  if (extra.length || !['--check', '--write'].includes(mode)) throw new Error('Use --check or --write');
  const metrics = derivePublicMetrics(readPublicMetricsInputs());
  const readme = readFileSync(publicMetricsPaths.readme, 'utf8');
  if (mode === '--write') {
    const nextReadme = replaceMetricsBlock(readme, renderMetricsBlock(metrics));
    writeFileSync(publicMetricsPaths.snapshot, renderMetricsJson(metrics));
    writeFileSync(publicMetricsPaths.readme, nextReadme);
    console.log('[public-metrics] Updated generated inventory.');
    return;
  }
  const snapshot = readFileSync(publicMetricsPaths.snapshot, 'utf8');
  const issues = checkMetricsFiles({ metrics, snapshot, readme });
  if (issues.length) throw new Error(issues.join('; '));
  console.log('[public-metrics] Canonical source inventory matches generated files.');
}

try {
  main();
} catch (error) {
  console.error('[public-metrics]', error.message);
  process.exitCode = 1;
}

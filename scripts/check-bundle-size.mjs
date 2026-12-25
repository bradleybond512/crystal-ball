#!/usr/bin/env node
/**
 * Bundle-size guard. Runs after `vite build` (or any `npm run build*`) and
 * blocks CI when the largest JS chunks exceed policy limits.
 *
 *   node scripts/check-bundle-size.mjs             # default thresholds
 *
 * Thresholds (gzipped):
 *   - Bootstrap (index.html) and application (src/main.ts) entries: 460 KiB each
 *   - Any single non-entry chunk: 1.2 MB
 *   - Total JS (all chunks): 6 MB
 *   - Startup path (HTML preloads + bootstrap and main imports): 2.85 MB
 *
 * Why a startup-path budget (added 2026-09-12). The three caps above are all
 * blind to the same regression: they treat a correctly-lazy chunk and an
 * eagerly-preloaded one identically. GodsVisionView (Cesium, ~1.07 MB gz) is
 * dynamically imported and costs nothing at boot, yet it consumes as much of
 * the total budget as a chunk in the critical path. Meanwhile index.html
 * modulepreloads 36 chunks totalling 2.73 MB gz / 9.83 MB raw — 56% of all JS,
 * parsed before first paint — and nothing measured it. The main-entry budget
 * did not either: it scopes to main-*.js alone (see the budget history below),
 * which is why its analysis found only ~40 KB of headroom while the real
 * opportunity was an order of magnitude larger and one level up.
 *
 * The dominant cause is panel-layout.ts holding ~400 static Panel imports, so
 * every panel and its transitive services land in the boot graph. Converting
 * them to the lazyFactories pattern already used by registerOsintPanels() is
 * what this budget measures; ratchet eagerPreloadGzipBytes down after each
 * batch. Full analysis: docs/CODE_REVIEW_PERF_HANDOFF_FOR_CHATGPT_2026-09-11.md
 *
 * The per-chunk cap is generous because Cesium (GodsVisionView chunk) is
 * around 1.06 MB gzipped on its own and is an intentional large-chunk split
 * — one atomic globe bundle that's lazy-loaded when users open God's Vision.
 * The total-JS cap is what guards against stealth bloat; chunk-level growth
 * beyond ~1.2 MB usually means a new big dep was static-imported into an
 * existing chunk, which deserves a review.
 *
 * Main-entry budget history: raised 350 → 460 KB (2026-07-20) after the app
 * grew a correlation engine, an 8-axis survival OS, air-quality + webcam
 * layers, and a cognition stack. Sourcemap attribution of the main chunk shows
 * it is dominated by BOOT-CRITICAL orchestration that is eager today (would
 * need architectural refactoring to split) — data-loader.ts (~173 KB src),
 * panel-layout.ts (~164 KB), Map.ts/MapPopup.ts
 * (~219 KB), event-handlers.ts (~39 KB). The on-demand surfaces that could be
 * lazy-split (UnifiedSettings, AnalystHUD, CountryBriefPage, sound-manager,
 * canvas-confetti, tech-geo config) total only ~40 KB gzipped — splitting ALL
 * of them still leaves the entry near ~387 KB, above the old 350 floor. Total
 * JS stayed healthy (~4.7 / 6 MB), so this is real feature growth, not stealth
 * bloat. Follow-up perf opportunity (not required to pass): lazy-load those
 * on-demand components to trim ~40 KB off the boot payload.
 */
import { readdir, stat, readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(import.meta.url), '..', '..');
const distJsDir = path.resolve(root, 'dist', 'assets');

const LIMITS = {
  mainEntryGzipBytes: 460 * 1024,
  singleChunkGzipBytes: 1200 * 1024,
  totalJsGzipBytes: 6 * 1024 * 1024,
  // Startup path: HTML preloads and the static dependencies of both
  // the bootstrap and the application it always imports. The full variant
  // uses 2.83 MiB of the 2.85 MiB budget. Ratchet down as panels move to lazyFactories.
  eagerPreloadGzipBytes: 2.85 * 1024 * 1024,
};

function startupFiles(html, manifest) {
  const files = new Set();
  for (const match of html.matchAll(/(?:src|href)="[^"]*\/(assets\/[^"]+\.js)"/g)) {
    files.add(match[1]);
  }
  if (!files.has(manifest['index.html']?.file)) {
    throw new Error('Missing index.html entry in HTML or manifest');
  }

  // The mode bootstrap always imports main. Other dynamic imports are optional.
  const keys = new Set(['index.html', 'src/main.ts']);
  for (const key of keys) {
    const chunk = manifest[key];
    if (!chunk?.file || (chunk.imports !== undefined && !Array.isArray(chunk.imports))) {
      throw new Error('Invalid or missing startup manifest chunk: ' + key);
    }
    files.add(chunk.file);
    for (const dependency of chunk.imports ?? []) keys.add(dependency);
  }
  return files;
}

function fmt(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

async function measureEagerPath(chunks) {
  const html = await readFile(path.join(root, 'dist/index.html'), 'utf8');
  const manifest = JSON.parse(await readFile(path.join(root, 'dist/.vite/manifest.json'), 'utf8'));
  const byFile = new Map(chunks.map(chunk => ['assets/' + chunk.name, chunk]));
  const files = startupFiles(html, manifest);
  let gzip = 0;
  let raw = 0;
  for (const file of files) {
    const chunk = byFile.get(file);
    if (!chunk) throw new Error('Missing startup JS asset: ' + file);
    gzip += chunk.gzip;
    raw += chunk.raw;
  }
  return {
    count: files.size, gzip, raw,
    mainEntry: byFile.get(manifest['src/main.ts'].file),
    bootstrapEntry: byFile.get(manifest['index.html'].file),
  };
}

/** Every limit in LIMITS, evaluated against one build. Returns failure lines. */
function collectFailures({ chunks, totalGz, mainEntry, bootstrapEntry, eager }) {
  const failures = [];

  if (mainEntry.gzip > LIMITS.mainEntryGzipBytes) {
    failures.push(`Main entry ${mainEntry.name} gzipped is ${fmt(mainEntry.gzip)} > ${fmt(LIMITS.mainEntryGzipBytes)} limit`);
  }
  if (bootstrapEntry !== mainEntry && bootstrapEntry.gzip > LIMITS.mainEntryGzipBytes) {
    failures.push(`Bootstrap entry ${bootstrapEntry.name} gzipped is ${fmt(bootstrapEntry.gzip)} > ${fmt(LIMITS.mainEntryGzipBytes)} limit`);
  }

  for (const c of chunks) {
    if (c !== mainEntry && c !== bootstrapEntry && c.gzip > LIMITS.singleChunkGzipBytes) {
      failures.push(`Chunk ${c.name} gzipped is ${fmt(c.gzip)} > ${fmt(LIMITS.singleChunkGzipBytes)} per-chunk limit`);
    }
  }

  if (totalGz > LIMITS.totalJsGzipBytes) {
    failures.push(`Total JS gzipped is ${fmt(totalGz)} > ${fmt(LIMITS.totalJsGzipBytes)} budget`);
  }

  if (eager.gzip > LIMITS.eagerPreloadGzipBytes) {
    failures.push(
      `Eager startup JS (bootstrap + main + preloads) gzipped is ${fmt(eager.gzip)} > ${fmt(LIMITS.eagerPreloadGzipBytes)} budget`
      + ` across ${eager.count} chunk(s).`
    );
  }

  return failures;
}

async function main() {
  let files;
  try {
    files = await readdir(distJsDir);
  } catch {
    console.error(`No dist directory at ${distJsDir} — run a build first.`);
    process.exit(2);
  }

  const jsFiles = files.filter((f) => f.endsWith('.js'));
  if (jsFiles.length === 0) {
    console.error(`No JS bundles found in ${distJsDir}.`);
    process.exit(2);
  }

  const chunks = [];
  for (const name of jsFiles) {
    const filePath = path.resolve(distJsDir, name);
    const [buf, st] = await Promise.all([readFile(filePath), stat(filePath)]);
    const gz = gzipSync(buf).length;
    chunks.push({ name, raw: st.size, gzip: gz });
  }
  chunks.sort((a, b) => b.gzip - a.gzip);

  const totalGz = chunks.reduce((s, c) => s + c.gzip, 0);
  const eager = await measureEagerPath(chunks);
  const failures = collectFailures({ chunks, totalGz, mainEntry: eager.mainEntry, bootstrapEntry: eager.bootstrapEntry, eager });

  console.log('Bundle-size report (gzipped):');
  console.log(`  chunks: ${chunks.length}`);
  console.log(`  total:  ${fmt(totalGz)} / ${fmt(LIMITS.totalJsGzipBytes)}`);
  console.log(`  eager:  ${fmt(eager.gzip)} / ${fmt(LIMITS.eagerPreloadGzipBytes)}  (${eager.count} chunks, ${fmt(eager.raw)} raw)`);
  console.log('  top 10:');
  for (const c of chunks.slice(0, 10)) {
    console.log(`    ${c.name}  raw=${fmt(c.raw)}  gzip=${fmt(c.gzip)}`);
  }

  if (failures.length > 0) {
    console.error('\n✖ Bundle size policy violations:');
    for (const f of failures) console.error(`  - ${f}`);
    console.error('\nTo increase a limit intentionally, edit LIMITS in scripts/check-bundle-size.mjs.');
    process.exit(1);
  }
  console.log('\n✓ All bundle-size policies satisfied.');
}

await main();

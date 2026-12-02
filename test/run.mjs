// The test suite: exports the sample board (test/fixtures/canvas), then runs each scenario's fake Figma return through
// the return path and checks the report, the patched source and the visual check.
//   node test/run.mjs [scenario...]        (npm test)
// Needs the canvas runtime installed (boomerang runtime <file>) and Google Chrome.
import fs from 'node:fs';
import path from 'node:path';
import { FIXTURE, OUT } from './lib.mjs';
import { requireRuntime } from '../lib/server.mjs';

const data = path.join(OUT, 'data');
process.env.BOOMERANG_DATA = data;
const { exportBoard } = await import('../lib/export.mjs');
const scenarios = (await import('./scenarios.mjs')).default;

try { requireRuntime(); } catch (e) { console.error('skipped: ' + e.message); process.exit(2); }

const only = process.argv.slice(2);
const results = [];
const exports = {};
async function exported(layout) {
  if (exports[layout]) return exports[layout];
  const id = `sample-${layout}`;
  const out = path.join(data, 'outbox', id);
  fs.rmSync(out, { recursive: true, force: true });
  fs.rmSync(path.join(data, 'inbox', id), { recursive: true, force: true });
  const bundle = await exportBoard({ root: FIXTURE, file: 'Sample.dc.html', outDir: out, layout,
    canvas: { url: null, title: 'Boomerang sample', version: null, dir: FIXTURE } });
  exports[layout] = bundle;
  return bundle;
}

for (const sc of scenarios) {
  if (only.length && !only.includes(sc.name)) continue;
  const t0 = Date.now();
  let check;
  try {
    const bundle = await exported(sc.layout || 'absolute');
    check = await sc.run({ data, bundle: JSON.parse(JSON.stringify(bundle)) });
  } catch (e) {
    check = { name: sc.name, fails: ['threw: ' + (e.stack || e.message)], passes: 0 };
  }
  const ms = Date.now() - t0;
  results.push({ name: sc.name, ok: !check.fails.length, passes: check.passes, fails: check.fails, ms });
  console.log(`${check.fails.length ? 'FAIL' : 'ok  '} ${sc.name} (${check.passes} checks, ${ms} ms)`);
  for (const f of check.fails) console.log('       - ' + f);
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
process.exit(failed ? 1 : 0);

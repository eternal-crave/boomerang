// How faithful is the export? Draws the exported tree back as an absolutely positioned artboard (what Figma shows,
// give or take font rendering) and diffs it against the original render (ref.png).
//   node test/fidelity.mjs <outbox id>          (BOOMERANG_DATA or the project's .boomerang)
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../boomerang.mjs';
import { makeCtx, boardHtml } from '../lib/fig2html.mjs';
import { withBrowser, openBoard, shootBoard } from '../lib/render.mjs';
import { diffPng } from '../lib/diff.mjs';

const id = process.argv[2];
const out = path.join(dataDir(), 'outbox', id);
const bundle = JSON.parse(fs.readFileSync(path.join(out, 'bundle.json'), 'utf8'));
const stage = path.join(out, 'fidelity');
fs.rmSync(stage, { recursive: true, force: true });
fs.cpSync(bundle.canvas.dir, stage, { recursive: true });
fs.writeFileSync(path.join(stage, 'project', '__abs.dc.html'), boardHtml(bundle.root, makeCtx({ blobUrl: (p) => p.src || '' }), {}));
const res = await withBrowser(async (browser) => {
  const b = await openBoard(browser, stage, '__abs.dc.html', bundle.viewport.w, bundle.viewport.h);
  await shootBoard(b.page, path.join(out, 'fidelity.png'));
  await b.close();
  return diffPng(browser, path.join(out, 'ref.png'), path.join(out, 'fidelity.png'), path.join(out, 'fidelity-diff.png'));
});
fs.rmSync(stage, { recursive: true, force: true });
console.log(JSON.stringify({ id, over: res.over, mean: res.mean, sizeMatch: res.sizeMatch, sizes: [res.sizeA, res.sizeB], diff: path.join(out, 'fidelity-diff.png') }));

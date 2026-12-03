// A frame as Figma built it, against the export it was built from: every area that came out different is named by its
// layers, so a frame that looks wrong in Figma is caught by the tool, not by someone's eye.
import fs from 'node:fs';
import path from 'node:path';
import { withBrowser } from './render.mjs';
import { diffPng, layersIn, describeArea } from './diff.mjs';

// png: the frame exported from Figma at 1x. Writes <outbox>/<id>/check.json, and check.png when an area differs.
export async function checkFrame({ data, id, png }) {
  const outbox = path.join(data, 'outbox', id);
  if (!fs.existsSync(path.join(outbox, 'bundle.json'))) throw new Error(`${id} is not in the outbox: export it first`);
  if (!fs.existsSync(png)) throw new Error(`no such file: ${png}`);
  const bundle = JSON.parse(fs.readFileSync(path.join(outbox, 'bundle.json'), 'utf8'));
  const diffFile = path.join(outbox, 'check.png');
  const d = await withBrowser((browser) => diffPng(browser, png, path.join(outbox, 'ref.png'), diffFile));
  const areas = d.sizeMatch ? d.regions.map((r) => describeArea(r, layersIn(bundle.root, r))) : [];
  const res = {
    id, ok: d.sizeMatch && !areas.length, over: d.over, mean: d.mean,
    ...(d.sizeMatch ? {} : { size: `the PNG is ${d.sizeA.join('×')} and the export ${d.sizeB.join('×')}: export the frame at 1x` }),
    areas: areas.map((a) => `${a} looks different in Figma`),
    ...(areas.length ? { diff: diffFile } : {}),
  };
  if (!areas.length) fs.rmSync(diffFile, { force: true });
  fs.writeFileSync(path.join(outbox, 'check.json'), JSON.stringify({ ...res, png: path.basename(png), at: new Date().toISOString() }, null, 1));
  return res;
}

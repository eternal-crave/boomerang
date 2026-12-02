// Scenarios for test/run.mjs. Each one fakes a return from Figma for the sample board and checks what comes back.
import fs from 'node:fs';
import path from 'node:path';
import { echo, index, remove, newImage, writeReturn, Check, OUT } from './lib.mjs';
import { applyReturn } from '../lib/apply.mjs';
import { makeCtx, boardHtml } from '../lib/fig2html.mjs';
import { withBrowser, openBoard, shootBoard } from '../lib/render.mjs';
import { diffPng } from '../lib/diff.mjs';

const read = (res) => fs.readFileSync(path.join(res.result, 'project', res.board), 'utf8');
const report = (res) => fs.readFileSync(path.join(res.result, 'report.md'), 'utf8');

// The exported tree drawn back by the converter, against the browser's own render of the board.
async function fidelity(bundle, name) {
  const c = new Check(name);
  const dir = path.join(OUT, 'fidelity', bundle.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(bundle.canvas.dir, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'project', '__abs.dc.html'), boardHtml(bundle.root, makeCtx({ blobUrl: (p) => p.src || '' }), {}));
  const ref = path.join(OUT, 'data', 'outbox', bundle.id, 'ref.png');
  const res = await withBrowser(async (browser) => {
    const b = await openBoard(browser, dir, '__abs.dc.html', bundle.viewport.w, bundle.viewport.h);
    await shootBoard(b.page, path.join(dir, 'drawn.png'));
    await b.close();
    return diffPng(browser, ref, path.join(dir, 'drawn.png'), path.join(dir, 'diff.png'));
  });
  c.ok(res.sizeMatch, `size ${res.sizeA} vs ${res.sizeB}`);
  c.ok(res.over <= 0.5, `the exported tree redraws ${res.over}% off the board (limit 0.5%)`);
  return c;
}

export default [
  { name: 'fidelity', layout: 'absolute', run: ({ bundle }) => fidelity(bundle, 'fidelity') },

  {
    name: 'patch-absolute', layout: 'absolute',
    async run({ data, bundle }) {
      const c = new Check('patch-absolute');
      const ret = echo(bundle);
      const t = index(ret.root);
      // 1. retype part of the paragraph and colour two words of it
      const p = t.text(/^Finish three quests/);
      p.chars = p.chars.replace('three quests', 'four quests');
      const at = p.chars.indexOf('weekly chest');
      const base = p.runs[0];
      p.runs = [{ ...base, s: 0, e: at }, { ...base, s: at, e: at + 12, col: [210, 64, 40, 1] }, { ...base, s: at + 12, e: p.chars.length }];
      // 2. the Start quest button: green, rounder
      const go = t.named('BtnGo'); go.fill = [{ type: 'SOLID', col: [46, 160, 90, 1] }]; go.radius = [16, 16, 16, 16];
      // 3. the badge 10px left
      t.named('Badge').x -= 10; t.named('Badge').kids.forEach((k) => { k.x -= 10; });
      // 4. delete the second tip
      remove(t.text(/^The chest opens/));
      // 5. the title 22 -> 24px
      t.text(/^Daily quests$/).runs.forEach((r) => { r.size = 24; });
      // 6. hide the coins pill
      t.named('Coins').visible = false;
      // 7. a new ribbon in the card
      const card = t.named('Card');
      card.kids.push({ t: 'F', name: 'Ribbon', x: card.x + 200, y: card.y + 14, w: 60, h: 6, fill: [{ type: 'SOLID', col: [255, 181, 46, 1] }], radius: [3, 3, 3, 3], fx: [], clip: false, kids: [] });
      // 8. a new picture in the first tile
      const harbor = newImage('harbor.png');
      const img = t.named('Image', 0); img.fill = [{ type: 'IMAGE', hash: harbor.hash, fit: img.fill[0].fit }];
      // 9. the third star lit
      const off = t.all.filter((n) => n.role === 'clip')[2]; off.fill = [{ type: 'SOLID', col: [255, 200, 40, 1] }];
      // 10. the sound icon a bit bigger
      const icon = t.find((n) => n.role === 'bgimg', 'sound icon'); icon.x -= 2; icon.y -= 2; icon.w = 26; icon.h = 26;
      // 11. edits the canvas can't take: a repeated row and a {{value}} text
      t.text(/^Quests done$/).chars = 'Quests finished';
      t.text(/^Hello, Robin$/).chars = 'Hi, Robin';

      const dir = await writeReturn({ data, bundle, ret, images: [harbor] });
      const res = await applyReturn({ data, id: bundle.id, dir, ret, mode: 'patch', settle: true });
      const md = report(res), src = read(res);
      const lines = md.split('\n');
      c.has(lines, /text of Text <p>: .*four quests/, 'paragraph retyped');
      c.has(lines, /styled "weekly chest"/, 'two words coloured');
      c.has(lines, /background of BtnGo <button>/, 'button colour');
      c.has(lines, /corners of BtnGo <button> → 16/, 'button corners');
      c.has(lines, /moved Badge <div> by -10, 0/, 'badge moved');
      c.has(lines, /removed Text <p>/, 'tip deleted');
      c.has(lines, /text style of Title <h1>: font-size 24px/, 'title size');
      c.has(lines, /hid Coins <div>/, 'coins hidden');
      c.has(lines, /added the new layer "Ribbon"/, 'ribbon added');
      c.has(lines, /swapped the image in Image <img>.*new image/, 'image swapped');
      c.has(lines, /fill of StarOff/, 'third star lit');
      c.has(lines, /resized the background image of Mute|moved and resized the background image of Mute/, 'sound icon resized');
      c.has(lines, /a repeated item \(2 copies\) was changed/, 'repeated row refused');
      c.has(lines, /comes from a \{\{value\}\}/, '{{value}} text refused');
      c.ok(/four quests/.test(src) && !/three quests/.test(src), 'source has the new paragraph text');
      c.ok(/\{\{player\}\}/.test(src) && /<sc-for list="\{\{stats\}\}"/.test(src), 'logic and repeated rows untouched');
      c.ok(/__FB_UPLOAD_[0-9a-f]+__/.test(src), 'new image waits for its upload');
      c.ok(res.check && res.check.over < 3, `visual check ${res.check && res.check.over}% (limit 3%)`);
      return c;
    },
  },
];

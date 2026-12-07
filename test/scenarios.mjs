// Scenarios for test/run.mjs. Each one fakes a return from Figma for the sample board and checks what comes back.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { echo, index, remove, newImage, writeReturn, Check, OUT, FIXTURE } from './lib.mjs';
import { applyReturn, sortAreas } from '../lib/apply.mjs';
import { exportBoard } from '../lib/export.mjs';
import { archiveExport } from '../lib/snapshot.mjs';
import { boardFile } from '../boomerang.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
import { makeCtx, boardHtml } from '../lib/fig2html.mjs';
import { withBrowser, openBoard, shootBoard } from '../lib/render.mjs';
import { diffPng } from '../lib/diff.mjs';
import { checkFrame } from '../lib/check.mjs';

const read = (res) => fs.readFileSync(path.join(res.result, 'project', res.board), 'utf8');
const report = (res) => fs.readFileSync(path.join(res.result, 'report.md'), 'utf8');
const pngSize = (file) => { const b = fs.readFileSync(file); return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`; };

// The sample board with a piece of markup swapped in, exported as an outbox entry of its own.
async function exportVariant(data, id, find, replace) {
  const root = path.join(OUT, id + '-canvas');
  fs.rmSync(root, { recursive: true, force: true });
  fs.cpSync(FIXTURE, root, { recursive: true });
  const file = path.join(root, 'project', 'Sample.dc.html');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(find, replace));
  const out = path.join(data, 'outbox', id);
  fs.rmSync(out, { recursive: true, force: true }); fs.rmSync(path.join(data, 'inbox', id), { recursive: true, force: true });
  const bundle = await exportBoard({ root, file: 'Sample.dc.html', outDir: out, layout: 'absolute', canvas: { title: 'Boomerang sample', dir: root } });
  return { root, out, bundle };
}

// Paints a solid block into a PNG: an edit Figma shows that the return doesn't carry.
async function paint(file, r, col = '#e0218a') {
  await withBrowser(async (browser) => {
    const page = await browser.newPage();
    const b64 = await page.evaluate(async ({ src, r, col }) => {
      const i = new Image(); i.src = 'data:image/png;base64,' + src; await i.decode();
      const cv = new OffscreenCanvas(i.naturalWidth, i.naturalHeight), x = cv.getContext('2d');
      x.drawImage(i, 0, 0); x.fillStyle = col; x.fillRect(r.x, r.y, r.w, r.h);
      const buf = new Uint8Array(await (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer());
      let s = ''; for (let k = 0; k < buf.length; k += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(k, k + 0x8000));
      return btoa(s);
    }, { src: fs.readFileSync(file).toString('base64'), r: { x: r.x, y: r.y, w: r.w, h: r.h }, col });
    fs.writeFileSync(file, Buffer.from(b64, 'base64'));
    await page.close();
  });
}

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
    // the auto layout proposals drawn as flex and grid redraw the board as closely as absolute positions do
    name: 'fidelity-auto', layout: 'auto',
    async run({ bundle }) {
      const c = await fidelity(bundle, 'fidelity-auto');
      const al = [];
      (function rec(n) { if (n.al) al.push(`${n.name}:${n.al.kind}:${n.al.mode}`); (n.kids || []).forEach(rec); })(bundle.root);
      for (const want of ['Top:flex:H', 'Card:flex:V', 'Grid:grid:GRID', 'Tile:flex:V', 'Notes:block:V', 'Actions:flex:H', 'BtnGo:block:V'])
        c.ok(al.includes(want), `${want} becomes auto layout (got ${al.join(', ')})`);
      c.ok(bundle.stats.layout.skipped.some((s) => /^Coins: bare text/.test(s)), 'a row with bare text stays absolute');
      return c;
    },
  },

  {
    // auto layout edits made in Figma come back as the flex/grid properties, with no moves
    name: 'layout-edits', layout: 'auto',
    async run({ data, bundle }) {
      const c = new Check('layout-edits');
      const ret = echo(bundle);
      const t = index(ret.root);
      t.named('Top').lay.pad = [18, 30, 18, 30];
      t.named('Stars').lay.gap = 10;
      t.named('Actions').lay.main = 'MIN';
      t.named('Actions').kids.reverse();
      t.named('StarOff').sz = ['FILL', 'FIXED'];
      t.named('Grid').lay.grid.cg = 14;
      const dir = await writeReturn({ data, bundle, ret });
      const res = await applyReturn({ data, id: bundle.id, dir, ret, mode: 'patch', settle: true });
      const lines = report(res).split('\n'), src = read(res);
      c.has(lines, /layout of Top <div>: padding 18px 30px 18px 30px/, 'padding');
      c.has(lines, /layout of Stars <div>: column-gap 10px/, 'spacing');
      c.has(lines, /layout of Actions <div>: justify-content flex-start/, 'alignment');
      c.has(lines, /reordered the children of Actions <div>: BtnGo <button>, BtnGhost <button>/, 'reorder');
      c.has(lines, /width of StarOff <div> → fill the container/, 'fill');
      c.has(lines, /layout of Grid <div>: column-gap 14px/, 'grid spacing');
      c.hasNot(lines, /moved /, 'no layer moved');
      c.ok(!/translate/.test(src) && !/data-fb/.test(src), 'no translate and no render tags in the source');
      c.ok(/<div class="actions"[^>]*><button class="btn btn--go">Start quest<\/button><button class="btn btn--ghost">Later<\/button><\/div>/.test(src), 'the buttons swapped in the source');
      c.ok(/class="star star--off" style="flex: 1 1 0px; min-width: 0"/.test(src), 'the star fills the row');
      c.ok(res.check && res.check.over < 3, `visual check ${res.check && res.check.over}% (limit 3%)`);
      return c;
    },
  },

  {
    // replace mode: a frame with auto layout comes back as flex and grid, not absolute positions
    name: 'replace-auto', layout: 'auto',
    async run({ data, bundle }) {
      const c = new Check('replace-auto');
      const ret = echo(bundle);
      const dir = await writeReturn({ data, bundle, ret });
      const res = await applyReturn({ data, id: bundle.id, dir, ret, mode: 'replace' });
      const src = read(res);
      c.ok(/data-node="Card" style="[^"]*display: flex; flex-direction: column[^"]*row-gap: 12px/.test(src), 'the card is a flex column with its gap');
      c.ok(/data-node="Grid" style="[^"]*display: grid; grid-template-columns: 1fr 1fr 1fr/.test(src), 'the grid keeps its tracks');
      c.ok(/data-node="Actions" style="[^"]*justify-content: flex-end/.test(src), 'the actions row keeps its alignment');
      c.ok(res.check && res.check.over < 1, `visual check ${res.check && res.check.over}% (limit 1%)`);
      return c;
    },
  },

  {
    // a text that grows inside auto layout pushes its siblings in Figma too: nothing is translated, and only the
    // layers outside auto layout are counted in the reflow note
    name: 'layout-text-grows', layout: 'auto',
    async run({ data, bundle }) {
      const c = new Check('layout-text-grows');
      const ret = echo(bundle);
      const t = index(ret.root);
      const p = t.text(/^Finish three quests/);
      p.chars += ' Bonus chests appear on weekends.';
      p.runs[p.runs.length - 1].e = p.chars.length;
      t.named('Notes').lay.gap = 10;
      const dir = await writeReturn({ data, bundle, ret });
      const res = await applyReturn({ data, id: bundle.id, dir, ret, mode: 'patch', settle: true });
      const lines = report(res).split('\n'), src = read(res);
      c.has(lines, /text of Text <p>: .*Bonus chests/, 'text applied');
      c.has(lines, /Notes <div>: the spacing between its children changed in Figma, but on the canvas it comes from the children's margins/, 'block spacing explained');
      c.hasNot(lines, /moved /, 'no layer moved');
      c.ok(!/translate/.test(src), 'no translate in the source');
      c.has(lines, /Reflow: "Finish three quests.*got taller/, 'the reflow note names the grown text');
      return c;
    },
  },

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
      c.has(lines, /Reflow: .*"The chest opens[^"]*" text was deleted/, 'the reflow note names the deleted tip');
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

  {
    // a frame imported before a re-export comes back: it is matched with its own export, not the newest one
    name: 'stale-frame', layout: 'absolute',
    async run({ data }) {
      const c = new Check('stale-frame');
      const id = 'sample-stale';
      const out = path.join(data, 'outbox', id);
      fs.rmSync(out, { recursive: true, force: true }); fs.rmSync(path.join(data, 'history', id), { recursive: true, force: true }); fs.rmSync(path.join(data, 'inbox', id), { recursive: true, force: true });
      const opts = { root: FIXTURE, file: 'Sample.dc.html', outDir: out, layout: 'absolute', canvas: { title: 'Boomerang sample', dir: FIXTURE } };
      const first = await exportBoard(opts);
      const ret = echo(first);
      index(ret.root).named('BtnGo').radius = [20, 20, 20, 20];
      await new Promise((r) => setTimeout(r, 5));
      archiveExport(data, id); fs.rmSync(out, { recursive: true, force: true });
      const second = await exportBoard(opts);
      c.ok(second.exportedAt !== first.exportedAt, 'the second export has its own date');
      const dir = await writeReturn({ data, bundle: first, ret });
      const res = await applyReturn({ data, id, dir, ret, mode: 'patch', settle: false });
      c.has(res.notes, /earlier export/, 'says which export it used');
      c.ok(/border-radius: 20px/.test(read(res)), 'the edit landed');
      const lost = { ...echo(first), exportedAt: '2001-01-01T00:00:00.000Z' };
      let err = '';
      try { await applyReturn({ data, id, dir, ret: lost, mode: 'patch', settle: false }); } catch (e) { err = e.message; }
      c.ok(/^STALE/.test(err), `a frame from an export that is gone is refused (${err.slice(0, 60) || 'no error'})`);
      return c;
    },
  },

  {
    // the artboard changed on the canvas after the export: elements added and reordered; edits follow their elements
    name: 'canvas-changed', layout: 'absolute',
    async run({ data, bundle }) {
      const c = new Check('canvas-changed');
      const ret = echo(bundle);
      const t = index(ret.root);
      t.text(/^Desert$/).chars = 'Dunes';
      t.named('Tile', 2).fill = [{ type: 'SOLID', col: [230, 240, 255, 1] }];
      t.named('BtnGo').radius = [6, 6, 6, 6];
      let live = fs.readFileSync(path.join(FIXTURE, 'project', 'Sample.dc.html'), 'utf8');
      // on the canvas meanwhile: a hint above the greeting, and the first two tiles swapped
      live = live.replace('    <h2>Hello, {{player}}</h2>', '    <div class="hint">Tap a quest to start</div>\n    <h2>Hello, {{player}}</h2>');
      const forest = '    <div class="tile"><img src="img/forest.png" alt="Forest"><span>Forest</span></div>\n';
      const desert = '    <div class="tile"><img src="img/desert.png" alt="Desert"><span>Desert</span></div>\n';
      live = live.replace(forest + desert, desert + forest);
      const dir = await writeReturn({ data, bundle, ret });
      const res = await applyReturn({ data, id: bundle.id, dir, ret, mode: 'patch', live, settle: false });
      const src = read(res);
      c.has(res.notes, /edited on the canvas after the export/, 'notices the canvas edits');
      c.ok(/<img src="img\/desert\.png" alt="Desert"><span>Dunes<\/span>/.test(src), 'the renamed tile is the desert one, wherever it is now');
      c.ok(/Tap a quest to start/.test(src) && src.indexOf('img/desert.png') < src.indexOf('img/forest.png'), 'the canvas edits stay');
      const snow = src.slice(src.indexOf('img/snow.png') - 80, src.indexOf('img/snow.png'));
      c.ok(/background: #e6f0ff/.test(snow), 'the third tile got its colour');
      c.ok(/btn--go" style="[^"]*border-radius: 6px/.test(src), 'the button got its corners');
      return c;
    },
  },

  {
    // a return planted by a hostile page or a damaged file: no script reaches the artboard
    name: 'hostile-return', layout: 'absolute',
    async run({ data, bundle }) {
      const c = new Check('hostile-return');
      const ret = echo(bundle);
      const t = index(ret.root);
      const icon = t.find((n) => n.t === 'S', 'coin icon');
      icon.changed = true;
      icon.svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" onload="alert(1)"><script>alert(2)</script><foreignObject><iframe src="https://evil.test"></iframe></foreignObject><a href="javascript:alert(3)"><circle cx="9" cy="9" r="7" fill="#0a0" style="fill:url(https://evil.test/x)"/></a><use href="#ok"/></svg>';
      ret.imgmap.evil = '"><script>alert(4)</script>';
      t.named('Image', 1).fill = [{ type: 'IMAGE', hash: 'evil', fit: 'FILL' }];
      t.named('Image', 2).fill = [{ type: 'IMAGE', hash: '"><script>alert(5)</script>', fit: 'FILL' }];
      const dir = await writeReturn({ data, bundle, ret });
      const res = await applyReturn({ data, id: bundle.id, dir, ret, mode: 'patch', settle: false });
      const src = read(res);
      c.ok(!/alert\(/.test(src), 'no script survives');
      c.ok(!/onload|javascript:|foreignObject|evil\.test/i.test(src), 'no handler, link or outside load survives');
      c.ok(/<circle cx="9" cy="9" r="7" fill="#0a0"/.test(src), 'the drawing itself is kept');
      return c;
    },
  },

  {
    // a centred caption that hugs its words: Figma grows it from its centre when retyped, which is not a move
    name: 'centred-text-grows', layout: 'absolute',
    async run({ data, bundle }) {
      const c = new Check('centred-text-grows');
      const ret = echo(bundle);
      const t = index(ret.root);
      const later = t.text(/^Later$/);
      c.ok(later.align === 'CENTER' && later.auto === 'WIDTH_AND_HEIGHT', 'the sample caption is centred and hugs its words');
      const grow = later.w * 0.6;
      later.chars = 'Not now';
      later.runs = later.runs.map((r) => ({ ...r, e: later.chars.length }));
      later.x -= grow / 2; later.w += grow;
      const dir = await writeReturn({ data, bundle, ret });
      const res = await applyReturn({ data, id: bundle.id, dir, ret, mode: 'patch', settle: true });
      const lines = report(res).split('\n');
      c.has(lines, /Not now/, 'caption retyped');
      c.ok(!lines.some((l) => /moved .*(Later|Not now)|text moved inside its box/.test(l)), 'the grown caption is not reported as moved');
      c.ok(/>Not now</.test(read(res)), 'source has the new caption');
      return c;
    },
  },

  {
    // a tinted icon drawn with a CSS mask (a colour cut out by a picture) goes to Figma as that picture in that colour
    name: 'masked-icon', layout: 'absolute',
    async run({ data }) {
      const c = new Check('masked-icon');
      const id = 'sample-mask';
      const root = path.join(OUT, 'mask-canvas');
      fs.rmSync(root, { recursive: true, force: true });
      fs.cpSync(FIXTURE, root, { recursive: true });
      const file = path.join(root, 'project', 'Sample.dc.html');
      const mask = '-webkit-mask: url(img/sound.svg) center / 100% 100% no-repeat; mask: url(img/sound.svg) center / 100% 100% no-repeat';
      const icon = `<div class="tick" style="width: 24px; height: 24px; background: #1f9a3a; border: 2px solid #000; ${mask}"></div>`;
      // mirrored copies (a chevron flipped to point up, an arrow flipped to point left)
      const flips = `<div data-node="FlipY" style="width: 24px; height: 24px; background: #1c4882; ${mask}; transform: scaleY(-1)"></div>`
        + `<div data-node="FlipX" style="width: 24px; height: 24px; background: #1c4882; ${mask}; transform: scaleX(-1)"></div>`;
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('<h3>Tips</h3>', '<h3>Tips</h3>' + icon + flips));
      const out = path.join(data, 'outbox', id);
      fs.rmSync(out, { recursive: true, force: true }); fs.rmSync(path.join(data, 'inbox', id), { recursive: true, force: true });
      const bundle = await exportBoard({ root, file: 'Sample.dc.html', outDir: out, layout: 'absolute', canvas: { title: 'Boomerang sample', dir: root } });
      const tick = index(bundle.root).find((n) => (n.fill || []).some((p) => p.tint), 'the masked icon');
      const p = tick.fill[0];
      c.ok(tick.fill.length === 1 && p.type === 'IMAGE' && p.fit === 'STRETCH' && p.tint.slice(0, 3).join() === '31,154,58', 'the icon is one image fill in its colour');
      c.ok(!tick.stroke, 'the border the mask cuts away is left out');
      c.ok(bundle.images[p.key] && /sound\.svg$/.test(bundle.images[p.key].orig) && fs.existsSync(path.join(out, 'img', bundle.images[p.key].file)), 'the tinted picture is in the export, traced to its mask');
      c.ok(!bundle.stats.skipped.some((s) => /mask/.test(s)), 'no mask was skipped');
      const t = index(bundle.root), fy = t.named('FlipY'), fx = t.named('FlipX');
      c.ok(fy.fill[0].flipY && !fy.rot && fx.fill[0].flipY && Math.abs(fx.rot) === 180, 'mirrored icons: drawn flipped, a horizontal mirror also turned 180°');
      c.ok(!p.flipY, 'the plain icon is not flipped');
      const ret = echo(bundle);
      const dir = await writeReturn({ data, bundle, ret });
      const res = await applyReturn({ data, id, dir, ret, mode: 'patch', settle: false });
      c.ok(!res.applied, 'an unchanged round trip changes nothing');
      return c;
    },
  },

  {
    // 9-slice pictures: a frame cut out of the element's colour by a mask-box-image (a ring around an icon) and a
    // border-image (a tag, a tiled border) go to Figma as one picture drawn at the element's own size, laid out the
    // way the browser lays out the nine pieces, instead of a box of plain colour
    name: 'nine-slice', layout: 'absolute',
    async run({ data }) {
      const c = new Check('nine-slice');
      const id = 'sample-nine';
      const { bundle, out } = await exportVariant(data, id, '<h3>Tips</h3>', '<h3>Tips</h3>'
        + '<div data-node="Ring" style="width: 120px; height: 90px; background: #9b35e0; box-shadow: 0 4px 8px #000; -webkit-mask-box-image: url(img/frame.png) 47.62% / 20px stretch"></div>'
        + '<div data-node="Tag" style="box-sizing: border-box; width: 150px; height: 40px; background: #f5e9d0; border-style: solid; border-color: transparent; border-width: 0 14px; border-image: url(img/frame.png) 0% 33.33% fill / 0 14px stretch"></div>'
        + '<div data-node="Tiles" style="box-sizing: border-box; width: 170px; height: 60px; border: 10px solid transparent; border-image: url(img/frame.png) 14 round"></div>');
      const t = index(bundle.root), ring = t.named('Ring'), p = ring.fill[0];
      c.ok(ring.fill.length === 1 && p.type === 'IMAGE' && p.fit === 'STRETCH' && p.tint && p.tint.slice(0, 3).join() === '155,53,224', 'the ring is one image fill in its colour, not a plain box');
      c.ok(p.nine && p.nine.fill && p.nine.width.join() === '20,20,20,20' && p.nine.size.join() === '120,90', 'it carries the 9-slice (the prefixed mask box fills its middle)');
      c.ok(!ring.stroke && !ring.fx.length, 'the shadow the mask cuts away is left out');
      const im = bundle.images[p.key];
      c.ok(im && /frame\.png$/.test(im.orig), 'the drawn picture is traced to its 9-slice source');
      c.ok(im && pngSize(path.join(out, 'img', im.file)) === '240x180', `drawn at twice the element's size (got ${im && pngSize(path.join(out, 'img', im.file))})`);
      const tag = t.named('Tag');
      c.ok(tag.fill.length === 2 && tag.fill[0].type === 'SOLID' && tag.fill[1].type === 'IMAGE' && !tag.fill[1].tint && tag.fill[1].nine.width.join() === '0,14,0,14',
        'a border-image is drawn over the background, untinted');
      const tiles = t.named('Tiles');
      c.ok(tiles.fill.length === 1 && tiles.fill[0].nine.repeat.join() === 'round,round' && !tiles.fill[0].nine.fill && !tiles.stroke, 'a tiled border-image without fill, in place of the border');
      c.ok(bundle.preflight.regions.length === 0, `the drawn pictures redraw the board (got ${JSON.stringify(bundle.preflight.lines)})`);
      c.ok(!bundle.stats.skipped.some((s) => /mask|border-image/.test(s)), 'nothing was skipped');
      const ret = echo(bundle);
      let dir = await writeReturn({ data, bundle, ret });
      let res = await applyReturn({ data, id, dir, ret, mode: 'patch', settle: false });
      c.ok(!res.applied, 'an unchanged round trip changes nothing');
      // a new colour on the ring in Figma can't be written as a background: it is listed, and the source keeps its mask
      const ret2 = echo(bundle);
      index(ret2.root).named('Ring').fill = [{ type: 'SOLID', col: [224, 33, 138, 1] }];
      dir = await writeReturn({ data, bundle, ret: ret2, stamp: 'sim-recolour' });
      res = await applyReturn({ data, id, dir, ret: ret2, mode: 'patch', settle: false });
      c.ok(!res.applied && res.skipped.some((s) => /Ring.*9-slice picture/.test(s)), `a recoloured 9-slice is listed, not applied (got ${JSON.stringify(res.skipped)})`);
      c.ok(/data-node="Ring" style="[^"]*-webkit-mask-box-image: url\(img\/frame\.png\)/.test(read(res)) && !/e0218a/i.test(read(res)), 'the patched source keeps its mask and colour');
      return c;
    },
  },

  {
    // a text-shadow goes to Figma as drop shadows on the text layer, and a shadow changed there comes back as text-shadow
    name: 'text-shadow', layout: 'absolute',
    async run({ data }) {
      const c = new Check('text-shadow');
      const id = 'sample-shadow';
      const { bundle } = await exportVariant(data, id, '<h3>Tips</h3>', '<h3>Tips</h3><p data-node="Coins" style="color: #ffd84a; font-weight: 800; text-shadow: 2px 2px 0 #000">Coins 1.2K</p>');
      const coins = index(bundle.root).text(/^Coins 1\.2K$/);
      const f = (coins.fx || [])[0];
      c.ok(coins.fx && coins.fx.length === 1 && f.type === 'DROP_SHADOW' && f.x === 2 && f.y === 2 && f.blur === 0 && f.col.join() === '0,0,0,1', `a drop shadow on the text layer (got ${JSON.stringify(coins.fx)})`);
      c.ok(!bundle.stats.skipped.some((s) => /text-shadow/.test(s)), 'the text-shadow is not listed as untranslated');
      c.ok(bundle.preflight.regions.length === 0, `the shadowed text redraws (got ${JSON.stringify(bundle.preflight.lines)})`);
      const ret = echo(bundle);
      let dir = await writeReturn({ data, bundle, ret });
      let res = await applyReturn({ data, id, dir, ret, mode: 'patch', settle: false });
      c.ok(!res.applied, 'an unchanged round trip changes nothing');
      const ret2 = echo(bundle);
      Object.assign(index(ret2.root).text(/^Coins 1\.2K$/).fx[0], { x: 3, y: 3, col: [128, 0, 0, 1] });
      dir = await writeReturn({ data, bundle, ret: ret2, stamp: 'sim-shadow' });
      res = await applyReturn({ data, id, dir, ret: ret2, mode: 'patch', settle: false });
      c.has(report(res).split('\n'), /text shadow of .* → 3px 3px 0px #800000/, 'the new shadow is reported');
      c.ok(/data-node="Coins" style="[^"]*text-shadow: 3px 3px 0px #800000/.test(read(res)), 'the source gets the new text-shadow');
      return c;
    },
  },

  {
    // a title that hugged its words is given a fixed width in Figma, so it wraps onto two lines
    name: 'hugging-text-gets-fixed-width', layout: 'absolute',
    async run({ data, bundle }) {
      const c = new Check('hugging-text-gets-fixed-width');
      const ret = echo(bundle);
      const t = index(ret.root);
      const title = t.text(/^Daily quests$/);
      c.ok(title.auto === 'WIDTH_AND_HEIGHT' && title.role === 'text', 'the sample title hugs its words');
      title.auto = 'HEIGHT'; title.w = 70; title.h *= 2;
      const dir = await writeReturn({ data, bundle, ret });
      const res = await applyReturn({ data, id: bundle.id, dir, ret, mode: 'patch', settle: true });
      const lines = report(res).split('\n');
      c.has(lines, /text box of .*70 wide, wrapping/, 'the new width is applied');
      c.ok(!lines.some((l) => /moved .*Daily quests/.test(l)), 'the title is not reported as moved');
      c.ok(/<h1 class="title" style="[^"]*width: 69px[^"]*white-space: normal/.test(read(res)), 'source gives the title its width and lets it wrap');
      return c;
    },
  },

  {
    // the export redraws its own layers and names what wouldn't look the same in Figma; CSS it can't translate is listed
    name: 'preflight', layout: 'absolute',
    async run({ data, bundle }) {
      const c = new Check('preflight');
      c.ok(bundle.preflight && bundle.preflight.regions.length === 0, `the sample redraws as exported (got ${JSON.stringify(bundle.preflight && bundle.preflight.lines)})`);
      const id = 'sample-preflight';
      const root = path.join(OUT, 'preflight-canvas');
      fs.rmSync(root, { recursive: true, force: true });
      fs.cpSync(FIXTURE, root, { recursive: true });
      const file = path.join(root, 'project', 'Sample.dc.html');
      const faded = '<div data-node="Faded" style="width: 60px; height: 60px; background: #e03030; filter: grayscale(1)"></div>';
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('<h3>Tips</h3>', '<h3>Tips</h3>' + faded));
      const out = path.join(data, 'outbox', id);
      fs.rmSync(out, { recursive: true, force: true });
      const b = await exportBoard({ root, file: 'Sample.dc.html', outDir: out, layout: 'absolute', canvas: { title: 'Boomerang sample', dir: root } });
      c.has(b.stats.skipped, /^the filter grayscale\(1\) of Faded at /, 'the filter is listed as not translated');
      c.ok(b.preflight.lines.length === 1 && /^Faded around .* will look different in Figma$/.test(b.preflight.lines[0]), `the preflight names the layer (got ${JSON.stringify(b.preflight.lines)})`);
      c.ok(fs.existsSync(path.join(out, 'preflight.png')) && !fs.existsSync(path.join(out, '.preflight')), 'its diff image is kept and the staging folder is gone');
      return c;
    },
  },

  {
    // Figma's render differs where the return carries no change (an edit the tool doesn't read): the report says so,
    // naming the layer, and `check` flags the same frame
    name: 'unexplained-difference', layout: 'absolute',
    async run({ data, bundle }) {
      const c = new Check('unexplained-difference');
      const ret = echo(bundle);
      const dir = await writeReturn({ data, bundle, ret });
      const tips = index(bundle.root).text(/^Tips$/);
      await paint(path.join(dir, 'figma.png'), tips);
      const res = await applyReturn({ data, id: bundle.id, dir, ret, mode: 'patch', settle: false });
      c.ok(!res.applied, 'nothing is applied');
      c.has(res.skipped, /"Tips".* around .*nothing in this return explains it/, 'the differing area is reported under Not applied, by its layer');
      const chk = await checkFrame({ data, id: bundle.id, png: path.join(dir, 'figma.png') });
      c.ok(!chk.ok && chk.areas.length === 1 && /"Tips".* around .* looks different in Figma/.test(chk.areas[0]), `check names the area (got ${JSON.stringify(chk.areas)})`);
      const clean = await writeReturn({ data, bundle, ret: echo(bundle), stamp: 'sim-clean' });
      c.ok((await checkFrame({ data, id: bundle.id, png: path.join(clean, 'figma.png') })).ok, 'check passes a frame drawn as exported');
      return c;
    },
  },

  {
    // what still differs after a return is sorted by cause: a listed edit, a resize nothing carried, the canvas
    // reflowing, a change in looks nothing carried
    name: 'sort-areas', layout: 'absolute',
    async run() {
      const c = new Check('sort-areas');
      const file = 'B.dc.html';
      const tree = (card = {}) => ({ t: 'F', tpl: 0, file, name: 'Root', x: 0, y: 0, w: 400, h: 400, kids: [{ t: 'F', tpl: 1, file, name: 'Card', x: 10, y: 10, w: 100, h: 20, ...card }] });
      const sort = (o) => sortAreas({ regions: [{ x: 0, y: 0, w: 240, h: 72, px: 500 }], file, touched: new Set(), ...o });
      let s = sort({ figma: tree({ w: 200 }), canvas: tree(), snapshot: tree() });
      c.ok(s.resized.length === 1 && /^Card around/.test(s.resized[0]), `a resize nothing carried is not applied (got ${JSON.stringify(s)})`);
      s = sort({ figma: tree({ w: 200 }), canvas: tree({ w: 200 }), snapshot: tree(), touched: new Set([`${file}|1`]) });
      c.ok(s.edited.length === 1, `a listed edit is checked by eye (got ${JSON.stringify(s)})`);
      s = sort({ figma: tree(), canvas: tree({ y: 40 }), snapshot: tree() });
      c.ok(s.layout.length === 1, `a layer the canvas moved is layout (got ${JSON.stringify(s)})`);
      s = sort({ figma: tree(), canvas: tree(), snapshot: tree() });
      c.ok(s.unexplained.length === 1, `a difference in looks alone is not applied (got ${JSON.stringify(s)})`);
      return c;
    },
  },

  {
    // a blend mode set in Figma comes back as mix-blend-mode
    name: 'blend-mode', layout: 'absolute',
    async run({ data, bundle }) {
      const c = new Check('blend-mode');
      const ret = echo(bundle);
      index(ret.root).named('Card').blend = 'MULTIPLY';
      const dir = await writeReturn({ data, bundle, ret });
      const res = await applyReturn({ data, id: bundle.id, dir, ret, mode: 'patch', settle: false });
      const lines = report(res).split('\n');
      c.has(lines, /blend mode of Card .*→ multiply/, 'the blend mode is applied');
      c.ok(/<div class="card" style="[^"]*mix-blend-mode: multiply/.test(read(res)), 'source sets mix-blend-mode on the card');
      c.hasNot(res.skipped, /nothing in this return explains it/, 'the visual check finds nothing unexplained');
      return c;
    },
  },

  {
    // the local API answers only with the pairing key, and locks after repeated wrong keys
    name: 'pairing', layout: 'absolute',
    async run({ data }) {
      const c = new Check('pairing');
      const keyFile = path.join(OUT, 'pairing-key');
      fs.rmSync(keyFile, { force: true });
      const env = { ...process.env, BOOMERANG_DATA: data, BOOMERANG_KEY_FILE: keyFile, BOOMERANG_PORT: '7699' };
      const child = spawn(process.execPath, [path.join(ROOT, 'boomerang.mjs'), 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      try {
        let log = '';
        await new Promise((ok, bad) => { const to = setTimeout(() => bad(new Error('server did not start: ' + log)), 8000); child.stdout.on('data', (d) => { log += d; if (/pairing key/.test(log)) { clearTimeout(to); ok(); } }); });
        const key = fs.readFileSync(keyFile, 'utf8').trim();
        c.ok(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(key), `key looks like ABCD-2345 (${key})`);
        const call = (p, k) => fetch('http://127.0.0.1:7699/api' + p, { headers: k ? { 'x-boomerang-key': k } : {} });
        c.ok((await call('/hello')).status === 200, '/hello is open');
        c.ok((await call('/state')).status === 401, '/state without a key is refused');
        c.ok((await call('/state', key.toLowerCase().replace('-', ''))).status === 200, 'the key works in any case, with or without the dash');
        c.ok((await call('/outbox/x/bundle', 'WRONG-KEY1')).status === 401, 'a wrong key is refused');
        let last = 0;
        for (let i = 0; i < 10; i++) last = (await call('/state', 'WRONG-KEY' + i)).status;
        c.ok(last === 429, `ten wrong keys lock the API (${last})`);
        c.ok((await call('/state', key)).status === 429, 'even the right key waits out the lock');
      } finally { child.kill(); }
      // a second server: what a paired page can send can't reach outside the data folder
      fs.rmSync(path.join(data, 'escaped.png'), { force: true });
      const child2 = spawn(process.execPath, [path.join(ROOT, 'boomerang.mjs'), 'serve'], { env: { ...env, BOOMERANG_PORT: '7698' }, stdio: ['ignore', 'pipe', 'pipe'] });
      try {
        let log = '';
        await new Promise((ok, bad) => { const to = setTimeout(() => bad(new Error('server did not start: ' + log)), 8000); child2.stdout.on('data', (d) => { log += d; if (/pairing key/.test(log)) { clearTimeout(to); ok(); } }); });
        const key = fs.readFileSync(keyFile, 'utf8').trim();
        const post = (p, obj) => fetch('http://127.0.0.1:7698/api' + p, { method: 'POST', headers: { 'x-boomerang-key': key, 'content-type': 'application/json' }, body: JSON.stringify(obj) });
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
        const r1 = await post('/inbox/sample-evil', { frameName: 'x', root: { t: 'F', kids: [] }, newImages: { '..\\..\\..\\escaped': png, '../../../escaped': png, ok123: png } });
        const stamp = r1.ok ? (await r1.json()).stamp : '';
        const img = path.join(data, 'inbox', 'sample-evil', stamp, 'img');
        c.ok(r1.ok && fs.existsSync(path.join(img, 'ok123.png')) && fs.readdirSync(img).length === 1, 'only the plain image hash is written');
        c.ok(!fs.existsSync(path.join(data, 'escaped.png')) && !fs.existsSync(path.join(data, 'inbox', 'escaped.png')), 'a hash with a path in it writes nothing');
        c.ok((await post('/inbox/..', { root: {} })).status === 404, 'an id made of dots is refused');
        c.ok((await post('/inbox/sample-evil', 'not json')).status !== 200, 'a broken body is refused');
        fs.rmSync(path.join(data, 'inbox', 'sample-evil'), { recursive: true, force: true });
      } finally { child2.kill(); }
      return c;
    },
  },
  {
    // export takes the board's name with or without .dc.html
    name: 'board-name', layout: 'absolute',
    async run() {
      const c = new Check('board-name');
      c.ok(boardFile(FIXTURE, 'Sample') === 'Sample.dc.html', 'a bare board name finds its .dc.html file');
      c.ok(boardFile(FIXTURE, 'Sample.dc.html') === 'Sample.dc.html', 'a full file name is kept');
      c.ok(boardFile(FIXTURE, 'Missing') === 'Missing', 'a name with no file is passed on as given, for export to report');
      return c;
    },
  },
];

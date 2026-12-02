// Scenarios for test/run.mjs. Each one fakes a return from Figma for the sample board and checks what comes back.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { echo, index, remove, newImage, writeReturn, Check, OUT, FIXTURE } from './lib.mjs';
import { applyReturn } from '../lib/apply.mjs';
import { exportBoard } from '../lib/export.mjs';
import { archiveExport } from '../lib/snapshot.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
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
];

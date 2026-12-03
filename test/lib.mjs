// Test helpers: export the sample board, fake what the Figma plugin sends back, and draw a "Figma render" of a tree.
// The fake render is the tree drawn by the absolute/flex converter in Chrome, which stands in for Figma's own drawing;
// only a real round trip (README, "Checks") measures Figma itself.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeCtx, boardHtml } from '../lib/fig2html.mjs';
import { withBrowser, openBoard, shootBoard } from '../lib/render.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE = path.join(HERE, 'fixtures', 'canvas');
export const OUT = path.join(HERE, '.out');
export const clone = (o) => JSON.parse(JSON.stringify(o));

// ---------------------------------------------------------------- the untouched return
// What the plugin sends back for a frame nobody edited: the snapshot without export-only facts, text boxes 1px wider
// (the plugin builds them so), image paints as Figma image hashes.
// Auto layout comes back as the plugin reads it: lay (now) and alb (as built) on the frame, sz/szb on its children.
export function echo(bundle, imgmap = {}) {
  const rec = (n) => {
    const o = clone({ ...n, kids: undefined });
    for (const k of ['tag', 'pos', 'cb', 'opTpl', 'fi', 'cbx', 'bw', 'eb', 'alt', 'al', 'ch']) delete o[k];
    if (n.al) { const { kind, css, ...lay } = n.al; o.lay = clone({ ...lay, sz: n.sz || ['FIXED', 'FIXED'] }); o.alb = clone(o.lay); }
    if (o.sz) o.szb = clone(o.sz);
    if (o.gc) o.gcb = clone(o.gc);
    if (o.t === 'T') {
      if (o.auto !== 'WIDTH_AND_HEIGHT') { o.w += 1; o.x -= o.align === 'CENTER' ? 0.5 : o.align === 'RIGHT' ? 1 : 0; }
      const merged = [];
      for (const r of o.runs) { const { tpl, subst, ...st } = r; const p = merged[merged.length - 1]; if (p && JSON.stringify({ ...p, s: 0, e: 0 }) === JSON.stringify({ ...st, s: 0, e: 0 })) p.e = st.e; else merged.push(st); }
      o.runs = merged;
    }
    if (o.fill) o.fill = o.fill.map((p) => { if (p.type !== 'IMAGE') return p; const h = 'f' + p.key; imgmap[h] = p.src; return { type: 'IMAGE', hash: h, fit: p.fit }; });
    if (o.t === 'S') delete o.svg;
    if (n.kids) o.kids = n.kids.map(rec);
    return o;
  };
  return { v: 1, kind: 'figma-return', id: bundle.id, board: bundle.board, stem: bundle.stem, frameName: bundle.stem, srcHash: bundle.srcHash,
    exportedAt: bundle.exportedAt, root: rec(bundle.root), imgmap, subs: {}, newImages: {} };
}

// ---------------------------------------------------------------- finding layers
export function index(root) {
  const all = [];
  (function rec(n, parent) { Object.defineProperty(n, '_p', { value: parent, enumerable: false, writable: true }); all.push(n); (n.kids || []).forEach((k) => rec(k, n)); })(root, null);
  const find = (pred, what) => { const n = all.find(pred); if (!n) throw new Error('test target not found: ' + what); return n; };
  return {
    all, find,
    named: (name, k = 0) => { const l = all.filter((n) => n.name === name); if (!l[k]) throw new Error(`test target not found: ${name}[${k}]`); return l[k]; },
    text: (re) => find((n) => n.t === 'T' && re.test(n.chars), String(re)),
  };
}
export function remove(n) { n._p.kids = n._p.kids.filter((k) => k !== n); }

// ---------------------------------------------------------------- the inbox entry and Figma's render
export function newImage(name) {
  const bytes = fs.readFileSync(path.join(FIXTURE, 'project', 'img', name));
  return { hash: crypto.createHash('sha1').update('new' + name).digest('hex'), bytes };
}

export async function writeReturn({ data, bundle, ret, images = [], stamp = 'sim-' + new Date().toISOString().replace(/[:.]/g, '-') }) {
  const dir = path.join(data, 'inbox', bundle.id, stamp);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'img'), { recursive: true });
  ret.newImages = {};
  for (const im of images) { fs.writeFileSync(path.join(dir, 'img', im.hash + '.png'), im.bytes); ret.newImages[im.hash] = im.hash + '.png'; }
  fs.writeFileSync(path.join(dir, 'figma.json'), JSON.stringify(ret));
  await figmaRender(bundle, ret, images, path.join(dir, 'figma.png'));
  return dir;
}

// The stand-in for Figma's own render of the frame: the returned tree drawn in Chrome.
export async function figmaRender(bundle, ret, images, out) {
  await withBrowser(async (browser) => {
    const stage = path.join(path.dirname(out), 'figstage');
    fs.rmSync(stage, { recursive: true, force: true });
    fs.cpSync(bundle.canvas.dir, stage, { recursive: true });
    const names = {};
    for (const im of images) { const f = `fignew-${im.hash.slice(0, 8)}.png`; fs.writeFileSync(path.join(stage, 'project', f), im.bytes); names[im.hash] = f; }
    // as the plugin builds the frame: exported pictures (a masked icon in its colour) and the exported SVG markup,
    // which an untouched return doesn't carry; out is <data>/inbox/<id>/<stamp>/figma.png
    const outImg = path.join(path.dirname(out), '..', '..', '..', 'outbox', bundle.id, 'img');
    for (const im of Object.values(bundle.images || {})) if (fs.existsSync(path.join(outImg, im.file))) fs.copyFileSync(path.join(outImg, im.file), path.join(stage, 'project', 'fig-' + im.file));
    const exported = (h) => { const im = h && h[0] === 'f' && bundle.images && bundle.images[h.slice(1)]; return im ? 'fig-' + im.file : null; };
    const ctx = makeCtx({ blobUrl: (p) => (names[p.hash] || exported(p.hash) || (p.hash ? ret.imgmap[p.hash] : p.src)) });
    const key = (n) => `${n.file}|${n.tpl}|${n.role || ''}|${n.idx ?? ''}`, svgs = new Map();
    (function rec(n) { if (n.t === 'S') svgs.set(key(n), n.svg); (n.kids || []).forEach(rec); })(bundle.root);
    const tree = clone(ret.root);
    (function rec(n) { if (n.t === 'S' && !n.svg) n.svg = svgs.get(key(n)); (n.kids || []).forEach(rec); })(tree);
    fs.writeFileSync(path.join(stage, 'project', '__fig.dc.html'), boardHtml(tree, ctx, {}));
    const b = await openBoard(browser, stage, '__fig.dc.html', bundle.viewport.w, bundle.viewport.h);
    await shootBoard(b.page, out);
    await b.close();
    fs.rmSync(stage, { recursive: true, force: true });
  });
}

// ---------------------------------------------------------------- checks
export class Check {
  constructor(name) { this.name = name; this.fails = []; this.passes = 0; }
  ok(cond, what) { if (cond) this.passes++; else this.fails.push(what); return cond; }
  has(list, re, what) { return this.ok(list.some((s) => re.test(s)), `${what}: nothing matches ${re}`); }
  hasNot(list, re, what) { return this.ok(!list.some((s) => re.test(s)), `${what}: unexpected ${list.find((s) => re.test(s))}`); }
}

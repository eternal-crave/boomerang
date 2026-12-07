// canvas artboard -> outbox bundle the Figma plugin builds from.
//   <outDir>/bundle.json   figjson tree + metadata (also the snapshot the return trip diffs against)
//   <outDir>/img/<sha1>.*  every image the artboard shows
//   <outDir>/source.dc.html the artboard source as exported (the patch base)
//   <outDir>/ref.png       the artboard as the browser draws it (1x)
//   <outDir>/preflight.png where the exported tree, drawn back, differs from ref.png (only when it does)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { withBrowser, openBoard, shootBoard, WALK_JS } from './render.mjs';
import { makeCtx, boardHtml } from './fig2html.mjs';
import { diffPng, layersIn, describeArea } from './diff.mjs';

const EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg' };
export const sha = (b, algo = 'sha1') => crypto.createHash(algo).update(b).digest('hex');

export function boardSize(root, file) {
  const idx = path.join(root, 'project', 'canvas.json');
  let w = 0, h = 0, entry = null;
  if (fs.existsSync(idx)) {
    const c = JSON.parse(fs.readFileSync(idx, 'utf8'));
    entry = c.boards && c.boards[file];
    if (entry) { w = entry.w; h = entry.h; }
  }
  if (!w) {
    const src = fs.readFileSync(path.join(root, 'project', file), 'utf8');
    const m = /"\$preview"\s*:\s*\{\s*"width"\s*:\s*(\d+)\s*,\s*"height"\s*:\s*(\d+)/.exec(src.replace(/&quot;/g, '"'));
    if (m) { w = +m[1]; h = +m[2]; }
  }
  return { w: w || 1280, h: h || 800, entry };
}

// Runs in the page: a picture as the browser shows it, for Figma, which has no CSS masks, mirroring or 9-slices.
//   col   a CSS mask: the picture's shape filled with the element's colour
//   flip  a mirrored element: the picture drawn upside down (the node's rotation does the rest)
//   nine  a border-image or mask-box-image: the picture's nine pieces laid out over the element's own box (corners
//         as they are, edges and middle stretched, repeated, rounded or spaced), at twice its size
async function drawPicture({ u, col, flip, nine }) {
  const img = new Image(); img.src = u; await img.decode();
  const iw = img.naturalWidth || 256, ih = img.naturalHeight || 256;
  const W = nine ? Math.max(1, nine.size[0]) : iw, H = nine ? Math.max(1, nine.size[1]) : ih;
  // Figma takes pictures up to 4096px a side
  const s = nine ? Math.min(2, 4096 / W, 4096 / H) : /\.svg(\?|$)/.test(u) || !img.naturalWidth ? 2 : 1;
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(W * s)); c.height = Math.max(1, Math.round(H * s));
  const x = c.getContext('2d');
  if (flip) { x.translate(0, c.height); x.scale(1, -1); }
  if (!nine) x.drawImage(img, 0, 0, c.width, c.height);
  else {
    const kx = c.width / W, ky = c.height / H;
    const [ot, or, ob, ol] = nine.outset;
    const AW = W + ol + or, AH = H + ot + ob; // the border image area, in the element's px from its outset corner
    x.scale(kx, ky); x.translate(-ol, -ot);
    const cut = (v, ref) => Math.max(0, Math.min(ref, /%$/.test(v) ? parseFloat(v) / 100 * ref : parseFloat(v) || 0));
    const S = nine.slice.map((v, i) => cut(v, i % 2 ? iw : ih)); // the slices, in the picture's px: top, right, bottom, left
    let B = nine.width.map((v, i) => (v === 'auto' ? S[i] : v)); // the border widths they are drawn at
    const f = Math.min(1, B[1] + B[3] > AW ? AW / (B[1] + B[3]) : 1, B[0] + B[2] > AH ? AH / (B[0] + B[2]) : 1);
    B = B.map((v) => v * f); // widths that don't fit are all scaled down by the same factor
    // the pieces' edges, on whole canvas pixels so neighbours meet without a seam
    const snapX = (v) => Math.round((v - ol) * kx) / kx + ol, snapY = (v) => Math.round((v - ot) * ky) / ky + ot;
    const sx = [0, S[3], iw - S[1], iw], sy = [0, S[0], ih - S[2], ih];
    const dx = [0, B[3], AW - B[1], AW].map(snapX), dy = [0, B[0], AH - B[2], AH].map(snapY);
    // how much a piece is scaled: the top and bottom by their height, the sides by their width; the middle across as
    // the top (else the bottom), down as the left (else the right)
    const k = (b, sl) => (b > 0 && sl > 0 ? b / sl : 0);
    const kt = k(B[0], S[0]), kr = k(B[1], S[1]), kb = k(B[2], S[2]), kl = k(B[3], S[3]);
    const tiles = (d0, len, t, mode) => {
      if (mode === 'stretch' || !(t > 0.01)) return [[d0, len]];
      if (mode === 'round') { const n = Math.max(1, Math.round(len / t)); return Array.from({ length: n }, (_, i) => [d0 + i * len / n, len / n]); }
      if (mode === 'space') { const n = Math.floor(len / t); const gap = (len - n * t) / (n + 1); return Array.from({ length: n }, (_, i) => [d0 + gap + i * (t + gap), t]); }
      let a = d0 + (len - t) / 2; while (a > d0) a -= t; // repeat: tiles centred on the middle of the edge
      const out = []; for (; a < d0 + len; a += t) out.push([a, t]); return out;
    };
    const piece = (i, j, ka, kd) => {
      const sw = sx[i + 1] - sx[i], sh = sy[j + 1] - sy[j], dw = dx[i + 1] - dx[i], dh = dy[j + 1] - dy[j];
      if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return;
      const cols = i === 1 ? tiles(dx[1], dw, sw * ka, nine.repeat[0]) : [[dx[i], dw]];
      const rows = j === 1 ? tiles(dy[1], dh, sh * kd, nine.repeat[1]) : [[dy[j], dh]];
      x.save(); x.beginPath(); x.rect(dx[i], dy[j], dw, dh); x.clip();
      for (const [cx, cw] of cols) for (const [cy, ch] of rows) x.drawImage(img, sx[i], sy[j], sw, sh, cx, cy, cw, ch);
      x.restore();
    };
    for (const j of [0, 2]) for (const i of [0, 2]) piece(i, j, 1, 1); // corners
    piece(1, 0, kt, 1); piece(1, 2, kb, 1); piece(0, 1, 1, kl); piece(2, 1, 1, kr); // edges
    if (nine.fill) piece(1, 1, kt || kb || 1, kl || kr || 1);
  }
  if (col) {
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalCompositeOperation = 'source-in';
    x.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${col[3] ?? 1})`;
    x.fillRect(0, 0, c.width, c.height);
  }
  return c.toDataURL('image/png').split(',')[1];
}

function eachPaint(n, fn) {
  for (const p of n.fill || []) fn(p, n);
  for (const k of n.kids || []) eachPaint(k, fn);
}

// Preflight: the exported tree drawn back the way the plugin builds it (absolute positions, the exported pictures),
// against the browser's own render. Anything the walker didn't translate (a CSS feature it doesn't read, a picture
// that didn't load) shows up as an area that differs, named by the layers it covers, before the frame reaches Figma.
export async function preflight(browser, outDir, bundle) {
  const stage = path.join(outDir, '.preflight');
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(path.join(stage, 'project', 'img'), { recursive: true });
  try {
    for (const im of Object.values(bundle.images)) fs.copyFileSync(path.join(outDir, 'img', im.file), path.join(stage, 'project', 'img', im.file));
    const ctx = makeCtx({ blobUrl: (p) => (p.key && bundle.images[p.key] ? `img/${bundle.images[p.key].file}` : '') });
    fs.writeFileSync(path.join(stage, 'project', 'preflight.dc.html'), boardHtml(bundle.root, ctx, {}));
    const b = await openBoard(browser, stage, 'preflight.dc.html', bundle.viewport.w, bundle.viewport.h);
    try { await shootBoard(b.page, path.join(stage, 'drawn.png')); } finally { await b.close(); }
    const d = await diffPng(browser, path.join(outDir, 'ref.png'), path.join(stage, 'drawn.png'), path.join(stage, 'diff.png'));
    const regions = d.regions.map((r) => ({ ...r, layers: layersIn(bundle.root, r).map((l) => l.name) }));
    if (regions.length) fs.copyFileSync(path.join(stage, 'diff.png'), path.join(outDir, 'preflight.png'));
    return { mean: d.mean, over: d.over, sizeMatch: d.sizeMatch, regions,
      lines: regions.map((r) => `${describeArea(r, r.layers.map((name) => ({ name })))} will look different in Figma`) };
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}

export async function exportBoard({ root, file, outDir, canvas = {}, layout = 'absolute' }) {
  const { w, h, entry } = boardSize(root, file);
  const srcText = fs.readFileSync(path.join(root, 'project', file), 'utf8');
  fs.mkdirSync(path.join(outDir, 'img'), { recursive: true });
  const stem = file.replace(/\.dc\.html$/, '').split('/').pop();
  return withBrowser(async (browser) => {
    const b = await openBoard(browser, root, file, w, h);
    let closed = false;
    try {
      await b.page.addScriptTag({ content: WALK_JS });
      const res = await b.page.evaluate((o) => window.__fbWalk(o), { file, name: stem.replace(/[^A-Za-z0-9]/g, '') || 'Artboard', layout });
      // pull every image the walk found
      const images = {};
      const jobs = [];
      eachPaint(res.root, (p) => {
        if (p.type !== 'IMAGE' || !p.src) return;
        jobs.push((async () => {
          const abs = new URL(p.src, `http://127.0.0.1:${b.port}/`).href;
          const r = await b.page.request.get(abs);
          if (!r.ok()) { p.missing = true; return; }
          let buf = await r.body();
          let type = (r.headers()['content-type'] || '').split(';')[0];
          if (!['image/png', 'image/jpeg', 'image/gif'].includes(type)) {
            // Figma's createImage takes PNG, JPEG and GIF only: redraw anything else (WebP, SVG, AVIF) as PNG.
            const b64 = await b.page.evaluate(async (u) => {
              const img = new Image(); img.src = u; await img.decode();
              const s = /\.svg(\?|$)/.test(u) ? 2 : 1;
              const c = document.createElement('canvas'); c.width = img.naturalWidth * s || 512; c.height = img.naturalHeight * s || 512;
              c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
              return c.toDataURL('image/png').split(',')[1];
            }, abs);
            buf = Buffer.from(b64, 'base64'); type = 'image/png';
          }
          if (p.tint || p.flipY || p.nine) {
            const b64 = await b.page.evaluate(drawPicture, { u: abs, col: p.tint || null, flip: !!p.flipY, nine: p.nine || null });
            buf = Buffer.from(b64, 'base64'); type = 'image/png';
          }
          const key = sha(buf);
          const ext = EXT[type] || '.png';
          fs.writeFileSync(path.join(outDir, 'img', key + ext), buf);
          const orig = abs.startsWith(`http://127.0.0.1:${b.port}/`) ? abs.slice(`http://127.0.0.1:${b.port}`.length) : p.src;
          images[key] = { file: key + ext, type, orig: decodeURI(orig) };
          p.key = key; p.src = images[key].orig;
        })());
      });
      await Promise.all(jobs);
      const box = await shootBoard(b.page, path.join(outDir, 'ref.png'));
      const bundle = {
        v: 1, kind: 'boomerang-export', id: path.basename(outDir), exportedAt: new Date().toISOString(),
        canvas, board: file, stem, srcHash: sha(srcText, 'sha256'), boardEntry: entry || null, layout,
        w: Math.round(box.width), h: Math.round(box.height), viewport: { w, h },
        root: res.root, fonts: res.fonts, images, stats: res.stats, renderErrors: b.errors.slice(0, 20),
      };
      await b.close(); closed = true;
      bundle.preflight = await preflight(browser, outDir, bundle);
      fs.writeFileSync(path.join(outDir, 'bundle.json'), JSON.stringify(bundle));
      fs.writeFileSync(path.join(outDir, 'source.dc.html'), srcText);
      return bundle;
    } finally { if (!closed) await b.close(); }
  });
}

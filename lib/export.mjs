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
          if (p.tint || p.flipY) {
            // a CSS mask: the picture's shape filled with the element's colour; a mirrored element: the picture drawn
            // upside down (the node's rotation does the rest), as the browser shows it
            const b64 = await b.page.evaluate(async ({ u, col, flip }) => {
              const img = new Image(); img.src = u; await img.decode();
              const s = /\.svg(\?|$)/.test(u) || !img.naturalWidth ? 2 : 1;
              const c = document.createElement('canvas'); c.width = (img.naturalWidth || 256) * s; c.height = (img.naturalHeight || 256) * s;
              const x = c.getContext('2d');
              if (flip) { x.translate(0, c.height); x.scale(1, -1); }
              x.drawImage(img, 0, 0, c.width, c.height);
              if (col) {
                x.setTransform(1, 0, 0, 1, 0, 0);
                x.globalCompositeOperation = 'source-in';
                x.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${col[3] ?? 1})`;
                x.fillRect(0, 0, c.width, c.height);
              }
              return c.toDataURL('image/png').split(',')[1];
            }, { u: abs, col: p.tint || null, flip: !!p.flipY });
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

// Pixel comparison of two PNGs in headless Chrome (no image libraries needed).
// Returns { w, h, sizeMatch, mean (0-255 average channel difference), over (share of pixels differing by more than
// `tol` on any channel), regions } and writes a diff image: the first image dimmed, differing pixels in red.
// regions: the areas that really differ, as boxes { x, y, w, h, px }. The image is cut into cells of `cell` px; a cell
// is hot when more than `hot` of its pixels differ, and touching hot cells form one area. Areas with fewer than `minPx`
// differing pixels are left out. For areas a pixel only counts when no pixel within `shift` px of it in the other image
// matches either, so glyph edges two renderers (Figma and Chrome) place a fraction of a pixel apart stay out.
import fs from 'node:fs';

export async function diffPng(browser, a, b, out, { tol = 48, cell = 12, hot = 0.2, minPx = 150, shift = 1 } = {}) {
  const page = await browser.newPage();
  try {
    const res = await page.evaluate(async ({ A, B, tol, cell, hot, minPx, shift }) => {
      const load = async (b64) => { const i = new Image(); i.src = 'data:image/png;base64,' + b64; await i.decode(); return i; };
      const [ia, ib] = await Promise.all([load(A), load(B)]);
      const w = Math.min(ia.naturalWidth, ib.naturalWidth), h = Math.min(ia.naturalHeight, ib.naturalHeight);
      const ca = new OffscreenCanvas(w, h), cb = new OffscreenCanvas(w, h);
      const xa = ca.getContext('2d'), xb = cb.getContext('2d');
      xa.drawImage(ia, 0, 0); xb.drawImage(ib, 0, 0);
      const da = xa.getImageData(0, 0, w, h), db = xb.getImageData(0, 0, w, h);
      const outImg = xa.createImageData(w, h);
      let sum = 0, over = 0;
      const cw = Math.ceil(w / cell), ch = Math.ceil(h / cell), cells = new Uint32Array(cw * ch);
      const P = da.data, Q = db.data;
      const dif = (X, i, Y, j) => Math.max(Math.abs(X[i] - Y[j]), Math.abs(X[i + 1] - Y[j + 1]), Math.abs(X[i + 2] - Y[j + 2]));
      // does pixel i of X differ from every pixel within `shift` of it in Y?
      const alone = (X, Y, i, x, y) => {
        for (let dy = -shift; dy <= shift; dy++) for (let dx = -shift; dx <= shift; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < w && ny < h && dif(X, i, Y, (ny * w + nx) * 4) <= tol) return false;
        }
        return true;
      };
      for (let i = 0; i < P.length; i += 4) {
        const d = dif(P, i, Q, i);
        sum += d;
        const g = (P[i] + P[i + 1] + P[i + 2]) / 3;
        if (d > tol) {
          over++; outImg.data.set([255, 0, 0, 255], i);
          const p = i >> 2, x = p % w, y = Math.floor(p / w);
          if (!shift || alone(P, Q, i, x, y) || alone(Q, P, i, x, y)) cells[Math.floor(y / cell) * cw + Math.floor(x / cell)]++;
        } else outImg.data.set([g * 0.35 + 160, g * 0.35 + 160, g * 0.35 + 160, 255], i);
      }
      // touching hot cells (8 neighbours) form one area
      const isHot = (k) => cells[k] > hot * cell * cell, seen = new Uint8Array(cw * ch), regions = [];
      for (let k = 0; k < cw * ch; k++) {
        if (seen[k] || !isHot(k)) continue;
        let x0 = cw, y0 = ch, x1 = 0, y1 = 0, px = 0; const stack = [k]; seen[k] = 1;
        while (stack.length) {
          const q = stack.pop(), cx = q % cw, cy = Math.floor(q / cw);
          x0 = Math.min(x0, cx); y0 = Math.min(y0, cy); x1 = Math.max(x1, cx); y1 = Math.max(y1, cy); px += cells[q];
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx, ny = cy + dy, n = ny * cw + nx;
            if (nx >= 0 && ny >= 0 && nx < cw && ny < ch && !seen[n] && isHot(n)) { seen[n] = 1; stack.push(n); }
          }
        }
        if (px >= minPx) regions.push({ x: x0 * cell, y: y0 * cell, w: Math.min(w, (x1 + 1) * cell) - x0 * cell, h: Math.min(h, (y1 + 1) * cell) - y0 * cell, px });
      }
      regions.sort((p, q) => q.px - p.px);
      const co = new OffscreenCanvas(w, h); co.getContext('2d').putImageData(outImg, 0, 0);
      const blob = await co.convertToBlob({ type: 'image/png' });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      return { w, h, sizeA: [ia.naturalWidth, ia.naturalHeight], sizeB: [ib.naturalWidth, ib.naturalHeight], mean: sum / (w * h), over: over / (w * h), regions, png: btoa(s) };
    }, { A: fs.readFileSync(a).toString('base64'), B: fs.readFileSync(b).toString('base64'), tol, cell, hot, minPx, shift });
    if (out) fs.writeFileSync(out, Buffer.from(res.png, 'base64'));
    delete res.png;
    res.sizeMatch = res.sizeA[0] === res.sizeB[0] && res.sizeA[1] === res.sizeB[1];
    res.mean = Math.round(res.mean * 100) / 100; res.over = Math.round(res.over * 10000) / 100; // percent
    return res;
  } finally { await page.close(); }
}

// The layers at an area of a frame (an exported or returned tree, absolute x, y, w, h): `inside` ones lie mostly in
// it, the others cover most of it (their ancestors). loose: every layer that overlaps it at all.
export function nodesAt(root, r, loose = false) {
  const hits = [];
  (function rec(n, anc) {
    if (n !== root && n.w > 0 && n.h > 0) {
      const ix = Math.max(0, Math.min(n.x + n.w, r.x + r.w) - Math.max(n.x, r.x)), iy = Math.max(0, Math.min(n.y + n.h, r.y + r.h) - Math.max(n.y, r.y));
      const inter = ix * iy;
      if (inter >= 0.8 * n.w * n.h) hits.push({ n, anc, inside: true });
      else if (inter >= 0.5 * r.w * r.h || (loose && inter > 0)) hits.push({ n, anc, inside: false });
    }
    (n.kids || []).forEach((k) => rec(k, [...anc, n]));
  })(root, []);
  return hits;
}

// A layer's name for reports, with the start of its text.
export const layerName = (n) => n.name + (n.t === 'T' && n.chars ? ` "${n.chars.slice(0, 24)}${n.chars.length > 24 ? '…' : ''}"` : '');

// What to call an area in a report: the outermost layers that lie in it (an icon, a whole card), largest first, or
// the smallest layer it sits in.
export function layersIn(root, r, max = 3) {
  const hits = nodesAt(root, r);
  const inside = hits.filter((h) => h.inside), set = new Set(inside.map((h) => h.n));
  let picked = inside.filter((h) => !h.anc.some((a) => set.has(a))).sort((p, q) => q.n.w * q.n.h - p.n.w * p.n.h);
  if (!picked.length) picked = hits.filter((h) => !h.inside).sort((p, q) => p.n.w * p.n.h - q.n.w * q.n.h).slice(0, 1);
  const out = [], names = new Set();
  for (const { n } of picked) {
    const name = layerName(n);
    if (names.has(name)) continue;
    names.add(name); out.push({ name, tpl: n.tpl, node: n });
    if (out.length >= max) break;
  }
  return out;
}

// "Icon, Label "Craft" around 120,880 (60×40)": one line per area, for reports.
export const describeArea = (r, layers) => `${layers.length ? layers.map((l) => l.name).join(', ') : 'no layer'} around ${Math.round(r.x)},${Math.round(r.y)} (${Math.round(r.w)}×${Math.round(r.h)})`;

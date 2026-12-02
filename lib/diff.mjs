// Pixel comparison of two PNGs in headless Chrome (no image libraries needed).
// Returns { w, h, sizeMatch, mean (0-255 average channel difference), over (share of pixels differing by more than
// `tol` on any channel) } and writes a diff image: the first image dimmed, differing pixels in red.
import fs from 'node:fs';

export async function diffPng(browser, a, b, out, { tol = 48 } = {}) {
  const page = await browser.newPage();
  try {
    const res = await page.evaluate(async ({ A, B, tol }) => {
      const load = async (b64) => { const i = new Image(); i.src = 'data:image/png;base64,' + b64; await i.decode(); return i; };
      const [ia, ib] = await Promise.all([load(A), load(B)]);
      const w = Math.min(ia.naturalWidth, ib.naturalWidth), h = Math.min(ia.naturalHeight, ib.naturalHeight);
      const ca = new OffscreenCanvas(w, h), cb = new OffscreenCanvas(w, h);
      const xa = ca.getContext('2d'), xb = cb.getContext('2d');
      xa.drawImage(ia, 0, 0); xb.drawImage(ib, 0, 0);
      const da = xa.getImageData(0, 0, w, h), db = xb.getImageData(0, 0, w, h);
      const outImg = xa.createImageData(w, h);
      let sum = 0, over = 0;
      for (let i = 0; i < da.data.length; i += 4) {
        const d = Math.max(Math.abs(da.data[i] - db.data[i]), Math.abs(da.data[i + 1] - db.data[i + 1]), Math.abs(da.data[i + 2] - db.data[i + 2]));
        sum += d;
        const g = (da.data[i] + da.data[i + 1] + da.data[i + 2]) / 3;
        if (d > tol) { over++; outImg.data.set([255, 0, 0, 255], i); }
        else outImg.data.set([g * 0.35 + 160, g * 0.35 + 160, g * 0.35 + 160, 255], i);
      }
      const co = new OffscreenCanvas(w, h); co.getContext('2d').putImageData(outImg, 0, 0);
      const blob = await co.convertToBlob({ type: 'image/png' });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      return { w, h, sizeA: [ia.naturalWidth, ia.naturalHeight], sizeB: [ib.naturalWidth, ib.naturalHeight], mean: sum / (w * h), over: over / (w * h), png: btoa(s) };
    }, { A: fs.readFileSync(a).toString('base64'), B: fs.readFileSync(b).toString('base64'), tol });
    if (out) fs.writeFileSync(out, Buffer.from(res.png, 'base64'));
    delete res.png;
    res.sizeMatch = res.sizeA[0] === res.sizeB[0] && res.sizeA[1] === res.sizeB[1];
    res.mean = Math.round(res.mean * 100) / 100; res.over = Math.round(res.over * 10000) / 100; // percent
    return res;
  } finally { await page.close(); }
}

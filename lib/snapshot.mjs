// Which export a Figma frame came from, and how its element numbers map onto the artboard as it is now.
//
// Every export keeps its snapshot (bundle.json + source.dc.html) under <data>/history/<id>/<stamp>/, so a frame that was
// imported before a re-export still patches against the tree it was built from. When the artboard changed on the canvas
// after the export, its elements are lined up with the snapshot's by signature (tag, class, id, data-node, src, own
// text): edits follow each element to its new number, and an element that is gone is reported instead of patched.
import fs from 'node:fs';
import path from 'node:path';
import { parseSource, attr, decodeEntities } from './source.mjs';

const KEEP = 10;
const stampOf = (iso) => String(iso || '').replace(/[:.]/g, '-');

export function archiveExport(data, id) {
  const out = path.join(data, 'outbox', id);
  const b = path.join(out, 'bundle.json');
  if (!fs.existsSync(b)) return;
  const bundle = JSON.parse(fs.readFileSync(b, 'utf8'));
  const dir = path.join(data, 'history', id, stampOf(bundle.exportedAt));
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(b, path.join(dir, 'bundle.json'));
  if (fs.existsSync(path.join(out, 'source.dc.html'))) fs.copyFileSync(path.join(out, 'source.dc.html'), path.join(dir, 'source.dc.html'));
  const all = fs.readdirSync(path.join(data, 'history', id)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - KEEP))) fs.rmSync(path.join(data, 'history', id, old), { recursive: true, force: true });
}

// The snapshot a return belongs to: { bundle, source, current } or null when it is gone.
export function findSnapshot(data, id, ret) {
  const cands = [];
  const out = path.join(data, 'outbox', id);
  if (fs.existsSync(path.join(out, 'bundle.json'))) cands.push({ dir: out, current: true });
  const hist = path.join(data, 'history', id);
  if (fs.existsSync(hist)) for (const s of fs.readdirSync(hist).sort().reverse()) cands.push({ dir: path.join(hist, s), current: false });
  for (const c of cands) {
    const bundle = JSON.parse(fs.readFileSync(path.join(c.dir, 'bundle.json'), 'utf8'));
    const match = ret.exportedAt ? ret.exportedAt === bundle.exportedAt : !ret.srcHash || ret.srcHash === bundle.srcHash;
    if (match) return { bundle, source: fs.readFileSync(path.join(c.dir, 'source.dc.html'), 'utf8'), current: c.current };
  }
  return null;
}

// ---------------------------------------------------------------- lining up old and new elements
function ownText(src, el) {
  let s = '';
  for (const seg of el.segs) s += src.text.slice(seg.start, seg.end);
  return decodeEntities(s).replace(/\s+/g, ' ').trim().slice(0, 80);
}
// an element by itself (tag and identifying attributes, its own text) and with everything inside it (texts and images)
function sigs(src) {
  const own = new Map(), deep = new Map();
  const a = (el, n) => { const x = attr(el, n); return x && x.value != null ? x.value : ''; };
  const rec = (el) => {
    const s = [el.name, a(el, 'class'), a(el, 'id'), a(el, 'data-node'), a(el, 'src'), ownText(src, el)].join('|');
    own.set(el, s);
    const inner = el.kids.map(rec).join('\u0001');
    deep.set(el, s + '\u0002' + inner);
    return deep.get(el);
  };
  src.root.kids.forEach(rec);
  return { own, deep };
}
// Longest common subsequence of two lists under eq: [[i, j], ...]
function lcs(a, b, eq) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = eq(a[i], b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const pairs = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (eq(a[i], b[j])) { pairs.push([i, j]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  return pairs;
}

// old element index -> new element index (or undefined when it is gone). The trees are matched top down: the children
// of two matched elements are paired first by everything inside them (so reordered siblings that look alike, such as
// three tiles with the same class, still find their own content), then by the element alone, then by position among
// what is left when the tags agree. An element moved to another parent counts as removed and added.
export function elementMap(oldText, newText) {
  const A = parseSource(oldText), B = parseSource(newText);
  const sa = sigs(A), sb = sigs(B);
  const map = new Map();
  const match = (pa, pb) => {
    const ka = pa.kids, kb = pb.kids;
    const got = new Map(); // index in ka -> index in kb
    const freeA = () => ka.map((_, i) => i).filter((i) => !got.has(i));
    const usedB = () => new Set(got.values());
    const freeB = () => kb.map((_, j) => j).filter((j) => !usedB().has(j));
    // 1. same content, in order; then same content moved, when it is unambiguous
    for (const [i, j] of lcs(ka, kb, (x, y) => sa.deep.get(x) === sb.deep.get(y))) got.set(i, j);
    const count = (list, f) => { const m = new Map(); for (const x of list) m.set(f(x), (m.get(f(x)) || 0) + 1); return m; };
    {
      const fa = freeA(), fb = freeB();
      const ca = count(fa, (i) => sa.deep.get(ka[i])), cb = count(fb, (j) => sb.deep.get(kb[j]));
      for (const i of fa) { const s = sa.deep.get(ka[i]); if (ca.get(s) === 1 && cb.get(s) === 1) got.set(i, fb.find((j) => sb.deep.get(kb[j]) === s)); }
    }
    // 2. the element itself unchanged (its content changed), in order
    {
      const fa = freeA(), fb = freeB();
      for (const [x, y] of lcs(fa, fb, (i, j) => sa.own.get(ka[i]) === sb.own.get(kb[j]))) got.set(fa[x], fb[y]);
    }
    // 3. what is left between two matched siblings, by position, when the tags agree
    {
      const pairs = [...got].sort((p, q) => p[0] - q[0]).filter((p, k, all) => k === 0 || p[1] > Math.max(...all.slice(0, k).map((r) => r[1])));
      const anchors = [[-1, -1], ...pairs, [ka.length, kb.length]];
      const used = usedB();
      for (let k = 0; k + 1 < anchors.length; k++) {
        const [i0, j0] = anchors[k], [i1, j1] = anchors[k + 1];
        const ga = [], gb = [];
        for (let i = i0 + 1; i < i1; i++) if (!got.has(i)) ga.push(i);
        for (let j = j0 + 1; j < j1; j++) if (!used.has(j)) gb.push(j);
        if (ga.length && ga.length === gb.length && ga.every((i, n) => ka[i].name === kb[gb[n]].name)) ga.forEach((i, n) => got.set(i, gb[n]));
      }
    }
    for (const [i, j] of got) { map.set(ka[i].i, kb[j].i); match(ka[i], kb[j]); }
  };
  match(A.root, B.root);
  return { map, removed: A.els.filter((e) => !map.has(e.i)).length, added: B.els.length - map.size };
}

// Renumber the board's elements in the snapshot tree and the returned tree to the live source. Layers whose element
// is gone are dropped from both trees, and named in the result.
export function remapTrees({ bundle, ret, oldText, newText }) {
  const { map, removed, added } = elementMap(oldText, newText);
  const board = bundle.board;
  const gone = [];
  // what Figma sent for each layer, to tell an edited layer of a gone element from an untouched one
  const key = (n) => `${n.tpl}|${n.role || ''}|${n.idx ?? ''}`;
  const back = new Map();
  (function rec(n) { if (n.tpl != null && (n.file || board) === board) back.set(key(n), n); (n.kids || []).forEach(rec); })(ret.root);
  const r1 = (v) => (typeof v === 'number' ? Math.round(v) : v);
  const changed = (s) => { const r = back.get(key(s)); return !r || ['x', 'y', 'w', 'h', 'chars', 'visible', 'op'].some((k) => r1(s[k]) !== r1(r[k])) || JSON.stringify(s.fill || []) !== JSON.stringify((r.fill || []).map((p) => (p.type === 'IMAGE' ? s.fill && s.fill.find((q) => q.type === 'IMAGE') : p))); };
  // a layer whose element is gone leaves; its children stay, under the nearest layer that is still there
  const fix = (root, record) => {
    const rec = (n) => {
      let lost = false;
      if (n.tpl != null && (n.file || board) === board) {
        if (map.has(n.tpl)) n.tpl = map.get(n.tpl);
        else { if (record && changed(n)) gone.push(n.name || n.tag || 'layer'); lost = true; }
      }
      if (n.opTpl != null && n.opTpl >= 0) n.opTpl = map.has(n.opTpl) ? map.get(n.opTpl) : -1;
      for (const r of n.runs || []) if (r.tpl != null) r.tpl = map.has(r.tpl) ? map.get(r.tpl) : null;
      n.kids = (n.kids || []).flatMap(rec);
      return lost ? n.kids : [n];
    };
    rec(root);
  };
  fix(bundle.root, true);
  fix(ret.root, false);
  return { removed, added, gone: [...new Set(gone)] };
}

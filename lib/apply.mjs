// A return from Figma -> the files to publish on the canvas, plus a report and a visual check.
import fs from 'node:fs';
import path from 'node:path';
import { planPatch, applyPlan, keyOf, elementKey } from './patch.mjs';
import { findSnapshot, remapTrees } from './snapshot.mjs';
import { safeImageUrl, cleanHash, safeFileName } from './sanitize.mjs';
import { makeCtx, boardHtml } from './fig2html.mjs';
import { withBrowser, openBoard, shootBoard, WALK_JS } from './render.mjs';
import { diffPng, layersIn, nodesAt, describeArea, layerName } from './diff.mjs';
import { sha } from './export.mjs';

const near = (a, b, t = 0.75) => Math.abs(a - b) <= t;

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) {
    const s = path.join(from, f), d = path.join(to, f);
    if (fs.statSync(s).isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
  }
}

// a throwaway copy of the canvas mirror with one artboard replaced, for rendering checks
function stage(bundle, file, text, newImgDir, uploads) {
  const tmp = path.join(path.dirname(newImgDir), 'stage');
  fs.rmSync(tmp, { recursive: true, force: true });
  const mirror = bundle && bundle.canvas && bundle.canvas.dir;
  if (mirror && fs.existsSync(mirror)) copyDir(mirror, tmp); else fs.mkdirSync(path.join(tmp, 'project'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'project'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'project', file), text);
  for (const u of uploads) {
    if (!u.file) continue;
    const src = path.join(newImgDir, u.file);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, 'project', u.placeholder));
  }
  return tmp;
}

// walks a check render: elements are keyed by data-fb (their number in the source the snapshot came from)
async function walkBoard(browser, root, file, vw, vh) {
  const b = await openBoard(browser, root, file, vw, vh);
  try {
    await b.page.addScriptTag({ content: WALK_JS });
    return (await b.page.evaluate((o) => window.__fbWalk(o), { file, name: 'Check', keyAttr: 'data-fb' })).root;
  } finally { await b.close(); }
}

// The canvas lays text out in flow: a block that gets taller pushes what follows down. Figma keeps every layer where
// it is, so the same edit there grows the text over whatever sits below it. Name the blocks that grew and the shift
// they caused, so a large pixel diff reads as layout rather than a broken patch.
// Layers inside a frame Figma lays out itself (auto layout) moved in Figma too, so they are left out of the count.
function reflowNote(canvas, figma, snapshot, file) {
  const laidOut = new Set();
  const byKey = (root) => {
    const m = new Map();
    (function rec(n, al) {
      if (n.tpl != null) { const k = keyOf(n, file); if (!m.has(k)) m.set(k, n); if (al && !n.abs) laidOut.add(k); }
      (n.kids || []).forEach((c) => rec(c, al || !!n.lay));
    })(root, false);
    return m;
  };
  const cv = byKey(canvas), fg = byKey(figma), sn = byKey(snapshot);
  const grew = [];
  for (const [k, n] of cv) {
    const s = sn.get(k);
    if (n.t === 'T' && s && n.h - s.h > 2) {
      const lhOf = (x) => Math.max(0, ...(x.runs || []).map((r) => r.lh || 0));
      const lines = (x) => (lhOf(x) ? Math.round(x.h / lhOf(x)) : 0);
      const more = lines(n) - lines(s);
      const why = more > 0 ? `${more} more line${more > 1 ? 's' : ''}` : 'bigger text';
      grew.push({ y: n.y, d: n.h - s.h, what: `"${n.chars.slice(0, 28)}${n.chars.length > 28 ? '…' : ''}" (${why}, +${Math.round(n.h - s.h)}px)` });
    }
  }
  const shifts = new Map();
  for (const [k, n] of cv) {
    const f = fg.get(k);
    if (!f || laidOut.has(k) || Math.abs(n.h - f.h) > 2) continue;
    const dy = Math.round(n.y - f.y);
    if (Math.abs(dy) > 2) shifts.set(dy, (shifts.get(dy) || 0) + 1);
  }
  if (!shifts.size) return null;
  const [dy, count] = [...shifts].sort((a, b) => b[1] - a[1])[0];
  // layers hidden in Figma leave a gap there; on the canvas they are display:none and the layout closes up
  const hid = [];
  const firstText = (n) => (n.t === 'T' ? n.chars : (n.kids || []).map(firstText).find(Boolean));
  for (const [k, f] of fg) {
    if (f.visible !== false || !sn.has(k)) continue;
    const t = firstText(sn.get(k));
    hid.push(t ? `the "${t.slice(0, 28)}" ${f.t === 'T' ? 'text' : 'block'}` : f.name || 'a layer');
  }
  // layers deleted in Figma leave a gap there; on the canvas the element is gone and what follows moves up
  const gone = [];
  (function rec(n, parentGone) {
    const k = n.tpl != null ? keyOf(n, file) : null;
    const lost = k && !fg.has(k) && n.role !== 'bgimg' && n.role !== 'clip';
    if (lost && !parentGone) { const t = firstText(n); gone.push(t ? `the "${t.slice(0, 28)}" ${n.t === 'T' ? 'text' : 'block'}` : n.name || 'a layer'); }
    (n.kids || []).forEach((c) => rec(c, parentGone || lost));
  })(snapshot, false);
  const causes = [...grew.sort((a, b) => a.y - b.y).slice(0, 3).map((g) => `${g.what} got taller`), ...hid.slice(0, 3).map((h) => `${h} was hidden`), ...gone.slice(0, 3).map((h) => `${h} was deleted`)];
  return `Reflow: ${causes.length ? `${causes.join(', ')}, so ` : ''}${count} layer(s) sit ${Math.abs(dy)}px ${dy > 0 ? 'lower' : 'higher'} on the canvas than in Figma. ` +
    'Figma keeps every layer where it was; the canvas lays the content out again (text pushes what follows down, a hidden element ' +
    'closes its gap, a centred card re-centres). The pixel diff counts that shift, so judge the edits themselves in canvas.png.';
}

// Every area where Figma's render and the result still differ, named by its layers and sorted by cause:
//   edited      a report line is about a layer there (in it, or a container around it): check that change by eye
//   resized     a layer there was moved or resized in Figma (outside auto layout) and nothing reports it
//   layout      a layer there sits elsewhere on the canvas than when exported: the canvas laid the content out again
//   unexplained the layers agree on place and size but not on looks: a change the return didn't carry
// resized and unexplained go under Not applied, so nothing is lost without a word. Layers added in Figma have no
// element yet; the report lists them already. figma, canvas, snapshot: trees with absolute boxes (canvas and snapshot
// may be null); touched: element keys the report is about (patch.mjs).
export function sortAreas({ regions, figma, canvas, snapshot, touched, file }) {
  const out = { edited: [], resized: [], layout: [], unexplained: [] };
  const key = (n) => keyOf(n, file);
  // every element's layers by key, in order: the copies of a repeated item share a key and are matched by position
  const indexOf = (root) => {
    const m = new Map(), ord = new Map();
    if (root) (function rec(n) { if (n.tpl != null) { const l = m.get(key(n)) || []; ord.set(n, l.length); l.push(n); m.set(key(n), l); } (n.kids || []).forEach(rec); })(root);
    return { m, ord };
  };
  const F = indexOf(figma), C = indexOf(canvas), S = indexOf(snapshot);
  const twin = (n, from, to) => { const l = to.m.get(key(n)); return l && l[from.ord.get(n) || 0]; };
  // a sits apart from b. A label that hugs its words is as wide as its words in Figma and as its box in the browser:
  // its anchor (left, centre or right edge, by alignment) is what counts. Figma's text boxes are 1px wider.
  const apart = (a, b) => {
    if (!a || !b) return false;
    const hug = a.t === 'T' && (a.auto === 'WIDTH_AND_HEIGHT' || b.auto === 'WIDTH_AND_HEIGHT'), k = { CENTER: 0.5, RIGHT: 1 }[a.align] || 0;
    const dx = hug ? Math.abs((a.x + a.w * k) - (b.x + b.w * k)) : Math.max(Math.abs(a.x - b.x), Math.abs(a.w - b.w));
    return dx > 1.5 || Math.abs(a.y - b.y) > 1.5 || Math.abs(a.h - b.h) > 1.5;
  };
  const explained = (n) => (n.tpl == null ? n.role !== 'wrap' : touched ? touched.has(elementKey(n, file)) : false);
  const groups = new Map(); // areas of the same kind on the same elements read as one line
  for (const r of regions) {
    const layers = layersIn(figma, r);
    r.layers = layers.map((l) => l.name);
    const here = nodesAt(figma, r), near = nodesAt(figma, r, true), nearOnCanvas = canvas ? nodesAt(canvas, r, true) : [];
    const inFlow = (h) => { const p = h.anc[h.anc.length - 1]; return !!(p && p.lay && !h.n.abs); }; // Figma placed it
    // the canvas laid it out somewhere else than where it was exported (a Figma layer, or one on the canvas)
    const reflowed = (n, from) => n.tpl != null && apart(from === C ? n : twin(n, from, C), twin(n, from, S));
    const resized = (n, from) => n.tpl != null && apart(twin(n, from, S), from === F ? n : twin(n, from, F));
    // the layers that account for the area (the most specific first), else the ones that lie in it
    const why = (list) => list.map((h) => h.n).sort((a, b) => a.w * a.h - b.w * b.h).slice(0, 1);
    let cause;
    if ((cause = why(here.filter((h) => explained(h.n)))).length) r.kind = 'edited';
    // a layer moved or resized in Figma, in the area or reaching into it (where it is now, or on the canvas where it was)
    else if ((cause = why([...near.filter((h) => !inFlow(h) && resized(h.n, F)), ...nearOnCanvas.filter((h) => resized(h.n, C))])).length) r.kind = 'resized';
    else if ((cause = why([...near.filter((h) => reflowed(h.n, F)), ...nearOnCanvas.filter((h) => reflowed(h.n, C))])).length) r.kind = 'layout';
    else { r.kind = 'unexplained'; cause = layers.map((l) => l.node); }
    const named = cause.map((n) => ({ name: layerName(n), tpl: n.tpl, node: n }));
    const sig = r.kind + '/' + (named.map((l) => (l.tpl != null ? elementKey(l.node, file) : l.name)).sort().join(',') || `${r.x},${r.y}`);
    const g = groups.get(sig);
    if (!g) { groups.set(sig, { kind: r.kind, box: { ...r }, layers: named }); continue; }
    const b = g.box, x1 = Math.max(b.x + b.w, r.x + r.w), y1 = Math.max(b.y + b.h, r.y + r.h);
    b.x = Math.min(b.x, r.x); b.y = Math.min(b.y, r.y); b.w = x1 - b.x; b.h = y1 - b.y;
    for (const l of named) if (!g.layers.some((k) => k.name === l.name)) g.layers.push(l);
  }
  for (const g of groups.values()) out[g.kind].push(describeArea(g.box, g.layers.slice(0, 3)));
  return out;
}

export async function applyReturn({ data, id, dir, ret, mode, live, settle = true }) {
  const outbox = path.join(data, 'outbox', id);
  let bundle = fs.existsSync(path.join(outbox, 'bundle.json')) ? JSON.parse(fs.readFileSync(path.join(outbox, 'bundle.json'), 'utf8')) : null;
  const result = path.join(dir, 'result');
  fs.rmSync(result, { recursive: true, force: true });
  fs.mkdirSync(path.join(result, 'project'), { recursive: true });
  fs.mkdirSync(path.join(result, 'upload'), { recursive: true });
  const report = { mode, applied: [], skipped: [], notes: [] };
  let file, text, tagged = null, uploads = [], board = null, touched = null, canvasTree = null;

  if (mode === 'patch') {
    if (!bundle) throw new Error(`no export snapshot for ${id}: use --mode replace`);
    // the export this frame was built from (a re-export since then keeps the old snapshot in history/)
    const snap = findSnapshot(data, id, ret);
    if (!snap) throw new Error(`STALE: this Figma frame was built from an export (${ret.exportedAt || 'unknown date'}) that is no longer kept. Export the artboard again and import it in Figma again; the edits in the old frame can't be lined up.`);
    bundle = snap.bundle;
    if (!snap.current) report.notes.push(`This frame came from an earlier export (${bundle.exportedAt}); it was matched against that export's snapshot.`);
    file = bundle.board;
    let base = snap.source;
    if (live && sha(live, 'sha256') !== bundle.srcHash) {
      // the artboard changed on the canvas since the export: line its elements up with the snapshot's and patch the live copy
      const m = remapTrees({ bundle, ret, oldText: base, newText: live });
      base = live;
      report.notes.push(`The artboard was edited on the canvas after the export (${m.added} element(s) added, ${m.removed} removed or replaced); the Figma changes were lined up with the live artboard and applied on top of those edits.`);
      if (m.gone.length) report.skipped.push(`changes to ${m.gone.slice(0, 8).join(', ')}${m.gone.length > 8 ? ' …' : ''}: those elements were removed or rewritten on the canvas after the export`);
    } else if (!live) {
      report.notes.push('No --live copy was given: the patch is on the exported source. If the artboard changed on the canvas since the export, read it again and re-run with --live.');
    }
    const { plan, src } = planPatch({ bundle, ret, sourceText: base });
    report.applied.push(...plan.report.applied); report.skipped.push(...plan.report.skipped); report.notes.push(...plan.report.notes);
    uploads = [...plan.uploads.values()].map((u) => ({ ...u, file: safeFileName((ret.newImages || {})[u.hash]) }));
    text = applyPlan(src, plan);
    tagged = applyPlan(src, plan, { tag: true });
    board = plan.board || null;
    touched = plan.touched;
    // settle: a resized element can shift in flow layout (a wider button in a centred row moves left), so render,
    // measure, and nudge it onto its Figma position. Positions are compared relative to the parent, so content that
    // moved because something above it grew (reflow) isn't pulled back. Plain moves are an exact translate: no settle.
    if (settle && plan.targets.size) {
      await withBrowser(async (browser) => {
        for (let pass = 0; pass < 3; pass++) {
          const root = stage(bundle, file, tagged, path.join(dir, 'img'), uploads);
          const tree = await walkBoard(browser, root, file, bundle.viewport.w, bundle.viewport.h);
          const at = new Map();
          (function rec(n) { if (n.tpl != null) { const k = keyOf(n, file); if (!at.has(k)) at.set(k, n); } (n.kids || []).forEach(rec); })(tree);
          let off = 0;
          for (const [tpl, { node, target }] of plan.targets) {
            const got = at.get(keyOf(node, file));
            if (!got) continue;
            const fp = target._mp && target._mp.tpl != null ? target._mp : null; // parent in the Figma tree
            const cp = fp ? at.get(keyOf(fp, file)) : null;                 // the same parent on the canvas
            const rx = cp ? (target.x - fp.x) - (got.x - cp.x) : target.x - got.x;
            const ry = cp ? (target.y - fp.y) - (got.y - cp.y) : target.y - got.y;
            if (near(rx, 0) && near(ry, 0)) continue;
            off++;
            const m = plan.moves.get(tpl) || { dx: 0, dy: 0, node, target };
            m.dx += rx; m.dy += ry; plan.moves.set(tpl, m);
          }
          if (!off) break;
          text = applyPlan(src, plan);
          tagged = applyPlan(src, plan, { tag: true });
          if (pass === 2) report.notes.push(`${off} element(s) still sit off their Figma position after 3 layout passes`);
        }
      });
    }
  } else {
    // replace: the whole artboard rebuilt from the Figma frame (absolute layout)
    const imgmap = {};
    for (const [h, u] of Object.entries(ret.imgmap || {})) if (safeImageUrl(u)) imgmap[h] = u;
    const up = new Map();
    const ctx = makeCtx({ blobUrl: (p) => {
      if (!p.hash) return p.src || '';
      if (imgmap[p.hash]) return imgmap[p.hash];
      if (!up.has(p.hash)) up.set(p.hash, { hash: p.hash, placeholder: `__FB_UPLOAD_${cleanHash(p.hash)}__`, file: safeFileName((ret.newImages || {})[p.hash]) });
      return up.get(p.hash).placeholder;
    } });
    const name = (ret.frameName || 'Figma').replace(/[^A-Za-z0-9_.-]+/g, '');
    file = bundle ? bundle.board : `${/^[A-Za-z0-9_]/.test(name) ? name : 'F' + name}.dc.html`;
    // the plugin sends an icon's SVG markup back only when it changed: the others come from the export
    if (bundle) {
      const svgs = new Map();
      (function rec(n) { if (n.t === 'S' && n.svg) svgs.set(keyOf(n, bundle.board), n.svg); (n.kids || []).forEach(rec); })(bundle.root);
      (function rec(n) { if (n.t === 'S' && !n.svg && n.tpl != null) n.svg = svgs.get(keyOf(n, bundle.board)); (n.kids || []).forEach(rec); })(ret.root);
    }
    text = boardHtml(ret.root, ctx, { title: ret.frameName });
    uploads = [...up.values()];
    board = { w: Math.round(ret.root.w), h: Math.round(ret.root.h) };
    report.applied.push(`rebuilt ${file} from the Figma frame "${ret.frameName}" (${board.w}×${board.h}, absolute layout)`);
    if (bundle) report.notes.push('Replace mode drops the artboard\'s flex/grid layout, classes, tweaks and logic: everything becomes absolutely positioned.');
  }

  fs.mkdirSync(path.dirname(path.join(result, 'project', file)), { recursive: true });
  fs.writeFileSync(path.join(result, 'project', file), text);
  for (const u of uploads) {
    if (!u.file) { report.skipped.push(`image ${cleanHash(u.hash).slice(0, 8)} was not sent by Figma`); continue; }
    u.name = `fb-${cleanHash(u.hash).slice(0, 12)}${path.extname(u.file)}`;
    fs.copyFileSync(path.join(dir, 'img', u.file), path.join(result, 'upload', u.name));
  }

  // visual check against Figma's own render of the frame
  let check = null;
  const figPng = path.join(dir, 'figma.png');
  await withBrowser(async (browser) => {
    const root = stage(bundle, file, tagged || text, path.join(dir, 'img'), uploads);
    const vw = bundle ? bundle.viewport.w : board.w, vh = bundle ? bundle.viewport.h : board.h;
    const b = await openBoard(browser, root, file, vw, vh);
    await shootBoard(b.page, path.join(result, 'canvas.png'));
    if (b.errors.length) report.notes.push('render: ' + b.errors.slice(0, 5).join('; '));
    if (mode === 'patch') {
      await b.page.addScriptTag({ content: WALK_JS });
      const tree = (await b.page.evaluate((o) => window.__fbWalk(o), { file, name: 'Check', keyAttr: 'data-fb' })).root;
      canvasTree = tree;
      const note = reflowNote(tree, ret.root, bundle.root, file);
      if (note) report.notes.push(note);
    }
    await b.close();
    if (fs.existsSync(figPng)) check = await diffPng(browser, figPng, path.join(result, 'canvas.png'), path.join(result, 'diff.png'));
  });
  fs.rmSync(path.join(dir, 'stage'), { recursive: true, force: true });

  if (check) {
    const sorted = sortAreas({ regions: check.regions, figma: ret.root, canvas: canvasTree, snapshot: bundle && mode === 'patch' ? bundle.root : null, touched, file });
    for (const a of sorted.edited) report.notes.push(`Check by eye: ${a} still differs from Figma after the change listed for it.`);
    for (const a of sorted.resized) report.skipped.push(`${a}: moved or resized in Figma, but nothing in this return carries it (a change the tool doesn't read yet?). Make it on the canvas.`);
    for (const a of sorted.unexplained) report.skipped.push(`Figma and the canvas still differ at ${a}, and nothing in this return explains it (a change the tool doesn't read yet?). Compare figma.png and canvas.png there and make the change on the canvas.`);
    if (sorted.layout.length) report.notes.push(`Layout: ${sorted.layout.length} area(s) differ because layers there sit elsewhere on the canvas than in Figma (the canvas laid the content out again): ${sorted.layout.slice(0, 4).join('; ')}${sorted.layout.length > 4 ? ' …' : ''}.`);
  }

  const manifest = { id, mode, board: file, files: [`project/${file}`], uploads: uploads.filter((u) => u.name).map(({ hash, name, placeholder }) => ({ hash, name, placeholder })),
    canvasBoard: board, check, canvas: (bundle && bundle.canvas) || ret.canvas || null, srcHash: bundle ? bundle.srcHash : null };
  fs.writeFileSync(path.join(result, 'result.json'), JSON.stringify(manifest, null, 1));
  const md = [`# ${file} back from Figma (${mode})`, '',
    check ? `Visual check vs Figma's render: ${check.over}% of pixels differ (mean ${check.mean}/255)${check.sizeMatch ? '' : `, sizes ${check.sizeA.join('x')} vs ${check.sizeB.join('x')}`}; ${check.regions.length ? `${check.regions.length} area(s) differ, each listed below` : 'no area differs beyond font rendering'}. diff.png shows where.` : '', '',
    '## Applied', ...report.applied.map((s) => `- ${s}`), '', '## Not applied', ...(report.skipped.length ? report.skipped.map((s) => `- ${s}`) : ['- nothing']), '',
    ...(report.notes.length ? ['## Notes', ...report.notes.map((s) => `- ${s}`)] : [])].join('\n');
  fs.writeFileSync(path.join(result, 'report.md'), md);
  return { result, board: file, mode, applied: report.applied.length, skipped: report.skipped, notes: report.notes, uploads: manifest.uploads, check, canvasBoard: board };
}

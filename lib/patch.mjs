// Figma return -> minimal edits on the artboard's own source ("patch" mode).
// Compares the frame that came back from Figma with the snapshot taken at export, layer by layer (matched by the
// runtime's template index), and writes only what changed onto the matching element: inline styles (what the
// canvas properties panel edits too), text splices, swapped images and icons, removed elements, and new layers
// as absolutely positioned children. Layout, classes, tweaks, components and logic stay as they were.
import { parseSource, attr, textMap, rawChars, anonSegment, splice } from './source.mjs';
import { backgroundCss, radiusCss, strokeCss, effectsCss, textShadowCss, runCss, styleString, parseStyle, escAttr, escHtml, rgba, pxv, r2 } from './css.mjs';
import { nodeHtml, makeCtx, ALIGN_CSS, JUSTIFY_CSS, ALIGN_ITEMS_CSS, trackCss } from './fig2html.mjs';
import { cleanSvg, safeImageUrl, cleanHash } from './sanitize.mjs';

const TOL = 0.75;
const near = (a, b, t = TOL) => Math.abs((a || 0) - (b || 0)) <= t;
const colEq = (a, b) => (!a && !b) || (a && b && [0, 1, 2].every((i) => Math.abs(a[i] - b[i]) <= 1) && Math.abs((a[3] ?? 1) - (b[3] ?? 1)) <= 0.01);

export const keyOf = (n, board) => `${n.file || board}|${n.tpl}|${n.role || ''}|${n.idx ?? ''}`;
// the element a layer belongs to (its text, image and box layers share it): what the return check matches against
export const elementKey = (n, board) => `${n.file || board}|${n.tpl}`;

function index(root, board) {
  const map = new Map(), fresh = [];
  (function rec(n, mappedParent, parent) {
    const mapped = n.tpl != null;
    if (mapped) {
      const k = keyOf(n, board);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(n);
      n._mp = mappedParent;
    } else if (n.role !== 'board' && n.t !== 'G' && n.role !== 'wrap' && parent) {
      fresh.push({ node: n, mappedParent }); // a layer added in Figma
      n._fresh = true;
    }
    n._parent = parent;
    const nextParent = mapped ? n : n.role === 'board' ? n : mappedParent;
    for (const k of n.kids || []) rec(k, n._fresh && !mapped ? mappedParent : nextParent, n);
  })(root, null, null);
  // only the topmost new layer of a new subtree is inserted (it carries its children)
  return { map, fresh: fresh.filter((f) => !hasFreshAncestor(f.node)) };
}
function hasFreshAncestor(n) { for (let p = n._parent; p; p = p._parent) if (p._fresh) return true; return false; }

// ---------------------------------------------------------------- comparisons
function paintsEq(a, b, imgOrigA, imgOrigB) {
  a = (a || []).filter((p) => p.visible !== false); b = (b || []).filter((p) => p.visible !== false);
  if (a.length !== b.length) return false;
  return a.every((p, i) => {
    const q = b[i];
    if (p.type !== q.type) return false;
    if (p.type === 'SOLID') return colEq(p.col, q.col);
    if (p.type === 'IMAGE') return imgOrigA(p) === imgOrigB(q) && (p.fit || 'FILL') === (q.fit || 'FILL');
    if (p.stops.length !== q.stops.length) return false;
    if (p.type === 'GRADIENT_LINEAR' && !near(((p.angle - q.angle) % 360 + 540) % 360 - 180, 0, 1)) return false;
    return p.stops.every((s, k) => near(s.pos, q.stops[k].pos, 0.01) && colEq(s.col, q.stops[k].col));
  });
}
const strokeEq = (a, b) => (!a && !b) || (a && b && colEq(a.col, b.col) && (a.w == null) === (b.w == null) &&
  (a.w != null ? near(a.w, b.w, 0.1) : a.sides.every((v, i) => near(v, b.sides[i], 0.1))) && (a.dash || null) === (b.dash || null));
const radiusEq = (a, b) => { a = a || [0, 0, 0, 0]; b = b || [0, 0, 0, 0]; return a.every((v, i) => near(v, b[i], 0.5)); };
const fxEq = (a, b) => {
  a = a || []; b = b || [];
  if (a.length !== b.length) return false;
  return a.every((e, i) => { const f = b[i]; return e.type === f.type && near(e.blur, f.blur, 0.5) && near(e.x, f.x, 0.5) && near(e.y, f.y, 0.5) && near(e.spread, f.spread, 0.5) && (!e.col || colEq(e.col, f.col)); });
};

const LAYOUT_NAME = { H: 'a row', V: 'a column', GRID: 'a grid' };
const SELF_CSS = { MIN: 'flex-start', CENTER: 'center', MAX: 'flex-end', BASELINE: 'baseline' };
const STYLE_KEYS = ['fam', 'wt', 'it', 'size', 'lh', 'ls', 'col', 'deco', 'tcase'];
function runAt(runs, i) { for (const r of runs) if (i >= r.s && i < r.e) return r; return runs[runs.length - 1]; }
function styleEq(k, a, b, subs, wsubs = {}) {
  if (k === 'fam') return a.fam === b.fam || subs[a.fam] === b.fam;
  // Figma showed a weight the family lacks with the nearest style it has: coming back at that weight is no change
  if (k === 'wt') return a.wt === b.wt || wsubs[`${a.fam}|${a.wt || 400}`] === b.wt;
  if (k === 'col') return colEq(a.col, b.col);
  if (k === 'size') return near(a.size, b.size, 0.05);
  if (k === 'lh') {
    if (a.lh == null || b.lh == null) return a.lh == null && b.lh == null;
    if (a.lhr && b.lhr) return near(a.lhr, b.lhr, 0.005); // still a multiple of the size: CSS scales it the same way
    if (a.lhr) return near(b.lh, a.lhr * b.size, 0.1); // what CSS will compute at the (new) size
    return near(a.lh, b.lh, 0.1);
  }
  if (k === 'ls') return near(a.ls, b.ls, 0.05);
  if (k === 'it') return !!a.it === !!b.it;
  if (k === 'deco') return (a.deco || 'NONE') === (b.deco || 'NONE');
  if (k === 'tcase') return (a.tcase || 'ORIGINAL') === (b.tcase || 'ORIGINAL');
  return a[k] === b[k];
}
const runDecl = (r, keys) => {
  const full = runCss(r, null);
  const pick = { fam: 'font-family', wt: 'font-weight', it: 'font-style', size: 'font-size', lh: 'line-height', ls: 'letter-spacing', col: 'color', deco: 'text-decoration', tcase: 'text-transform' };
  const out = {};
  for (const k of keys) out[pick[k]] = full[pick[k]];
  return out;
};

// ---------------------------------------------------------------- the plan
export function planPatch({ bundle, ret, sourceText }) {
  const board = bundle.board;
  const src = parseSource(sourceText);
  const snap = index(bundle.root, board);
  const back = index(ret.root, board);
  // elements that also draw a background image at its own size (a bgimg layer): their `background` shorthand must stay
  const bgOwners = new Set();
  for (const [, list] of snap.map) for (const n of list) if (n.role === 'bgimg') bgOwners.add(n.tpl);
  const subs = ret.subs || {}, wsubs = ret.wsubs || {};
  // image references come back from Figma: keep only canvas uploads and plain files (never markup or script)
  const imgmap = {};
  for (const [h, u] of Object.entries(ret.imgmap || {})) if (safeImageUrl(u)) imgmap[h] = u;
  // touched: the elements a report line is about (applied or not), so the visual check can tell an area that differs
  // because of a listed change from one nothing in the report explains
  const plan = { styles: new Map(), edits: [], rules: [], uploads: new Map(), moves: new Map(), reorders: [], report: { applied: [], skipped: [], notes: [] }, targets: new Map(), touched: new Set() };
  let cur = null; // the element being compared
  const say = (kind, msg) => { plan.report[kind].push(msg); if (cur) plan.touched.add(cur); };
  const setStyle = (tpl, decl, why) => {
    plan.touched.add(elementKey({ tpl }, board));
    if (!plan.styles.has(tpl)) plan.styles.set(tpl, {});
    Object.assign(plan.styles.get(tpl), decl);
    if (why) say('applied', why);
  };
  const el = (tpl) => src.els[tpl];
  const label = (n) => `${n.name || n.tag || 'layer'}${n.tag ? ` <${n.tag}>` : ''}`;
  const uploadUrl = (hash) => {
    if (imgmap[hash]) return imgmap[hash];
    if (!plan.uploads.has(hash)) plan.uploads.set(hash, { hash, placeholder: `__FB_UPLOAD_${cleanHash(hash)}__` });
    return plan.uploads.get(hash).placeholder;
  };
  const origA = (p) => p.src || p.key; // snapshot paint -> its source url
  const origB = (p) => (p.hash ? imgmap[p.hash] || 'new:' + p.hash : p.src); // returned paint -> source url or new

  // sanity: the source still numbers the same way the render did
  let mismatched = 0;
  for (const [k, list] of snap.map) {
    const n = list[0];
    if ((n.file || board) !== board || !n.tag) continue;
    const e = el(n.tpl);
    if (!e || e.name !== n.tag) mismatched++;
  }
  if (mismatched) throw new Error(`the source and the render disagree on ${mismatched} element(s): export again before patching`);

  const handled = new Set();
  for (const [k, list] of snap.map) {
    const s = list[0];
    cur = elementKey(s, board);
    const rl = back.map.get(k) || [];
    const own = (s.file || board) === board;
    if (list.length > 1 || rl.length > 1) {
      // a repeated element (<sc-for>): only a change made the same way to every copy can go back to the template
      const changed = rl.length !== list.length || rl.some((r, i) => JSON.stringify(strip(r)) !== JSON.stringify(strip(list[i])));
      if (changed) say('skipped', `${label(s)}: a repeated item (${list.length} copies) was changed in Figma; repeated items come from one template, so change it on the canvas or ask Claude`);
      continue;
    }
    const r = rl[0];
    if (!own) { if (!r || changedAtAll(s, r)) say('skipped', `${label(s)}: lives in the component ${s.file}; component edits are not applied from another artboard`); continue; }
    const e = el(s.tpl);
    if (!r) { handled.add(k); deleteNode(s, e); continue; }
    diffNode(s, r, e);
  }
  cur = null;

  function changedAtAll(s, r) { return JSON.stringify(strip(s)) !== JSON.stringify(strip(r)); }
  function strip(n) {
    const o = {};
    for (const key of ['x', 'y', 'w', 'h', 'chars', 'op', 'visible']) o[key] = typeof n[key] === 'number' ? Math.round(n[key]) : n[key];
    o.fill = (n.fill || []).length; o.runs = (n.runs || []).length;
    return o;
  }

  function deleteNode(s, e) {
    if (s.role === 'bgimg' || s.role === 'clip') {
      if (s._mp && !back.map.has(keyOf(s._mp, board))) return; // the whole element went
      const owner = label(s._mp || s);
      if (s.role === 'clip') setStyle(s.tpl, { background: 'none' }, `removed the fill of ${owner} (its clip-path shape was deleted)`);
      else if (s.layers === 1) setStyle(s.tpl, { 'background-image': 'none' }, `removed the background image of ${owner}`);
      else say('skipped', `${owner}: one image of a layered background was deleted; change it on the canvas`);
      return;
    }
    if (s.role === 'text' || s.role === 'anon') {
      // the box survives when only its text was deleted
      const boxKey = keyOf({ ...s, role: 'box', idx: undefined }, board);
      const boxGone = snap.map.has(boxKey) && !back.map.has(boxKey);
      if (boxGone) return;
      if (s.role === 'anon') {
        const seg = anonSegment(e, s.idx, src.text);
        if (seg) { plan.edits.push({ start: seg.start, end: seg.end, text: ' ' }); say('applied', `removed the text "${s.chars.slice(0, 40)}" from ${label(s)}`); }
        return;
      }
      if (snap.map.has(boxKey)) { plan.edits.push({ start: e.contentStart, end: e.contentEnd, text: '' }); say('applied', `emptied ${label(s)}`); return; }
    }
    plan.edits.push({ start: e.start, end: e.end, text: '' });
    say('applied', `removed ${label(s)}`);
  }

  function parentDelta(s) {
    const p = s._mp;
    if (!p || p.role === 'board') return [0, 0];
    const rp = (back.map.get(keyOf(p, board)) || [])[0];
    if (!rp) return [0, 0];
    return [rp.x - p.x, rp.y - p.y];
  }

  // a background image drawn at its own size (role bgimg): moves and resizes become background-position/-size
  function diffBgImage(s, r) {
    const owner = s._mp, ol = label(owner || s);
    const rp = owner ? (back.map.get(keyOf(owner, board)) || [])[0] : null;
    if (!rp) return;
    if (r.visible === false) {
      if (s.layers === 1) setStyle(s.tpl, { 'background-image': 'none' }, `removed the background image of ${ol}`);
      else say('skipped', `${ol}: one image of a layered background was hidden; change it on the canvas`);
      return;
    }
    const [pdx, pdy] = parentDelta(s);
    const moved = !near(r.x - s.x - pdx, 0) || !near(r.y - s.y - pdy, 0);
    const sized = !near(s.w, r.w) || !near(s.h, r.h);
    const a = (s.fill || [])[0] || {}, b = (r.fill || []).find((p) => p.type === 'IMAGE');
    const swapped = b && origA(a) !== origB(b);
    if (!near(s.op ?? 1, r.op ?? 1, 0.01)) say('skipped', `${ol}: a background image has no opacity of its own in CSS; fade the element, or change the image`);
    if (!moved && !sized && !swapped) return;
    if (s.layers !== 1) { say('skipped', `${ol}: an image of a layered background changed; change it on the canvas`); return; }
    if (moved || sized) {
      const bw = owner.bw || [0, 0, 0, 0];
      const d = { 'background-position': `${pxv(r.x - rp.x - bw[3])} ${pxv(r.y - rp.y - bw[0])}` };
      if (sized) d['background-size'] = `${pxv(r.w)} ${pxv(r.h)}`;
      setStyle(s.tpl, d, `${moved && sized ? 'moved and resized' : moved ? 'moved' : 'resized'} the background image of ${ol}`);
    }
    if (swapped) {
      const cls = `fb-bg-${s.tpl}`;
      plan.rules.push(`.${cls} { background-image: url(${uploadUrl(b.hash)}) !important; }`);
      addClass(el(s.tpl), cls);
      say('applied', `swapped the background image of ${ol}${plan.uploads.has(b.hash) ? ' (new image, uploaded on return)' : ''}`);
    }
  }

  // the clip-path shape of an element (role clip): its paint is the element's background
  function diffClip(s, r) {
    const ol = label(s._mp || s);
    if (r.visible === false) { setStyle(s.tpl, { visibility: 'hidden' }, `hid ${ol}`); return; }
    const [pdx, pdy] = parentDelta(s);
    if (r.changed || !near(r.x - s.x - pdx, 0) || !near(r.y - s.y - pdy, 0) || !near(s.w, r.w) || !near(s.h, r.h))
      say('skipped', `${ol}: its shape comes from a CSS clip-path; move or resize the element itself, or change the shape on the canvas`);
    if (!near(s.op ?? 1, r.op ?? 1, 0.01)) setStyle(s.tpl, { opacity: r2(r.op ?? 1) }, `opacity of ${ol} → ${r2(r.op ?? 1)}`);
    if (!paintsEq(s.fill, r.fill, origA, origB)) {
      if ((r.fill || []).some((p) => p.type === 'IMAGE')) { say('skipped', `${ol}: an image fill on a clip-path shape; change it on the canvas`); return; }
      const decl = (r.fill || []).length ? backgroundCss(r.fill, r.w, r.h) : {};
      setStyle(s.tpl, { background: 'none', ...decl }, decl.background ? `fill of ${ol} → ${decl.background}` : `fill of ${ol} changed`);
    }
  }

  function diffNode(s, r, e) {
    if (s.role === 'bgimg') return diffBgImage(s, r);
    if (s.role === 'clip') return diffClip(s, r);
    if (r.visible === false) { setStyle(s.tpl, { display: 'none' }, `hid ${label(s)}`); return; }
    // text nodes were built 1px wider (and shifted for centred/right text) so Figma wraps like the browser; a hugging
    // text the designer gave a fixed width wraps in Figma the same way, so its new width maps back 1px narrower too
    const fixedNow = s.t === 'T' && s.auto === 'WIDTH_AND_HEIGHT' && !!r.auto && r.auto !== 'WIDTH_AND_HEIGHT';
    if (s.t === 'T' && (s.auto !== 'WIDTH_AND_HEIGHT' || fixedNow)) {
      r = { ...r, w: r.w - 1, x: r.x + (s.align === 'CENTER' ? 0.5 : s.align === 'RIGHT' ? 1 : 0) };
    }
    // hugging text was placed at the centre or right edge of its browser box: compare that anchor, so a label that
    // grew or shrank in Figma (it grows from its alignment) doesn't count as moved
    if (s.t === 'T' && s.auto === 'WIDTH_AND_HEIGHT' && !fixedNow && (s.align === 'CENTER' || s.align === 'RIGHT')) {
      r = { ...r, x: s.align === 'CENTER' ? r.x + r.w / 2 - s.w / 2 : r.x + r.w - s.w };
    }
    const [pdx, pdy] = parentDelta(s);
    const dx = r.x - s.x - pdx, dy = r.y - s.y - pdy;
    const textInBox = s.role === 'text' && !s.eb; // text that sits in a box frame of the same element
    // in a frame Figma lays out (auto layout as built, still on), a child's place comes from the layout: no move
    const fp = flowParent(r);
    if (fp) diffSizing(s, r, fp);
    else if (!near(dx, 0) || !near(dy, 0)) {
      if (textInBox) say('skipped', `${label(s)}: text moved inside its box; move the box instead, or change the padding on the canvas`);
      else if (s.role === 'anon') say('skipped', `${label(s)}: a bare text run moved; it can only move with its container`);
      else { plan.moves.set(s.tpl, { dx, dy, node: s, target: r }); say('applied', `moved ${label(s)} by ${r2(dx)}, ${r2(dy)}`); }
    }
    if ((s.rot || 0) !== (r.rot || 0) && !near(s.rot || 0, r.rot || 0, 0.2)) setStyle(s.tpl, { rotate: `${r2((r.rot || 0) - (s.rot || 0))}deg` }, `rotated ${label(s)}`);
    if (!near(s.op ?? 1, r.op ?? 1, 0.01)) setStyle(s.tpl, { opacity: r2(r.op ?? 1) }, `opacity of ${label(s)} → ${r2(r.op ?? 1)}`);
    if ((s.blend || 'NORMAL') !== (r.blend || 'NORMAL')) {
      // Figma's blend modes are CSS's mix-blend-mode, except the linear ones: linear dodge is plus-lighter, linear burn has none
      const mode = { NORMAL: 'normal', LINEAR_DODGE: 'plus-lighter' }[r.blend || 'NORMAL'] || (r.blend === 'LINEAR_BURN' ? null : r.blend.toLowerCase().replace(/_/g, '-'));
      if (mode) setStyle(s.tpl, { 'mix-blend-mode': mode }, `blend mode of ${label(s)} → ${mode}`);
      else say('skipped', `${label(s)}: the blend mode Linear burn has no CSS match; pick another on the canvas`);
    }

    if (s.t === 'T') return diffText(s, r, e);
    if (s.t === 'S') {
      if (r.changed && r.svg) { replaceSvg(s, r, e); }
      else if (!near(s.w, r.w) || !near(s.h, r.h)) setStyle(s.tpl, { width: pxv(r.w), height: pxv(r.h) }, `resized icon ${label(s)}`);
      return;
    }
    // boxes and images: size (an axis that hugs its content or fills its parent follows the layout instead)
    if (r.lay || r.alb) { diffLayout(s, r); diffOrder(s, r); }
    const sizing = r.lay ? r.lay.sz : r.sz;
    const free = (axis) => !sizing || sizing[axis] === 'FIXED' && (!fp || !r.szb || r.szb[axis] === 'FIXED');
    if ((!near(s.w, r.w) && free(0)) || (!near(s.h, r.h) && free(1))) {
      const d = {};
      if (!near(s.w, r.w) && free(0)) d.width = pxv(r.w);
      if (!near(s.h, r.h) && free(1)) d.height = pxv(r.h);
      if (s.cbx) d['box-sizing'] = 'border-box';
      if (s.fi) d.flex = 'none';
      setStyle(s.tpl, d, `resized ${label(s)} to ${r2(r.w)}×${r2(r.h)}`);
      if (!fp) plan.targets.set(s.tpl, { node: s, target: r });
    }
    if (s.t === 'I') {
      const a = (s.fill || [])[0] || {}, b = (r.fill || []).find((p) => p.type === 'IMAGE');
      if (b && origA(a) !== origB(b)) {
        const url = uploadUrl(b.hash);
        const src0 = attr(e, 'src');
        if (src0) plan.edits.push({ start: src0.vStart, end: src0.vEnd, text: escAttr(url) });
        else plan.edits.push({ start: e.startEnd - 1, end: e.startEnd - 1, text: ` src="${escAttr(url)}"` });
        const ss = attr(e, 'srcset'); if (ss) plan.edits.push({ start: ss.start, end: ss.end, text: '' });
        // the new picture fills the same box as in Figma, whatever its own proportions
        setStyle(s.tpl, { 'aspect-ratio': `${r2(r.w)} / ${r2(r.h)}`, 'object-fit': { FILL: 'cover', FIT: 'contain', STRETCH: 'fill', TILE: 'none' }[b.fit] || 'cover' });
        say('applied', `swapped the image in ${label(s)}${plan.uploads.has(b.hash) ? ' (new image, uploaded on return)' : ''}`);
      } else if (b && a.fit && b.fit !== a.fit) setStyle(s.tpl, { 'object-fit': { FILL: 'cover', FIT: 'contain', STRETCH: 'fill', TILE: 'none' }[b.fit] }, `image fit of ${label(s)} → ${b.fit}`);
    } else if ((s.fill || []).some((p) => p.nine) && !paintsEq(s.fill, r.fill, origA, origB)) {
      say('skipped', `${label(s)}: a 9-slice picture (a CSS border-image or mask-box-image); change its picture or colour on the canvas`);
    } else if ((s.fill || []).some((p) => p.tint) && !paintsEq(s.fill, r.fill, origA, origB)) {
      say('skipped', `${label(s)}: a tinted icon (a CSS mask); change its picture or colour on the canvas`);
    } else if (!paintsEq(s.fill, r.fill, origA, origB) && bgOwners.has(s.tpl)) {
      // the element also draws an image layer: change only its colour, so the image stays
      const f = r.fill || [];
      if (f.length <= 1 && f.every((p) => p.type === 'SOLID')) {
        const c = f.length ? backgroundCss(f, r.w, r.h).background : 'transparent';
        setStyle(s.tpl, { 'background-color': c }, `background colour of ${label(s)} → ${c}`);
      } else say('skipped', `${label(s)}: its background also draws an image; only a plain colour can be changed from Figma`);
    } else if (!paintsEq(s.fill, r.fill, origA, origB)) {
      const imgs = (r.fill || []).filter((p) => p.type === 'IMAGE');
      const decl = (r.fill || []).length ? backgroundCss(r.fill, r.w, r.h) : { background: 'none' };
      if (imgs.length) {
        const cls = `fb-bg-${s.tpl}`;
        const layers = imgs.map((p) => `url(${uploadUrl(p.hash)}) center / ${p.fit === 'FIT' ? 'contain' : p.fit === 'STRETCH' ? '100% 100%' : 'cover'} no-repeat`).reverse();
        plan.rules.push(`.${cls} { background-image: ${layers.join(', ')}${decl['background-image'] ? ', ' + decl['background-image'] : ''} !important; }`);
        addClass(e, cls);
        delete decl['background-image'];
      }
      if (decl.background && /gradient|url/.test(decl.background) === false && Object.keys(decl).length === 1) setStyle(s.tpl, decl, `background of ${label(s)} → ${decl.background}`);
      else setStyle(s.tpl, Object.keys(decl).length ? { background: 'none', ...decl } : { background: 'none' }, `background of ${label(s)} changed`);
    }
    if (!strokeEq(s.stroke, r.stroke)) setStyle(s.tpl, r.stroke ? strokeCss(r.stroke) : { border: 'none' }, `border of ${label(s)} changed`);
    if (!radiusEq(s.radius, r.radius)) setStyle(s.tpl, r.radius ? radiusCss(r.radius) : { 'border-radius': '0' }, `corners of ${label(s)} → ${(r.radius || [0]).map(r2).join('/')}`);
    if (!fxEq(s.fx, r.fx)) {
      const d = effectsCss(r.fx);
      if (!d['box-shadow'] && (s.fx || []).some((f) => /SHADOW/.test(f.type))) d['box-shadow'] = 'none';
      if (!d.filter && (s.fx || []).some((f) => f.type === 'LAYER_BLUR')) d.filter = 'none';
      if (!d['backdrop-filter'] && (s.fx || []).some((f) => f.type === 'BACKGROUND_BLUR')) d['backdrop-filter'] = 'none';
      setStyle(s.tpl, d, `shadows/effects of ${label(s)} changed`);
    }
    if (!!s.clip !== !!r.clip) setStyle(s.tpl, { overflow: r.clip ? 'hidden' : 'visible' }, `clipping of ${label(s)} → ${r.clip ? 'on' : 'off'}`);
  }

  // ---------------------------------------------------------------- auto layout
  // the frame a child flows in: auto layout as the plugin built it (alb), still on in Figma (lay); free children excluded
  function flowParent(r) {
    let p = r._parent;
    while (p && p.t === 'G') p = p._parent;
    return p && p.lay && p.alb && !r.abs ? p : null;
  }
  function snapOf(r) { return (snap.map.get(keyOf(r, board)) || [])[0] || null; }

  // padding, spacing, alignment, direction and grid tracks changed in Figma: the same properties on the element
  function diffLayout(s, r) {
    const a = r.alb, b = r.lay, L = label(s);
    if (!a && b) { say('skipped', `${L}: auto layout was added in Figma; the canvas keeps its own layout, with the children placed where Figma shows them`); return; }
    if (a && !b) { say('notes', `${L}: auto layout was turned off in Figma; its children were placed where Figma shows them`); return; }
    if (!a || !b) return;
    const al = s.al || {}, kind = al.kind, css = al.css || {};
    const out = {};
    if (a.mode !== b.mode) {
      if (kind === 'flex' && a.mode !== 'GRID' && b.mode !== 'GRID') out['flex-direction'] = b.mode === 'H' ? 'row' : 'column';
      else { say('skipped', `${L}: its auto layout changed from ${LAYOUT_NAME[a.mode]} to ${LAYOUT_NAME[b.mode]}; change the layout on the canvas`); return; }
    }
    if ((a.pad || []).some((v, i) => !near(v, b.pad[i], 0.5))) {
      if (css.pad) out.padding = css.pad.map((v, i) => pxv(Math.max(0, v + b.pad[i] - a.pad[i]))).join(' ');
    }
    if (b.mode === 'GRID') {
      const ga = a.grid || {}, gb = b.grid || {};
      if (!near(ga.cg, gb.cg, 0.5)) out['column-gap'] = pxv(Math.max(0, (css.gap ?? ga.cg) + gb.cg - ga.cg));
      if (!near(ga.rg, gb.rg, 0.5)) out['row-gap'] = pxv(Math.max(0, (css.rgap ?? ga.rg) + gb.rg - ga.rg));
      const tr = (list) => JSON.stringify((list || []).map((t) => [t.t, t.t === 'HUG' ? 0 : Math.round(t.v || 0)]));
      if (tr(ga.cols) !== tr(gb.cols)) out['grid-template-columns'] = gb.cols.map(trackCss).join(' ');
      if (tr(ga.rows) !== tr(gb.rows)) out['grid-template-rows'] = gb.rows.map(trackCss).join(' ');
    } else {
      const flex = kind === 'flex';
      const block = (what) => say('skipped', `${L}: ${what} changed in Figma, but on the canvas it comes from the children's margins and the block flow; change it there`);
      if (b.main !== 'SPACE_BETWEEN' && !near(a.gap, b.gap, 0.5)) {
        if (flex) { const k = b.mode === 'H' ? 'column-gap' : 'row-gap'; out[k] = pxv(Math.max(0, (css.gap ?? a.gap) + b.gap - a.gap)); } else block('the spacing between its children');
      }
      if (!!a.wrap !== !!b.wrap || (b.wrap && !near(a.cgap, b.cgap, 0.5))) {
        if (flex) { out['flex-wrap'] = b.wrap ? 'wrap' : 'nowrap'; if (b.wrap) out['row-gap'] = pxv(b.cgap || 0); } else block('wrapping');
      }
      if (a.main !== b.main) { if (flex) out['justify-content'] = JUSTIFY_CSS[b.main] || 'flex-start'; else block('the alignment along it'); }
      if (a.cross !== b.cross) { if (flex) out['align-items'] = ALIGN_ITEMS_CSS[b.cross] || 'flex-start'; else block('the alignment across it'); }
    }
    if (Object.keys(out).length) setStyle(s.tpl, out, `layout of ${L}: ${Object.entries(out).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  }

  // a child set to hug, fill or a fixed size in Figma
  function diffSizing(s, r, fp) {
    const a = r.szb, b = r.sz;
    if (!a || !b || a.join() === b.join()) return;
    const sp = snapOf(fp) || {};
    const L = label(s);
    if (sp.tpl === s.tpl) { say('skipped', `${L}: its text box was set to ${b.join('/').toLowerCase()} in Figma; size the element on the canvas`); return; }
    const kind = sp.al ? sp.al.kind : null, mode = fp.lay.mode;
    for (const axis of [0, 1]) {
      if (a[axis] === b[axis]) continue;
      const dim = axis ? 'height' : 'width', v = b[axis], size = axis ? r.h : r.w;
      const isMain = mode !== 'GRID' && (axis === 0) === (mode === 'H');
      let d = null;
      if (kind === 'flex') {
        if (isMain) d = v === 'FILL' ? { flex: '1 1 0px', [`min-${dim}`]: '0' } : { flex: 'none', [dim]: v === 'HUG' ? 'auto' : pxv(size) };
        else d = v === 'FILL' ? { 'align-self': 'stretch', [dim]: 'auto' } : { 'align-self': SELF_CSS[fp.lay.cross] || 'flex-start', [dim]: v === 'HUG' ? 'auto' : pxv(size) };
      } else if (kind === 'block') {
        d = axis === 0 ? { width: v === 'FILL' ? 'auto' : v === 'HUG' ? 'fit-content' : pxv(size) } : v === 'FILL' ? null : { height: v === 'HUG' ? 'auto' : pxv(size) };
      } else if (kind === 'grid') {
        const self = axis ? 'align-self' : 'justify-self';
        d = v === 'FILL' ? { [self]: 'stretch', [dim]: 'auto' } : v === 'HUG' ? { [self]: 'start', [dim]: 'auto' } : { [dim]: pxv(size) };
      }
      if (!d) { say('skipped', `${L}: set to fill the ${dim} in Figma; a block on the canvas can't fill its parent's height`); continue; }
      if (s.cbx && /px$/.test(d[dim] || '')) d['box-sizing'] = 'border-box';
      setStyle(s.tpl, d, `${dim} of ${L} → ${v === 'FILL' ? 'fill the container' : v === 'HUG' ? 'hug its content' : pxv(size)}`);
    }
  }

  // children dragged into another order in an auto layout row or column
  function diffOrder(s, r) {
    if (!r.lay || !r.alb || r.lay.mode === 'GRID' || r.alb.mode === 'GRID') return;
    const own = (k) => !k.abs && k.tpl != null && k.tpl !== s.tpl && (k.file || board) === board;
    const before = (s.kids || []).filter(own).map((k) => k.tpl);
    const after0 = (r.kids || []).filter(own).map((k) => k.tpl);
    if (new Set(before).size !== before.length || new Set(after0).size !== after0.length) return; // repeated items
    const after = after0.filter((t) => before.includes(t)), was = before.filter((t) => after.includes(t));
    if (after.join() === was.join()) return;
    const pe = el(s.tpl);
    if (after.some((t) => !el(t) || el(t).parent !== pe)) { say('skipped', `${label(s)}: its children were reordered in Figma, but in the source they are not plain children of it; reorder them on the canvas`); return; }
    plan.reorders.push({ parent: s.tpl, slots: was, order: after });
    const nameOf = (t) => { const n = (snap.map.get(keyOf({ tpl: t, role: 'box' }, board)) || snap.map.get(keyOf({ tpl: t, role: 'text' }, board)) || [])[0]; return n ? label(n) : '#' + t; };
    say('applied', `reordered the children of ${label(s)}: ${after.map(nameOf).join(', ')}`);
  }

  function addClass(e, cls) {
    const c = attr(e, 'class');
    if (c) plan.edits.push({ start: c.vEnd, end: c.vEnd, text: ' ' + cls });
    else plan.edits.push({ start: e.startEnd - 1, end: e.startEnd - 1, text: ` class="${cls}"` });
  }

  function replaceSvg(s, r, e) {
    let svg = cleanSvg(r.svg);
    const keep = e.attrs.filter((a) => ['class', 'aria-hidden', 'role', 'aria-label', 'focusable'].includes(a.name) || a.name.startsWith('data-') && a.name !== 'data-dc-tpl')
      .map((a) => (a.value == null ? a.name : `${a.name}="${a.value}"`)).join(' ');
    svg = svg.replace(/<svg\b([^>]*)>/, (m, at) => {
      const vb = /viewBox="([^"]*)"/.exec(at);
      return `<svg viewBox="${vb ? vb[1] : `0 0 ${r2(r.w)} ${r2(r.h)}`}" width="${r2(r.w)}" height="${r2(r.h)}" fill="none" xmlns="http://www.w3.org/2000/svg"${keep ? ' ' + keep : ''}>`;
    });
    plan.edits.push({ start: e.start, end: e.end, text: svg });
    say('applied', `replaced the icon ${label(s)} with the Figma version`);
  }

  function diffText(s, r, e) {
    const sRuns = s.runs || [], rRuns = r.runs || [];
    const charsChanged = s.chars !== r.chars;
    if (s.align !== r.align && r.align) setStyle(s.tpl, { 'text-align': ALIGN_CSS[r.align] || 'left' }, `alignment of ${label(s)} → ${r.align.toLowerCase()}`);
    // the text layer's drop shadows are its text-shadow; a text has no inner shadow or blur on the canvas (a return
    // without fx on its texts comes from a plugin that did not read them, and says nothing about shadows)
    const drops = (fx) => (fx || []).filter((f) => f.type === 'DROP_SHADOW' && f.visible !== false);
    if (r.fx && !fxEq(drops(s.fx), drops(r.fx))) {
      const ts = textShadowCss(r.fx) || 'none';
      if (s.role === 'anon') say('skipped', `${label(s)}: a shadow on bare text; set its text-shadow on the canvas`);
      else setStyle(s.tpl, { 'text-shadow': ts }, `text shadow of ${label(s)} → ${ts}`);
    }
    if ((r.fx || []).some((f) => f.type !== 'DROP_SHADOW' && f.visible !== false) && !fxEq(s.fx, r.fx)) say('skipped', `${label(s)}: an inner shadow or blur on a text; only drop shadows come back (as text-shadow)`);
    if (s.role === 'text' && s.eb && s.auto !== 'WIDTH_AND_HEIGHT' && !near(s.w, r.w, 1.5) && (!r.sz || r.sz[0] === 'FIXED')) {
      setStyle(s.tpl, { width: pxv(s.eb[2] + (r.w - s.w)), ...(s.cbx ? { 'box-sizing': 'border-box' } : {}), ...(s.fi ? { flex: 'none' } : {}) }, `text box of ${label(s)} → ${r2(r.w)} wide`);
      if (!flowParent(r)) plan.targets.set(s.tpl, { node: s, target: r });
    }
    // a text that hugged its words was given a fixed width in Figma (auto width → fixed width): it now wraps there,
    // so the element gets that width, lets its lines wrap, and a fixed height grows with the lines
    if (s.auto === 'WIDTH_AND_HEIGHT' && r.auto && r.auto !== 'WIDTH_AND_HEIGHT' && (!r.sz || r.sz[0] === 'FIXED')) {
      if (!(s.role === 'text' && s.eb)) say('skipped', `${label(s)}: it was given a fixed width in Figma, but the text has no box of its own; set the width on the canvas`);
      else {
        const st = attr(e, 'style');
        const cur = new Map(st ? parseStyle(st.value.replace(/&quot;/g, '"').replace(/&amp;/g, '&')) : []);
        const d = { width: pxv(s.eb[2] + (r.w - s.w)) };
        const ws = cur.get('white-space');
        if (ws === 'pre') d['white-space'] = 'pre-wrap';
        else if (!['normal', 'pre-wrap', 'pre-line', 'break-spaces'].includes(ws)) d['white-space'] = 'normal';
        if (cur.has('height') && !near(s.h, r.h, 1.5)) d.height = pxv(s.eb[3] + (r.h - s.h));
        if (s.cbx) d['box-sizing'] = 'border-box';
        if (s.fi) d.flex = 'none';
        setStyle(s.tpl, d, `text box of ${label(s)} → ${r2(r.w + 1)} wide, wrapping (it hugged its words before)`);
        if (!flowParent(r)) plan.targets.set(s.tpl, { node: s, target: r });
      }
    }
    // where each character lives in the source
    let tm;
    if (s.role === 'anon') {
      const seg = anonSegment(e, s.idx, src.text);
      if (!seg) { if (charsChanged) say('skipped', `${label(s)}: text "${s.chars.slice(0, 30)}" not found in the source`); return; }
      tm = collapse(rawChars(src.text, seg.start, seg.end));
    } else tm = textMap(src, e);
    const hole = /\{\{/.test(src.text.slice(e.contentStart, e.contentEnd));
    if (tm.chars !== s.chars) {
      const styled = !charsChanged && [...s.chars].some((_, k) => { const o = runAt(sRuns, k), n = runAt(rRuns, k); return o && n && STYLE_KEYS.some((key) => !styleEq(key, o, n, subs, wsubs)); });
      if (charsChanged || styled) {
        if (hole) say('skipped', `${label(s)}: its text comes from a {{value}} in the artboard's logic; change it in the canvas Tweaks or ask Claude`);
        else if (charsChanged) say('skipped', `${label(s)}: could not line the source text up with what was drawn ("${s.chars.slice(0, 30)}")`);
      }
      return;
    }
    // align old and new characters: common prefix and suffix, one edited middle
    const a = s.chars, b = r.chars;
    let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
    let q = 0; while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
    const oldOf = (j) => (j < p ? j : j >= b.length - q ? j - (b.length - a.length) : Math.max(0, Math.min(a.length - 1, p - 1 >= 0 ? p - 1 : p)));
    // style differences, per returned character
    const keysChanged = new Set(), perChar = [];
    for (let j = 0; j < b.length; j++) {
      const nr = runAt(rRuns, j), or = runAt(sRuns, oldOf(j));
      if (!nr || !or) { perChar.push([]); continue; }
      const ks = STYLE_KEYS.filter((k) => !styleEq(k, or, nr, subs, wsubs));
      ks.forEach((k) => keysChanged.add(k));
      perChar.push(ks);
    }
    // a property changed on every character the same way -> the element's own style
    const uniform = [...keysChanged].filter((k) => perChar.every((ks) => ks.includes(k)) && b.length && rRuns.every((x) => styleEq(k, rRuns[0], x, subs, wsubs)));
    if (uniform.length) {
      const decl = runDecl(rRuns[0], uniform);
      if (s.role === 'anon') wrapRange(tm, 0, a.length, decl, s);
      else {
        setStyle(s.tpl, decl, `text style of ${label(s)}: ${Object.entries(decl).map(([k, v]) => `${k} ${v}`).join(', ')}`);
        // inline children with their own value for that property would not inherit it
        for (const run of sRuns) if (run.tpl != null && run.tpl !== s.tpl) setStyle(run.tpl, decl);
      }
    }
    const partial = [...keysChanged].filter((k) => !uniform.includes(k));
    if (charsChanged) {
      // replace the edited middle; spans carry any style change inside it
      const mid = [];
      for (let j = p; j < b.length - q; j++) {
        const ks = perChar[j].filter((k) => partial.includes(k));
        const key = ks.join(',');
        const last = mid[mid.length - 1];
        if (last && last.key === key) last.s += b[j]; else mid.push({ key, s: b[j], run: runAt(rRuns, j), ks });
      }
      const html = mid.map((m) => {
        const t = escHtml(m.s).replace(/\n/g, '<br>');
        return m.ks.length ? `<span style="${escAttr(styleString(runDecl(m.run, m.ks)))}">${t}</span>` : t;
      }).join('');
      replaceChars(tm, p, a.length - q, html, s);
      // short texts in full; long ones as the changed part with a few characters around it
      const clip = (t, end) => (t.length <= 48 ? t : `${p > 8 ? '…' : ''}${t.slice(Math.max(0, p - 8), end + 8)}${end + 8 < t.length ? '…' : ''}`);
      say('applied', `text of ${label(s)}: "${clip(a, a.length - q)}" → "${clip(b, b.length - q)}"`);
    }
    if (partial.length) {
      // style changes on part of the text, outside an edited middle
      let j = 0;
      while (j < b.length) {
        if (charsChanged && j >= p && j < b.length - q) { j = b.length - q; continue; }
        const ks = perChar[j].filter((k) => partial.includes(k));
        if (!ks.length) { j++; continue; }
        let k2 = j; while (k2 < b.length && perChar[k2].filter((k) => partial.includes(k)).join() === ks.join() && !(charsChanged && k2 >= p && k2 < b.length - q)) k2++;
        wrapRange(tm, oldOf(j), oldOf(k2 - 1) + 1, runDecl(runAt(rRuns, j), ks), s);
        j = k2;
      }
    }
  }

  // tm.map[i] = {s, e} raw offsets of character i
  function replaceChars(tm, i0, i1, html, s) {
    const m = tm.map;
    if (i0 >= i1) { // pure insertion
      const at = i0 > 0 ? m[i0 - 1].e : m.length ? m[0].s : null;
      if (at == null) { say('skipped', `${label(s)}: nowhere to insert text`); return; }
      plan.edits.push({ start: at, end: at, text: html });
      return;
    }
    // contiguous raw groups inside [i0, i1)
    const groups = [];
    for (let i = i0; i < i1; i++) {
      const g = groups[groups.length - 1];
      if (m[i].br) { groups.push({ start: m[i].s, end: m[i].e, br: true }); continue; }
      if (g && !g.br && (m[i].s === g.end || /^\s*$/.test(src.text.slice(g.end, m[i].s)))) g.end = m[i].e;
      else groups.push({ start: m[i].s, end: m[i].e });
    }
    groups.forEach((g, n) => plan.edits.push({ start: g.start, end: g.end, text: n === 0 ? html : '' }));
  }
  function wrapRange(tm, i0, i1, decl, s) {
    const m = tm.map;
    if (i1 <= i0) return;
    const start = m[i0].s, end = m[i1 - 1].e;
    if (/<[a-z/!]/i.test(src.text.slice(start, end))) { say('skipped', `${label(s)}: a style change spans formatted text; apply it on the canvas`); return; }
    plan.edits.push({ start, end: start, text: `<span style="${escAttr(styleString(decl))}">` });
    plan.edits.push({ start: end, end, text: '</span>' });
    say('applied', `styled "${tm.chars.slice(i0, i1).slice(0, 40)}" in ${label(s)}: ${styleString(decl)}`);
  }
  function collapse(items) {
    const out = [];
    for (const c of items) {
      if (/\s/.test(c.ch) && c.ch !== ' ') { if (!out.length || out[out.length - 1].ch === ' ') continue; out.push({ ch: ' ', s: c.s, e: c.e }); }
      else out.push(c);
    }
    while (out.length && out[0].ch === ' ') out.shift();
    while (out.length && out[out.length - 1].ch === ' ') out.pop();
    return { chars: out.map((c) => c.ch).join(''), map: out };
  }

  // ---------------------------------------------------------------- new layers
  const rootTpl = (bundle.root.kids && bundle.root.kids[0] && bundle.root.kids[0].tpl);
  const snapByTpl = new Map();
  for (const [, list] of snap.map) for (const n of list) if ((n.file || board) === board && (n.role === 'box' || (n.role === 'text' && n.eb))) snapByTpl.set(n.tpl, n);
  const ctx = makeCtx({ blobUrl: (p) => (p.hash ? uploadUrl(p.hash) : p.src) });
  for (const f of back.fresh) {
    let host = f.mappedParent && f.mappedParent.role !== 'board' ? f.mappedParent.tpl : rootTpl;
    // climb to an element that can hold absolutely positioned children without disturbing others
    let hostNode = snapByTpl.get(host);
    let guard = 0;
    while (hostNode && guard++ < 50) {
      const e = el(host);
      const positioned = hostNode.pos || hostNode.cb;
      const escapes = [...snap.map.values()].flat().some((n) => n.opTpl != null && isInside(n.tpl, host) && !isInside(n.opTpl, host) && n.opTpl !== host);
      if (e && !e.selfClosed && hostNode.role === 'box' && (positioned || !escapes)) break;
      const pe = e && e.parent && e.parent.i != null ? e.parent.i : null;
      if (pe == null) { hostNode = null; break; }
      host = pe; hostNode = snapByTpl.get(host);
    }
    if (!hostNode) { say('skipped', `new layer "${f.node.name}": no element to put it in`); continue; }
    const e = el(host);
    if (!hostNode.pos && !hostNode.cb) setStyle(host, { position: 'relative' });
    // the host's padding box, where it ends up after this patch
    const rh = (back.map.get(keyOf(hostNode, board)) || [])[0] || hostNode;
    const bw = hostNode.bw || [0, 0, 0, 0];
    const origin = { x: rh.x + bw[3], y: rh.y + bw[0] };
    const node = withoutMapped(f.node);
    const html = nodeHtml(node, origin, ctx, '');
    plan.edits.push({ start: e.endTagStart ?? e.contentEnd, end: e.endTagStart ?? e.contentEnd, text: html });
    say('applied', `added the new layer "${f.node.name}" inside ${label(hostNode)}`);
  }
  plan.rules.push(...ctx.rules);
  function withoutMapped(n) { return { ...n, kids: (n.kids || []).filter((k) => k.tpl == null).map(withoutMapped) }; }
  function isInside(tpl, host) {
    let e = el(tpl);
    while (e) { if (e.i === host) return true; e = e.parent; }
    return false;
  }

  // the artboard itself resized
  if (!near(ret.root.w, bundle.root.w) || !near(ret.root.h, bundle.root.h)) {
    plan.board = { w: Math.round(ret.root.w), h: Math.round(ret.root.h) };
    const rootSnap = snapByTpl.get(rootTpl);
    say('notes', `the artboard frame is ${plan.board.w}×${plan.board.h} in Figma (was ${Math.round(bundle.root.w)}×${Math.round(bundle.root.h)}): the canvas frame size is updated; the page's own layout decides its content height`);
    if (rootSnap && !near(ret.root.w, bundle.root.w)) plan.notes = true;
  }
  if (!paintsEq(bundle.root.fill, ret.root.fill, origA, origB) && rootTpl != null) {
    setStyle(rootTpl, (ret.root.fill || []).length ? { background: 'none', ...backgroundCss(ret.root.fill, ret.root.w, ret.root.h) } : { background: 'none' }, 'artboard background changed');
  }
  return { plan, src };
}

// ---------------------------------------------------------------- apply
// tag: a render-only copy where every element of the original source carries data-fb="<its index>", so the checks
// that walk the patched artboard can find each element by its old number even after elements were added or removed.
export function applyPlan(src, plan, { tag = false } = {}) {
  const edits = [...plan.edits];
  const styles = new Map(plan.styles);
  for (const [tpl, mv] of plan.moves) {
    const cur = styles.get(tpl) || {};
    styles.set(tpl, { ...cur, translate: `${r2(mv.dx)}px ${r2(mv.dy)}px` });
  }
  for (const [tpl, decl] of styles) {
    const e = src.els[tpl];
    if (!e) continue;
    const st = attr(e, 'style');
    const cur = st ? parseStyle(st.value.replace(/&quot;/g, '"').replace(/&amp;/g, '&')) : [];
    const merged = new Map(cur);
    for (const [k, v] of Object.entries(decl)) {
      // a translate already on the element adds up
      if (k === 'translate' && merged.has('translate')) {
        const [ax, ay = '0px'] = merged.get('translate').split(/\s+/), [bx, by = '0px'] = v.split(/\s+/);
        merged.set('translate', `${r2(parseFloat(ax) + parseFloat(bx))}px ${r2(parseFloat(ay) + parseFloat(by))}px`);
      } else { merged.delete(k); merged.set(k, String(v)); }
    }
    const value = [...merged].map(([k, v]) => `${k}: ${v}`).join('; ');
    if (st && st.vStart != null) edits.push({ start: st.vStart, end: st.vEnd, text: escAttr(value) });
    else edits.push({ start: e.startEnd - (src.text[e.startEnd - 2] === '/' ? 2 : 1), end: e.startEnd - (src.text[e.startEnd - 2] === '/' ? 2 : 1), text: ` style="${escAttr(value)}"` });
  }
  if (plan.rules.length) {
    const helmetStyle = src.els.find((e) => e.name === 'style' && e.parent && e.parent.name === 'helmet');
    const css = '\n/* boomerang */\n' + plan.rules.join('\n') + '\n';
    if (helmetStyle) edits.push({ start: helmetStyle.contentEnd, end: helmetStyle.contentEnd, text: css });
    else {
      const helmet = src.els.find((e) => e.name === 'helmet');
      if (helmet) edits.push({ start: helmet.contentEnd, end: helmet.contentEnd, text: `<style>${css}</style>\n` });
      else edits.push({ start: src.tStart, end: src.tStart, text: `\n<helmet>\n<style>${css}</style>\n</helmet>` });
    }
  }
  const reorders = plan.reorders || [];
  if (tag || reorders.length) {
    for (const e of src.els) {
      const raw = src.text.slice(e.start + 1, e.start + 1 + e.name.length);
      // leave runtime tags and component instances alone: their attributes are props
      if (raw !== e.name || e.name.includes('-') || ['helmet', 'script', 'style', 'link', 'meta', 'title'].includes(e.name)) continue;
      let p = e.parent, inHelmet = false;
      while (p) { if (p.name === 'helmet') inHelmet = true; p = p.parent; }
      if (inHelmet) continue;
      edits.push({ start: e.start + 1 + e.name.length, end: e.start + 1 + e.name.length, text: ` data-fb="${e.i}"` });
    }
  }
  let out = splice(src.text, edits);
  // children moved within their parent: every element carries its old number now, so swap whole elements by it
  for (const ro of reorders) {
    const cur = parseSource(out);
    const byFb = new Map();
    for (const e of cur.els) { const a = attr(e, 'data-fb'); if (a && a.value != null) byFb.set(+a.value, e); }
    const slots = ro.slots.map((t) => byFb.get(t)), movers = ro.order.map((t) => byFb.get(t));
    if (slots.some((e) => !e) || movers.some((e) => !e)) continue;
    const order = [...slots].sort((p, q) => p.start - q.start);
    out = splice(out, order.map((slot, i) => ({ start: slot.start, end: slot.end, text: out.slice(movers[i].start, movers[i].end) })));
  }
  if (!tag && reorders.length) out = out.replace(/(<[A-Za-z][\w-]*) data-fb="\d+"/g, '$1');
  return out;
}

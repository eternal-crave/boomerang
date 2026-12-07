// figjson (absolute coords) -> absolutely positioned canvas markup.
// Used for "replace" returns (a whole artboard rebuilt from Figma, or a new frame drawn in Figma) and for
// layers the user added in Figma, which patch mode inserts into the nearest existing element.
import { rgba, pxv, r2, backgroundCss, radiusCss, strokeCss, effectsCss, textShadowCss, runCss, styleString, escHtml, escAttr } from './css.mjs';
import { cleanSvg } from './sanitize.mjs';

const FIT = { FILL: 'cover', FIT: 'contain', STRETCH: 'fill', CROP: 'fill', TILE: 'none' };

export function makeCtx({ blobUrl } = {}) {
  // blobUrl(paint) -> the url an image paint should load from (canvas upload or a placeholder to fill later)
  return { rules: [], n: 0, fonts: new Map(), blobUrl: blobUrl || ((p) => p.src || p.upload || ''), warnings: [] };
}

function baseRun(runs) {
  // the run covering most characters is the element's own style; the others become spans
  let best = runs[0], len = -1;
  for (const r of runs) if (r.e - r.s > len) { best = r; len = r.e - r.s; }
  return best;
}

export function textInner(node, ctx) {
  const runs = node.runs && node.runs.length ? node.runs : [{ s: 0, e: node.chars.length, fam: 'Inter', wt: 400, size: 16, col: [0, 0, 0, 1] }];
  const base = baseRun(runs);
  const baseCss = runCss(base, null);
  for (const r of runs) ctx.fonts.set(`${r.fam}|${r.wt}|${r.it ? 1 : 0}`, r);
  let html = '';
  for (const r of runs) {
    const seg = node.chars.slice(r.s, r.e);
    // Figma shows every space; HTML collapses runs of them and drops one at the start of a line, so those become &nbsp;
    const body = escHtml(seg).replace(/ {2}/g, ' &nbsp;').replace(/(^|\n) /g, (m, nl) => (nl || r.s === 0 || node.chars[r.s - 1] === '\n' ? `${nl}&nbsp;` : m)).replace(/\n/g, '<br>');
    const diff = runCss(r, baseCss);
    html += Object.keys(diff).length ? `<span style="${escAttr(styleString(diff))}">${body}</span>` : body;
  }
  return { html, baseCss };
}

export const ALIGN_CSS = { LEFT: 'left', CENTER: 'center', RIGHT: 'right', JUSTIFIED: 'justify' };

// ---------------------------------------------------------------- auto layout -> flex / grid
// A frame with auto layout (lay from Figma, al from an export) becomes a flex or grid container; its children flow in
// it (sized FIXED / HUG / FILL), except the ones placed freely (abs), which stay absolutely positioned.
export const JUSTIFY_CSS = { MIN: 'flex-start', CENTER: 'center', MAX: 'flex-end', SPACE_BETWEEN: 'space-between' };
export const ALIGN_ITEMS_CSS = { MIN: 'flex-start', CENTER: 'center', MAX: 'flex-end', BASELINE: 'baseline' };
const SELF = { AUTO: 'stretch', MIN: 'start', CENTER: 'center', MAX: 'end' };
const sidesOf = (stroke) => (!stroke ? [0, 0, 0, 0] : stroke.w != null ? [stroke.w, stroke.w, stroke.w, stroke.w] : stroke.sides);
export const trackCss = (t) => (t.t === 'FIXED' ? pxv(t.v) : t.t === 'FLEX' ? `${r2(t.v || 1)}fr` : 'auto');
export function layoutCss(L, node) {
  const b = sidesOf(node.stroke);
  const pad = (L.pad || [0, 0, 0, 0]).map((v, i) => pxv(Math.max(0, v - (b[i] || 0)))).join(' ');
  if (L.mode === 'GRID') {
    const g = L.grid;
    return { display: 'grid', 'grid-template-columns': g.cols.map(trackCss).join(' '), 'grid-template-rows': g.rows.map(trackCss).join(' '), 'column-gap': pxv(g.cg || 0), 'row-gap': pxv(g.rg || 0), padding: pad };
  }
  const H = L.mode === 'H';
  const o = { display: 'flex', 'flex-direction': H ? 'row' : 'column', padding: pad, 'justify-content': JUSTIFY_CSS[L.main] || 'flex-start', 'align-items': ALIGN_ITEMS_CSS[L.cross] || 'flex-start' };
  o[H ? 'column-gap' : 'row-gap'] = pxv(L.gap || 0);
  if (L.wrap) { o['flex-wrap'] = 'wrap'; o['row-gap'] = pxv(L.cgap || 0); }
  return o;
}
export function flowItemCss(node, F) {
  const sz = node.sz || ['FIXED', 'FIXED'];
  if (F.mode === 'GRID') {
    const g = node.gc || [0, 0, 1, 1, 'AUTO', 'AUTO'];
    return { 'grid-area': `${g[0] + 1} / ${g[1] + 1} / span ${g[2]} / span ${g[3]}`, 'justify-self': sz[0] === 'FILL' ? 'stretch' : SELF[g[4]] || 'start', 'align-self': sz[1] === 'FILL' ? 'stretch' : SELF[g[5]] || 'start', 'min-width': '0' };
  }
  const H = F.mode === 'H', mi = H ? 0 : 1, ci = 1 - mi;
  const o = { flex: sz[mi] === 'FILL' ? '1 1 0px' : '0 0 auto' };
  if (sz[mi] === 'FILL') o[H ? 'min-width' : 'min-height'] = '0';
  if (sz[ci] === 'FILL') o['align-self'] = 'stretch';
  return o;
}

// One node and its children. origin = the parent's padding-box top-left in artboard coordinates; flow = the parent's
// auto layout when this node flows in it.
export function nodeHtml(node, origin, ctx, indent = '', flow = null) {
  if (node.visible === false) return '';
  const inFlow = !!flow && !node.abs;
  const L = node.t === 'F' || node.t === 'G' ? node.lay || node.al || null : null;
  // FIXED sizes are written; HUG and FILL ones come from the layout
  const sz = inFlow || L ? node.sz || null : null;
  const fixed = (axis) => !sz || sz[axis] === 'FIXED';
  const st = inFlow ? { position: 'relative', ...flowItemCss(node, flow) } : { position: 'absolute', left: pxv(node.x - origin.x), top: pxv(node.y - origin.y) };
  const attrs = [];
  if (node.name) attrs.push(`data-node="${escAttr(node.name)}"`);
  if (node.op != null && node.op < 1) st.opacity = r2(node.op);
  if (node.rot) st.transform = `rotate(${r2(node.rot)}deg)`;
  if (node.blend) st['mix-blend-mode'] = node.blend.toLowerCase().replace(/_/g, '-');

  if (node.t === 'T') {
    const { html, baseCss } = textInner(node, ctx);
    Object.assign(st, baseCss);
    if (sz) { if (sz[0] === 'FIXED') st.width = pxv(node.w); else if (sz[0] === 'HUG') st['white-space'] = 'nowrap'; }
    else if (node.auto === 'WIDTH_AND_HEIGHT') {
      st['white-space'] = 'nowrap';
      // a centred or right-aligned label that hugs its words is anchored on its box's centre or right edge, as the
      // plugin places it: the browser's box is often wider than the words (a caption stretched by flex), and the
      // words may overflow it on both sides
      const k = !inFlow && { CENTER: 0.5, RIGHT: 1 }[node.align];
      if (k) { st.left = pxv(node.x - origin.x + node.w * k); st.transform = `translateX(-${k * 100}%)${st.transform ? ' ' + st.transform : ''}`; }
    } else st.width = pxv(node.w);
    if (node.auto === 'NONE' && !sz) { st.height = pxv(node.h); st.overflow = 'hidden'; }
    st['text-align'] = ALIGN_CSS[node.align] || 'left';
    if (node.trunc) Object.assign(st, { overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' });
    if (textShadowCss(node.fx)) st['text-shadow'] = textShadowCss(node.fx);
    st.margin = '0';
    return `${indent}<div ${attrs.join(' ')} style="${escAttr(styleString(st))}">${html}</div>\n`;
  }
  if (fixed(0)) st.width = pxv(node.w);
  if (fixed(1)) st.height = pxv(node.h);
  if (node.t === 'S') {
    let svg = cleanSvg(node.svg || '');
    svg = svg.replace(/<svg\b/, `<svg ${attrs.join(' ')} style="${escAttr(styleString({ ...st, display: 'block', overflow: 'visible' }))}" aria-hidden="true"`);
    return `${indent}${svg.trim()}\n`;
  }
  if (node.t === 'V') {
    // a vector shape (an element's clip-path): its paint, cut to the path
    Object.assign(st, backgroundCss(node.fill || [], node.w, node.h), node.path ? { 'clip-path': `path('${node.path}')` } : {});
    return `${indent}<div ${attrs.join(' ')} style="${escAttr(styleString(st))}"></div>\n`;
  }
  const fill = node.fill || [];
  const images = fill.filter((p) => p.type === 'IMAGE' && p.visible !== false);
  if (node.t === 'I' || (images.length === 1 && fill.length === 1 && !(node.kids || []).length)) {
    const p = images[0] || {};
    Object.assign(st, radiusCss(node.radius), effectsCss(node.fx), strokeCss(node.stroke), { 'object-fit': FIT[p.fit] || 'cover', display: 'block', 'box-sizing': 'border-box' });
    if (p.opacity != null && p.opacity < 1) st.opacity = r2((node.op ?? 1) * p.opacity);
    return `${indent}<img ${attrs.join(' ')} src="${escAttr(ctx.blobUrl(p) || '')}" alt="${escAttr(node.alt || '')}" style="${escAttr(styleString(st))}">\n`;
  }
  Object.assign(st, backgroundCss(fill, node.w, node.h), radiusCss(node.radius), strokeCss(node.stroke), effectsCss(node.fx));
  st['box-sizing'] = 'border-box';
  if (node.clip) st.overflow = 'hidden';
  if (L) Object.assign(st, layoutCss(L, node));
  if (images.length) {
    // url() is not allowed inline on the canvas: a helmet class carries the image layers
    const cls = `fb-img-${++ctx.n}`;
    const layers = images.map((p) => `url(${ctx.blobUrl(p)}) center / ${FIT[p.fit] === 'fill' ? '100% 100%' : FIT[p.fit] || 'cover'} no-repeat`);
    ctx.rules.push(`.${cls} { background: ${layers.reverse().join(', ')}${st.background ? ', ' + st.background : ''}; }`);
    delete st.background;
    attrs.push(`class="${cls}"`);
  }
  // children are placed inside the padding box: offset by this node's border
  const bl = node.stroke ? (node.stroke.w != null ? node.stroke.w : node.stroke.sides[3]) : 0;
  const bt = node.stroke ? (node.stroke.w != null ? node.stroke.w : node.stroke.sides[0]) : 0;
  const inner = { x: node.x + bl, y: node.y + bt };
  const kids = (node.kids || []).map((k) => nodeHtml(k, inner, ctx, indent + '  ', L)).join('');
  return `${indent}<div ${attrs.join(' ')} style="${escAttr(styleString(st))}">${kids ? '\n' + kids + indent : ''}</div>\n`;
}

export function fontsLink(ctx) {
  const fams = new Map();
  for (const f of ctx.fonts.values()) {
    if (!f.fam || f.subst) continue; // a platform font standing in for a generic family: not on Google Fonts
    const s = fams.get(f.fam) || new Set(); s.add(f.wt || 400); fams.set(f.fam, s);
  }
  if (!fams.size) return '';
  const q = [...fams].map(([fam, wts]) => `family=${encodeURIComponent(fam).replace(/%20/g, '+')}:wght@${[...wts].sort((a, b) => a - b).join(';')}`).join('&amp;');
  return `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?${q}&amp;display=swap">`;
}

// A whole artboard from a Figma frame.
export function boardHtml(root, ctx, { title } = {}) {
  const w = Math.round(root.w), h = Math.round(root.h);
  const st = { position: 'relative', width: pxv(w), height: pxv(h), overflow: 'hidden', 'box-sizing': 'border-box', ...backgroundCss(root.fill, w, h), ...(root.lay ? layoutCss(root.lay, root) : {}) };
  const kids = (root.kids || []).map((k) => nodeHtml(k, { x: 0, y: 0 }, ctx, '', root.lay || null)).join('');
  const font = fontsLink(ctx);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escHtml(title || root.name || 'Artboard')}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
${font ? font + '\n' : ''}<style>
body{margin:0}
${ctx.rules.join('\n')}
</style>
</helmet>
<div data-node="${escAttr(root.name || 'Artboard')}" style="${escAttr(styleString(st))}">
${kids}</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":${w},"height":${h}}}'>
class Component extends DCLogic {
renderVals() {
return {};
}
}
</script>
</body>
</html>
`;
}

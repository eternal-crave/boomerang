// figjson paint/stroke/effect/text values <-> CSS. Shared by the absolute converter (replace mode, new layers)
// and the patcher (changed properties written back as inline styles).
export const r2 = (n) => Math.round(n * 100) / 100;
export const pxv = (n) => `${r2(n)}px`;

export function rgba(c) {
  if (!c) return 'transparent';
  const [r, g, b, a = 1] = c;
  if (a >= 1) return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.round(a * 1000) / 1000})`;
}

// One background layer for a paint. Image paints need a url, which inline styles may not carry on the canvas:
// imageUrl(paint) returns the url; the caller decides where it goes (helmet class or <img>).
export function paintLayer(p, w, h) {
  if (p.visible === false) return null;
  const op = p.opacity == null ? 1 : p.opacity;
  const withOp = (c) => (c ? [c[0], c[1], c[2], (c[3] == null ? 1 : c[3]) * op] : c);
  if (p.type === 'SOLID') return { color: rgba(withOp(p.col)) };
  if (p.type === 'GRADIENT_LINEAR') {
    const stops = p.stops.map((s) => `${rgba(withOp(s.col))} ${r2(s.pos * 100)}%`).join(', ');
    return { image: `linear-gradient(${r2(p.angle ?? 180)}deg, ${stops})` };
  }
  if (p.type === 'GRADIENT_RADIAL' || p.type === 'GRADIENT_ANGULAR' || p.type === 'GRADIENT_DIAMOND') {
    const stops = p.stops.map((s) => `${rgba(withOp(s.col))} ${r2(s.pos * 100)}%`).join(', ');
    if (p.type === 'GRADIENT_ANGULAR') return { image: `conic-gradient(${stops})` };
    return { image: `radial-gradient(${p.shape && !/^(circle|ellipse)?\s*$/.test(p.shape) ? p.shape + ', ' : ''}${stops})` };
  }
  return null;
}

// background declarations for a fill list (images excluded: see imageLayers)
export function backgroundCss(fill, w, h) {
  const layers = (fill || []).filter((p) => p.type !== 'IMAGE').map((p) => paintLayer(p, w, h)).filter(Boolean);
  if (!layers.length) return {};
  // CSS paints the first layer on top; figjson lists bottom first
  const top = [...layers].reverse();
  const images = top.filter((l) => l.image).map((l) => l.image);
  const solids = top.filter((l) => l.color);
  const out = {};
  if (solids.length === 1 && !images.length) { out.background = solids[0].color; return out; }
  // gradients and extra solids become image layers; the bottom-most solid stays the background colour
  const bottomSolid = layers[0].color && !layers[0].image ? layers[0].color : null;
  const imgs = top.filter((l) => l !== layers[0] || !bottomSolid).map((l) => l.image || `linear-gradient(${l.color}, ${l.color})`);
  if (imgs.length) out['background-image'] = imgs.join(', ');
  if (bottomSolid) out['background-color'] = bottomSolid;
  return out;
}

export function radiusCss(radius) {
  if (!radius) return {};
  const [a, b, c, d] = radius;
  if (a === b && b === c && c === d) return a ? { 'border-radius': pxv(a) } : {};
  return { 'border-radius': [a, b, c, d].map(pxv).join(' ') };
}

export function strokeCss(stroke) {
  if (!stroke) return {};
  const style = stroke.dash ? (stroke.dash === 'dotted' ? 'dotted' : 'dashed') : 'solid';
  if (stroke.w != null) return stroke.w > 0 ? { border: `${pxv(stroke.w)} ${style} ${rgba(stroke.col)}` } : {};
  const [t, r, b, l] = stroke.sides;
  return {
    'border-style': style, 'border-color': rgba(stroke.col),
    'border-width': [t, r, b, l].map(pxv).join(' '),
  };
}

export function effectsCss(fx) {
  const out = {};
  const sh = (fx || []).filter((e) => (e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW') && e.visible !== false)
    .map((e) => `${e.type === 'INNER_SHADOW' ? 'inset ' : ''}${pxv(e.x)} ${pxv(e.y)} ${pxv(e.blur)} ${pxv(e.spread || 0)} ${rgba(e.col)}`);
  if (sh.length) out['box-shadow'] = sh.join(', ');
  const lb = (fx || []).find((e) => e.type === 'LAYER_BLUR' && e.visible !== false);
  if (lb) out.filter = `blur(${pxv(lb.blur)})`;
  const bb = (fx || []).find((e) => e.type === 'BACKGROUND_BLUR' && e.visible !== false);
  if (bb) out['backdrop-filter'] = `blur(${pxv(bb.blur)})`;
  return out;
}

// the drop shadows of a text layer: its text-shadow ('' for none)
export function textShadowCss(fx) {
  return (fx || []).filter((e) => e.type === 'DROP_SHADOW' && e.visible !== false)
    .map((e) => `${pxv(e.x)} ${pxv(e.y)} ${pxv(e.blur)} ${rgba(e.col)}`).join(', ');
}

const WEIGHT_CSS = (wt) => String(wt || 400);
export function runCss(run, base) {
  const out = {};
  const d = (k, v) => { if (!base || base[k] !== v) out[k] = v; };
  d('font-family', `"${run.fam}"${run.subst ? `, ${run.subst}` : ''}, sans-serif`);
  d('font-weight', WEIGHT_CSS(run.wt));
  d('font-style', run.it ? 'italic' : 'normal');
  d('font-size', pxv(run.size));
  d('line-height', run.lh == null ? 'normal' : run.lhr ? String(run.lhr) : pxv(run.lh));
  d('letter-spacing', run.ls ? pxv(run.ls) : 'normal');
  d('color', rgba(run.col));
  d('text-decoration', run.deco === 'UNDERLINE' ? 'underline' : run.deco === 'STRIKETHROUGH' ? 'line-through' : 'none');
  d('text-transform', { UPPER: 'uppercase', LOWER: 'lowercase', TITLE: 'capitalize' }[run.tcase] || 'none');
  return out;
}

export const styleString = (obj) => Object.entries(obj).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${v}`).join('; ');

export function parseStyle(s) {
  const out = [];
  if (!s) return out;
  let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++; else if (ch === ')') depth--;
    if (ch === ';' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim()]; }).filter(([k]) => k);
}

export const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

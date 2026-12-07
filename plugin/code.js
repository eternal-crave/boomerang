// Boomerang: builds Claude Design canvas artboards as native Figma layers, and sends edited frames back.
// The UI (ui.html) talks to the local Boomerang server; this file only touches the Figma document.
// Plain ES2017 on purpose (no optional chaining) so it runs in every Figma plugin sandbox.

figma.showUI(__html__, { width: 360, height: 520, themeColors: true });

var PD = 'fb'; // plugin data key on the artboard frame
var WEIGHTS = [
  [/thin|hairline/i, 100], [/extra ?light|ultra ?light/i, 200], [/light/i, 300], [/semi ?bold|demi ?bold/i, 600],
  [/extra ?bold|ultra ?bold/i, 800], [/black|heavy/i, 900], [/bold/i, 700], [/medium/i, 500], [/regular|normal|book|roman|^italic$/i, 400],
];
function weightOf(style) {
  for (var i = 0; i < WEIGHTS.length; i++) if (WEIGHTS[i][0].test(style)) return WEIGHTS[i][1];
  return 400;
}
var isItalic = function (style) { return /italic|oblique/i.test(style); };
var round = function (n, p) { p = p || 100; return Math.round(n * p) / p; };

// ---------------------------------------------------------------- fonts
var fontIndex = null;
async function fontsByFamily() {
  if (fontIndex) return fontIndex;
  var all = await figma.listAvailableFontsAsync();
  fontIndex = {};
  for (var i = 0; i < all.length; i++) {
    var f = all[i].fontName;
    (fontIndex[f.family] = fontIndex[f.family] || []).push(f.style);
  }
  return fontIndex;
}
// {fam, wt, it} -> {fontName, subst}
async function resolveFont(fam, wt, it) {
  var idx = await fontsByFamily();
  var family = idx[fam] ? fam : null;
  if (!family) { // case-insensitive match
    var k = Object.keys(idx).filter(function (x) { return x.toLowerCase() === String(fam).toLowerCase(); })[0];
    if (k) family = k;
  }
  var subst = null;
  if (!family) { subst = fam; family = 'Inter'; }
  var styles = idx[family] || ['Regular'];
  var best = null, bestScore = 1e9;
  for (var i = 0; i < styles.length; i++) {
    var s = styles[i];
    var score = Math.abs(weightOf(s) - (wt || 400)) + (isItalic(s) === !!it ? 0 : 1000);
    if (/variable/i.test(s)) score += 5;
    if (score < bestScore) { best = s; bestScore = score; }
  }
  return { fontName: { family: family, style: best || 'Regular' }, subst: subst };
}

// ---------------------------------------------------------------- paints
function col01(c) { return { r: c[0] / 255, g: c[1] / 255, b: c[2] / 255 }; }
function inv(m) { // 2x3 affine inverse
  var a = m[0][0], b = m[0][1], tx = m[0][2], c = m[1][0], d = m[1][1], ty = m[1][2];
  var det = a * d - b * c || 1e-9;
  return [[d / det, -b / det, (b * ty - d * tx) / det], [-c / det, a / det, (c * tx - a * ty) / det]];
}
function linearTransform(angle, w, h) {
  w = Math.max(w, 0.01); h = Math.max(h, 0.01);
  var a = angle * Math.PI / 180, dx = Math.sin(a), dy = -Math.cos(a);
  var L = Math.abs(w * dx) + Math.abs(h * dy);
  var cx = w / 2, cy = h / 2;
  var p0 = [(cx - dx * L / 2) / w, (cy - dy * L / 2) / h], p1 = [(cx + dx * L / 2) / w, (cy + dy * L / 2) / h];
  var n = [(-dy * L / 2) / w, (dx * L / 2) / h];
  var c0 = [p1[0] - p0[0], p1[1] - p0[1]];
  var M = [[c0[0], n[0], p0[0] - 0.5 * n[0]], [c0[1], n[1], p0[1] - 0.5 * n[1]]];
  return inv(M);
}
function toPaints(list, w, h, images) {
  var out = [];
  (list || []).forEach(function (p) {
    if (p.type === 'SOLID') out.push({ type: 'SOLID', color: col01(p.col), opacity: p.col[3] == null ? 1 : p.col[3] });
    else if (p.type === 'GRADIENT_LINEAR' || p.type === 'GRADIENT_RADIAL') {
      var stops = p.stops.map(function (s) { return { position: Math.max(0, Math.min(1, s.pos)), color: { r: s.col[0] / 255, g: s.col[1] / 255, b: s.col[2] / 255, a: s.col[3] == null ? 1 : s.col[3] } }; });
      var t = p.type === 'GRADIENT_LINEAR' ? linearTransform(p.angle == null ? 180 : p.angle, w, h)
        : [[1 / 1.4142, 0, 0.5 - 0.5 / 1.4142], [0, 1 / 1.4142, 0.5 - 0.5 / 1.4142]];
      out.push({ type: p.type, gradientTransform: t, gradientStops: stops });
    } else if (p.type === 'IMAGE') {
      var hash = images[p.key];
      if (!hash) return;
      var mode = p.fit === 'FIT' ? 'FIT' : p.fit === 'STRETCH' ? 'CROP' : p.fit === 'TILE' ? 'TILE' : 'FILL';
      var paint = { type: 'IMAGE', imageHash: hash, scaleMode: mode };
      if (mode === 'CROP') paint.imageTransform = [[1, 0, 0], [0, 1, 0]];
      if (mode === 'TILE') paint.scalingFactor = 1;
      out.push(paint);
    }
  });
  return out;
}
function toEffects(fx) {
  var out = [];
  (fx || []).forEach(function (e) {
    if (e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW') {
      var o = { type: e.type, color: { r: e.col[0] / 255, g: e.col[1] / 255, b: e.col[2] / 255, a: e.col[3] == null ? 1 : e.col[3] },
        offset: { x: e.x, y: e.y }, radius: Math.max(0, e.blur), spread: e.spread || 0, visible: true, blendMode: 'NORMAL' };
      if (e.type === 'DROP_SHADOW') o.showShadowBehindNode = false;
      out.push(o);
    } else if (e.type === 'LAYER_BLUR' || e.type === 'BACKGROUND_BLUR') {
      out.push({ type: e.type, radius: e.blur, visible: true, blurType: 'NORMAL' });
    }
  });
  return out;
}
function applyBox(node, n) {
  if (n.radius) {
    node.topLeftRadius = n.radius[0]; node.topRightRadius = n.radius[1];
    node.bottomRightRadius = n.radius[2]; node.bottomLeftRadius = n.radius[3];
  }
  if (n.stroke && n.stroke.col) {
    node.strokes = [{ type: 'SOLID', color: col01(n.stroke.col), opacity: n.stroke.col[3] == null ? 1 : n.stroke.col[3] }];
    node.strokeAlign = 'INSIDE';
    if (n.stroke.w != null) node.strokeWeight = n.stroke.w;
    else {
      node.strokeTopWeight = n.stroke.sides[0]; node.strokeRightWeight = n.stroke.sides[1];
      node.strokeBottomWeight = n.stroke.sides[2]; node.strokeLeftWeight = n.stroke.sides[3];
    }
    if (n.stroke.dash) { var w = n.stroke.w || 1; node.dashPattern = n.stroke.dash === 'dotted' ? [w, w] : [w * 3, w * 2]; }
  }
  if (n.fx && n.fx.length) { try { node.effects = toEffects(n.fx); } catch (e) { node.effects = toEffects(n.fx.filter(function (x) { return x.type.indexOf('BLUR') < 0; })); } }
}
function place(node, n, origin) {
  if (n.rot) {
    var t = n.rot * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
    var cx = n.x + n.w / 2 - origin.x, cy = n.y + n.h / 2 - origin.y;
    node.relativeTransform = [[c, -s, cx - (n.w / 2) * c + (n.h / 2) * s], [s, c, cy - (n.w / 2) * s - (n.h / 2) * c]];
  } else { node.x = n.x - origin.x; node.y = n.y - origin.y; }
  if (n.op != null && n.op < 1) node.opacity = n.op;
  if (n.blend) { try { node.blendMode = n.blend; } catch (e) { /* unknown blend */ } }
}
// a text box 1px wider than the browser's (shifted for centred/right text), so Figma wraps the same lines.
// Text that hugs its content shrinks to the words, while the browser's box is often wider (a label stretched by flex,
// a button caption): centred and right-aligned text keeps its place at the centre or right edge of that box.
function placeText(node, n, origin) {
  var slack = 1, x0 = n.x;
  if (n.auto === 'WIDTH_AND_HEIGHT') {
    node.textAutoResize = 'WIDTH_AND_HEIGHT';
    if (n.align === 'CENTER' || n.align === 'RIGHT') {
      x0 = n.align === 'CENTER' ? n.x + (n.w - node.width) / 2 : n.x + n.w - node.width;
      n = Object.assign({}, n, { w: node.width });
    }
  } else {
    node.resize(Math.max(1, n.w + slack), Math.max(1, n.h));
    node.textAutoResize = n.auto === 'NONE' ? 'NONE' : 'HEIGHT';
    if (n.align === 'CENTER') x0 -= slack / 2; else if (n.align === 'RIGHT') x0 -= slack;
  }
  place(node, Object.assign({}, n, { x: x0 }), origin);
}
function tag(node, n) {
  if (n.tpl != null) node.setPluginData('tpl', String(n.tpl));
  if (n.role) node.setPluginData('role', n.role);
  if (n.file) node.setPluginData('file', n.file);
  if (n.idx != null) node.setPluginData('idx', String(n.idx));
}

// fingerprint of a vector subtree: changes when the user edits the icon
function fingerprint(node) {
  var parts = [];
  (function rec(x, depth) {
    var p = [x.type, round(x.width), round(x.height), depth ? round(x.x) : 0, depth ? round(x.y) : 0];
    if ('fills' in x && x.fills !== figma.mixed) p.push(JSON.stringify(x.fills));
    if ('strokes' in x) p.push(JSON.stringify(x.strokes), x.strokeWeight === figma.mixed ? 'm' : x.strokeWeight);
    if (x.type === 'VECTOR') p.push(JSON.stringify(x.vectorPaths));
    if ('opacity' in x) p.push(x.opacity, x.visible);
    parts.push(p.join(','));
    if ('children' in x) x.children.forEach(function (k) { rec(k, depth + 1); });
  })(node, 0);
  var s = parts.join('|'), h = 5381;
  for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

// ---------------------------------------------------------------- build
async function buildNode(n, parent, origin, ctx) {
  var node;
  if (n.t === 'T') {
    node = figma.createText();
    parent.appendChild(node);
    var runs = n.runs && n.runs.length ? n.runs : [{ s: 0, e: n.chars.length, fam: 'Inter', wt: 400, size: 16, col: [0, 0, 0, 1] }];
    var first = ctx.font(runs[0]);
    node.fontName = first;
    node.characters = n.chars;
    for (var i = 0; i < runs.length; i++) {
      var r = runs[i];
      if (r.e <= r.s) continue;
      node.setRangeFontName(r.s, r.e, ctx.font(r));
      node.setRangeFontSize(r.s, r.e, Math.max(1, r.size || 16));
      node.setRangeFills(r.s, r.e, [{ type: 'SOLID', color: col01(r.col), opacity: r.col[3] == null ? 1 : r.col[3] }]);
      node.setRangeLetterSpacing(r.s, r.e, { unit: 'PIXELS', value: r.ls || 0 });
      node.setRangeLineHeight(r.s, r.e, r.lh == null ? { unit: 'AUTO' } : r.lhr ? { unit: 'PERCENT', value: r.lhr * 100 } : { unit: 'PIXELS', value: r.lh });
      if (r.deco && r.deco !== 'NONE') node.setRangeTextDecoration(r.s, r.e, r.deco);
      if (r.tcase && r.tcase !== 'ORIGINAL') node.setRangeTextCase(r.s, r.e, r.tcase);
    }
    node.textAlignHorizontal = n.align || 'LEFT';
    if (n.trunc) { try { node.textTruncation = 'ENDING'; } catch (e) {} }
    // a CSS text-shadow: drop shadows of the glyphs
    if (n.fx && n.fx.length) { try { node.effects = toEffects(n.fx); } catch (e) { ctx.warnings.push('The shadow of text "' + n.name + '" could not be set: ' + e.message); } }
    placeText(node, n, origin);
  } else if (n.t === 'S') {
    try { node = figma.createNodeFromSvg(n.svg); }
    catch (e) { node = figma.createFrame(); node.fills = []; ctx.warnings.push('Icon "' + n.name + '" could not be read as SVG: ' + e.message); }
    parent.appendChild(node);
    node.clipsContent = false;
    if (Math.abs(node.width - n.w) > 0.5 || Math.abs(node.height - n.h) > 0.5) node.resize(Math.max(0.01, n.w), Math.max(0.01, n.h));
    place(node, n, origin);
    node.setPluginData('fp', fingerprint(node));
  } else if (n.t === 'V') {
    // an element's clip-path shape (role clip): a vector with the element's paint
    node = figma.createVector();
    parent.appendChild(node);
    node.vectorPaths = [{ windingRule: 'NONZERO', data: n.path }];
    node.fills = toPaints(n.fill, n.w, n.h, ctx.images);
    node.strokes = [];
    place(node, n, origin);
    node.setPluginData('vp', JSON.stringify(node.vectorPaths));
  } else if (n.t === 'I') {
    node = figma.createRectangle();
    parent.appendChild(node);
    node.resize(Math.max(0.01, n.w), Math.max(0.01, n.h));
    node.fills = toPaints(n.fill, n.w, n.h, ctx.images);
    applyBox(node, n);
    place(node, n, origin);
  } else {
    node = figma.createFrame();
    parent.appendChild(node);
    node.resize(Math.max(0.01, n.w), Math.max(0.01, n.h));
    node.fills = toPaints(n.fill, n.w, n.h, ctx.images);
    node.clipsContent = !!n.clip;
    applyBox(node, n);
    place(node, n, origin);
    for (var k = 0; k < (n.kids || []).length; k++) await buildNode(n.kids[k], node, { x: n.x, y: n.y }, ctx);
    if (ctx.layout && n.al) applyLayout(node, n, ctx);
  }
  node.name = n.name || node.name;
  tag(node, n);
  ctx.count++;
  return node;
}

// ---------------------------------------------------------------- auto layout
// The export proposes auto layout (n.al) where the canvas children sit exactly where Figma would put them. It is set
// here, then every child's laid-out box is compared with the canvas; more than 1px off anywhere and the frame goes
// back to absolute positions. What was built is kept in pluginData (alb, szb) so the return can tell edits apart.
function layoutOf(node) {
  var m = node.layoutMode;
  var o = { mode: m === 'HORIZONTAL' ? 'H' : m === 'VERTICAL' ? 'V' : 'GRID',
    pad: [node.paddingTop, node.paddingRight, node.paddingBottom, node.paddingLeft].map(function (v) { return round(v || 0); }),
    sz: [node.layoutSizingHorizontal, node.layoutSizingVertical] };
  if (m === 'GRID') {
    var tr = function (t) { return t.type === 'HUG' ? { t: 'HUG' } : { t: t.type, v: round(t.value || 0) }; };
    o.grid = { cols: node.gridColumnSizes.map(tr), rows: node.gridRowSizes.map(tr), cg: round(node.gridColumnGap || 0), rg: round(node.gridRowGap || 0) };
  } else {
    o.gap = round(node.itemSpacing || 0); o.main = node.primaryAxisAlignItems; o.cross = node.counterAxisAlignItems;
    if (node.layoutWrap === 'WRAP') { o.wrap = true; o.cgap = round(node.counterAxisSpacing || 0); }
  }
  return o;
}
function childLayoutOf(k) {
  var o = { sz: [k.layoutSizingHorizontal, k.layoutSizingVertical] };
  if (k.parent && k.parent.layoutMode === 'GRID') o.gc = [k.gridRowAnchorIndex, k.gridColumnAnchorIndex, k.gridRowSpan, k.gridColumnSpan, k.gridChildHorizontalAlign, k.gridChildVerticalAlign];
  return o;
}
function sizeChild(k, s, H) {
  var sz = s.sz || ['FIXED', 'FIXED'];
  if (k.type === 'TEXT') {
    if (sz[0] === 'HUG') k.textAutoResize = 'WIDTH_AND_HEIGHT';
    else {
      // no slack in a row: it would push every later child 1px along
      if (H && sz[0] === 'FIXED') k.resize(Math.max(1, s.w), k.height);
      k.textAutoResize = 'HEIGHT';
    }
  }
  k.layoutSizingHorizontal = sz[0];
  k.layoutSizingVertical = sz[1];
}
// null when every child sits where the canvas has it, else what is off
function layoutOff(node, n) {
  if (Math.abs(node.width - n.w) > 1 || Math.abs(node.height - n.h) > 1) return 'its size became ' + round(node.width) + '×' + round(node.height) + ' (canvas ' + round(n.w) + '×' + round(n.h) + ')';
  var spec = n.kids || [];
  for (var i = 0; i < spec.length; i++) {
    var s = spec[i], k = node.children[i];
    if (!k || s.abs) continue;
    var h = s.t === 'T' && s.ch != null ? s.ch : s.h;
    var dx = k.x - (s.x - n.x), dy = k.y - (s.y - n.y), dw = k.width - s.w, dh = k.height - h;
    if (s.t === 'T' && s.sz && s.sz[0] !== 'HUG') dw = Math.min(Math.abs(dw), Math.abs(dw - 1)); // a text box may keep its 1px slack
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || Math.abs(dw) > 1 || Math.abs(dh) > 1) return '"' + (s.name || k.name) + '" is ' + round(dx) + ', ' + round(dy) + ' off and ' + round(dw) + ', ' + round(dh) + ' bigger';
  }
  return null;
}
function undoLayout(node, n) {
  node.children.forEach(function (k) { try { if ('layoutSizingHorizontal' in k) { k.layoutSizingHorizontal = 'FIXED'; k.layoutSizingVertical = 'FIXED'; } } catch (e) {} });
  node.layoutMode = 'NONE';
  node.resize(Math.max(0.01, n.w), Math.max(0.01, n.h));
  var spec = n.kids || [], origin = { x: n.x, y: n.y };
  for (var i = 0; i < spec.length; i++) {
    var s = spec[i], k = node.children[i];
    if (!k) continue;
    if (k.type === 'TEXT') placeText(k, s, origin);
    else {
      if (s.t !== 'S' && (Math.abs(k.width - s.w) > 0.01 || Math.abs(k.height - s.h) > 0.01)) k.resize(Math.max(0.01, s.w), Math.max(0.01, s.h));
      place(k, s, origin);
    }
  }
}
function applyLayout(node, n, ctx) {
  var al = n.al, spec = n.kids || [], kids = node.children.slice();
  if (kids.length !== spec.length) return;
  var origin = { x: n.x, y: n.y };
  try {
    if (al.mode === 'GRID') {
      var g = al.grid;
      // children out first: a cell taken by an auto-placed child can't be given to another
      var hold = figma.createFrame();
      figma.currentPage.appendChild(hold);
      kids.forEach(function (k) { hold.appendChild(k); });
      node.layoutMode = 'GRID';
      node.gridRowCount = g.rows.length; node.gridColumnCount = g.cols.length;
      node.gridRowGap = g.rg; node.gridColumnGap = g.cg;
      g.cols.forEach(function (t, i) { node.gridColumnSizes[i].type = t.t; if (t.t !== 'HUG') node.gridColumnSizes[i].value = t.v; });
      g.rows.forEach(function (t, i) { node.gridRowSizes[i].type = t.t; if (t.t !== 'HUG') node.gridRowSizes[i].value = t.v; });
      kids.forEach(function (k, i) { node.appendChildAt(k, spec[i].gc[0], spec[i].gc[1]); });
      hold.remove();
      kids.forEach(function (k, i) {
        var c = spec[i].gc;
        k.gridRowSpan = c[2]; k.gridColumnSpan = c[3];
        k.gridChildHorizontalAlign = c[4]; k.gridChildVerticalAlign = c[5];
      });
    } else {
      node.layoutMode = al.mode === 'H' ? 'HORIZONTAL' : 'VERTICAL';
      if (al.wrap) { node.layoutWrap = 'WRAP'; node.counterAxisSpacing = al.cgap || 0; }
      node.itemSpacing = al.gap || 0;
      node.primaryAxisAlignItems = al.main;
      node.counterAxisAlignItems = al.cross;
    }
    node.paddingTop = al.pad[0]; node.paddingRight = al.pad[1]; node.paddingBottom = al.pad[2]; node.paddingLeft = al.pad[3];
    for (var i = 0; i < kids.length; i++) {
      if (spec[i].abs) { kids[i].layoutPositioning = 'ABSOLUTE'; if (kids[i].type === 'TEXT') placeText(kids[i], spec[i], origin); else place(kids[i], spec[i], origin); }
      else sizeChild(kids[i], spec[i], al.mode === 'H');
    }
    // its own sizing: hug or fixed here; fill is set by its parent's layout
    var own = n.sz || ['FIXED', 'FIXED'];
    node.resize(Math.max(0.01, n.w), Math.max(0.01, n.h)); // fixed axes at the canvas size; resize leaves both fixed
    node.layoutSizingHorizontal = own[0] === 'HUG' ? 'HUG' : 'FIXED';
    node.layoutSizingVertical = own[1] === 'HUG' ? 'HUG' : 'FIXED';
    var off = layoutOff(node, n);
    if (off) { undoLayout(node, n); ctx.fallbacks.push(n.name + ': ' + off); return; }
    node.setPluginData('alb', JSON.stringify(layoutOf(node)));
    node.children.forEach(function (k, i) { if (!spec[i].abs) k.setPluginData('szb', JSON.stringify(childLayoutOf(k))); });
    ctx.autoLayout++;
  } catch (e) {
    try { if (node.children.length !== kids.length) kids.forEach(function (k) { if (k.parent !== node) node.appendChild(k); }); undoLayout(node, n); } catch (e2) {}
    ctx.fallbacks.push(n.name + ': ' + (e && e.message || e));
  }
}

// quiet: Auto import builds in the background, so it leaves the user's selection and view alone
async function build(bundle, imageBytes, quiet) {
  var ctx = { images: {}, imgmap: {}, warnings: [], count: 0, subs: {}, wsubs: {}, fonts: {}, layout: bundle.layout === 'auto', autoLayout: 0, fallbacks: [] };
  // fonts first: every (family, weight, italic) the artboard uses
  var want = bundle.fonts || [];
  for (var i = 0; i < want.length; i++) {
    var f = want[i];
    var res = await resolveFont(f.fam, f.wt, f.it);
    await figma.loadFontAsync(res.fontName);
    ctx.fonts[f.fam + '|' + f.wt + '|' + (f.it ? 1 : 0)] = res.fontName;
    if (res.subst) ctx.subs[f.fam] = res.fontName.family;
    // a weight the family doesn't have in Figma (the browser fakes it): remember what stands in for it
    var got = weightOf(res.fontName.style);
    if (!res.subst && got !== (f.wt || 400)) {
      ctx.wsubs[f.fam + '|' + (f.wt || 400)] = got;
      ctx.warnings.push(f.fam + ' has no weight ' + (f.wt || 400) + ' in Figma: shown as ' + res.fontName.style + ' (the canvas keeps ' + (f.wt || 400) + ').');
    }
  }
  await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
  ctx.font = function (r) {
    return ctx.fonts[r.fam + '|' + r.wt + '|' + (r.it ? 1 : 0)] || { family: 'Inter', style: 'Regular' };
  };
  Object.keys(ctx.subs).forEach(function (k) { ctx.warnings.push('Font "' + k + '" is not available in Figma: shown as ' + ctx.subs[k] + ' (it stays ' + k + ' on the canvas).'); });
  // images
  Object.keys(imageBytes || {}).forEach(function (key) {
    try {
      var img = figma.createImage(imageBytes[key]);
      ctx.images[key] = img.hash;
      ctx.imgmap[img.hash] = bundle.images[key] ? bundle.images[key].orig : key;
    } catch (e) { ctx.warnings.push('Image ' + key.slice(0, 8) + ' could not be loaded: ' + e.message); }
  });
  // place the artboard to the right of everything on the page
  var page = figma.currentPage, right = 0, before = {};
  page.children.forEach(function (c) { right = Math.max(right, c.x + c.width); before[c.id] = true; });
  var root;
  try { root = await buildNode(bundle.root, page, { x: 0, y: 0 }, ctx); }
  catch (e) {
    // a half-built artboard would look like a finished one (and push the next import along): take it away again
    page.children.forEach(function (c) { if (!before[c.id]) { try { c.remove(); } catch (e2) {} } });
    throw e;
  }
  root.x = page.children.length > 1 ? Math.round(right + 200) : 0; root.y = 0;
  root.name = bundle.stem || root.name;
  root.setPluginData(PD, JSON.stringify({
    id: bundle.id, board: bundle.board, stem: bundle.stem, canvas: bundle.canvas, srcHash: bundle.srcHash,
    exportedAt: bundle.exportedAt, builtAt: new Date().toISOString(), imgmap: ctx.imgmap, subs: ctx.subs, wsubs: ctx.wsubs,
  }));
  if (ctx.layout) {
    ctx.warnings.push('Auto layout: ' + ctx.autoLayout + ' frame(s)' + (ctx.fallbacks.length ? ', ' + ctx.fallbacks.length + ' kept absolute because Figma laid them out differently: ' + ctx.fallbacks.slice(0, 6).join('; ') + (ctx.fallbacks.length > 6 ? ' …' : '') : '') + '.');
  }
  if (!quiet) {
    figma.currentPage.selection = [root];
    figma.viewport.scrollAndZoomIntoView([root]);
  }
  return { nodeId: root.id, layers: ctx.count, warnings: ctx.warnings, autoLayout: ctx.autoLayout, fallbacks: ctx.fallbacks };
}

// ---------------------------------------------------------------- serialize
var VECTORISH = { VECTOR: 1, BOOLEAN_OPERATION: 1, STAR: 1, POLYGON: 1, LINE: 1, ELLIPSE: 1 };
function onlyVectors(node) {
  if (VECTORISH[node.type]) return true;
  if (!('children' in node) || !node.children.length) return false;
  if (node.type !== 'GROUP' && node.type !== 'FRAME') return false;
  if (node.type === 'FRAME' && node.fills !== figma.mixed && node.fills.some(function (p) { return p.visible !== false && p.type === 'IMAGE'; })) return false;
  return node.children.every(function (c) { return c.visible === false || onlyVectors(c); });
}
function rgb255(c, a) { return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255), round(a == null ? 1 : a, 1000)]; }
function readPaints(paints, w, h, ctx) {
  if (paints === figma.mixed || !paints) return [];
  var out = [];
  paints.forEach(function (p) {
    if (p.visible === false) return;
    var op = p.opacity == null ? 1 : p.opacity;
    if (p.type === 'SOLID') out.push({ type: 'SOLID', col: rgb255(p.color, op) });
    else if (p.type === 'GRADIENT_LINEAR' || p.type === 'GRADIENT_RADIAL' || p.type === 'GRADIENT_ANGULAR' || p.type === 'GRADIENT_DIAMOND') {
      var g = { type: p.type, stops: p.gradientStops.map(function (s) { return { pos: round(s.position, 10000), col: rgb255(s.color, s.color.a * op) }; }) };
      if (p.type === 'GRADIENT_LINEAR') {
        var M = inv(p.gradientTransform);
        var ap = function (x, y) { return [(M[0][0] * x + M[0][1] * y + M[0][2]) * w, (M[1][0] * x + M[1][1] * y + M[1][2]) * h]; };
        var P0 = ap(0, 0.5), P1 = ap(1, 0.5);
        var ang = Math.atan2(P1[0] - P0[0], -(P1[1] - P0[1])) * 180 / Math.PI;
        if (ang < 0) ang += 360;
        var a = ang * Math.PI / 180, dx = Math.sin(a), dy = -Math.cos(a);
        var L = Math.abs(w * dx) + Math.abs(h * dy) || 1;
        g.stops = g.stops.map(function (s) {
          var qx = P0[0] + s.pos * (P1[0] - P0[0]), qy = P0[1] + s.pos * (P1[1] - P0[1]);
          return { pos: round(((qx - w / 2) * dx + (qy - h / 2) * dy) / L + 0.5, 10000), col: s.col };
        });
        g.angle = round(ang);
      }
      out.push(g);
    } else if (p.type === 'IMAGE' && p.imageHash) {
      out.push({ type: 'IMAGE', hash: p.imageHash, fit: p.scaleMode === 'FIT' ? 'FIT' : p.scaleMode === 'CROP' ? 'STRETCH' : p.scaleMode === 'TILE' ? 'TILE' : 'FILL', opacity: op < 1 ? op : undefined });
      ctx.hashes[p.imageHash] = true;
    }
  });
  return out;
}
function readStroke(node) {
  if (!('strokes' in node) || node.strokes === figma.mixed || !node.strokes.length) return null;
  var p = node.strokes.filter(function (s) { return s.visible !== false && s.type === 'SOLID'; })[0];
  if (!p) return null;
  var col = rgb255(p.color, p.opacity == null ? 1 : p.opacity);
  var dash = node.dashPattern && node.dashPattern.length ? (node.dashPattern[0] <= (node.strokeWeight || 1) ? 'dotted' : 'dashed') : null;
  if (node.strokeWeight !== figma.mixed) return { col: col, w: node.strokeWeight, sides: null, dash: dash };
  return { col: col, w: null, sides: [node.strokeTopWeight, node.strokeRightWeight, node.strokeBottomWeight, node.strokeLeftWeight], dash: dash };
}
function readRadius(node) {
  if (!('topLeftRadius' in node)) return null;
  var r = [node.topLeftRadius, node.topRightRadius, node.bottomRightRadius, node.bottomLeftRadius].map(function (x) { return round(x || 0); });
  return r.some(function (x) { return x > 0; }) ? r : null;
}
function readEffects(node) {
  if (!('effects' in node)) return [];
  return node.effects.filter(function (e) { return e.visible !== false; }).map(function (e) {
    if (e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW') return { type: e.type, x: round(e.offset.x), y: round(e.offset.y), blur: round(e.radius), spread: round(e.spread || 0), col: rgb255(e.color, e.color.a) };
    return { type: e.type, blur: round(e.radius) };
  });
}
function geomOf(node, origin) {
  var m = node.absoluteTransform, a = m[0][0], c = m[1][0];
  var rot = Math.atan2(c, a) * 180 / Math.PI;
  var w = node.width, h = node.height;
  var cx = m[0][0] * w / 2 + m[0][1] * h / 2 + m[0][2], cy = m[1][0] * w / 2 + m[1][1] * h / 2 + m[1][2];
  var g = { x: round(cx - w / 2 - origin.x), y: round(cy - h / 2 - origin.y), w: round(w), h: round(h) };
  if (Math.abs(rot) > 0.05) g.rot = round(rot);
  return g;
}
async function readNode(node, origin, ctx) {
  var base = geomOf(node, origin);
  base.name = node.name;
  base.figmaId = node.id;
  var tpl = node.getPluginData('tpl');
  if (tpl !== '') { base.tpl = +tpl; base.role = node.getPluginData('role'); base.file = node.getPluginData('file') || undefined; var idx = node.getPluginData('idx'); if (idx !== '') base.idx = +idx; }
  if (node.visible === false) { base.visible = false; if (base.tpl == null) return null; return Object.assign({ t: 'F' }, base); }
  if ('opacity' in node && node.opacity < 1) base.op = round(node.opacity, 1000);
  // auto layout: the child's sizing now and as built (szb), whether it is placed freely
  var par = node.parent;
  if (par && 'layoutMode' in par && par.layoutMode !== 'NONE') {
    var cl = childLayoutOf(node);
    base.sz = cl.sz; if (cl.gc) base.gc = cl.gc;
    if (node.layoutPositioning === 'ABSOLUTE') base.abs = true;
  }
  var szb = node.getPluginData('szb');
  if (szb) { try { var b0 = JSON.parse(szb); base.szb = b0.sz; if (b0.gc) base.gcb = b0.gc; } catch (e) {} }
  if ('blendMode' in node && node.blendMode !== 'PASS_THROUGH' && node.blendMode !== 'NORMAL') base.blend = node.blendMode;

  if (node.type === 'TEXT') {
    var segs = node.getStyledTextSegments(['fontName', 'fontSize', 'fills', 'letterSpacing', 'lineHeight', 'textDecoration', 'textCase']);
    var runs = segs.map(function (s) {
      var fill = (s.fills || []).filter(function (p) { return p.type === 'SOLID' && p.visible !== false; })[0];
      var lh = s.lineHeight.unit === 'PIXELS' ? round(s.lineHeight.value) : s.lineHeight.unit === 'PERCENT' ? round(s.lineHeight.value / 100 * s.fontSize) : null;
      var ls = s.letterSpacing.unit === 'PIXELS' ? round(s.letterSpacing.value) : round(s.letterSpacing.value / 100 * s.fontSize);
      return { s: s.start, e: s.end, fam: s.fontName.family, wt: weightOf(s.fontName.style), it: isItalic(s.fontName.style), size: round(s.fontSize),
        lh: lh, lhr: s.lineHeight.unit === 'PERCENT' ? round(s.lineHeight.value / 100, 1000) : undefined, ls: ls, col: fill ? rgb255(fill.color, fill.opacity == null ? 1 : fill.opacity) : [0, 0, 0, 1], deco: s.textDecoration, tcase: s.textCase };
    });
    return Object.assign({ t: 'T', chars: node.characters, runs: runs, align: node.textAlignHorizontal, auto: node.textAutoResize,
      trunc: node.textTruncation === 'ENDING' || undefined, fx: readEffects(node) }, base);
  }
  var role = node.getPluginData('role');
  if (role === 'clip' && node.type === 'VECTOR') {
    var vp = node.vectorPaths;
    var v = Object.assign({ t: 'V' }, base, { fill: readPaints(node.fills === figma.mixed ? [] : node.fills, node.width, node.height, ctx),
      path: vp.map(function (q) { return q.data; }).join(' ') });
    if (JSON.stringify(vp) !== node.getPluginData('vp')) v.changed = true;
    return v;
  }
  if (role === 'svg' || (base.tpl == null && onlyVectors(node))) {
    var fp = fingerprint(node), was = node.getPluginData('fp');
    var out = Object.assign({ t: 'S' }, base);
    if (base.tpl == null || fp !== was) {
      out.svg = await node.exportAsync({ format: 'SVG_STRING', svgOutlineText: true, svgIdAttribute: false, svgSimplifyStroke: true });
      out.changed = true;
    }
    return out;
  }
  var fill = 'fills' in node ? readPaints(node.fills, node.width, node.height, ctx) : [];
  var o = Object.assign({ t: node.type === 'RECTANGLE' && fill.length === 1 && fill[0].type === 'IMAGE' ? 'I' : node.type === 'GROUP' ? 'G' : 'F' }, base, {
    fill: fill, stroke: readStroke(node), radius: readRadius(node), fx: readEffects(node), clip: 'clipsContent' in node ? node.clipsContent : false,
  });
  if ('layoutMode' in node && node.layoutMode !== 'NONE') o.lay = layoutOf(node);
  var alb = node.getPluginData('alb');
  if (alb) { try { o.alb = JSON.parse(alb); } catch (e) {} }
  if (node.type === 'ELLIPSE') o.radius = [base.w / 2, base.w / 2, base.w / 2, base.w / 2].map(function () { return round(Math.min(base.w, base.h) / 2); });
  if ('children' in node) {
    o.kids = [];
    // groups have no box of their own: their children keep the same origin
    for (var i = 0; i < node.children.length; i++) {
      var k = await readNode(node.children[i], origin, ctx);
      if (k) o.kids.push(k);
    }
  }
  return o;
}

async function serialize(frame, opts) {
  var meta = {};
  try { meta = JSON.parse(frame.getPluginData(PD) || '{}'); } catch (e) {}
  var ctx = { hashes: {} };
  var m = frame.absoluteTransform;
  var origin = { x: m[0][2], y: m[1][2] };
  var root = await readNode(frame, origin, ctx);
  root.role = 'board'; root.x = 0; root.y = 0;
  var imgmap = meta.imgmap || {};
  var newImages = {};
  var hs = Object.keys(ctx.hashes);
  for (var i = 0; i < hs.length; i++) {
    if (imgmap[hs[i]]) continue;
    var img = figma.getImageByHash(hs[i]);
    if (img) newImages[hs[i]] = await img.getBytesAsync();
  }
  var png = opts && opts.png === false ? null : await frame.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 1 } });
  return {
    v: 1, kind: 'figma-return', id: meta.id || null, board: meta.board || null, stem: meta.stem || null, canvas: meta.canvas || null,
    srcHash: meta.srcHash || null, exportedAt: meta.exportedAt || null, frameName: frame.name, figmaNodeId: frame.id, sentAt: new Date().toISOString(),
    root: root, imgmap: imgmap, subs: meta.subs || {}, wsubs: meta.wsubs || {}, newImages: newImages, png: png,
  };
}

// ---------------------------------------------------------------- selection + messages
function selectionInfo() {
  var sel = figma.currentPage.selection;
  var f = sel.length === 1 ? sel[0] : null;
  // climb to the artboard frame if a layer inside one is selected
  var top = f;
  while (top && top.parent && top.parent.type !== 'PAGE') top = top.parent;
  if (top && (top.type === 'FRAME' || top.type === 'COMPONENT')) {
    var meta = null;
    try { meta = JSON.parse(top.getPluginData(PD) || 'null'); } catch (e) {}
    return { ok: true, id: top.id, name: top.name, w: Math.round(top.width), h: Math.round(top.height), bridge: meta ? { id: meta.id, board: meta.board, stem: meta.stem, canvas: meta.canvas } : null };
  }
  return { ok: false, count: sel.length };
}
figma.on('selectionchange', function () { figma.ui.postMessage({ type: 'selection', info: selectionInfo() }); });

figma.ui.onmessage = async function (msg) {
  try {
    if (msg.type === 'hello') {
      figma.ui.postMessage({ type: 'selection', info: selectionInfo() });
      // the Auto import switch first: the key starts the first refresh, which may then import
      figma.ui.postMessage({ type: 'auto', on: !!(await figma.clientStorage.getAsync('autoImport')) });
      figma.ui.postMessage({ type: 'key', key: (await figma.clientStorage.getAsync('pairingKey')) || '' });
    } else if (msg.type === 'set-key') {
      await figma.clientStorage.setAsync('pairingKey', String(msg.key || ''));
      figma.ui.postMessage({ type: 'key', key: String(msg.key || '') });
    } else if (msg.type === 'set-auto') {
      await figma.clientStorage.setAsync('autoImport', !!msg.on);
    } else if (msg.type === 'notify') {
      figma.notify(String(msg.text || ''), { timeout: 5000 });
    }
    else if (msg.type === 'build') {
      var res = await build(msg.bundle, msg.images, !!msg.quiet);
      figma.ui.postMessage({ type: 'built', res: res, id: msg.bundle.id });
    } else if (msg.type === 'serialize') {
      var info = selectionInfo();
      if (!info.ok) throw new Error('Select one frame (an artboard) first.');
      var frame = await figma.getNodeByIdAsync(info.id);
      var payload = await serialize(frame, msg.opts || {});
      figma.ui.postMessage({ type: 'serialized', payload: payload });
    } else if (msg.type === 'reveal') {
      // after Import all: select the new artboards on this page and bring them all into view
      var nodes = [];
      for (var i = 0; i < (msg.ids || []).length; i++) {
        var nd = await figma.getNodeByIdAsync(msg.ids[i]);
        if (nd && nd.parent && nd.parent.id === figma.currentPage.id) nodes.push(nd);
      }
      if (nodes.length) { figma.currentPage.selection = nodes; figma.viewport.scrollAndZoomIntoView(nodes); }
    }
  } catch (e) {
    // op says which request failed, so the UI can tell a failed build from a failed Send back
    figma.ui.postMessage({ type: 'error', op: msg && msg.type, message: String(e && e.message || e) });
  }
};

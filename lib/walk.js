// Runs inside the rendered artboard page. Walks the live DOM and returns a "figjson" tree that the Figma plugin
// builds as frames, text, vectors and images. Every node keeps the canvas runtime's template index (data-dc-tpl)
// so edits made in Figma can be patched back onto the exact element in the .dc.html source.
//
// Coordinates are absolute, in CSS px, relative to the artboard's top-left. Colours are [r,g,b,a] with r,g,b 0-255.
// Node kinds (t): F frame (an element's box), T text, S svg (vector), I image (an <img> or replaced element).
// Node kinds also include V (a vector path: an element's clip-path polygon, with the element's paint).
// Roles: box (element box), text (an element's own text), anon (a bare text run inside a container), svg, img,
// bgimg (a background image drawn at its own size, idx = its layer), clip (the clip-path shape of an element).
(function () {
  const ctx2d = document.createElement('canvas').getContext('2d');
  const round = (n, p = 100) => Math.round(n * p) / p;

  function color(c) {
    if (!c || c === 'transparent') return null;
    let m = /^rgba?\(([^)]+)\)$/.exec(c);
    if (!m) { ctx2d.fillStyle = '#000'; ctx2d.fillStyle = c; c = ctx2d.fillStyle; m = /^rgba?\(([^)]+)\)$/.exec(c); }
    if (!m && /^#[0-9a-f]{6}$/i.test(c)) return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16), 1];
    if (!m) return null;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat);
    const a = p.length > 3 ? p[3] : 1;
    if (a <= 0) return null;
    return [Math.round(p[0]), Math.round(p[1]), Math.round(p[2]), round(a, 1000)];
  }

  // split on top-level commas (not inside parentheses)
  function splitTop(s, sep = ',') {
    const out = []; let depth = 0, cur = '';
    for (const ch of s) {
      if (ch === '(') depth++; else if (ch === ')') depth--;
      if (ch === sep && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  const px = (v) => (v && v !== 'normal' && v !== 'none' ? parseFloat(v) || 0 : 0);

  function shadows(v) {
    if (!v || v === 'none') return [];
    return splitTop(v).map((s) => {
      const cm = /(rgba?\([^)]*\)|#[0-9a-f]+|[a-z]+\([^)]*\))/i.exec(s);
      const col = color(cm ? cm[1] : 'black');
      const rest = (cm ? s.replace(cm[1], '') : s).trim();
      const inset = /\binset\b/.test(rest);
      const n = rest.replace('inset', '').trim().split(/\s+/).map(parseFloat);
      if (!col) return null;
      return { type: inset ? 'INNER_SHADOW' : 'DROP_SHADOW', x: n[0] || 0, y: n[1] || 0, blur: n[2] || 0, spread: n[3] || 0, col };
    }).filter(Boolean);
  }

  // linear-gradient(...) / radial-gradient(...) -> {type, angle, stops:[{pos, col}]}
  function gradient(v) {
    const m = /^(repeating-)?(linear|radial)-gradient\((.*)\)$/s.exec(v.trim());
    if (!m || m[1]) return null;
    const parts = splitTop(m[3]);
    let angle = 180, shape = null;
    if (m[2] === 'linear') {
      const first = parts[0];
      if (/deg|turn|rad|grad/.test(first) && !/rgb|#/.test(first)) {
        const a = parseFloat(first);
        angle = /turn/.test(first) ? a * 360 : /rad/.test(first) && !/grad/.test(first) ? a * 180 / Math.PI : /grad/.test(first) ? a * 0.9 : a;
        parts.shift();
      } else if (/^to /.test(first)) {
        const map = { 'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270, 'to top right': 45, 'to right top': 45,
          'to bottom right': 135, 'to right bottom': 135, 'to bottom left': 225, 'to left bottom': 225, 'to top left': 315, 'to left top': 315 };
        angle = map[first] ?? 180; parts.shift();
      }
    } else if (!/rgb|#/.test(parts[0])) { shape = parts.shift(); }
    const stops = [];
    for (const p of parts) {
      const cm = /(rgba?\([^)]*\)|#[0-9a-f]+|[a-z]+\([^)]*\)|transparent)/i.exec(p);
      if (!cm) continue;
      const rest = p.replace(cm[1], '').trim();
      const col = color(cm[1]) || [0, 0, 0, 0];
      const pos = rest.split(/\s+/).filter(Boolean);
      if (!pos.length) stops.push({ pos: null, col });
      for (const q of pos) stops.push({ pos: /%$/.test(q) ? parseFloat(q) / 100 : null, px: /px$/.test(q) ? parseFloat(q) : null, col });
    }
    if (stops.length < 2) return null;
    // fill missing positions evenly between known ones
    if (stops[0].pos == null && stops[0].px == null) stops[0].pos = 0;
    const last = stops[stops.length - 1];
    if (last.pos == null && last.px == null) last.pos = 1;
    return { type: m[2] === 'linear' ? 'LINEAR' : 'RADIAL', angle, shape, stops };
  }

  function bgPaints(cs, w, h, place) {
    const paints = [];
    const bc = color(cs.backgroundColor);
    if (bc) paints.push({ type: 'SOLID', col: bc });
    const bi = cs.backgroundImage;
    if (bi && bi !== 'none') {
      const layers = splitTop(bi).reverse(); // CSS lists top layer first; Figma paints last on top
      const sizes = splitTop(cs.backgroundSize).reverse();
      layers.forEach((l, i) => {
        const um = /^url\("?(.*?)"?\)$/.exec(l);
        if (um) {
          if (place && place(um[1], layers.length - 1 - i, layers.length)) return; // drawn at its own size: an image node
          const size = sizes[i] || 'auto';
          paints.push({ type: 'IMAGE', src: um[1], fit: size === 'cover' ? 'FILL' : size === 'contain' ? 'FIT' : /100%\s+100%/.test(size) ? 'STRETCH' : 'FILL' });
          return;
        }
        const g = gradient(l);
        if (g) {
          for (const s of g.stops) if (s.pos == null && s.px != null) s.pos = s.px / (g.type === 'LINEAR' ? gradLen(g.angle, w, h) : Math.max(w, h));
          // interpolate still-missing positions
          for (let a = 0; a < g.stops.length; a++) {
            if (g.stops[a].pos != null) continue;
            let b = a; while (g.stops[b].pos == null) b++;
            const p0 = g.stops[a - 1].pos, p1 = g.stops[b].pos;
            for (let k = a; k < b; k++) g.stops[k].pos = p0 + (p1 - p0) * (k - a + 1) / (b - a + 1);
          }
          paints.push({ type: 'GRADIENT_' + g.type, angle: g.angle, shape: g.shape, stops: g.stops.map((s) => ({ pos: round(s.pos, 10000), col: s.col })) });
        }
      });
    }
    return paints;
  }
  // "22px", "50%", "calc(100% - 10px)" -> px (ref is what 100% means); null when it can't be read
  function lenOf(tok, ref) {
    tok = String(tok || '').trim();
    if (tok === '0') return 0;
    if (/^-?[\d.]+px$/.test(tok)) return parseFloat(tok);
    if (/^-?[\d.]+%$/.test(tok)) return parseFloat(tok) / 100 * ref;
    const c = /^calc\((.*)\)$/.exec(tok);
    if (c) {
      let sum = 0, m; const re = /([+-])?\s*(-?[\d.]+)(px|%)/g;
      while ((m = re.exec(c[1]))) { const v = m[3] === '%' ? +m[2] / 100 * ref : +m[2]; sum += m[1] === '-' ? -v : v; }
      return sum;
    }
    return null;
  }
  // natural sizes of background images: [w, h], {ratio} (an SVG with only a viewBox) or null; filled by prep()
  const NAT = new Map();
  function svgSize(url) {
    const m = /^data:image\/svg\+xml(;base64)?,([\s\S]*)$/.exec(url);
    if (!m) return undefined;
    let s; try { s = m[1] ? atob(m[2]) : decodeURIComponent(m[2]); } catch (e) { return null; }
    const tag = (/<svg\b[^>]*>/i.exec(s) || [''])[0];
    const num = (a) => { const v = new RegExp('\\s' + a + '\\s*=\\s*["\']\\s*([\\d.]+)(px)?\\s*["\']', 'i').exec(tag); return v ? +v[1] : null; };
    const vb = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag);
    const w = num('width'), h = num('height');
    if (w && h) return [w, h];
    if (vb && +vb[1] && +vb[2]) { const r = +vb[1] / +vb[2]; return w ? [w, w / r] : h ? [h * r, h] : { ratio: r }; }
    return null;
  }
  async function prep() {
    const urls = new Set();
    for (const el of document.querySelectorAll('#dc-root *')) {
      const bi = getComputedStyle(el).backgroundImage;
      if (bi && bi.includes('url(')) for (const l of splitTop(bi)) { const um = /^url\("?(.*?)"?\)$/.exec(l.trim()); if (um) urls.add(um[1]); }
    }
    await Promise.all([...urls].map(async (u) => {
      if (NAT.has(u)) return;
      const sv = svgSize(u);
      if (sv !== undefined) { NAT.set(u, sv); return; }
      const img = new Image(); img.src = u;
      try { await img.decode(); NAT.set(u, [img.naturalWidth, img.naturalHeight]); } catch (e) { NAT.set(u, null); }
    }));
  }
  // A no-repeat url() layer drawn at its own size and place inside the box (an icon on a round button): its rect in
  // artboard px, or null when it covers the box (then it stays a paint of the frame).
  function placedLayer(cs, i, url, g) {
    if (g.rot) return null;
    const pick = (v) => { const a = splitTop(v || ''); return String(a.length ? a[i % a.length] : '').trim(); };
    if (!/^no-repeat( no-repeat)?$/.test(pick(cs.backgroundRepeat))) return null;
    const size = pick(cs.backgroundSize);
    if (size === 'cover' || size === 'contain') return null;
    const bl = px(cs.borderLeftWidth), bt = px(cs.borderTopWidth);
    const W = g.w - bl - px(cs.borderRightWidth), H = g.h - bt - px(cs.borderBottomWidth);
    const nat = NAT.get(url);
    const ratio = Array.isArray(nat) ? nat[0] / nat[1] : nat && nat.ratio;
    const [ts, us] = size.split(/\s+(?![^(]*\))/);
    let sw = !ts || ts === 'auto' ? null : lenOf(ts, W), sh = !us || us === 'auto' ? null : lenOf(us, H);
    if (sw == null && sh == null) { if (!Array.isArray(nat)) return null; [sw, sh] = nat; }
    else if (sh == null) { if (!ratio) return null; sh = sw / ratio; }
    else if (sw == null) { if (!ratio) return null; sw = sh * ratio; }
    if (Math.abs(sw - W) < 0.5 && Math.abs(sh - H) < 0.5) return null;
    const [p0, p1] = pick(cs.backgroundPosition).split(/\s+(?![^(]*\))/);
    const ox = lenOf(p0, W - sw), oy = lenOf(p1 || '50%', H - sh);
    if (ox == null || oy == null) return null;
    return { x: round(g.x + bl + ox), y: round(g.y + bt + oy), w: round(sw), h: round(sh) };
  }
  // clip-path: polygon(...) as points in the element's own px; null for none, undefined for shapes we can't draw
  function clipPoly(cs, g) {
    const cp = (cs.clipPath || 'none').trim();
    if (cp === 'none') return null;
    const m = /^polygon\(([\s\S]*)\)$/.exec(cp);
    if (!m || g.rot) return undefined;
    const body = m[1].replace(/^\s*(nonzero|evenodd)\s*,/, '');
    const pts = splitTop(body).map((pair) => { const [a, b] = pair.trim().split(/\s+(?![^(]*\))/); return [lenOf(a, g.w), lenOf(b, g.h)]; });
    return pts.length >= 3 && pts.every((q) => q[0] != null && q[1] != null) ? pts : undefined;
  }
  function gradLen(angle, w, h) { const a = angle * Math.PI / 180; return Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a)); }

  function radii(cs, w, h) {
    const one = (v, base) => { const p = v.split(/\s+/)[0]; return /%$/.test(p) ? parseFloat(p) / 100 * base : parseFloat(p) || 0; };
    const r = [
      Math.min(one(cs.borderTopLeftRadius, w), one(cs.borderTopLeftRadius.split(/\s+/).pop(), h)),
      Math.min(one(cs.borderTopRightRadius, w), one(cs.borderTopRightRadius.split(/\s+/).pop(), h)),
      Math.min(one(cs.borderBottomRightRadius, w), one(cs.borderBottomRightRadius.split(/\s+/).pop(), h)),
      Math.min(one(cs.borderBottomLeftRadius, w), one(cs.borderBottomLeftRadius.split(/\s+/).pop(), h)),
    ].map((x) => round(Math.min(x, Math.min(w, h) / 2)));
    return r.some((x) => x > 0) ? r : null;
  }

  function border(cs) {
    const sides = ['Top', 'Right', 'Bottom', 'Left'].map((s) => ({
      w: cs['border' + s + 'Style'] === 'none' || cs['border' + s + 'Style'] === 'hidden' ? 0 : px(cs['border' + s + 'Width']),
      col: color(cs['border' + s + 'Color']), style: cs['border' + s + 'Style'],
    }));
    const vis = sides.filter((s) => s.w > 0 && s.col);
    if (!vis.length) return null;
    const col = vis[0].col;
    const uniform = sides.every((s) => s.w === sides[0].w);
    return { col, w: uniform ? sides[0].w : null, sides: uniform ? null : sides.map((s) => (s.col ? s.w : 0)), dash: /dashed|dotted/.test(vis[0].style) ? vis[0].style : null };
  }

  function effects(cs) {
    const fx = shadows(cs.boxShadow);
    const fb = /blur\(([\d.]+)px\)/.exec(cs.filter || ''); if (fb) fx.push({ type: 'LAYER_BLUR', blur: +fb[1] });
    const bb = /blur\(([\d.]+)px\)/.exec(cs.backdropFilter || ''); if (bb) fx.push({ type: 'BACKGROUND_BLUR', blur: +bb[1] });
    return fx;
  }

  const INLINE_OK = new Set(['inline', 'contents']);
  function boxPaint(cs) {
    return !!(color(cs.backgroundColor) || (cs.backgroundImage && cs.backgroundImage !== 'none') || border(cs) || (cs.boxShadow && cs.boxShadow !== 'none'));
  }
  const hasText = (n) => /\S/.test(n.textContent || '');
  // an element whose whole content is text, <br> and plain inline wrappers (b, i, a, span...) without boxes
  function isTextLeaf(el) {
    if (!hasText(el)) return false;
    for (const c of el.childNodes) {
      if (c.nodeType === 3 || c.nodeType === 8) continue;
      if (c.nodeType !== 1) return false;
      const tag = c.tagName.toLowerCase();
      if (tag === 'br') continue;
      if (['img', 'svg', 'video', 'canvas', 'iframe', 'input', 'button', 'select', 'textarea', 'picture'].includes(tag)) return false;
      const cs = getComputedStyle(c);
      if (cs.display === 'none') continue;
      if (!INLINE_OK.has(cs.display) || boxPaint(cs) || cs.position === 'absolute' || cs.position === 'fixed' || px(cs.paddingLeft) + px(cs.paddingRight) > 0) return false;
      if (c.childElementCount && !isTextLeaf(c) && hasText(c)) return false;
    }
    return true;
  }
  const isSrOnly = (el, r) => r.width <= 1 && r.height <= 1;

  // Generic families resolve to the platform font Chrome drew with (the layout was measured in it): Figma gets that
  // font when the machine has it, and falls back to Inter otherwise (the plugin reports the substitution).
  const PLATFORM = /Win/.test(navigator.platform) ? 'win' : /Mac/.test(navigator.platform) ? 'mac' : 'other';
  const PLATFORM_FONT = {
    win: { system: 'Segoe UI', sans: 'Arial', serif: 'Times New Roman', mono: 'Consolas' },
    mac: { system: 'SF Pro Text', sans: 'Helvetica', serif: 'Times', mono: 'Menlo' },
    other: { system: 'Inter', sans: 'Inter', serif: 'Inter', mono: 'Inter' },
  };
  const GENERIC_KIND = { 'system-ui': 'system', 'ui-sans-serif': 'system', '-apple-system': 'macsys', blinkmacsystemfont: 'macsys',
    'sans-serif': 'sans', cursive: 'sans', fantasy: 'sans', serif: 'serif', 'ui-serif': 'serif', monospace: 'mono', 'ui-monospace': 'mono' };
  // a named local font is installed when it changes the width of a test string against two different fallbacks
  function installed(name) {
    const w = (f) => { ctx2d.font = f; return ctx2d.measureText('mmmmmmmmmmlli1WQ@#').width; };
    return w(`72px "${name}", monospace`) !== w('72px monospace') || w(`72px "${name}", serif`) !== w('72px serif');
  }
  const famCache = new Map();
  function family(stack, wt, it) {
    const key = stack + '|' + wt + '|' + it;
    if (famCache.has(key)) return famCache.get(key);
    const names = splitTop(stack).map((s) => s.trim().replace(/^["']|["']$/g, ''));
    let out = null;
    for (const n of names) {
      const kind = GENERIC_KIND[n.toLowerCase()];
      if (kind === 'macsys') { if (PLATFORM === 'mac') { out = { fam: PLATFORM_FONT.mac.system, subst: n }; break; } continue; }
      if (kind) { out = { fam: PLATFORM_FONT[PLATFORM][kind], subst: n }; break; }
      const q = `${it ? 'italic ' : ''}${wt} 16px "${n}"`;
      let ok = false;
      try { ok = document.fonts.check(q) && [...document.fonts].some((f) => f.family.replace(/["']/g, '') === n && f.status === 'loaded'); } catch (e) {}
      if (ok || installed(n)) { out = { fam: n }; break; }
    }
    if (!out) out = { fam: names[0] || 'Inter' };
    famCache.set(key, out);
    return out;
  }

  // A line height that follows the font size (unitless, or em set on this element) behaves like Figma's PERCENT:
  // change the size and the spacing scales. Measured by doubling the size for a moment.
  const relCache = new Map();
  function lhRatio(el, cs) {
    if (!el || cs.lineHeight === 'normal') return null;
    if (relCache.has(el)) return relCache.get(el);
    const size = parseFloat(cs.fontSize), lh = parseFloat(cs.lineHeight);
    const had = el.getAttribute('style');
    el.style.setProperty('font-size', (size * 2) + 'px', 'important');
    const lh2 = parseFloat(getComputedStyle(el).lineHeight);
    if (had == null) el.removeAttribute('style'); else el.setAttribute('style', had);
    const r = size > 0 && Math.abs(lh2 - lh * 2) < 0.5 ? Math.round((lh / size) * 1000) / 1000 : null;
    relCache.set(el, r);
    return r;
  }

  function runStyle(cs, el) {
    const wt = parseInt(cs.fontWeight, 10) || 400;
    const it = cs.fontStyle === 'italic' || cs.fontStyle === 'oblique';
    const f = family(cs.fontFamily, wt, it);
    const size = round(parseFloat(cs.fontSize));
    const deco = (cs.textDecorationLine || '').includes('underline') ? 'UNDERLINE' : (cs.textDecorationLine || '').includes('line-through') ? 'STRIKETHROUGH' : 'NONE';
    const tt = cs.textTransform;
    return {
      fam: f.fam, ...(f.subst ? { subst: f.subst } : {}), wt, it, size,
      lh: cs.lineHeight === 'normal' ? null : round(parseFloat(cs.lineHeight)),
      ...(lhRatio(el, cs) ? { lhr: lhRatio(el, cs) } : {}),
      ls: cs.letterSpacing === 'normal' ? 0 : round(parseFloat(cs.letterSpacing)),
      col: color(cs.color) || [0, 0, 0, 1],
      deco, tcase: tt === 'uppercase' ? 'UPPER' : tt === 'lowercase' ? 'LOWER' : tt === 'capitalize' ? 'TITLE' : 'ORIGINAL',
    };
  }
  const sameStyle = (a, b) => ['fam', 'wt', 'it', 'size', 'lh', 'lhr', 'ls', 'deco', 'tcase'].every((k) => a[k] === b[k]) && a.col.join() === b.col.join();

  const pascal = (s) => (s || '').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('').replace(/^[0-9]+/, '');
  const TAGNAME = { a: 'Link', p: 'Text', h1: 'Heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', li: 'Item', ul: 'List', ol: 'List', nav: 'Nav', header: 'Header', footer: 'Footer', main: 'Main', section: 'Section', figure: 'Figure', img: 'Image', svg: 'Icon', button: 'Button', span: 'Span', div: 'Box', dl: 'List', dt: 'Term', dd: 'Detail', b: 'Bold', strong: 'Bold', label: 'Label', input: 'Input' };
  function nameOf(el) {
    const dn = el.getAttribute('data-node') || el.getAttribute('data-name');
    if (dn) return pascal(dn) || 'Layer';
    if (el.id) return pascal(el.id) || 'Layer';
    const cls = [...el.classList].filter((c) => !/^(sc-|dc-)/.test(c));
    // the most specific class: BEM modifiers ("card--featured") read better than the block
    const pick = cls.find((c) => c.includes('--')) || cls[0];
    if (pick) return pascal(pick) || 'Layer';
    return TAGNAME[el.tagName.toLowerCase()] || pascal(el.tagName.toLowerCase()) || 'Layer';
  }

  function geom(el, origin) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    let rot = 0, w = r.width, h = r.height, x = r.left - origin.x, y = r.top - origin.y;
    const t = cs.transform;
    if (t && t !== 'none') {
      const m = /matrix\(([^)]+)\)/.exec(t);
      if (m) {
        const [a, b] = m[1].split(',').map(parseFloat);
        rot = Math.atan2(b, a) * 180 / Math.PI;
        if (Math.abs(rot) > 0.01) {
          w = el.offsetWidth || w; h = el.offsetHeight || h;
          const cx = r.left + r.width / 2 - origin.x, cy = r.top + r.height / 2 - origin.y;
          x = cx - w / 2; y = cy - h / 2; // unrotated box centred on the same point
        } else rot = 0;
      }
    }
    return { x: round(x), y: round(y), w: round(w), h: round(h), ...(rot ? { rot: round(rot) } : {}) };
  }

  function contentBox(el, g) {
    const cs = getComputedStyle(el);
    const l = px(cs.borderLeftWidth) + px(cs.paddingLeft), t = px(cs.borderTopWidth) + px(cs.paddingTop);
    const r = px(cs.borderRightWidth) + px(cs.paddingRight), b = px(cs.borderBottomWidth) + px(cs.paddingBottom);
    return { x: round(g.x + l), y: round(g.y + t), w: round(Math.max(0, g.w - l - r)), h: round(Math.max(0, g.h - t - b)) };
  }

  function rangeBox(node, origin) {
    const rg = document.createRange(); rg.selectNodeContents(node);
    const rects = [...rg.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length) return null;
    const x0 = Math.min(...rects.map((r) => r.left)), y0 = Math.min(...rects.map((r) => r.top));
    const x1 = Math.max(...rects.map((r) => r.right)), y1 = Math.max(...rects.map((r) => r.bottom));
    const lines = new Set(rects.map((r) => Math.round(r.top))).size;
    return { x: round(x0 - origin.x), y: round(y0 - origin.y), w: round(x1 - x0), h: round(y1 - y0), lines };
  }

  // collapse whitespace the way CSS "normal" does; keep newlines for pre-line / pre-wrap
  function textOf(s, ws) {
    if (ws === 'pre' || ws === 'pre-wrap' || ws === 'break-spaces') return s;
    if (ws === 'pre-line') return s.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n');
    return s.replace(/\s+/g, ' ');
  }

  // text runs of a text-leaf element (its text plus inline children)
  function runsOf(el) {
    const runs = []; let chars = '';
    const gaps = []; // [char index, px]: inline margin/padding/border, which Figma text can't have
    const push = (s, cs, tpl, at) => {
      if (!s) return;
      const st = runStyle(cs, at);
      const prev = runs[runs.length - 1];
      if (prev && sameStyle(prev, st) && prev.tpl === tpl) { prev.e += s.length; }
      else runs.push({ s: chars.length, e: chars.length + s.length, ...st, ...(tpl != null ? { tpl } : {}) });
      chars += s;
    };
    (function rec(node, owner) {
      for (const c of node.childNodes) {
        if (c.nodeType === 3) {
          const cs = getComputedStyle(c.parentElement);
          let s = textOf(c.textContent, cs.whiteSpace);
          if (/ $/.test(chars) && /^ /.test(s)) s = s.slice(1);
          push(s, cs, owner, c.parentElement);
        } else if (c.nodeType === 1) {
          const cs = getComputedStyle(c);
          if (cs.display === 'none') continue;
          if (c.tagName.toLowerCase() === 'br') { push('\n', getComputedStyle(node), owner, node); continue; }
          const side = (k) => (parseFloat(cs['margin' + k]) || 0) + (parseFloat(cs['padding' + k]) || 0) + (parseFloat(cs['border' + k + 'Width']) || 0);
          const gl = side('Left'), gr = side('Right');
          if (gl > 0.5 && chars.length) gaps.push([chars.length - 1, gl]);
          const tpl = tplOf(c);
          rec(c, tpl != null ? +tpl : owner);
          if (gr > 0.5 && chars.length) gaps.push([chars.length - 1, gr]);
        }
      }
    })(el, null);
    // trim the leading/trailing collapsed space
    const lead = chars.length - chars.replace(/^ +/, '').length;
    const trail = chars.length - chars.replace(/ +$/, '').length;
    if (lead || trail) {
      chars = chars.slice(lead, chars.length - trail);
      for (const r of runs) { r.s = Math.max(0, r.s - lead); r.e = Math.min(chars.length, r.e - lead); }
    }
    let out = runs.filter((r) => r.e > r.s);
    // the gap becomes extra letter spacing on the character before it (letter spacing goes after a glyph, as in CSS)
    for (const [at, px] of gaps) {
      const i = at - lead;
      if (i < 0 || i >= chars.length - 1) continue;
      const k = out.findIndex((r) => r.s <= i && i < r.e);
      if (k < 0) continue;
      const r = out[k];
      const parts = [{ ...r, e: i }, { ...r, s: i, e: i + 1, ls: round(r.ls + px), gap: round(px) }, { ...r, s: i + 1 }].filter((q) => q.e > q.s);
      out.splice(k, 1, ...parts);
    }
    return { chars, runs: out };
  }

  const ALIGN = { left: 'LEFT', start: 'LEFT', right: 'RIGHT', end: 'RIGHT', center: 'CENTER', justify: 'JUSTIFIED', '-webkit-center': 'CENTER' };

  function textNode(el, box, origin, role, extra) {
    const cs = getComputedStyle(el);
    const { chars, runs } = runsOf(el);
    if (!chars.trim()) return null;
    const rb = rangeBox(el, origin);
    const nowrap = cs.whiteSpace === 'nowrap' || cs.whiteSpace === 'pre';
    const single = rb && rb.lines <= 1;
    // fixed width = the width the browser wrapped at; auto width for single unwrapped lines that overflow it, and for
    // single lines whose box hugs the text (a label in a flex row): a slightly wider font in Figma must not wrap them
    const overflow = rb && rb.w > box.w + 0.5;
    const hugs = single && rb && Math.abs(rb.w - box.w) <= 1;
    return {
      t: 'T', role, name: extra && extra.name || nameOf(el),
      x: overflow ? rb.x : box.x, y: box.y, w: overflow ? rb.w : box.w, h: rb ? rb.h : box.h,
      chars, runs, align: ALIGN[cs.textAlign] || 'LEFT',
      auto: (nowrap || overflow || hugs) && single ? 'WIDTH_AND_HEIGHT' : 'HEIGHT',
      ...(cs.textOverflow === 'ellipsis' && cs.overflow !== 'visible' ? { trunc: true } : {}),
      ...(extra || {}),
    };
  }

  const stats = { elements: 0, frames: 0, texts: 0, svgs: 0, images: 0, skipped: [], pseudo: 0 };

  // In a check render the original elements carry data-fb (their number before the patch) and new ones carry none;
  // elements of imported components keep the runtime's own numbering.
  // (The artboard itself renders inside the outermost [data-sc-name] host; deeper hosts are imported components.)
  let KEY = null, BOARD_HOST = null;
  const tplOf = (el) => {
    if (!KEY) return el.getAttribute('data-dc-tpl');
    const host = el.closest('[data-sc-name]');
    return !host || host === BOARD_HOST ? el.getAttribute(KEY) : el.getAttribute('data-dc-tpl');
  };

  function walk(el, origin, file) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return null;
    const tag = el.tagName.toLowerCase();
    if (['script', 'style', 'link', 'meta', 'template', 'helmet', 'title', 'head'].includes(tag)) return null;
    const tplAttr = tplOf(el);
    // runtime wrappers (sc-host, dc-root) carry no template index: walk through them
    if (el.getAttribute('data-dc-tpl') == null && (el.classList.contains('sc-host') || el.id === 'dc-root')) {
      const sub = el.getAttribute('data-sc-name') ? el.getAttribute('data-sc-name') + '.dc.html' : file;
      const kids = [...el.children].map((c) => walk(c, origin, sub)).filter(Boolean);
      return kids.length === 1 ? kids[0] : kids.length ? { t: 'F', role: 'wrap', name: 'Group', ...geom(el, origin), kids } : null;
    }
    const tpl = tplAttr != null ? +tplAttr : null;
    stats.elements++;
    const g = geom(el, origin);
    if (g.w <= 0.01 && g.h <= 0.01 && cs.overflow !== 'visible') return null;
    if (isSrOnly(el, g) && cs.position === 'absolute') return null; // visually hidden (screen-reader text)
    const hidden = cs.visibility === 'hidden';
    const base = { tpl, file, tag, name: nameOf(el), ...g, ...(+cs.opacity < 1 ? { op: round(+cs.opacity, 1000) } : {}) };
    // layout facts the patcher needs: positioning, containing blocks, flex/grid items, box sizing
    if (cs.position !== 'static') base.pos = cs.position;
    if (cs.transform !== 'none' || cs.filter !== 'none') base.cb = true;
    if ((cs.position === 'absolute' || cs.position === 'fixed') && el.offsetParent) base.opTpl = tplOf(el.offsetParent) == null ? -1 : +tplOf(el.offsetParent);
    const pd = el.parentElement ? getComputedStyle(el.parentElement).display : '';
    if (/flex|grid/.test(pd)) base.fi = true;
    if (cs.boxSizing === 'content-box') base.cbx = true;
    const bw = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map(px);
    if (bw.some((v) => v > 0)) base.bw = bw;
    if (cs.mixBlendMode && cs.mixBlendMode !== 'normal') base.blend = cs.mixBlendMode.toUpperCase().replace(/-/g, '_');
    for (const pe of ['::before', '::after']) {
      const p = getComputedStyle(el, pe);
      if (p.content && p.content !== 'none' && p.content !== 'normal' && p.display !== 'none' && (boxPaint(p) || p.content !== '""')) stats.pseudo++;
    }

    if (tag === 'svg') {
      stats.svgs++;
      const clone = el.cloneNode(true);
      // bake currentColor and computed paint so the SVG stands alone
      const resolve = (src, dst) => {
        if (src.nodeType !== 1) return;
        const s = getComputedStyle(src);
        for (const a of ['fill', 'stroke']) {
          const v = src.getAttribute(a);
          if (v === 'currentColor' || (!v && a === 'fill' && src.tagName.toLowerCase() !== 'svg' && s.fill && s.fill !== 'none')) {
            const c = color(s[a]); if (c) { dst.setAttribute(a, `rgb(${c[0]},${c[1]},${c[2]})`); if (c[3] < 1) dst.setAttribute(a + '-opacity', c[3]); }
          }
        }
        [...src.children].forEach((c, i) => resolve(c, dst.children[i]));
      };
      resolve(el, clone);
      clone.querySelectorAll('[data-dc-tpl],[data-fb]').forEach((n) => { n.removeAttribute('data-dc-tpl'); n.removeAttribute('data-fb'); });
      clone.removeAttribute('data-dc-tpl'); clone.removeAttribute('data-fb'); clone.removeAttribute('class'); clone.removeAttribute('style');
      clone.setAttribute('width', g.w); clone.setAttribute('height', g.h);
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      return { t: 'S', role: 'svg', ...base, name: base.name === 'Box' ? 'Icon' : base.name, svg: clone.outerHTML };
    }

    if (tag === 'img' || tag === 'video' || tag === 'canvas' || tag === 'iframe' || tag === 'picture') {
      const img = tag === 'picture' ? el.querySelector('img') : el;
      stats.images++;
      const fit = cs.objectFit === 'cover' ? 'FILL' : cs.objectFit === 'contain' || cs.objectFit === 'scale-down' ? 'FIT' : 'STRETCH';
      const src = img && img.currentSrc || img && img.getAttribute && img.getAttribute('src');
      if (!src) stats.skipped.push(`${tag} without a source at ${g.x},${g.y}`);
      return {
        t: 'I', role: 'img', ...base, name: tag === 'img' ? (base.name === 'Image' ? 'Image' : base.name) : pascal(tag),
        fill: src ? [{ type: 'IMAGE', src, fit }] : [{ type: 'SOLID', col: [200, 200, 200, 1] }],
        radius: radii(cs, g.w, g.h), fx: effects(cs), ...(border(cs) ? { stroke: border(cs) } : {}),
        ...(img && img.alt ? { alt: img.alt } : {}),
      };
    }

    const placed = [];
    let fill = hidden ? [] : bgPaints(cs, g.w, g.h, (url, i, n) => { const p = placedLayer(cs, i, url, g); if (p) placed.push({ ...p, url, i, n }); return !!p; });
    let box = hidden ? null : border(cs);
    let fx = hidden ? [] : effects(cs);
    const clip = cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
    // a background drawn at its own size becomes an image layer of its own (role bgimg), under the element's content
    const deco = placed.map((p) => { stats.images++; return { t: 'I', role: 'bgimg', tpl, file, idx: p.i, layers: p.n, name: 'BgImage', x: p.x, y: p.y, w: p.w, h: p.h, fill: [{ type: 'IMAGE', src: p.url, fit: 'STRETCH' }] }; });
    // clip-path: polygon() -> a vector of that shape carries the element's paint (role clip); shadows and borders
    // outside the shape are clipped away in the browser, so they are left out
    const poly = hidden ? null : clipPoly(cs, g);
    if (poly === undefined) stats.skipped.push(`the clip-path of ${base.name} at ${g.x},${g.y} (only polygon() is drawn)`);
    else if (poly && (fill.length || deco.length)) {
      const xs = poly.map((q) => q[0]), ys = poly.map((q) => q[1]);
      const x0 = Math.min(...xs), y0 = Math.min(...ys), x1 = Math.max(...xs), y1 = Math.max(...ys);
      const path = poly.map((q, k) => `${k ? 'L' : 'M'} ${round(q[0] - x0)} ${round(q[1] - y0)}`).join(' ') + ' Z';
      if (fill.length) deco.unshift({ t: 'V', role: 'clip', tpl, file, name: 'Shape', x: round(g.x + x0), y: round(g.y + y0), w: round(x1 - x0), h: round(y1 - y0), path, fill });
      stats.shapes = (stats.shapes || 0) + 1;
      fill = []; fx = []; box = null;
    }
    const painted = fill.length || box || fx.length || deco.length;

    if (isTextLeaf(el) && !hidden) {
      const cb = contentBox(el, g);
      const tn = textNode(el, cb, origin, 'text', { tpl, file });
      if (!tn) return null;
      stats.texts++;
      if (!painted && !clip && !g.rot) {
        tn.name = base.name; if (base.op) tn.op = base.op;
        for (const k of ['tag', 'pos', 'cb', 'opTpl', 'fi', 'cbx', 'bw']) if (base[k] !== undefined) tn[k] = base[k];
        tn.eb = [g.x, g.y, g.w, g.h]; // the element's own box (the text sits in its content box)
        return tn;
      }
      stats.frames++;
      tn.name = 'Label';
      return { t: 'F', role: 'box', ...base, fill, ...(box ? { stroke: box } : {}), radius: radii(cs, g.w, g.h), fx, clip, kids: [...deco, tn] };
    }

    // a container: its element children plus bare text runs
    const kids = [...deco];
    let anon = 0;
    for (const c of el.childNodes) {
      if (c.nodeType === 1) { const k = walk(c, origin, file); if (k) kids.push(k); }
      else if (c.nodeType === 3 && /\S/.test(c.textContent)) {
        const idx = anon++;
        const rb = rangeBox(c, origin);
        if (!rb || hidden) continue;
        const ccs = getComputedStyle(el);
        const s = textOf(c.textContent, ccs.whiteSpace).trim();
        stats.texts++;
        kids.push({
          t: 'T', role: 'anon', tpl, file, idx, name: 'Label', x: rb.x, y: rb.y, w: rb.w, h: rb.h, chars: s,
          runs: [{ s: 0, e: s.length, ...runStyle(ccs, el) }], align: 'LEFT', auto: rb.lines > 1 ? 'HEIGHT' : 'WIDTH_AND_HEIGHT',
        });
      }
    }
    if (!kids.length && !painted && !(cs.display === 'block' && g.h > 0 && clip)) {
      // empty unpainted element: keep it only if it's a sized spacer the user might want to see (skip)
      if (!painted) return null;
    }
    stats.frames++;
    return { t: 'F', role: 'box', ...base, fill, ...(box ? { stroke: box } : {}), radius: radii(cs, g.w, g.h), fx, clip, kids };
  }

  window.__fbWalk = async function (opts) {
    await prep();
    KEY = opts.keyAttr || null;
    BOARD_HOST = document.querySelector('#dc-root [data-sc-name]');
    const host = document.querySelector('#dc-root');
    const rootEl = host.querySelector('[data-dc-tpl]');
    const r = rootEl.getBoundingClientRect();
    const origin = { x: r.left + window.scrollX - window.scrollX, y: r.top };
    const tree = walk(host.firstElementChild || rootEl, { x: r.left, y: r.top }, opts.file);
    const bodyBg = color(getComputedStyle(document.body).backgroundColor) || color(getComputedStyle(document.documentElement).backgroundColor);
    const fonts = {};
    (function collect(n) {
      if (!n) return;
      for (const run of n.runs || []) fonts[`${run.fam}|${run.wt}|${run.it ? 1 : 0}`] = { fam: run.fam, wt: run.wt, it: run.it };
      for (const k of n.kids || []) collect(k);
    })(tree);
    return {
      root: { t: 'F', role: 'board', name: opts.name, x: 0, y: 0, w: round(r.width), h: round(r.height), fill: bodyBg ? [{ type: 'SOLID', col: bodyBg }] : [], clip: true, kids: tree ? [tree] : [] },
      fonts: Object.values(fonts), stats,
    };
  };
})();

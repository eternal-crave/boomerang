// A .dc.html source read the way the canvas runtime numbers it: every element inside <x-dc>, in document order,
// gets the index the runtime writes into data-dc-tpl (helmet included). Offsets point into the original text, so
// edits splice into the file and leave every other byte (formatting, comments, logic script) untouched.
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'param', 'keygen']);
const RAW = new Set(['script', 'style', 'textarea', 'title']);

export function parseSource(text) {
  const open = /<x-dc(?:\s[^<>]*)?>/i.exec(text);
  if (!open) throw new Error('not a Design Component: no <x-dc> block');
  const tStart = open.index + open[0].length;
  const tEnd = text.lastIndexOf('</x-dc>');
  const els = [];
  const root = { name: '#root', kids: [], segs: [], start: tStart, contentStart: tStart, contentEnd: tEnd };
  const stack = [root];
  let i = tStart, textFrom = tStart;
  let foreign = 0; // depth inside <svg>/<math>
  const flushText = (to) => {
    if (to > textFrom) stack[stack.length - 1].segs.push({ start: textFrom, end: to, after: stack[stack.length - 1].kids.length });
  };
  while (i < tEnd) {
    const lt = text.indexOf('<', i);
    if (lt < 0 || lt >= tEnd) break;
    if (text.startsWith('<!--', lt)) { const e = text.indexOf('-->', lt + 4); flushText(lt); i = e < 0 ? tEnd : e + 3; textFrom = i; continue; }
    const mEnd = /^<\/([A-Za-z][\w:.-]*)\s*>/.exec(text.slice(lt, lt + 200));
    if (mEnd) {
      flushText(lt);
      const name = mEnd[1].toLowerCase();
      // pop to the matching element; anything left open is closed implicitly here
      let k = stack.length - 1;
      while (k > 0 && stack[k].name !== name) k--;
      if (k > 0) {
        while (stack.length - 1 > k) { const el = stack.pop(); el.contentEnd = lt; el.end = lt; el.implicitEnd = true; }
        const el = stack.pop(); el.contentEnd = lt; el.endTagStart = lt; el.end = lt + mEnd[0].length;
        if (name === 'svg' || name === 'math') foreign = Math.max(0, foreign - 1);
      }
      i = lt + mEnd[0].length; textFrom = i; continue;
    }
    const mStart = /^<([A-Za-z][\w:.-]*)/.exec(text.slice(lt, lt + 100));
    if (!mStart) { i = lt + 1; continue; }
    flushText(lt);
    const name = mStart[1].toLowerCase();
    // read attributes up to the closing '>' (quotes may hold '>')
    let j = lt + mStart[0].length;
    const attrs = [];
    let selfClose = false;
    while (j < tEnd) {
      while (/\s/.test(text[j])) j++;
      if (text[j] === '>') { j++; break; }
      if (text[j] === '/' && text[j + 1] === '>') { selfClose = true; j += 2; break; }
      const am = /^([^\s=>/]+)/.exec(text.slice(j, j + 200));
      if (!am) { j++; continue; }
      const aStart = j; j += am[1].length;
      while (/\s/.test(text[j])) j++;
      let value = null, vStart = null, vEnd = null, quote = '';
      if (text[j] === '=') {
        j++; while (/\s/.test(text[j])) j++;
        if (text[j] === '"' || text[j] === "'") { quote = text[j]; const e = text.indexOf(quote, j + 1); vStart = j + 1; vEnd = e; value = text.slice(vStart, vEnd); j = e + 1; }
        else { const vm = /^[^\s>]+/.exec(text.slice(j, j + 500)); vStart = j; vEnd = j + vm[0].length; value = vm[0]; j = vEnd; }
      }
      attrs.push({ name: am[1].toLowerCase(), value, start: aStart, end: j, vStart, vEnd, quote });
    }
    const parent = stack[stack.length - 1];
    const el = { i: els.length, name, start: lt, startEnd: j, attrs, parent, kids: [], segs: [] };
    els.push(el);
    parent.kids.push(el);
    const closesNow = VOID.has(name) || (selfClose && (foreign > 0 || name.includes('-') || name === 'svg'));
    if (closesNow) { el.contentStart = el.contentEnd = el.end = j; el.selfClosed = true; i = j; textFrom = j; continue; }
    if (RAW.has(name) && !foreign) {
      const close = text.toLowerCase().indexOf('</' + name, j);
      const ce = close < 0 ? tEnd : close;
      el.contentStart = j; el.contentEnd = ce; el.endTagStart = ce;
      el.end = close < 0 ? tEnd : text.indexOf('>', ce) + 1;
      i = el.end; textFrom = i; continue;
    }
    if (name === 'svg' || name === 'math') foreign++;
    el.contentStart = j;
    stack.push(el);
    i = j; textFrom = j;
  }
  flushText(Math.min(i, tEnd));
  while (stack.length > 1) { const el = stack.pop(); el.contentEnd = tEnd; el.end = tEnd; el.implicitEnd = true; }
  return { text, els, root, tStart, tEnd };
}

export const attr = (el, name) => el.attrs.find((a) => a.name === name);

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', mdash: '—', ndash: '–', hellip: '…', copy: '©', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e.toLowerCase()] ?? m;
  });
}

// Decoded characters of a raw source span, each with its raw offsets (entities count as one character).
export function rawChars(text, start, end) {
  const out = [];
  let i = start;
  while (i < end) {
    if (text[i] === '&') {
      const m = /^&(#x[0-9a-f]+|#\d+|[a-z]+);/i.exec(text.slice(i, i + 12));
      if (m) { out.push({ ch: decodeEntities(m[0]), s: i, e: i + m[0].length }); i += m[0].length; continue; }
    }
    const cp = text.codePointAt(i);
    const len = cp > 0xffff ? 2 : 1;
    out.push({ ch: text.slice(i, i + len), s: i, e: i + len });
    i += len;
  }
  return out;
}

// The rendered text of an element (CSS white-space: normal) with, for every character, where it lives in the
// source: { chars, map: [{s, e} | {br: el}] }. Only text segments and <br> count; other tags are transparent.
export function textMap(src, el, { direct = false } = {}) {
  const items = [];
  (function rec(node) {
    // interleave this node's text segments and child elements in source order
    const parts = [];
    for (const s of node.segs) parts.push({ at: s.start, seg: s });
    for (const k of node.kids) parts.push({ at: k.start, el: k });
    parts.sort((a, b) => a.at - b.at);
    for (const p of parts) {
      if (p.seg) items.push(...rawChars(src.text, p.seg.start, p.seg.end));
      else if (p.el.name === 'br') items.push({ ch: '\n', br: p.el, s: p.el.start, e: p.el.end });
      else if (!direct && !['script', 'style', 'svg', 'img'].includes(p.el.name)) rec(p.el);
    }
  })(el);
  // collapse whitespace runs to one space; drop leading/trailing spaces
  const out = [];
  for (const c of items) {
    if (c.ch !== '\n' && /\s/.test(c.ch) && c.ch !== ' ') {
      if (!out.length || out[out.length - 1].ch === ' ' || out[out.length - 1].ch === '\n') { if (out.length && out[out.length - 1].ch === ' ') out[out.length - 1].e = c.e; continue; }
      out.push({ ch: ' ', s: c.s, e: c.e });
    } else out.push(c);
  }
  while (out.length && out[0].ch === ' ') out.shift();
  while (out.length && out[out.length - 1].ch === ' ') out.pop();
  return { chars: out.map((c) => c.ch).join(''), map: out };
}

// The k-th non-blank direct text segment of an element (bare text inside a container).
export function anonSegment(el, k, text) {
  const segs = el.segs.filter((s) => /\S/.test(text.slice(s.start, s.end)));
  return segs[k] || null;
}

// Apply splices [{start, end, text}] to the source. An edit inside a larger one (a style change inside a removed
// element) is dropped; inserts at the same offset keep their order.
export function splice(text, edits) {
  const sorted = edits.map((e, n) => ({ ...e, n })).sort((a, b) => a.start - b.start || b.end - a.end || a.n - b.n);
  const kept = [];
  let reach = -1;
  for (const e of sorted) {
    if (e.start < reach && e.end <= reach) continue;
    if (e.start < reach) continue; // partial overlap: never happens with the patcher's edits; keep the first
    const prev = kept[kept.length - 1];
    if (prev && prev.start === e.start && prev.end === e.start && e.end === e.start) { prev.text += e.text; continue; } // merge inserts
    kept.push(e); reach = Math.max(reach, e.end);
  }
  let out = text;
  for (let k = kept.length - 1; k >= 0; k--) out = out.slice(0, kept[k].start) + kept[k].text + out.slice(kept[k].end);
  return out;
}

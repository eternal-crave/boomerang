import crypto from 'node:crypto';

// What comes back from Figma is data, and the local API can be reached by any page in a browser that knows the key,
// so everything that ends up verbatim in the artboard source is cleaned first.

// An SVG drawn in Figma: no scripts, no embedded HTML, no event handlers, no javascript: links, no external loads.
export function cleanSvg(svg) {
  let s = String(svg || '');
  s = s.replace(/<\?xml[^>]*>/gi, '').replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  for (const tag of ['script', 'foreignObject', 'iframe', 'object', 'embed', 'audio', 'video', 'handler', 'listener']) {
    s = s.replace(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), '').replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), '');
  }
  s = s.replace(/\s(on[a-z]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  // links and references: only same-document fragments and image data
  s = s.replace(/\s((?:xlink:)?href|src)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi, (m, name, q, a, b, c) => {
    const v = (a ?? b ?? c ?? '').trim();
    return /^#[\w-]+$/.test(v) || /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(v) ? m : '';
  });
  // CSS inside the SVG: no url() to anything but fragments, no expressions, no imports
  s = s.replace(/url\(\s*(['"]?)(?!#)[^)]*\1\s*\)/gi, 'none').replace(/@import[^;]*;?/gi, '').replace(/expression\s*\(/gi, '(');
  return s.trim();
}

// A Figma image hash as it appears in a placeholder or a file name: letters and digits only (anything else is hashed).
export const cleanHash = (h) => (/^[A-Za-z0-9]{1,64}$/.test(String(h)) ? String(h) : 'x' + crypto.createHash('sha1').update(String(h)).digest('hex'));
// A file the server wrote into the inbox's img/ folder.
export const safeFileName = (f) => (/^[A-Za-z0-9_-]{1,80}\.(png|jpe?g|gif|webp)$/i.test(String(f || '')) ? String(f) : null);

// An image reference that goes into src="" or url(): a canvas upload, a placeholder, or a plain file on the canvas
// (relative or from the project root, never another host).
export function safeImageUrl(u) {
  const s = String(u || '');
  if (/^\/_blob\/[A-Za-z0-9]+$/.test(s)) return s;
  if (/^__FB_UPLOAD_[A-Za-z0-9]+__$/.test(s)) return s;
  if (/^(\.?\/)?[A-Za-z0-9_][\w./-]*\.(png|jpe?g|gif|webp|svg|avif)$/i.test(s) && !s.includes('..') && !s.includes('//')) return s;
  return null;
}

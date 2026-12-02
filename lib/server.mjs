// Tiny static server that serves a canvas folder the way the Design canvas does:
//   /<file>          -> <root>/project/<file>
//   /support.js      -> the canvas runtime (runtimeFile())
//   /_blob/<id>      -> <root>/blobs/<id>.<ext>   (uploads saved by Artifact read)
// No dependencies. Used by export (Playwright renders through it) and by `boomerang serve`.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The Design canvas runtime (the canvas's own support.js). It is not part of this repo: `boomerang runtime <file>`
// installs a copy read from a canvas, or BOOMERANG_RUNTIME points at one.
export function runtimeFile() {
  return process.env.BOOMERANG_RUNTIME ? path.resolve(process.env.BOOMERANG_RUNTIME) : path.join(HERE, '..', 'runtime', 'dc-runtime.js');
}
export function requireRuntime() {
  const f = runtimeFile();
  if (!fs.existsSync(f)) throw new Error(`the canvas runtime is not installed (${f}). Read "artifact-type/dc-runtime.js" from any canvas with the Artifact tool, save it, then run: boomerang runtime <saved file>`);
  return f;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
export const typeOf = (f) => TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream';

export function findBlob(blobDir, id) {
  if (!fs.existsSync(blobDir)) return null;
  const hit = fs.readdirSync(blobDir).find((f) => f === id || f.startsWith(id + '.'));
  return hit ? path.join(blobDir, hit) : null;
}

// extra(req, res, url) may handle a request and return true (the Boomerang API uses this).
export function startServer({ root, port = 0, extra } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (extra && (await extra(req, res, url))) return;
      let file = null;
      const p = decodeURIComponent(url.pathname);
      if (p === '/support.js' || p.endsWith('/support.js')) file = runtimeFile();
      else if (p.startsWith('/_blob/')) file = findBlob(path.join(root, 'blobs'), p.slice(7));
      else if (root) {
        const f = path.join(root, 'project', p);
        if (f.startsWith(path.join(root, 'project') + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile()) file = f;
      }
      if (!file || !fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': typeOf(file) });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const code = (e && e.status) || (e instanceof SyntaxError ? 400 : 500);
      if (code === 500) console.error('[boomerang]', e && e.stack || e);
      if (!res.headersSent) { res.writeHead(code, { 'access-control-allow-origin': '*' }); }
      res.end(code === 500 ? 'server error' : String(e.message || 'bad request'));
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

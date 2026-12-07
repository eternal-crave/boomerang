#!/usr/bin/env node
// Boomerang: Claude Design canvas artboards go to Figma as native layers (through the local "Boomerang" Figma plugin),
// and edited frames come back as minimal patches of the artboard source.
//
//   boomerang export <canvasDir> <Board.dc.html> [--canvas-url U] [--canvas-title T] [--version V] [--layout absolute|auto]
//        render the artboard and put it in the outbox for the plugin's Import button
//   boomerang serve                      the local server the plugin talks to (port 7621)
//   boomerang status                     what is waiting in the outbox and inbox, and the installed canvas runtime
//   boomerang apply <id> [--mode patch|replace] [--live <file>] [--no-settle] [--stamp <folder>]
//        turn the latest return from Figma into <data>/inbox/<id>/<stamp>/result/: the new .dc.html, images to upload,
//        report.md, and a visual check against Figma's own render
//   boomerang fill <id> <blobs.json>      put uploaded image urls into the result (name or hash -> /_blob/<id>)
//   boomerang check <id> <frame.png>      the frame Figma built from <id>, exported at 1x, against the export: names
//        every area that came out different (exit code 2 when one does)
//   boomerang runtime [<file>]            install the canvas runtime (artifact-type/dc-runtime.js read from a canvas)
//
// Data lives in <project root>/.boomerang/ (the nearest folder up from here that has .boomerang/ or .git/; override
// with BOOMERANG_DATA):
//   canvases/<canvasId>/project/*  + blobs/*   the local mirror of a canvas (written by Claude with Artifact read)
//   outbox/<id>/                               exports waiting for Figma (bundle.json, img/, source.dc.html, ref.png)
//   inbox/<id>/<stamp>/                        returns from Figma (figma.json, figma.png, img/) and result/
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runtimeFile } from './lib/server.mjs';
import { pairingKey, makeGuard, keyFile } from './lib/pairing.mjs';
import { archiveExport } from './lib/snapshot.mjs';

export const PORT = 7621;

export function dataDir() {
  if (process.env.BOOMERANG_DATA) return path.resolve(process.env.BOOMERANG_DATA);
  let d = process.cwd();
  for (let i = 0; i < 16; i++) {
    if (fs.existsSync(path.join(d, '.boomerang'))) return path.join(d, '.boomerang');
    if (fs.existsSync(path.join(d, '.git'))) return path.join(d, '.boomerang');
    const up = path.dirname(d); if (up === d) break; d = up;
  }
  return path.join(process.cwd(), '.boomerang');
}

function args(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; opt[k] = v; }
    else pos.push(argv[i]);
  }
  return { pos, opt };
}
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
// the newest return by its time stamp (test runs are named sim-<stamp>, so the prefix is ignored when sorting)
const stampOf = (f) => f.replace(/^sim-/, '');
const latest = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isDirectory())
  .sort((a, b) => (stampOf(a) < stampOf(b) ? -1 : stampOf(a) > stampOf(b) ? 1 : 0)).pop() : null);

export function outboxList(data) {
  const dir = path.join(data, 'outbox');
  if (!fs.existsSync(dir)) return [];
  // a bundle.json that doesn't parse is still being written by an export: it is listed on a later call
  const bundleOf = (id) => { try { return readJson(path.join(dir, id, 'bundle.json')); } catch (e) { return null; } };
  return fs.readdirSync(dir).map((id) => [id, bundleOf(id)]).filter(([, b]) => b).map(([id, b]) => {
    const built = fs.existsSync(path.join(dir, id, 'built.json')) ? readJson(path.join(dir, id, 'built.json')) : null;
    return { id, stem: b.stem, board: b.board, canvasTitle: b.canvas && b.canvas.title, w: b.w, h: b.h, exportedAt: b.exportedAt, built: built && built.at,
      when: new Date(b.exportedAt).toLocaleString() };
  }).sort((a, b) => (a.exportedAt < b.exportedAt ? 1 : -1));
}

// The board's file under <canvasDir>/project: the name as given, or with .dc.html added when only that file exists.
export function boardFile(canvasDir, given) {
  if (/\.dc\.html$/.test(given)) return given;
  const has = (f) => fs.existsSync(path.join(canvasDir, 'project', f));
  return !has(given) && has(given + '.dc.html') ? given + '.dc.html' : given;
}

async function cmdExport({ pos, opt }) {
  const [canvasDir, given] = pos;
  if (!canvasDir || !given) throw new Error('usage: export <canvasDir> <Board.dc.html>');
  const board = boardFile(canvasDir, given);
  const { exportBoard } = await import('./lib/export.mjs');
  const data = dataDir();
  const canvasId = (opt['canvas-url'] || '').split('/').pop() || path.basename(path.resolve(canvasDir));
  const id = `${canvasId}-${board.replace(/\.dc\.html$/, '').replace(/[^A-Za-z0-9]+/g, '-')}`;
  const out = path.join(data, 'outbox', id);
  archiveExport(data, id); // a frame built from the previous export can still come back
  fs.rmSync(out, { recursive: true, force: true });
  const b = await exportBoard({ root: path.resolve(canvasDir), file: board, outDir: out, layout: opt.layout || 'absolute', // auto layout stays opt-in until it has been measured in Figma itself (TODO.md, test B)
    canvas: { url: opt['canvas-url'] || null, title: opt['canvas-title'] || null, version: opt.version || null, dir: path.resolve(canvasDir) } });
  const count = (n) => 1 + (n.kids || []).reduce((s, k) => s + count(k), 0);
  console.log(JSON.stringify({ id, out, layers: count(b.root) - 1, size: `${b.w}x${b.h}`, images: Object.keys(b.images).length, fonts: b.fonts.map((f) => `${f.fam} ${f.wt}`),
    notShown: b.stats.pseudo ? `${b.stats.pseudo} ::before/::after decorations (they stay on the canvas)` : undefined, renderErrors: b.renderErrors.length ? b.renderErrors : undefined,
    notTranslated: b.stats.skipped.length ? b.stats.skipped : undefined,
    preflight: b.preflight.lines.length ? { areas: b.preflight.lines, diff: path.join(out, 'preflight.png') } : 'the exported layers redraw the artboard' }, null, 1));
}

async function cmdCheck({ pos }) {
  const [id, png] = pos;
  if (!id || !png) throw new Error('usage: check <id> <frame.png>');
  const { checkFrame } = await import('./lib/check.mjs');
  const res = await checkFrame({ data: dataDir(), id, png: path.resolve(png) });
  console.log(JSON.stringify(res, null, 1));
  if (!res.ok) process.exitCode = 2;
}

async function cmdServe() {
  const { startServer } = await import('./lib/server.mjs');
  const data = dataDir();
  fs.mkdirSync(path.join(data, 'outbox'), { recursive: true });
  // Any page open in a browser can call localhost, so every call except /api/hello needs the pairing key.
  const key = pairingKey();
  const guard = makeGuard(key);
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, x-boomerang-key', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
  const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', ...cors }); res.end(JSON.stringify(obj)); };
  const MAX_BODY = 200 * 1024 * 1024; // a frame with its PNG and new images; anything bigger is refused
  const body = (req) => new Promise((ok, bad) => { const c = []; let n = 0; req.on('data', (d) => { n += d.length; if (n > MAX_BODY) { req.destroy(); bad(Object.assign(new Error('too large'), { status: 413 })); } else c.push(d); }); req.on('end', () => ok(Buffer.concat(c))); req.on('error', bad); });
  const safe = (s) => /^[A-Za-z0-9._-]{1,120}$/.test(s) && !/^\.+$/.test(s);
  const extra = async (req, res, url) => {
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return true; }
    const p = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (p[0] !== 'api') { json(res, 404, { error: 'not found' }); return true; }
    if (p[1] === 'hello') { json(res, 200, { app: 'boomerang', v: 2 }); return true; }
    const g = guard(req.headers['x-boomerang-key']);
    if (g !== 'ok') { json(res, g === 'locked' ? 429 : 401, { error: g === 'locked' ? 'too many wrong pairing keys: try again in a minute' : 'pairing key needed' }); return true; }
    if (p[1] === 'state') { json(res, 200, { project: path.basename(path.dirname(data)), outbox: outboxList(data) }); return true; }
    if (p[1] === 'outbox' && p[2] && safe(p[2])) {
      const dir = path.join(data, 'outbox', p[2]);
      // an entry can go while the plugin downloads it (exported again): answer 404, and never let a stream error stop the server
      const send = (file, type) => {
        if (!fs.existsSync(file)) { json(res, 404, { error: fs.existsSync(dir) ? `${path.basename(file)} is missing from ${p[2]}` : `${p[2]} is no longer in the outbox (exported again?)` }); return true; }
        res.writeHead(200, { 'content-type': type, ...cors });
        fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
        return true;
      };
      if (p[3] === 'bundle') return send(path.join(dir, 'bundle.json'), 'application/json');
      if (p[3] === 'img' && p[4] && safe(p[4])) return send(path.join(dir, 'img', p[4]), 'application/octet-stream');
      if (p[3] === 'built' && !fs.existsSync(dir)) { json(res, 404, { error: `${p[2]} is no longer in the outbox` }); return true; }
      if (p[3] === 'built' && req.method === 'POST') { const b = JSON.parse((await body(req)).toString() || '{}'); fs.writeFileSync(path.join(dir, 'built.json'), JSON.stringify({ ...b, at: new Date().toISOString() })); json(res, 200, { ok: true }); return true; }
    }
    if (p[1] === 'inbox' && p[2] && safe(p[2]) && req.method === 'POST') {
      const payload = JSON.parse((await body(req)).toString());
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const dir = path.join(data, 'inbox', p[2], stamp);
      fs.mkdirSync(path.join(dir, 'img'), { recursive: true });
      if (payload.png) fs.writeFileSync(path.join(dir, 'figma.png'), Buffer.from(payload.png, 'base64'));
      const newImages = {};
      for (const [hash, b64] of Object.entries(payload.newImages || {})) {
        if (!/^[A-Za-z0-9]{1,64}$/.test(hash) || typeof b64 !== 'string') continue; // Figma image hashes are hex
        const buf = Buffer.from(b64, 'base64');
        const ext = buf[0] === 0x89 ? '.png' : buf[0] === 0xff ? '.jpg' : buf[0] === 0x47 ? '.gif' : '.png';
        fs.writeFileSync(path.join(dir, 'img', hash + ext), buf);
        newImages[hash] = hash + ext;
      }
      delete payload.png; payload.newImages = newImages;
      fs.writeFileSync(path.join(dir, 'figma.json'), JSON.stringify(payload));
      console.log(`[boomerang] ${new Date().toLocaleTimeString()} received ${payload.frameName} -> inbox/${p[2]}/${stamp}`);
      json(res, 200, { ok: true, id: p[2], stamp });
      return true;
    }
    json(res, 404, { error: 'unknown endpoint' });
    return true;
  };
  const { port } = await startServer({ root: null, port: +process.env.BOOMERANG_PORT || PORT, extra });
  console.log(`[boomerang] serving ${data} on http://localhost:${port} (Figma plugin: Boomerang). Ctrl+C to stop.`);
  console.log(`[boomerang] pairing key: ${key} (enter it once in the Figma plugin; it is kept in ${keyFile()})`);
}

function runtimeInfo() {
  const file = runtimeFile();
  const meta = path.join(path.dirname(file), 'runtime.json');
  if (!fs.existsSync(file)) return { installed: false, file };
  return { installed: true, file, ...(fs.existsSync(meta) ? readJson(meta) : {}) };
}

function cmdStatus() {
  const data = dataDir();
  const inbox = path.join(data, 'inbox');
  const ins = fs.existsSync(inbox) ? fs.readdirSync(inbox).map((id) => ({ id, latest: latest(path.join(inbox, id)) })) : [];
  console.log(JSON.stringify({ data, pairingKey: pairingKey(), runtime: runtimeInfo(), outbox: outboxList(data).map(({ id, stem, built, exportedAt }) => ({ id, stem, exportedAt, builtInFigma: built || false })), inbox: ins }, null, 1));
}

// The canvas runtime is the Design canvas's own code: it isn't shipped here. Read it from any canvas with the Artifact
// tool (path "artifact-type/dc-runtime.js", listed by a "files" listing of the canvas), save it, and install it.
function cmdRuntime({ pos }) {
  const [file] = pos;
  if (!file) { console.log(JSON.stringify(runtimeInfo(), null, 1)); return; }
  const buf = fs.readFileSync(file);
  if (!/data-dc-tpl/.test(buf.toString('utf8'))) throw new Error(`${file} doesn't look like the canvas runtime (no data-dc-tpl in it)`);
  const dest = runtimeFile();
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(file, dest);
  const meta = { sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length, installedAt: new Date().toISOString(), from: path.resolve(file) };
  fs.writeFileSync(path.join(path.dirname(dest), 'runtime.json'), JSON.stringify(meta, null, 1));
  console.log(JSON.stringify({ installed: dest, ...meta }, null, 1));
}

async function cmdApply({ pos, opt }) {
  const [id] = pos;
  const data = dataDir();
  const stamp = opt.stamp || latest(path.join(data, 'inbox', id));
  if (!stamp) throw new Error(`nothing came back from Figma for ${id} yet`);
  const dir = path.join(data, 'inbox', id, stamp);
  const ret = readJson(path.join(dir, 'figma.json'));
  const { applyReturn } = await import('./lib/apply.mjs');
  const res = await applyReturn({ data, id, dir, ret, mode: opt.mode || (fs.existsSync(path.join(data, 'outbox', id, 'bundle.json')) ? 'patch' : 'replace'),
    live: opt.live ? fs.readFileSync(opt.live, 'utf8') : null, settle: !opt['no-settle'] });
  console.log(JSON.stringify(res, null, 1));
}

async function cmdFill({ pos }) {
  const [id, blobsFile] = pos;
  const data = dataDir();
  const dir = path.join(data, 'inbox', id, latest(path.join(data, 'inbox', id)), 'result');
  const blobs = readJson(blobsFile); // { "<hash or file stem>": "/_blob/<id>" }
  const manifest = readJson(path.join(dir, 'result.json'));
  let n = 0;
  for (const f of manifest.files) {
    const p = path.join(dir, f);
    let t = fs.readFileSync(p, 'utf8');
    t = t.replace(/__FB_UPLOAD_([A-Za-z0-9]+)__/g, (m, h) => { const u = blobs[h] || blobs[`fb-${h.slice(0, 12)}`]; if (u && /^\/_blob\/[A-Za-z0-9_-]+$/.test(u)) { n++; return u; } return m; }); // only canvas upload urls
    fs.writeFileSync(p, t);
  }
  const left = manifest.files.some((f) => /__FB_UPLOAD_/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  console.log(JSON.stringify({ filled: n, stillMissing: left }));
}

const COMMANDS = { export: cmdExport, serve: cmdServe, status: cmdStatus, apply: cmdApply, fill: cmdFill, check: cmdCheck, runtime: cmdRuntime };
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const [cmd, ...rest] = process.argv.slice(2);
  const fn = COMMANDS[cmd];
  if (!fn) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 24).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(cmd ? 1 : 0); }
  Promise.resolve(fn(args(rest))).catch((e) => { console.error('error:', e.message); process.exit(1); });
}

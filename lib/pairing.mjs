// The local API is reachable from any page open in a browser on this computer, so every call carries a pairing key.
// The key lives in ~/.boomerang/key (one per machine; BOOMERANG_KEY_FILE overrides it). The plugin asks for it once
// and keeps it in Figma's client storage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
export const keyFile = () => (process.env.BOOMERANG_KEY_FILE ? path.resolve(process.env.BOOMERANG_KEY_FILE) : path.join(os.homedir(), '.boomerang', 'key'));
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function pairingKey() {
  const f = keyFile();
  if (!fs.existsSync(f)) {
    const bytes = crypto.randomBytes(8);
    const code = [...bytes].map((b) => ALPHABET[b % 32]).join('');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `${code.slice(0, 4)}-${code.slice(4)}\n`, { mode: 0o600 });
  }
  return fs.readFileSync(f, 'utf8').trim();
}

// guard(header) -> 'ok' | 'bad' | 'locked'. Ten wrong keys within a minute lock the API for a minute.
export function makeGuard(key = pairingKey()) {
  const want = Buffer.from(norm(key));
  const fails = [];
  let lockedUntil = 0;
  return (given) => {
    const now = Date.now();
    if (now < lockedUntil) return 'locked';
    const got = Buffer.from(norm(given));
    if (got.length === want.length && crypto.timingSafeEqual(got, want)) return 'ok';
    fails.push(now);
    while (fails.length && fails[0] < now - 60000) fails.shift();
    if (fails.length >= 10) { lockedUntil = now + 60000; fails.length = 0; }
    return 'bad';
  };
}

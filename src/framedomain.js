// Document frames from a second registrable domain (HERC_FRAME_DOMAIN, decision 0036). A frame on another site has no session cookie, so the page
// that embeds it asks the server for a frame token: an HMAC over the document, the view (head, one revision or one preview, and the display look), the reader and an end time,
// checked before the frame is served. The key is generated on first use and kept in the data folder.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { lookFrom } from './look.js';

export const FRAME_TOKEN_SECONDS = 5 * 60;
const KEY_FILE = 'frame-key';
const KEY_BYTES = 32;

/** The key that signs frame tokens. In a data folder it is read from `frame-key`, or generated and written there (owner only); with no folder (tests) it lives for the process. */
export function frameKey(dataDir) {
  if (!dataDir) return randomBytes(KEY_BYTES);
  const file = path.join(dataDir, KEY_FILE);
  const read = () => { const k = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex'); if (k.length !== KEY_BYTES) throw new Error(`${file} is not a ${KEY_BYTES}-byte hex key: delete it to generate a new one`); return k; };
  try { return read(); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const key = randomBytes(KEY_BYTES);
  try { fs.writeFileSync(file, `${key.toString('hex')}\n`, { mode: 0o600, flag: 'wx' }); return key; } catch (e) { if (e.code !== 'EEXIST') throw e; return read(); } // another process wrote it first
}

const b64 = (b) => Buffer.from(b).toString('base64url');
// The label keeps a signature made for a frame token from being valid for anything else the key may sign later.
const sign = (key, body) => createHmac('sha256', key).update(`herc-frame-token-1\n${body}`).digest();

/** The view a frame request asks for, written one way for the mint and the check: the head, one revision, or one proposal's preview with its chosen items, then the display look when one is chosen. */
export function viewOf({ rev = null, preview = null, items = null, look = null }) {
  const shown = lookFrom(look) ? `|look:${lookFrom(look)}` : ''; // an unknown look is no look, in the token and in the address alike
  if (rev !== null && rev !== '') return `rev:${rev}${shown}`;
  if (preview !== null && preview !== '') return `preview:${preview}:${items ?? ''}${shown}`;
  return `head${shown}`;
}

export function frameTokens({ key, now = Date.now }) {
  return {
    /** A token for `reader` to load `view` of document `doc`. */
    mint({ doc, view, reader }) {
      const body = b64(JSON.stringify({ d: doc, v: view, r: reader, e: Math.floor(now() / 1000) + FRAME_TOKEN_SECONDS }));
      return `${body}.${b64(sign(key, body))}`;
    },
    /** The reader the token was made for, or null when it is forged, expired, or for another document or view. */
    check(token, { doc, view }) {
      if (typeof token !== 'string' || token.length > 600) return null;
      const [body, mac, extra] = token.split('.');
      if (!body || !mac || extra !== undefined) return null;
      const want = sign(key, body), got = Buffer.from(mac, 'base64url');
      if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
      let p; try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
      if (!p || p.d !== doc || p.v !== view || typeof p.r !== 'string' || !Number.isInteger(p.e) || p.e * 1000 <= now()) return null;
      return p.r;
    },
  };
}

// Registrable domains are not in Node, so two names count as one site when they share their last two labels (three under a country's own co., com., org., ...).
// IP addresses and single labels stand for themselves. A cheap guard against the one mistake that matters, a frame domain that is a sibling of the app's.
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu', 'or', 'ne']);
const siteOf = (host) => {
  if (/^[\d.]+$/.test(host) || host.includes(':') || !host.includes('.')) return host;
  const l = host.split('.');
  return l.slice(l.length > 2 && l.at(-1).length === 2 && SECOND_LEVEL.has(l.at(-2)) ? -3 : -2).join('.');
};

/** `HERC_FRAME_DOMAIN` read against the app's public address: { host, origin } of the frame site, or null when unset. The frame site takes the app's scheme and port
 * (a scratch server on one port answers to both names); `host` is what a request's Host header says. Throws when the name is the app's own site. */
export function frameSite(value, appUrl) {
  const v = String(value ?? '').trim().toLowerCase();
  if (!v) return null;
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(v)) throw new Error('HERC_FRAME_DOMAIN must be a host name without https://, e.g. herculaneum-frames.example');
  const app = new URL(appUrl);
  if (siteOf(v) === siteOf(app.hostname)) throw new Error(`HERC_FRAME_DOMAIN (${v}) is on the same site as ${app.hostname}: it must be a different registrable domain, or Firefox keeps the frames in the app page's process`);
  const host = app.port ? `${v}:${app.port}` : v;
  return { host, origin: `${app.protocol}//${host}` };
}

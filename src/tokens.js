// Personal tokens: what an agent or the CLI signs in with. The secret is `herc_`, 32 random bytes and a checksum; only its SHA-256 is kept.
import { createHash, randomBytes } from 'node:crypto';
import { crc32 } from 'node:zlib';

export const KINDS = ['read', 'agent', 'full'];
/** A token has a fixed end date: 30 days unless asked otherwise, 90 at most. Using it never moves the end. */
export const TOKEN_DAYS = { default: 30, max: 90 };
/** Tokens one person may hold at once. */
export const MAX_TOKENS = 25;
const SHAPE = /^herc_([A-Za-z0-9_-]{43})([0-9a-f]{8})$/;
const checksum = (body) => crc32(body).toString(16).padStart(8, '0');

export function newSecret() {
  const body = randomBytes(32).toString('base64url');
  return `herc_${body}${checksum(body)}`;
}
/** A mistyped or cut-off secret is turned away before the database is asked. */
export const wellFormed = (s) => { const m = SHAPE.exec(typeof s === 'string' ? s : ''); return !!m && checksum(m[1]) === m[2]; };
export const secretHash = (s) => createHash('sha256').update(String(s)).digest('hex');
/** The secret of an `Authorization: Bearer herc_…` header, or null when the header carries something else. */
export const bearerSecret = (header) => { const m = /^bearer\s+(herc_\S*)$/i.exec(String(header ?? '').trim()); return m ? m[1] : null; };

// Password hashing: Argon2id from node:crypto (Node 24.7 or later), in the PHC string format
//   $argon2id$v=19$m=<KiB>,t=<passes>,p=1$<salt>$<hash>
// The parameters are read back from each stored hash, so raising them later never locks anyone out.
// Hashes made before this (Better Auth's scrypt, "salt:key" in hex) still verify and are rewritten at the next sign-in.
import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { verifyPassword as verifyScrypt } from 'better-auth/crypto';

const argon2Async = promisify(argon2);
/** OWASP's lowest Argon2id setting is 19 MiB with 2 passes and 1 lane; a server may go higher, never lower. */
export const ARGON2_FLOOR = { memory: 19_456, passes: 2 };
const TAG = 32, SALT = 16, LANES = 1;
const b64 = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '');

// NFKC, as Better Auth did, so that one password typed on two keyboards is one password.
const normal = (password) => String(password).normalize('NFKC');

export async function hashPassword(password, { memory, passes } = ARGON2_FLOOR) {
  const salt = randomBytes(SALT);
  const key = await argon2Async('argon2id', { message: normal(password), nonce: salt, parallelism: LANES, tagLength: TAG, memory, passes });
  return `$argon2id$v=19$m=${memory},t=${passes},p=${LANES}$${b64(salt)}$${b64(key)}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;
const parse = (hash) => {
  const m = PHC.exec(hash ?? '');
  return m ? { memory: Number(m[1]), passes: Number(m[2]), lanes: Number(m[3]), salt: Buffer.from(m[4], 'base64'), key: Buffer.from(m[5], 'base64') } : null;
};

export async function verifyPassword({ hash, password }) {
  const h = parse(hash);
  if (!h) return verifyScrypt({ hash, password });
  const key = await argon2Async('argon2id', { message: normal(password), nonce: h.salt, parallelism: h.lanes, tagLength: h.key.length, memory: h.memory, passes: h.passes });
  return key.length === h.key.length && timingSafeEqual(key, h.key);
}

/** True for a hash that is not Argon2id, or is weaker than what the server now asks for. */
export function needsRehash(hash, { memory, passes } = ARGON2_FLOOR) {
  const h = parse(hash);
  return !h || h.memory < memory || h.passes < passes || h.lanes !== LANES;
}

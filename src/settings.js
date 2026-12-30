import { securityContact } from './securitytxt.js';
export const TERMS_VERSION = '2026-12-31';
// Server settings that are not about sign-in (those are in auth.js). Read from the environment; see .env.example.
export function serverSettings(env = process.env) {
  const s = (k) => (env[k] ?? '').trim();
  const n = (k, fallback) => {
    if (!s(k)) return fallback;
    const v = Number(s(k));
    if (!Number.isFinite(v) || v < 0) throw new Error(`${k} must be a number, 0 meaning no limit`);
    return v;
  };
  const list = (k) => s(k).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const mode = s('HERC_WORKSPACES') || 'single';
  const hosted = mode === 'multi'; // a server several companies share starts with limits
  return {
    mode,
    admins: list('HERC_ADMINS'),
    limits: { docs: n('HERC_MAX_DOCS', hosted ? 500 : 0), bytes: n('HERC_MAX_STORAGE_MB', hosted ? 1000 : 0) * 1e6 },
    maxWorkspaces: n('HERC_MAX_WORKSPACES', hosted ? 5 : 0),
    // Per person (account) and per caller address; creating documents and uploading their text. Over them: 429.
    rates: { createPerUser: 30, createPerIp: 60, bytesPerUser: 100e6, bytesPerIp: 200e6 }, // per hour; bytes of text uploaded per hour
    publicLinks: s('HERC_PUBLIC_LINKS') !== '0',
    trustProxy: s('HERC_TRUST_PROXY') === '1',
    metricsToken: s('HERC_METRICS_TOKEN'),
    accessLog: s('HERC_ACCESS_LOG') === '1',
    operator: s('HERC_OPERATOR'),
    contact: s('HERC_CONTACT'),
    securityContact: securityContact(s('HERC_SECURITY_CONTACT')), // empty: /.well-known/security.txt is not served
    address: s('HERC_ADDRESS'), // postal address of the operator, for the legal notice
    phone: s('HERC_PHONE'),
    registration: s('HERC_REGISTRATION'), // register court and number, and VAT number, for the legal notice; unset when there are none
    director: s('HERC_DIRECTOR'), // for a company, the person who represents it in the legal notice; unset for an individual
    host: s('HERC_HOST'), // hosting provider, named on the privacy page as receiving the data
    mailProvider: s('HERC_MAIL_PROVIDER'),
    frameDomain: s('HERC_FRAME_DOMAIN').toLowerCase(), // a second registrable domain that serves the documents' frames; unset keeps them on the app's own address
    cacheBytes: n('HERC_CACHE_MB', 64) * 1e6,
  };
}

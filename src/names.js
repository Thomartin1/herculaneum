// How a person appears to others (decision 0033): a first name, a last name and a username, and the one form they choose to show.
// Pure rules only; auth.js stores the fields and the server route ties them to the people who exist.

export const SHOW = ['first', 'full', 'username'];
const MAX_PART = 40;

/** Names that read as the app, its agent, a channel or a mailbox of the operator. The agents already in use are added by the caller. */
const RESERVED = new Set(['varro', 'claude', 'me', 'admin', 'system', 'browser', 'pherc', 'hello', 'support', 'security', 'abuse', 'postmaster', 'ops', 'dmarc', 'no-reply', 'noreply', 'herculaneum']);

// Control, format (which holds the bidi overrides and zero-width characters), private-use, unassigned, line and paragraph separators, and any space but " ".
const FORBIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]|[^\S ]/u;

const refuse = (field, reason) => ({ ok: false, field, reason });

/** A first or last name: 1 to 40 characters once trimmed and normalised, with no @ and nothing invisible. Blank is `null`; `undefined` input too. */
export function cleanPart(v, field) {
  if (v === undefined || v === null) return { ok: true, value: null };
  if (typeof v !== 'string') return refuse(field, 'must be text');
  const s = v.normalize('NFC').trim();
  if (!s) return { ok: true, value: null };
  if ([...s].length > MAX_PART) return refuse(field, `has at most ${MAX_PART} characters`);
  if (s.includes('@')) return refuse(field, 'cannot contain @');
  if (FORBIDDEN.test(s)) return refuse(field, 'cannot contain control, invisible or direction-changing characters');
  return { ok: true, value: s };
}

/** A username: 3 to 30 of a-z 0-9 . - _, starting with a letter or digit. Upper case is lowered, never refused. `reserved(name)` says whether an agent holds it; a person's username is refused by the unique index. */
export function cleanUsername(v, reserved = () => false) {
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) return { ok: true, value: null };
  if (typeof v !== 'string') return refuse('username', 'must be text');
  const s = v.normalize('NFC').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(s)) return refuse('username', 'has 3 to 30 letters, digits, dots, dashes or underscores, and starts with a letter or digit');
  if (RESERVED.has(s) || s.startsWith('erased-') || reserved(s)) return refuse('username', 'is not available');
  return { ok: true, value: s };
}

/** What others read for a choice, or null when the chosen field is empty. */
export function shownAs({ first, last, username }, show) {
  if (show === 'first') return first || null;
  if (show === 'username') return username || null;
  if (show === 'full') return first && last ? `${first} ${last}` : null;
  return null;
}

/** Check the whole form. The first field refused is the answer, in the order the page shows them. */
export function checkName(input, { reserved } = {}) {
  const b = input && typeof input === 'object' ? input : {};
  const first = cleanPart(b.first, 'first'); if (!first.ok) return first;
  const last = cleanPart(b.last, 'last'); if (!last.ok) return last;
  const username = cleanUsername(b.username, reserved); if (!username.ok) return username;
  if (!SHOW.includes(b.show)) return refuse('show', 'must be first, full or username');
  const fields = { first: first.value, last: last.value, username: username.value };
  const name = shownAs(fields, b.show);
  if (!name) return refuse(b.show === 'username' ? 'username' : b.show === 'first' ? 'first' : !fields.first ? 'first' : 'last', b.show === 'full' ? 'is needed to show your full name' : 'is needed to show it as your name');
  return { ok: true, ...fields, show: b.show, name };
}

/** The form a new person gets from a first and last name given at sign-up. `null` leaves the default name in place. */
export function defaultShow({ first, last }) { return first && last ? 'full' : first ? 'first' : null; }

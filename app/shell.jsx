// Pieces every signed-in page shares: the wordmark, the theme menu and the account strip. The server pages that stay
// templates (sign-in, front, link confirmation, legal, read-only link) spell the same markup in src/ui.js, so one stylesheet serves both.
import { THEMES, THEME_NAMES } from '../src/shared.js';
import { setTheme } from './reveal.js';
import { usePalette } from './palette.jsx';

export const post = (p, b) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
/** Like post, but with the status and the JSON body read. */
export const postJson = async (p, b, h) => { const r = await fetch(p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) }); return { ok: r.ok, status: r.status, b: await r.json().catch(() => ({})) }; };

/** The scroll H: two rolls joined by a bar. A screen reader reads "Herculaneum" (Minimal shows plain text). */
const ScrollH = () => (
  <svg viewBox="0 -1.6 19 27.2" aria-hidden="true"><rect x="1" y="0" width="5" height="24" rx="2.5" /><rect x="13" y="0" width="5" height="24" rx="2.5" /><rect x="2.4" y="-1.6" width="2.2" height="2.6" rx=".6" /><rect x="14.4" y="-1.6" width="2.2" height="2.6" rx=".6" /><rect x="2.4" y="23" width="2.2" height="2.6" rx=".6" /><rect x="14.4" y="23" width="2.2" height="2.6" rx=".6" /><rect x="6" y="10.2" width="7" height="3.6" /></svg>
);
export const Wordmark = ({ as: Tag = 'b', className = 'wordmark' }) => (
  <Tag className={className}><span className="lk" aria-hidden="true"><span className="lkh"><ScrollH /></span>erculaneum</span><span className="wt">Herculaneum</span></Tag>
);
export const Brand = () => <b className="brand"><Wordmark as="span" /></b>;

/** The menu is uncontrolled so React never fights it. Its change stops here: reveal.js saves the choice and spreads it as a circle, and web/theme.js, which the other pages use, never sees it. */
export const ThemeMenu = ({ theme }) => (
  <select className="thm" data-theme-menu aria-label="Theme" defaultValue={theme} onChange={(ev) => { ev.stopPropagation(); setTheme(ev.target.value, ev.target); }}>{THEMES.map((t) => <option key={t} value={t}>{THEME_NAMES[t]}</option>)}</select>
);

const signOut = () => fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(() => { location.href = '/login'; });

function PaletteButton() {
  const { open } = usePalette();
  return <button className="kbtn" aria-label="Command palette" title="Command palette (Ctrl or Cmd + K)" onClick={open}>⌘K</button>;
}

export const Account = ({ who, theme }) => (
  <span className="acct"><PaletteButton /><ThemeMenu theme={theme} /><a href="/workspaces"><small>Workspaces</small></a>{' '}<a href="/account"><small>Account</small></a>{' '}
    <small>{`${who.name}${who.email && who.email !== who.name ? ` · ${who.email}` : ''}`}</small>{' '}<button onClick={signOut}>Sign out</button></span>
);

/** Every signed-in page but home starts with a way back. */
export const Header = ({ who, theme, back = true, children }) => (
  <header>{back ? <a href="/">←</a> : null}<Brand />{children}<Account who={who} theme={theme} /></header>
);

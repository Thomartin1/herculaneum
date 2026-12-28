// Pieces every signed-in page shares: the wordmark, the theme menu and the account strip. The server pages that stay
// templates (sign-in, front, link confirmation, legal, read-only link) spell the same markup in src/ui.js, so one stylesheet serves both.
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { THEMES, THEME_NAMES } from '../src/shared.js';
import { setTheme } from './reveal.js';
import { usePalette } from './palette.jsx';
import { reduced } from './motion.js';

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

/** The theme menu grows from its button and sits inside the same box, so it stays attached whatever moves. A choice is saved and spread as a circle by reveal.js (web/theme.js is for the pages without React). */
export function ThemeMenu({ theme }) {
  const [open, setOpen] = useState(false), [cur, setCur] = useState(theme);
  const wrap = useRef(null), btn = useRef(null);
  useEffect(() => {
    if (!open) return;
    const away = (ev) => { if (wrap.current && !wrap.current.contains(ev.target)) setOpen(false); };
    document.addEventListener('pointerdown', away); return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  // The header's menu and Account's agree: both follow the theme on <html>.
  useEffect(() => {
    const mo = new MutationObserver(() => setCur(document.documentElement.dataset.theme || 'auto'));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); return () => mo.disconnect();
  }, []);
  useEffect(() => { if (open) wrap.current.querySelector('[aria-checked=true]')?.focus(); }, [open]);
  const pick = (t) => { setOpen(false); setCur(t); btn.current.focus(); setTheme(t, btn.current); };
  const onKey = (ev) => {
    const items = [...wrap.current.querySelectorAll('[role=menuitemradio]')], at = items.indexOf(document.activeElement);
    if (ev.key === 'Escape') { ev.stopPropagation(); setOpen(false); btn.current.focus(); }
    else if (ev.key === 'ArrowDown') items[(at + 1) % items.length].focus();
    else if (ev.key === 'ArrowUp') items[(at - 1 + items.length) % items.length].focus();
    else if (ev.key === 'Home') items[0].focus();
    else if (ev.key === 'End') items[items.length - 1].focus();
    else if (ev.key === 'Tab') setOpen(false);
    else return;
    if (ev.key !== 'Tab') ev.preventDefault();
  };
  return (
    <span className="thmwrap" ref={wrap}>
      <button ref={btn} className="thm" data-theme-menu aria-haspopup="menu" aria-expanded={open} aria-label={`Theme: ${THEME_NAMES[cur]}`} onClick={() => setOpen((v) => !v)}
        onKeyDown={(ev) => { if (ev.key === 'ArrowDown' && !open) { ev.preventDefault(); setOpen(true); } }}>{THEME_NAMES[cur]}{' ▾'}</button>
      <AnimatePresence>
        {open ? (
          <m.div className="thmmenu" role="menu" onKeyDown={onKey} style={{ transformOrigin: 'top right' }} initial={reduced() ? false : { opacity: 0, scale: 0.9, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: -2, filter: 'blur(2px)' }}>
            {THEMES.map((t) => <button key={t} role="menuitemradio" aria-checked={t === cur} onClick={() => pick(t)}>{THEME_NAMES[t]}</button>)}
          </m.div>
        ) : null}
      </AnimatePresence>
    </span>
  );
}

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

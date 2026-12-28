// A theme change that spreads as a circle from where it was asked: a view transition shows the new theme through a growing circle,
// driven by a Motion spring that writes --reveal. Without view transitions, or under reduced motion, the theme changes at once.
import { animate } from 'motion/react';
import { SPRING, reduced } from './motion.js';
import { THEMES } from '../src/shared.js';

/** The same saving as web/theme.js, which the pages without React keep using. */
function save(value) {
  document.cookie = `herc_theme=${value}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
}
function apply(value) {
  save(value);
  document.documentElement.setAttribute('data-theme', value);
  document.querySelectorAll('select[data-theme-menu]').forEach((s) => { s.value = value; });
}

/** `from` is the element that asked, or a { x, y } point. */
export function setTheme(value, from) {
  if (!THEMES.includes(value)) return;
  const root = document.documentElement;
  save(value); // before the move starts: a page opened during it already wears the choice
  if (reduced() || typeof document.startViewTransition !== 'function') return apply(value);
  const r = from && from.getBoundingClientRect ? from.getBoundingClientRect() : null;
  const x = r ? r.left + r.width / 2 : from?.x ?? innerWidth / 2, y = r ? r.top + r.height / 2 : from?.y ?? innerHeight / 2;
  root.style.setProperty('--rx', `${x}px`); root.style.setProperty('--ry', `${y}px`);
  root.style.setProperty('--rmax', `${Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))}px`); root.style.setProperty('--reveal', '0');
  root.classList.add('reveal');
  const t = document.startViewTransition(() => apply(value));
  t.ready.then(() => animate(0, 1, { ...SPRING, onUpdate: (v) => root.style.setProperty('--reveal', String(Math.max(0, v))) })).catch(() => {});
  t.finished.finally(() => { root.classList.remove('reveal'); for (const k of ['--rx', '--ry', '--rmax', '--reveal']) root.style.removeProperty(k); });
}

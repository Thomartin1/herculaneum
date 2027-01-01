// Colours for a visual, chosen against the page's own background (plan tier 1): text 4.5:1, marks 3:1, a colour-blind-safe palette (Okabe and Ito)
// when the page gives none. A colour that falls short is mixed toward black or white until it passes; when no mix does, the visual gets a
// panel of its own and is measured against that.
import { docBackground } from '../../docbg.js';
import { luminance } from '../../look.js';

const hex = (c) => { const m = /^#([0-9a-f]{6})$/i.exec(c); return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : null; };
export const toHex = (rgb) => `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
export const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/** Okabe and Ito's eight, in the order that keeps neighbouring series apart. */
export const OKABE_ITO = ['#0072B2', '#E69F00', '#009E73', '#D55E00', '#CC79A7', '#56B4E9', '#F0E442', '#666666'].map(hex);

/** Mix `c` toward `toward` in 5% steps until `ok` holds; null when even the end colour fails. */
function until(c, toward, ok) { for (let t = 0; t <= 1.0001; t += 0.05) { const m = mix(c, toward, Math.min(1, t)); if (ok(m)) return m; } return null; }

/**
 * html: the page. Returns the colours every renderer draws with: bg (the surface the marks sit on), panel (true when the figure brings its own),
 * ink (text), muted (axes, gridlines: 3:1), marks (one colour per series, each 3:1 against bg), fills (dark or light enough to carry `label` text at 4.5:1 and stand out 3:1), label.
 */
export function themeOf(html) {
  const rgbText = docBackground(html);
  let bg = rgbText ? rgbText.match(/\d+/g).map(Number) : [255, 255, 255];
  const dark = luminance(bg) < 0.179;
  const black = [17, 17, 17], white = [245, 245, 245];
  const ink = dark ? white : black;
  const away = dark ? white : black;   // toward this, a colour gains contrast with the page
  let panel = false;
  const build = (surface) => {
    const marks = OKABE_ITO.map((c) => until(c, away, (m) => contrast(m, surface) >= 3.2));
    const label = dark ? black : white;
    const fills = OKABE_ITO.map((c) => until(c, away, (m) => contrast(m, surface) >= 3.2 && contrast(m, label) >= 4.6));
    const muted = until(mix(surface, away, 0.4), away, (m) => contrast(m, surface) >= 3.2);
    const textOk = contrast(ink, surface) >= 4.6;
    return marks.every(Boolean) && fills.every(Boolean) && muted && textOk ? { marks, fills, label, muted } : null;
  };
  let parts = build(bg);
  if (!parts) {
    // The page's colour leaves no readable palette (a mid tone): draw on a surface of our own, of the tone nearest the page.
    panel = true;
    bg = dark ? [24, 24, 27] : [255, 255, 255];
    parts = build(bg);
  }
  const tint = mix(bg, parts.marks[0], dark ? 0.22 : 0.1);
  const css = (c) => toHex(c);
  return {
    dark, panel, bg: css(bg), ink: css(dark ? white : black), muted: css(parts.muted), label: css(parts.label),
    marks: parts.marks.map(css), fills: parts.fills.map(css), soft: css(tint), edge: css(parts.marks[0]), rgb: { bg, ink },
  };
}

export const contrastOf = (a, b) => { const x = hex(a), y = hex(b); return x && y ? contrast(x, y) : null; };

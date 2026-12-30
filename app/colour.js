// The open document's background, and the ink drawn on it. Shared by the server (first paint) and the browser (the bridge's report).
// A colour is only ever three integers: nothing from a document's text reaches a style except through parseRgb.
const RGB = /^rgb\((\d{1,3}), (\d{1,3}), (\d{1,3})\)$/;

/** [r, g, b] from "rgb(r, g, b)", the form a browser gives a computed colour; null for anything else, including rgba() and numbers over 255. */
export function parseRgb(v) {
  const m = typeof v === 'string' ? RGB.exec(v) : null;
  if (!m) return null;
  const c = [Number(m[1]), Number(m[2]), Number(m[3])];
  return c.every((n) => n <= 255) ? c : null;
}
const lin = (n) => { n /= 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; };
const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
export const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const mix = (a, b, t) => a.map((n, i) => Math.round(n * (1 - t) + b[i] * t));
const css = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
const DARK = [27, 22, 19], LIGHT = [245, 239, 230];

/** The colours the viewer takes from a document background: ink at 4.5:1 or more on it, a quieter ink that keeps 4.5:1 on the page and on the panel, a panel a little apart, a line.
 * The panel colour is for a surface drawn on the document's colour; the viewer's side panel keeps the theme's colours. */
export function surround(bg) {
  // The softer inks first; a mid-tone background that neither reaches 4.5:1 on gets pure black or white, one of which always does (4.58 at worst).
  const soft = [DARK, LIGHT].sort((a, b) => contrast(bg, b) - contrast(bg, a))[0];
  const ink = contrast(bg, soft) >= 4.5 ? soft : [[0, 0, 0], [255, 255, 255]].sort((a, b) => contrast(bg, b) - contrast(bg, a))[0];
  let panel = mix(bg, ink, 0.05);
  if (contrast(panel, ink) < 4.5) panel = bg;
  // A surface on the document's colour takes the panel colour, so the quieter ink has to read there as well as on the page.
  let muted = ink;
  for (const t of [0.35, 0.25, 0.15]) { const m = mix(ink, bg, t); if (Math.min(contrast(bg, m), contrast(panel, m)) >= 4.5) { muted = m; break; } }
  // Text colours with a meaning (accent, warning, error, ok) are pulled toward the ink until they read at 4.5:1 on both the page and the panel.
  const readable = (c) => { for (let t = 0; t <= 1; t += 0.1) { const m = mix(c, ink, t); if (Math.min(contrast(bg, m), contrast(panel, m)) >= 4.5) return m; } return ink; };
  return { bg: css(bg), ink: css(ink), muted: css(muted), panel: css(panel), line: css(mix(bg, ink, 0.22)), accT: css(readable([163, 34, 27])), warn: css(readable([180, 83, 9])), bad: css(readable([185, 28, 28])), ok: css(readable([21, 128, 61])) };
}
export const SURROUND_VARS = { bg: '--doc-bg', ink: '--doc-ink', muted: '--doc-muted', panel: '--doc-panel', line: '--doc-line', accT: '--doc-acc-t', warn: '--doc-warn', bad: '--doc-bad', ok: '--doc-ok' };

/** The rule the server writes into the first paint. Only integers go into it. */
export function surroundRule(bg) {
  const s = surround(bg);
  return `:root.docbg{${Object.entries(SURROUND_VARS).map(([k, v]) => `${v}:${s[k]}`).join(';')}}`;
}

/** A background reported by the viewer's frame: applied only if it is exactly rgb(n, n, n), and null clears it. Returns whether it was accepted. */
export function acceptBackground(v, root = document.documentElement) {
  if (v === null) { root.classList.remove('docbg'); return true; }
  const c = parseRgb(v);
  if (!c) return false;
  const s = surround(c);
  for (const [k, name] of Object.entries(SURROUND_VARS)) root.style.setProperty(name, s[k]);
  root.classList.add('docbg');
  return true;
}

/** The key a tile carries for its colour ("12-34-56"), or null when the colour is not three integers. */
export const tileKey = (v) => { const c = parseRgb(v); return c ? c.join('-') : null; };
/** One rule per distinct document colour on Home, so a tile takes its document's colour without a style attribute. Only integers go into it. */
export function tileRules(colours) {
  const seen = new Set();
  return [...colours].map(parseRgb).filter((c) => c && !seen.has(c.join('-')) && seen.add(c.join('-')))
    .map((c) => { const s = surround(c); return `[data-tile="${c.join('-')}"]{--tile-bg:${s.bg};--tile-ink:${s.ink};--tile-muted:${s.muted};--tile-line:${s.line};}`; }).join('');
}

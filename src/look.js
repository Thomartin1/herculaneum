// Showing a document light or dark for display only (decision 0035). Nothing here touches a stored document: a frame is rewritten as it is sent.
// Two methods, in this order: the document's own design (its prefers-color-scheme conditions, rewritten to the picked scheme), then a colour invert
// when the shown page is still in the other tone. The viewer's bridge (BRIDGE_JS in ui.js) does the same live, with the same constants.

/** The two values a person can pick; anything else, in a cookie or in ?look=, reads as "as made". */
export const lookFrom = (v) => (v === 'light' || v === 'dark' ? v : null);
export const lookFromCookie = (header) => lookFrom(/(?:^|;\s*)herc_look=([^;]*)/.exec(header ?? '')?.[1]);

// A prefers-color-scheme condition becomes one that is always true or never true, in a spelling the document is unlikely to hold and the bridge can
// turn back: one pair of values per scheme named, so that "dark" and "light" conditions stay apart after the rewrite.
export const SCHEME_TOKENS = { dark: ['min-width:0.0001px', 'max-width:0.0001px'], light: ['min-width:0.0002px', 'max-width:0.0002px'] };
const CONDITION = /prefers-color-scheme\s*:\s*(dark|light)\b/gi;
const STYLE_OPEN = /<style(?=[\s/>])/gi, STYLE_CLOSE = /<\/style/gi;

/** `html` with each dark or light prefers-color-scheme condition of its style elements (and their media attribute) made true when it names `look` and false otherwise.
 * One pass: each style element is found from where the last one ended, so an unclosed one ends the scan. */
export function rewriteSchemes(html, look) {
  let out = '', from = 0, changed = false;
  const swap = (text) => text.replace(CONDITION, (_, v) => { changed = true; const s = v.toLowerCase(); return SCHEME_TOKENS[s][s === look ? 0 : 1]; });
  for (;;) {
    STYLE_OPEN.lastIndex = from;
    const open = STYLE_OPEN.exec(html); if (!open) break;
    STYLE_CLOSE.lastIndex = open.index;
    const close = STYLE_CLOSE.exec(html);
    const end = close ? close.index : html.length;
    out += html.slice(from, open.index) + swap(html.slice(open.index, end));
    from = end;
    if (!close) break;
  }
  return { html: changed ? out + html.slice(from) : html, changed };
}

// The tone of a page: dark when its background is darker than the colour that has the same contrast against black and against white.
const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
export const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
/** No background reads as light: that is what a browser paints under a page that sets none. */
export const toneOf = (rgb) => (rgb && luminance(rgb) < 0.179 ? 'dark' : 'light');

// invert(1) hue-rotate(180deg), the order the style below writes them in; both work on sRGB values.
export const HUE_180 = [[-0.574, 1.43, 0.144], [0.426, 0.43, 0.144], [0.426, 1.43, -0.856]];
const clamp = (x) => Math.min(255, Math.max(0, Math.round(x)));
/** What a colour becomes under the invert filter. */
export const invertRgb = ([r, g, b]) => { const c = [255 - r, 255 - g, 255 - b]; return HUE_180.map((row) => clamp(row[0] * c[0] + row[1] * c[1] + row[2] * c[2])); };
/** The colour that the invert filter turns into `rgb`, as near as the colour range allows. */
export function counterRgb(rgb) {
  const [[a, b, c], [d, e, f], [g, h, i]] = HUE_180;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  const inv = [[e * i - f * h, c * h - b * i, b * f - c * e], [f * g - d * i, a * i - c * g, c * d - a * f], [d * h - e * g, b * g - a * h, a * e - b * d]].map((r) => r.map((x) => x / det));
  return inv.map((row) => clamp(255 - (row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2])));
}
const hex = (c, alpha = '') => `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}${alpha}`;

// The amber of the comment highlight and the glow (FRAME_STYLE in ui.js), drawn in the colour the filter turns back into amber.
const AMBER = counterRgb([0xd9, 0x77, 0x06]), FILL = counterRgb([0xfb, 0xbf, 0x24]);
const FLIP = 'invert(1) hue-rotate(180deg)';
/** The one fixed style the invert needs, after the frame's own: the page turns, pictures and video turn back, so does a background picture set inline; canvas and inline SVG turn with the page.
 * Screen only, so a print keeps the document as made. The highlight and the glow are redrawn in their counter colours. */
export const LOOK_STYLE = `@media screen{html{filter:${FLIP}!important}html img,html video,html [style*="background-image"],html svg image{filter:${FLIP}}html [style*="background-image"] :is(img,video,svg image){filter:none}`
  + `html .herc-hl{outline-color:${hex(AMBER)}!important;background-image:linear-gradient(${hex(FILL, '22')},${hex(FILL, '22')})}`
  + `html .herc-glow{box-shadow:0 0 0 3px ${hex(AMBER, '99')},0 0 22px ${hex(AMBER, '77')}!important}`
  + `@keyframes herc-fresh{0%{box-shadow:0 0 0 0 ${hex(AMBER, '00')},0 0 0 0 ${hex(AMBER, '00')}}10.3%,89.7%{box-shadow:0 0 0 3px ${hex(AMBER, '99')},0 0 22px ${hex(AMBER, '77')}}100%{box-shadow:0 0 0 0 ${hex(AMBER, '00')},0 0 0 0 ${hex(AMBER, '00')}}}`
  + `@keyframes herc-still{from{box-shadow:0 0 0 3px ${hex(AMBER, '99')},0 0 22px ${hex(AMBER, '77')}}to{box-shadow:0 0 0 0 ${hex(AMBER, '00')},0 0 0 0 ${hex(AMBER, '00')}}}}`;

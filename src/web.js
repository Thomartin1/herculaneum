// The files the pages load from this server: one stylesheet, one font, the theme script, two grain tiles and the favicon.
// They are served from this fixed list and nothing else: a request is looked up by its exact path, never joined to a folder,
// so no `..`, encoded or otherwise, can reach another file. Each file's address carries a hash of its bytes (?v=), so caching can last a year.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const FILES = [
  ['herculaneum.css', 'text/css; charset=utf-8'], ['theme.js', 'text/javascript; charset=utf-8'], ['cinzel-600.woff2', 'font/woff2'],
  ['grain-light.png', 'image/png'], ['grain-dark.png', 'image/png'], ['favicon.svg', 'image/svg+xml'],
];
const hash = (b) => createHash('sha256').update(b).digest('hex').slice(0, 10);
const read = (n) => fs.readFileSync(path.join(DIR, n));

// The stylesheet names the other files as {{v:name}}; they are hashed first, then the stylesheet with its references filled in.
const versions = {};
for (const [name] of FILES) if (name !== 'herculaneum.css') versions[name] = hash(read(name));
const css = Buffer.from(read('herculaneum.css').toString('utf8').replace(/\{\{v:([a-z0-9.-]+)\}\}/g, (_, n) => versions[n] ?? (() => { throw new Error(`herculaneum.css names an unlisted file: ${n}`); })()));
versions['herculaneum.css'] = hash(css);

export const ASSETS = new Map(FILES.map(([name, type]) => [`/assets/${name}`, { type, body: name === 'herculaneum.css' ? css : read(name) }]));
/** The address a page uses for one of the files, with its version. */
export const assetUrl = (name) => `/assets/${name}?v=${versions[name]}`;

export const THEMES = ['auto', 'fresco-light', 'fresco-dark', 'minimal'];
/** The theme named by a Cookie header: only the four known names count, anything else is Automatic. */
export function themeFrom(cookieHeader) {
  const m = /(?:^|;\s*)herc_theme=([^;]*)/.exec(cookieHeader ?? '');
  return m && THEMES.includes(m[1]) ? m[1] : 'auto';
}

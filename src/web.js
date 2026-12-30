// The files the pages load from this server: one stylesheet, one font, the theme script, two grain tiles, the favicon, the React pages' bundle and the script runner.
// They are served from this fixed list and nothing else: a request is looked up by its exact path, never joined to a folder,
// so no `..`, encoded or otherwise, can reach another file. Each file's address carries a hash of its bytes (?v=), so caching can last a year.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THEMES } from './shared.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'web');
// The React pages' one bundle, from `npm run build`; not in web/ because it is made, never edited.
const BUNDLE = path.join(ROOT, 'dist', 'app.js');
// The script runner's one bundle, also from `npm run build`: the sealed frame of a document loads it to run the document's scripts (src/ui.js).
const RUNNER = path.join(ROOT, 'dist', 'runner.js');
/** Files any page may load across origins, with no cookie: the runner is public code, and a sealed frame has an opaque origin, so its request carries no session cookie
 * and a Cross-Origin-Resource-Policy of same-origin would make the browser refuse the script. */
export const PUBLIC_ASSETS = new Set(['runner.js']);
const FILES = [
  ['herculaneum.css', 'text/css; charset=utf-8'], ['theme.js', 'text/javascript; charset=utf-8'], ['cinzel-600.woff2', 'font/woff2'],
  ['grain-light.png', 'image/png'], ['grain-dark.png', 'image/png'], ['favicon.svg', 'image/svg+xml'], ['app.js', 'text/javascript; charset=utf-8'], ['runner.js', 'text/javascript; charset=utf-8'],
];
const hash = (b) => createHash('sha256').update(b).digest('hex').slice(0, 10);
const MADE = { 'app.js': BUNDLE, 'runner.js': RUNNER };
const read = (n) => {
  try { return fs.readFileSync(MADE[n] ?? path.join(DIR, n)); } catch (e) { throw MADE[n] ? new Error(`dist/${n} is missing: run npm run build first`) : e; }
};

// The stylesheet names the other files as {{v:name}}; they are hashed first, then the stylesheet with its references filled in.
const versions = {};
for (const [name] of FILES) if (name !== 'herculaneum.css') versions[name] = hash(read(name));
const css = Buffer.from(read('herculaneum.css').toString('utf8').replace(/\{\{v:([a-z0-9.-]+)\}\}/g, (_, n) => versions[n] ?? (() => { throw new Error(`herculaneum.css names an unlisted file: ${n}`); })()));
versions['herculaneum.css'] = hash(css);

export const ASSETS = new Map(FILES.map(([name, type]) => [`/assets/${name}`, { type, body: name === 'herculaneum.css' ? css : read(name) }]));
/** The address a page uses for one of the files, with its version. */
export const assetUrl = (name) => `/assets/${name}?v=${versions[name]}`;

/** The theme named by a Cookie header: only the four known names count, anything else is Automatic. */
export function themeFrom(cookieHeader) {
  const m = /(?:^|;\s*)herc_theme=([^;]*)/.exec(cookieHeader ?? '');
  return m && THEMES.includes(m[1]) ? m[1] : 'auto';
}

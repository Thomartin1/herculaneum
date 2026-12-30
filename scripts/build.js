// npm run build: the React pages and the script runner. dist/app.js is the one hashed bundle the browser loads (served from the fixed list in src/web.js);
// dist/ssr.mjs renders the same pages on the server. Both are bundled whole, so the running server needs no React in node_modules.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const common = { absWorkingDir: ROOT, bundle: true, minify: true, jsx: 'automatic', legalComments: 'none', logLevel: 'warning', define: { 'process.env.NODE_ENV': '"production"' } };

export async function buildApp() {
  await build({ ...common, entryPoints: ['app/entry.jsx'], format: 'iife', target: 'es2022', outfile: 'dist/app.js' });
  await build({ ...common, entryPoints: ['app/ssr.jsx'], format: 'esm', platform: 'node', target: 'node22', outfile: 'dist/ssr.mjs', banner: { js: "import {createRequire as __cr} from 'node:module';const require=__cr(import.meta.url);" } });
  const runner = await buildRunner();
  const js = fs.readFileSync(path.join(ROOT, 'dist/app.js'));
  return { runner, bytes: js.length, gzip: zlib.gzipSync(js, { level: 9 }).length };
}

/** dist/runner.js: the one script a sealed frame runs a document's code with. runner/qjs-entry.js (the document's DOM and window, built on linkedom) is bundled
 * first and carried as text into runner/host-qjs.js, which hands it to QuickJS; the guard and the engine's WebAssembly are bundled into the same file. */
export async function buildRunner() {
  const shared = { absWorkingDir: ROOT, bundle: true, write: false, minify: true, format: 'iife', target: 'es2020', legalComments: 'none', logLevel: 'warning' };
  const runtime = (await build({ ...shared, entryPoints: ['runner/qjs-entry.js'] })).outputFiles[0].text;
  const out = (await build({ ...shared, entryPoints: ['runner/host-qjs.js'], define: { __RUNTIME__: JSON.stringify(runtime) } })).outputFiles[0].text;
  fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'dist/runner.js'), out);
  return { bytes: Buffer.byteLength(out), gzip: zlib.gzipSync(out, { level: 9 }).length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await buildApp();
  console.log(`dist/app.js ${r.bytes} bytes, ${r.gzip} bytes gzip`);
  console.log(`dist/runner.js ${r.runner.bytes} bytes, ${r.runner.gzip} bytes gzip`);
}

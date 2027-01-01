// npm run test:browser [chrome|firefox|webkit|chrome-a|chrome-b ...] [browser/*.test.js ...]: the viewer's journeys in Playwright's Chrome for Testing (never the installed Google Chrome, see browser/launch.js),
// then again in Playwright's Firefox and WebKit (a document's own scripts run in the runner there), against a scratch server. Chrome's files are split into two shards, which CI runs as two jobs.
// With no argument it runs all three engines with their default files. Test files given with no engine or shard run in the engines whose defaults hold them (in Chrome when none does).
// An engine named runs the files given in its place, or its defaults when none are given; a shard runs its own files, and files given with a shard run in Chrome too.
// Without the builds of the engines it runs, it says so and fails.
import { spawn } from 'node:child_process';
import { firefox, webkit } from 'playwright-core';
import { launchChrome } from '../browser/launch.js';
import { warmUp } from '../browser/warm-up.js';
import { guard } from './guard.js';
import { runNode } from './test.js';
import { buildApp } from './build.js';

const CHROME_SHARDS = {
  'chrome-a': ['browser/themes.test.js', 'browser/signup.test.js', 'browser/launch.test.js', 'browser/look.test.js', 'browser/framedomain.test.js', 'browser/varro-security.test.js'],
  'chrome-b': ['browser/journeys.test.js', 'browser/motions.test.js', 'browser/extra.test.js', 'browser/varro.test.js', 'browser/visuals.test.js'],
};
const JOURNEYS = ['browser/journeys.test.js', 'browser/motions.test.js', 'browser/extra.test.js', 'browser/look.test.js', 'browser/framedomain.test.js', 'browser/visuals.test.js', 'browser/varro-security.test.js'];
// The files whose journeys read moves frame by frame; browser/warm-up.js says why WebKit draws each move once before them. On Linux
// WebKit runs each of them alone, after its other files: beside two other WebKits on GitHub's 4-processor runner, a frame came every 60
// to 225 ms during focus mode and the page drew nothing for up to 0.9 s as a revision swapped in, so a move could end with too few frames
// drawn to read it (the glow drawn for 1.9 s once); alone, the glow was drawn on 141 to 147 frames in every one of 104 runs (decision 0032).
// A Mac's WebKit showed no such gaps, and running them alone there adds almost 3 minutes.
const READS_MOVES = ['browser/motions.test.js', 'browser/extra.test.js'];
// The runner's journeys (browser/runner.test.js) are for the browsers that run documents in it, so Chrome does not have them.
const DEFAULT_FILES = { chrome: Object.values(CHROME_SHARDS).flat(), firefox: [...JOURNEYS, 'browser/firefox-native.test.js', 'browser/runner.test.js'], webkit: [...JOURNEYS, 'browser/runner.test.js'] };
const INSTALL = { chrome: 'chromium', firefox: 'firefox', webkit: 'webkit' };

const engines = [];
const shards = [];
const files = [];
for (const arg of process.argv.slice(2)) {
  if (Object.hasOwn(CHROME_SHARDS, arg)) shards.push(arg);
  else if (Object.hasOwn(DEFAULT_FILES, arg)) engines.push(arg);
  else if (arg.endsWith('.test.js')) files.push(arg);
  else {
    console.error(`npm run test:browser takes engines (${Object.keys(DEFAULT_FILES).join(', ')}), shards (${Object.keys(CHROME_SHARDS).join(', ')}) and test files (browser/*.test.js), not ${arg}`);
    process.exit(2);
  }
}

// The files each engine runs: the engines and shards named set which engines run and with which files.
const plan = new Map();
const add = (engine, list) => plan.set(engine, [...new Set([...(plan.get(engine) ?? []), ...list])]);
if (engines.length === 0 && shards.length === 0) {
  for (const engine of Object.keys(DEFAULT_FILES)) if (files.length === 0) add(engine, DEFAULT_FILES[engine]);
  for (const file of files) {
    const homes = Object.keys(DEFAULT_FILES).filter((engine) => DEFAULT_FILES[engine].includes(file));
    for (const engine of homes.length ? homes : ['chrome']) add(engine, [file]);
  }
} else {
  for (const shard of shards) add('chrome', CHROME_SHARDS[shard]);
  for (const engine of engines) add(engine, files.length ? files : DEFAULT_FILES[engine]);
  if (shards.length && files.length) add('chrome', files);
}
const builds = [...plan.keys()].map((engine) => INSTALL[engine]).join(' ');

if (guard()) process.exit(1);
// WebKit on Linux paints with Skia on its GPU path, which on a machine with no GPU, such as GitHub's runners, is Mesa's llvmpipe: there
// the whole page stopped drawing for 0.2 to 1.8 s as a revision swapped in and as the glow ended, and the journeys reading those moves
// saw them over. Skia's CPU painting drew them (decision 0032). Set here, so the warm-up's WebKit and every test file's inherit it;
// a value already set is kept, to compare the two.
if (process.platform === 'linux') process.env.WEBKIT_SKIA_ENABLE_CPU_RENDERING ??= '1';
// On a Mac, Playwright's WebKit sends clicks to the wrong place once the display sleeps (microsoft/playwright#44960), so the display
// stays awake until this run ends (-w). A display already asleep is left asleep: the WebKit journeys then skip those that click.
if (process.platform === 'darwin') spawn('caffeinate', ['-d', '-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}).unref();
await buildApp();
if (plan.has('chrome')) {
  try {
    const b = await launchChrome();
    console.log(`Chrome for Testing ${b.version()}`);
    await b.close();
  } catch (e) {
    console.error(`npm run test:browser runs Chrome for Testing from Playwright's builds (npx playwright-core install --no-shell ${builds}), and could not start it: ${String(e.message).split('\n')[0]}`);
    process.exit(1);
  }
}
for (const [engine, name, type] of [['firefox', 'Firefox', firefox], ['webkit', 'WebKit', webkit]]) {
  if (!plan.has(engine)) continue;
  try {
    const b = await type.launch({ headless: true });
    console.log(`${name} ${b.version()}`);
    await b.close();
  } catch (e) {
    console.error(`npm run test:browser also runs ${name} from Playwright's builds (npx playwright-core install --no-shell ${builds}), and could not start it: ${String(e.message).split('\n')[0]}`);
    process.exit(1);
  }
}
let code = 0;
for (const [engine, list] of plan) {
  if (engine !== 'chrome') console.log(`\njourneys in ${engine}`);
  if (engine === 'webkit' && list.some((f) => READS_MOVES.includes(f))) await warmWebKit();
  const env = engine === 'chrome' ? {} : { HERC_BROWSER: engine };
  const alone = engine === 'webkit' && process.platform === 'linux' ? list.filter((f) => READS_MOVES.includes(f)) : [];
  const together = list.filter((f) => !alone.includes(f));
  for (const files of [together, ...alone.map((f) => [f])]) {
    if (files.length === 0) continue;
    if (alone.includes(files[0])) console.log(`\n${files[0]} alone in ${engine}`);
    const result = (await runNode(['--test', ...files], { env })).code;
    code = code || result;
  }
}
process.exit(code);

/** A throwaway WebKit, on a scratch server of its own, draws each kind of move once before WebKit's files start (browser/warm-up.js). */
async function warmWebKit() {
  // try.js loads the server, which loads the build buildApp makes above, so it is imported only now.
  const { startScratch } = await import('./try.js');
  const scratch = await startScratch(), t = Date.now();
  try {
    const browser = await webkit.launch({ headless: true });
    try { await warmUp(browser, scratch, await scratch.signIn('owner@bench.test')); } finally { await browser.close(); }
    console.log(`WebKit drew each move once in ${Date.now() - t} ms`);
  } finally { await scratch.stop(); }
}

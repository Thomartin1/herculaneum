// npm run test:browser [chrome|firefox|webkit ...] [browser/*.test.js ...]: the viewer's journeys in Playwright's Chrome for Testing (never the installed Google Chrome, see browser/launch.js),
// then again in Playwright's Firefox and WebKit (a document's own scripts are off there), against a scratch server. With no engine it runs all three, each with its default files;
// the files, when given, run in every engine named. CI runs one engine per job. Without the builds of the engines it runs, it says so and fails.
import { spawn } from 'node:child_process';
import { firefox, webkit } from 'playwright-core';
import { launchChrome } from '../browser/launch.js';
import { guard } from './guard.js';
import { runNode } from './test.js';
import { buildApp } from './build.js';

const DEFAULT_FILES = {
  chrome: ['browser/launch.test.js', 'browser/journeys.test.js', 'browser/motions.test.js', 'browser/extra.test.js', 'browser/signup.test.js', 'browser/themes.test.js'],
  firefox: ['browser/journeys.test.js', 'browser/motions.test.js', 'browser/extra.test.js'],
  webkit: ['browser/journeys.test.js', 'browser/motions.test.js', 'browser/extra.test.js'],
};
const INSTALL = { chrome: 'chromium', firefox: 'firefox', webkit: 'webkit' };

const engines = [];
const files = [];
for (const arg of process.argv.slice(2)) {
  if (Object.hasOwn(DEFAULT_FILES, arg)) engines.push(arg);
  else if (arg.endsWith('.test.js')) files.push(arg);
  else {
    console.error(`npm run test:browser takes engines (${Object.keys(DEFAULT_FILES).join(', ')}) and test files (browser/*.test.js), not ${arg}`);
    process.exit(2);
  }
}
const selected = engines.length ? engines : Object.keys(DEFAULT_FILES);

if (guard()) process.exit(1);
// On a Mac, Playwright's WebKit sends clicks to the wrong place once the display sleeps (microsoft/playwright#44960), so the display
// stays awake until this run ends (-w). A display already asleep is left asleep: the WebKit journeys then skip those that click.
if (process.platform === 'darwin') spawn('caffeinate', ['-d', '-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}).unref();
await buildApp();
if (selected.includes('chrome')) {
  try {
    const b = await launchChrome();
    console.log(`Chrome for Testing ${b.version()}`);
    await b.close();
  } catch (e) {
    console.error(`npm run test:browser runs Chrome for Testing from Playwright's builds (npx playwright-core install --no-shell ${INSTALL.chrome}), and could not start it: ${String(e.message).split('\n')[0]}`);
    process.exit(1);
  }
}
for (const [engine, name, type] of [['firefox', 'Firefox', firefox], ['webkit', 'WebKit', webkit]]) {
  if (!selected.includes(engine)) continue;
  try {
    const b = await type.launch({ headless: true });
    console.log(`${name} ${b.version()}`);
    await b.close();
  } catch (e) {
    console.error(`npm run test:browser also runs ${name} from Playwright's builds (npx playwright-core install --no-shell ${INSTALL[engine]}), and could not start it: ${String(e.message).split('\n')[0]}`);
    process.exit(1);
  }
}
let code = 0;
for (const engine of selected) {
  if (engine !== 'chrome') console.log(`\njourneys in ${engine}`);
  const env = engine === 'chrome' ? {} : { HERC_BROWSER: engine };
  const result = (await runNode(['--test', ...(files.length ? files : DEFAULT_FILES[engine])], { env })).code;
  code = code || result;
}
process.exit(code);

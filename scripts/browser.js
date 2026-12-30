// npm run test:browser [chrome|firefox|webkit]: the viewer's journeys in Playwright's Chrome for Testing (never the installed Google Chrome, see browser/launch.js), then again in Playwright's Firefox and WebKit (a document's own scripts are off there),
// against a scratch server. With an engine name it runs that engine alone; with none it runs all three. Without the builds, it says so and fails.
import { spawn } from 'node:child_process';
import { firefox, webkit } from 'playwright-core';
import { launchChrome } from '../browser/launch.js';
import { guard } from './guard.js';
import { runNode } from './test.js';
import { buildApp } from './build.js';

if (guard()) process.exit(1);

const NAMES = { chrome: 'Chrome for Testing', firefox: 'Firefox', webkit: 'WebKit' };
const CHROME_FILES = ['browser/launch.test.js', 'browser/journeys.test.js', 'browser/motions.test.js', 'browser/extra.test.js', 'browser/signup.test.js', 'browser/themes.test.js'];
// The journeys that also run in Firefox and WebKit (HERC_BROWSER), where launch, signup and themes stay Chrome's.
const SHARED_FILES = ['browser/journeys.test.js', 'browser/motions.test.js', 'browser/extra.test.js'];

const arg = process.argv[2];
if (process.argv.length > 3 || (arg !== undefined && !(arg in NAMES))) {
  console.error('npm run test:browser takes one engine name, chrome, firefox or webkit, or none to run all three');
  process.exit(1);
}
const engines = arg === undefined ? ['chrome', 'firefox', 'webkit'] : [arg];

// On a Mac, Playwright's WebKit sends clicks to the wrong place once the display sleeps (microsoft/playwright#44960), so the display
// stays awake until this run ends (-w). A display already asleep is left asleep: the WebKit journeys then skip those that click.
if (process.platform === 'darwin') spawn('caffeinate', ['-d', '-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}).unref();
await buildApp();
for (const engine of engines) {
  try {
    if (engine === 'chrome') {
      const b = await launchChrome();
      console.log(`Chrome for Testing ${b.version()}`);
      await b.close();
    } else {
      const b = await { firefox, webkit }[engine].launch({ headless: true });
      console.log(`${NAMES[engine]} ${b.version()}`);
      await b.close();
    }
  } catch (e) {
    console.error(`npm run test:browser runs ${NAMES[engine]} from Playwright's builds (npx playwright-core install --no-shell chromium firefox webkit), and could not start it: ${String(e.message).split('\n')[0]}`);
    process.exit(1);
  }
}
let code = 0;
if (engines.includes('chrome')) code = (await runNode(['--test', ...CHROME_FILES])).code;
for (const engine of engines.filter((e) => e !== 'chrome')) {
  console.log(`\njourneys in ${engine}`);
  code = (await runNode(['--test', ...SHARED_FILES], { env: { HERC_BROWSER: engine } })).code || code;
}
process.exit(code);

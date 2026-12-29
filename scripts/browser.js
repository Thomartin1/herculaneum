// npm run test:browser: the viewer's journeys in Playwright's Chrome for Testing (never the installed Google Chrome, see browser/launch.js), then again in Playwright's Firefox and WebKit (a document's own scripts are off there),
// against a scratch server. Without the three builds, it says so and fails.
import { spawn } from 'node:child_process';
import { firefox, webkit } from 'playwright-core';
import { launchChrome } from '../browser/launch.js';
import { guard } from './guard.js';
import { runNode } from './test.js';
import { buildApp } from './build.js';

if (guard()) process.exit(1);
// On a Mac, Playwright's WebKit sends clicks to the wrong place once the display sleeps (microsoft/playwright#44960), so the display
// stays awake until this run ends (-w). A display already asleep is left asleep: the WebKit journeys then skip those that click.
if (process.platform === 'darwin') spawn('caffeinate', ['-d', '-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}).unref();
await buildApp();
try {
  const b = await launchChrome();
  console.log(`Chrome for Testing ${b.version()}`);
  await b.close();
} catch (e) {
  console.error(`npm run test:browser runs Chrome for Testing from Playwright's builds (npx playwright-core install --no-shell chromium firefox webkit), and could not start it: ${String(e.message).split('\n')[0]}`);
  process.exit(1);
}
for (const [name, type] of [['Firefox', firefox], ['WebKit', webkit]]) {
  try {
    const b = await type.launch({ headless: true });
    console.log(`${name} ${b.version()}`);
    await b.close();
  } catch (e) {
    console.error(`npm run test:browser also runs ${name} from Playwright's builds (npx playwright-core install --no-shell chromium firefox webkit), and could not start it: ${String(e.message).split('\n')[0]}`);
    process.exit(1);
  }
}
let code = (await runNode(['--test', 'browser/launch.test.js', 'browser/journeys.test.js', 'browser/motions.test.js', 'browser/extra.test.js', 'browser/signup.test.js', 'browser/themes.test.js'])).code;
for (const engine of ['firefox', 'webkit']) {
  console.log(`\njourneys in ${engine}`);
  code = (await runNode(['--test', 'browser/journeys.test.js', 'browser/motions.test.js', 'browser/extra.test.js'], { env: { HERC_BROWSER: engine } })).code || code;
}
process.exit(code);

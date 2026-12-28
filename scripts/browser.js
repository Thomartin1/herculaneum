// npm run test:browser: the viewer's journeys in the installed Google Chrome, then again in Playwright's Firefox and WebKit (a document's own scripts are off there),
// against a scratch server. Without Chrome, or without the two builds, it says so and fails.
import { spawn } from 'node:child_process';
import { chromium, firefox, webkit } from 'playwright-core';
import { guard } from './guard.js';
import { runNode } from './test.js';
import { buildApp } from './build.js';

if (guard()) process.exit(1);
// On a Mac, Playwright's WebKit sends clicks to the wrong place once the display sleeps (microsoft/playwright#44960), so the display
// stays awake until this run ends (-w). A display already asleep is left asleep: the WebKit journeys then skip those that click.
if (process.platform === 'darwin') spawn('caffeinate', ['-d', '-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}).unref();
await buildApp();
try {
  const b = await chromium.launch({ channel: 'chrome', headless: true });
  console.log(`Google Chrome ${b.version()}`);
  await b.close();
} catch (e) {
  console.error(`npm run test:browser needs Google Chrome installed (https://www.google.com/chrome), and could not start it: ${String(e.message).split('\n')[0]}`);
  process.exit(1);
}
for (const [name, type] of [['Firefox', firefox], ['WebKit', webkit]]) {
  try {
    const b = await type.launch({ headless: true });
    console.log(`${name} ${b.version()}`);
    await b.close();
  } catch (e) {
    console.error(`npm run test:browser also runs ${name} from Playwright's builds (npx playwright-core install firefox webkit), and could not start it: ${String(e.message).split('\n')[0]}`);
    process.exit(1);
  }
}
let code = (await runNode(['--test', 'browser/journeys.test.js', 'browser/signup.test.js', 'browser/themes.test.js'])).code;
for (const engine of ['firefox', 'webkit']) {
  console.log(`\njourneys in ${engine}`);
  code = (await runNode(['--test', 'browser/journeys.test.js'], { env: { HERC_BROWSER: engine } })).code || code;
}
process.exit(code);

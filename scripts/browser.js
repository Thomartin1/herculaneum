// npm run test:browser: the viewer's journeys in the installed Google Chrome, against a scratch server. Without Chrome it says so and fails.
import { chromium } from 'playwright-core';
import { guard } from './guard.js';
import { runNode } from './test.js';

if (guard()) process.exit(1);
try {
  const b = await chromium.launch({ channel: 'chrome', headless: true });
  console.log(`Google Chrome ${b.version()}`);
  await b.close();
} catch (e) {
  console.error(`npm run test:browser needs Google Chrome installed (https://www.google.com/chrome), and could not start it: ${String(e.message).split('\n')[0]}`);
  process.exit(1);
}
process.exit((await runNode(['--test', 'browser/journeys.test.js', 'browser/signup.test.js'])).code);

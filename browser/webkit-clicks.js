// Playwright's WebKit on macOS (1.65 and later) sends every mouse event to the wrong place while the display is asleep
// (microsoft/playwright#44960): a click then times out on "<html> intercepts pointer events" or misses its target in the frame,
// and a hover or a drag lands elsewhere too. One click on a bare page says where clicks arrive; when they miss, the journeys that
// click, hover or drag are skipped with that reason, and those that do not still run. Chrome and Firefox are not affected, so only
// a WebKit run (HERC_BROWSER=webkit) sends the test click.
import { webkit } from 'playwright-core';

async function webkitClickMiss() {
  const probe = await webkit.launch({ headless: true });
  try {
    const page = await probe.newPage();
    await page.evaluate(() => addEventListener('mousedown', (e) => { window.arrived = `${e.clientX},${e.clientY}`; }));
    await page.mouse.click(240, 120);
    const arrived = await page.evaluate(() => window.arrived ?? 'nowhere in the page');
    return arrived === '240,120' ? null : arrived;
  } finally { await probe.close(); }
}

const MISSED = process.env.HERC_BROWSER === 'webkit' ? await webkitClickMiss() : null;
export const needsClicks = { skip: MISSED !== null && `Playwright's WebKit sends clicks to the wrong place on macOS while the display is asleep (microsoft/playwright#44960): a click sent to 240,120 arrived at ${MISSED}` };

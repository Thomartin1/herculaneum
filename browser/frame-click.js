// Pointer moves and clicks into a document's frame, for the journeys in browser/journeys.test.js and browser/motions.test.js.
// The frame runs in its own process, and until Chrome's input routing has the frame's drawn content, a pointer event at its place reaches the
// app's page instead: a click's mousedown lands on the iframe element and the document never sees it (12 of 40 clicks sent as soon as a link
// showed, in Chrome for Testing 161). Waiting for drawn frames on either side made that rare, not impossible. So the pointer moves over the
// target until the document receives one move, and the click fails unless the document itself sees it land on the target.
const WAIT = { timeout: 10000 };
let clicks = 0;

/** Moves the pointer onto `target`, an element inside a document's frame, until the document receives a move; resolves the point it rests on.
 * `position` is a point in the target's box, as in Playwright's click, its middle by default. */
export async function pointInFrame(page, target, { position } = {}) {
  await target.click({ ...WAIT, position, trial: true }); // visible, stable, enabled and scrolled into view, with nothing of the page over it
  await target.evaluate(() => { window.pointerArrived = false; addEventListener('mousemove', () => { window.pointerArrived = true; }, { capture: true, once: true }); });
  const until = Date.now() + WAIT.timeout;
  // Alternate by one pixel so that every move is a real move.
  for (let nudge = 0; ; nudge = 1 - nudge) {
    const box = await target.boundingBox();
    const point = { x: box.x + (position ? position.x : box.width / 2), y: box.y + (position ? position.y : box.height / 2) };
    if (await target.evaluate(() => window.pointerArrived)) return point;
    if (Date.now() > until) throw new Error(`no pointer move reached the document's frame in ${WAIT.timeout} ms`);
    await page.mouse.move(point.x + nudge, point.y);
  }
}

/** Clicks `target`, an element inside a document's frame, once the document receives the pointer (pointInFrame), and fails unless the
 * document sees the click land on `target`. The document reports it to the app's page as it happens, by a message the app ignores: a click
 * that takes the frame elsewhere, such as a link a containment journey expects to be stopped, leaves no document to ask afterwards. A press
 * alone is not proof: a press can reach the document while its release does not, and then no click happens. */
export async function clickInFrame(page, target, options = {}) {
  const point = await pointInFrame(page, target, options);
  const mark = `clickInFrame ${++clicks}`;
  await page.evaluate((m) => { addEventListener('message', (e) => { if (e.data === m) window[m] = true; }); }, mark);
  await target.evaluate((el, m) => { addEventListener('click', (e) => { if (el.contains(e.target)) parent.postMessage(m, '*'); }, { capture: true }); }, mark);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForFunction((m) => window[m] === true, mark, WAIT).catch((e) => { throw e.name === 'TimeoutError' ? new Error(`the click meant for ${target} never reached it in the document`) : e; });
}

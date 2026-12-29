// Pointer moves and clicks into a document's frame, for the journeys in browser/journeys.test.js and browser/motions.test.js.
// The frame runs in its own process, and until Chrome's input routing has the frame's drawn content, a pointer event at its place reaches the
// app's page instead: a click's mousedown lands on the iframe element and the document never sees it (12 of 40 clicks sent as soon as a link
// showed, in Chrome for Testing 161). Waiting for drawn frames on either side made that rare, not impossible. So the pointer moves over the
// target until the document receives one move, and the press must reach the target before it is released.
const WAIT = { timeout: 10000 };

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

/** Clicks `target`, an element inside a document's frame, once the document receives the pointer (pointInFrame), and fails unless the press
 * reaches `target` itself. The press is checked before the release: a click that takes the frame elsewhere, such as a link a containment
 * journey expects to be stopped, leaves no document to ask afterwards. */
export async function clickInFrame(page, target, options = {}) {
  const point = await pointInFrame(page, target, options);
  await target.evaluate((el, ms) => {
    window.pressed = new Promise((ok) => {
      addEventListener('mousedown', (e) => ok(el.contains(e.target) ? 'target' : `<${e.target.nodeName.toLowerCase()}>`), { capture: true, once: true });
      setTimeout(() => ok(null), ms);
    });
  }, WAIT.timeout);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  const pressed = await target.evaluate(() => window.pressed);
  if (pressed !== 'target') {
    await page.mouse.up();
    throw new Error(pressed ? `the press meant for ${target} reached ${pressed} in the document instead` : `the press meant for ${target} never reached the document`);
  }
  await page.mouse.up();
}

// What a person is told by an element: its text, where a rolling number (NumberFlow) is read from its shadow root: the server's markup has its accessible label, and once the page runs each digit column holds the digit it shows in --current (the label is then set through ElementInternals, which a page cannot read back).
/** Runs in the page. */
export const saying = (sel) => {
  const say = (n) => (n.nodeType === 3 ? n.textContent : n.localName === 'number-flow-react' ? (n.shadowRoot?.querySelector('[role=img]')?.getAttribute('aria-label') ?? [...(n.shadowRoot?.querySelectorAll('[part~=integer-digit]') ?? [])].map((d) => d.style.getPropertyValue('--current').trim()).join('')) : n.localName === 'style' ? '' : [...n.childNodes].map(say).join(''));
  const e = document.querySelector(sel); return e ? say(e).replace(/\s+/g, ' ').trim() : null;
};
export const said = (page, sel) => page.evaluate(saying, sel);
/** Wait until the element says exactly `text`; a regular expression matches instead. */
export async function waitSaid(page, sel, text, timeout = 10000) {
  const end = Date.now() + timeout; let last = null;
  while (Date.now() < end) {
    last = await said(page, sel);
    if (last !== null && (text instanceof RegExp ? text.test(last) : last === text)) return last;
    await page.waitForTimeout(80);
  }
  throw new Error(`${sel} said ${JSON.stringify(last)}, not ${text}`);
}

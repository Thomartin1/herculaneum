// Two things a text field needs that the browser does not give: where the caret is on the screen, and a height that follows the text.
import { move } from './motion.js';

const MIRROR = ['direction', 'boxSizing', 'width', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'fontStyle', 'fontVariant', 'fontWeight', 'fontStretch', 'fontSize', 'fontFamily', 'lineHeight', 'textAlign', 'textTransform', 'textIndent', 'letterSpacing', 'wordSpacing', 'tabSize'];

/** Where the character at `at` sits on the screen: a hidden copy of the field, with the same box and type, is laid out up to that character. */
export function caretPoint(el, at) {
  const cs = getComputedStyle(el), mirror = document.createElement('div'), tail = document.createElement('span');
  for (const k of MIRROR) mirror.style[k] = cs[k];
  Object.assign(mirror.style, { position: 'fixed', top: '0', left: '-9999px', visibility: 'hidden', height: 'auto', whiteSpace: el.tagName === 'INPUT' ? 'pre' : 'pre-wrap', overflowWrap: 'break-word' });
  mirror.textContent = el.value.slice(0, at); tail.textContent = el.value.slice(at) || '.'; mirror.append(tail); document.body.append(mirror);
  const box = el.getBoundingClientRect(), x = box.left + tail.offsetLeft - el.scrollLeft, y = box.top + tail.offsetTop - el.scrollTop, h = tail.offsetHeight;
  mirror.remove();
  return { x, y, h };
}

/** A textarea's height follows its text, from its first height up to 40% of the window, and the change is a spring. The height is measured and put back in the same frame, so nothing shows between. */
export function grow(el) {
  const min = Number(el.dataset.min) || (el.dataset.min = String(el.offsetHeight), el.offsetHeight), cap = Math.round(innerHeight * 0.4), cur = el.offsetHeight;
  el.style.height = 'auto';
  const target = Math.min(Math.max(min, el.scrollHeight + el.offsetHeight - el.clientHeight), cap);
  el.style.height = `${cur}px`; el.style.overflowY = target >= cap ? 'auto' : 'hidden';
  if (cur !== target) move(el, { height: target });
}

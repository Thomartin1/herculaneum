// Runner runtime: runs next to the document's own code, inside QuickJS. It is NOT trusted:
// the document's code shares its realm and can rewrite any of it. The guard on the frame's main thread is the only boundary.
// It gives the document a DOM of its own (linkedom), built from the page's real tree, and sends the page the differences.
import { parseHTML, HTMLElement, Event, CustomEvent, EventTarget, DOMParser } from 'linkedom';

export function start(env) {
  const G = globalThis;
  const { post } = env; // post(msg, transfer?) to the host
  const sync = env.sync || null; // sync(op, args) -> value, only inside QuickJS
  const W = parseHTML('<!doctype html><html><head></head><body></body></html>');
  const document = W.document;
  const linkWindow = document.defaultView;
  const byId = new Map();
  const idOf = new WeakMap();
  const sent = new Map(); // id -> { attrs: Map, kids: string, data }
  const shadows = new WeakMap(); // element -> shadow root (open or closed)
  let nextId = 1e6;
  const listenTypes = new Set();
  let canvases = new Set();
  let flushQueued = false;
  const stats = { flushes: 0, ops: 0, frames: 0, bitmaps: 0, errors: [] };
  const report = (where, e) => { const m = `${where}: ${e && e.name ? e.name + ': ' : ''}${e && e.message ? e.message : String(e)}`; if (stats.errors.length < 50) stats.errors.push(m); post({ t: 'error', message: m }); };

  // ---- the window the document sees ----
  const winET = new EventTarget();
  const level0 = new Map();
  const defineWin = (name, value) => { try { Object.defineProperty(G, name, { value, configurable: true, writable: true }); } catch (x) { /* not configurable here */ } };
  const getterWin = (name, get, set) => { try { Object.defineProperty(G, name, { get, set: set || (() => {}), configurable: true }); } catch (x) {} };
  const nativeAdd = G.addEventListener ? G.addEventListener.bind(G) : null;
  defineWin('window', G); defineWin('self', G); defineWin('document', document);
  defineWin('addEventListener', (t, f, o) => { listen(t); winET.addEventListener(t, f, o); });
  defineWin('removeEventListener', (t, f) => winET.removeEventListener(t, f));
  defineWin('dispatchEvent', (e) => winET.dispatchEvent(e));
  for (const h of ['onload', 'onresize', 'onscroll', 'onhashchange', 'onkeydown', 'onkeyup', 'onclick', 'onpointermove', 'onpointerdown', 'onpointerup', 'onmousemove', 'onmousedown', 'onmouseup', 'onwheel', 'onpopstate', 'onmessage', 'onerror', 'onbeforeunload', 'onfocus', 'onblur', 'onDOMContentLoaded']) {
    getterWin(h, () => level0.get(h) || null, (f) => { const t = h.slice(2); const old = level0.get(h); if (old) winET.removeEventListener(t, old); level0.set(h, f); if (typeof f === 'function') { listen(t); winET.addEventListener(t, f); } });
  }
  document._getParent = () => winET;
  for (const k of ['HTMLElement', 'Element', 'Node', 'Text', 'Comment', 'DocumentFragment', 'HTMLCanvasElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTemplateElement', 'HTMLDivElement', 'HTMLButtonElement', 'HTMLAnchorElement', 'HTMLImageElement', 'SVGElement', 'ShadowRoot', 'NodeFilter', 'Range', 'TreeWalker', 'Image', 'MutationObserver', 'customElements', 'DOMParser', 'HTMLCollection', 'NodeList']) {
    try { const v = linkWindow[k]; if (v !== undefined) defineWin(k, v); } catch (x) {}
  }
  defineWin('HTMLElement', HTMLElement); defineWin('Event', Event); defineWin('CustomEvent', CustomEvent); defineWin('EventTarget', EventTarget); defineWin('DOMParser', DOMParser);
  class UIEvent extends Event { constructor(t, i = {}) { super(t, i); Object.assign(this, { detail: 0, view: G }, i); } }
  class MouseEvent extends UIEvent {}
  class PointerEvent extends MouseEvent {}
  class WheelEvent extends MouseEvent {}
  class KeyboardEvent extends UIEvent {}
  class FocusEvent extends UIEvent {}
  class InputEvent extends UIEvent {}
  class HashChangeEvent extends Event { constructor(t, i = {}) { super(t, i); Object.assign(this, i); } }
  for (const [k, v] of Object.entries({ UIEvent, MouseEvent, PointerEvent, WheelEvent, KeyboardEvent, FocusEvent, InputEvent, HashChangeEvent, PopStateEvent: HashChangeEvent, TouchEvent: UIEvent })) defineWin(k, v);
  const security = (what) => { const e = new Error(`The operation is insecure: ${what} is not available in a sandboxed document.`); e.name = 'SecurityError'; return e; };
  getterWin('localStorage', () => { throw security('localStorage'); });
  getterWin('sessionStorage', () => { throw security('sessionStorage'); });
  try { Object.defineProperty(Object.getPrototypeOf(document), 'cookie', { get() { throw security('document.cookie'); }, set() { throw security('document.cookie'); }, configurable: true }); } catch (x) {}
  defineWin('alert', () => undefined); defineWin('confirm', () => false); defineWin('prompt', () => null); defineWin('print', () => undefined);
  defineWin('open', () => null); defineWin('close', () => undefined); defineWin('stop', () => undefined); defineWin('focus', () => undefined); defineWin('blur', () => undefined);
  defineWin('origin', 'null');
  // The app page around the frame is another origin: as in a browser, reading anything on it throws.
  const otherWindow = new Proxy(Object.create(null), { get(_, p) { if (p === 'postMessage') return () => undefined; if (p === 'closed') return false; if (p === 'length') return 0; if (typeof p === 'symbol') return undefined; throw security('parent.' + String(p)); }, set(_, p) { throw security('parent.' + String(p)); }, has() { return false; } });
  defineWin('parent', otherWindow); defineWin('top', otherWindow); defineWin('opener', null); defineWin('frameElement', null); defineWin('frames', G); defineWin('length', 0); defineWin('name', '');
  defineWin('isSecureContext', false);
  // The window's size and scroll position come from the page.
  const win = { innerWidth: 800, innerHeight: 600, devicePixelRatio: 1, scrollX: 0, scrollY: 0, mq: {}, url: 'about:srcdoc', hash: '', ua: '' };
  for (const k of ['innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY']) getterWin(k, () => (sync && k !== 'devicePixelRatio' ? (flush(), sync('win', k)) : win[k]));
  getterWin('pageXOffset', () => G.scrollX); getterWin('pageYOffset', () => G.scrollY);
  getterWin('outerWidth', () => G.innerWidth); getterWin('outerHeight', () => G.innerHeight);
  defineWin('screen', { get width() { return win.innerWidth; }, get height() { return win.innerHeight; }, availWidth: 1440, availHeight: 900, colorDepth: 24, pixelDepth: 24 });
  defineWin('scrollTo', (x, y) => { const o = typeof x === 'object' ? x : { left: x, top: y }; post({ t: 'call', id: 0, method: 'scrollTo', args: [Number(o.left) || 0, Number(o.top) || 0] }); });
  defineWin('scroll', G.scrollTo); defineWin('scrollBy', (x, y) => G.scrollTo(G.scrollX + (Number(typeof x === 'object' ? x.left : x) || 0), G.scrollY + (Number(typeof x === 'object' ? x.top : y) || 0)));
  defineWin('getSelection', () => ({ toString: () => '', rangeCount: 0, removeAllRanges() {}, addRange() {} }));
  if (!G.navigator) defineWin('navigator', { userAgent: '', language: 'en', languages: ['en'], hardwareConcurrency: 4, onLine: false });
  if (!G.performance) defineWin('performance', { now: () => (sync ? sync('now') : Date.now()), timeOrigin: Date.now(), mark() {}, measure() {} });
  // Location and history: only the fragment may change.
  const loc = {
    get href() { return win.url.replace(/#.*$/, '') + win.hash; }, set href(v) { setHash(v); },
    get hash() { return win.hash; }, set hash(v) { setHash('#' + String(v).replace(/^#/, '')); },
    origin: 'null', protocol: 'http:', host: '', hostname: '', port: '', search: '', get pathname() { return '/'; },
    assign(v) { setHash(v); }, replace(v) { setHash(v); }, reload() {}, toString() { return this.href; },
  };
  function setHash(v) {
    v = String(v);
    const h = v.startsWith('#') ? v : (v.indexOf('#') >= 0 && v.slice(0, v.indexOf('#')) === loc.href.replace(/#.*$/, '') ? v.slice(v.indexOf('#')) : null);
    if (h === null) { report('location', new Error('only the fragment may change: ' + v.slice(0, 80))); return; }
    if (h === win.hash) return;
    const oldURL = loc.href; win.hash = h === '#' ? '' : h;
    post({ t: 'hash', value: win.hash });
    queueMicrotask(() => fire(winET, new HashChangeEvent('hashchange', { oldURL, newURL: loc.href })));
  }
  defineWin('location', loc); try { Object.defineProperty(Object.getPrototypeOf(document), 'location', { get: () => loc, set: (v) => setHash(v), configurable: true }); } catch (x) {}
  const states = [null];
  defineWin('history', { get length() { return states.length; }, state: null, pushState(s, _t, u) { states.push(s); this.state = s; if (u != null) setHashQuiet(u); }, replaceState(s, _t, u) { this.state = s; if (u != null) setHashQuiet(u); }, back() {}, forward() {}, go() {}, scrollRestoration: 'auto' });
  function setHashQuiet(u) { u = String(u); const i = u.indexOf('#'); const h = i >= 0 ? u.slice(i) : ''; if (h !== win.hash) { win.hash = h; post({ t: 'hash', value: h, quiet: true }); } }
  defineWin('matchMedia', (q) => {
    q = String(q);
    const matches = sync ? (flush(), !!sync('mq', q)) : !!win.mq[q];
    return { matches, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null };
  });

  // ---- timers and frames ----
  if (!sync) {
    const nTimeout = G.setTimeout.bind(G), nInterval = G.setInterval.bind(G), nRaf = G.requestAnimationFrame ? G.requestAnimationFrame.bind(G) : null;
    defineWin('setTimeout', (f, ms, ...a) => nTimeout(() => turn('timeout', () => (typeof f === 'function' ? f(...a) : report('setTimeout', new Error('string code is not run')))), ms));
    defineWin('setInterval', (f, ms, ...a) => nInterval(() => turn('interval', () => (typeof f === 'function' ? f(...a) : null)), ms));
    const rafQ = new Map(); let rafN = 0, rafPending = false;
    const tick = (t) => { rafPending = false; const q = [...rafQ]; rafQ.clear(); stats.frames++; turn('frame', () => { for (const [, f] of q) { try { f(t); } catch (e) { report('requestAnimationFrame', e); } } }); };
    defineWin('requestAnimationFrame', (f) => { rafQ.set(++rafN, f); if (!rafPending) { rafPending = true; nRaf ? nRaf(tick) : nTimeout(() => tick(performance.now()), 16); } return rafN; });
    defineWin('cancelAnimationFrame', (n) => rafQ.delete(n));
  }
  defineWin('queueMicrotask', G.queueMicrotask || ((f) => Promise.resolve().then(f)));
  defineWin('requestIdleCallback', (f) => G.setTimeout(() => f({ didTimeout: false, timeRemaining: () => 10 }), 1));
  defineWin('cancelIdleCallback', (n) => G.clearTimeout(n));

  // ---- layout reads ----
  const metrics = new Map(); // last metrics the page sent, by id
  const watched = new Set();
  const M = ['left', 'top', 'width', 'height', 'offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight', 'scrollWidth', 'scrollHeight', 'scrollTop', 'scrollLeft', 'offsetTop', 'offsetLeft'];
  function measure(el) {
    const id = idOf.get(el);
    if (id === undefined) return null;
    if (sync) { flush(); return sync('metrics', id); }
    if (!watched.has(id)) { watched.add(id); post({ t: 'watch', id }); }
    return metrics.get(id) || null;
  }
  const rect = (m) => { const r = m || [0, 0, 0, 0]; return { x: r[0], y: r[1], left: r[0], top: r[1], width: r[2], height: r[3], right: r[0] + r[2], bottom: r[1] + r[3], toJSON() { return this; } }; };
  const EP = Object.getPrototypeOf(HTMLElement.prototype); // Element.prototype
  const def = (o, k, d) => { try { Object.defineProperty(o, k, { configurable: true, ...d }); } catch (x) {} };
  def(EP, 'getBoundingClientRect', { value() { return rect(measure(this)); }, writable: true });
  def(EP, 'getClientRects', { value() { const m = measure(this); return m ? [rect(m)] : []; }, writable: true });
  M.slice(4).forEach((k, i) => def(EP, k, { get() { const m = measure(this); return m ? m[i + 4] : 0; }, set(v) { if (k === 'scrollTop' || k === 'scrollLeft') { post({ t: 'call', id: idOf.get(this), method: k, args: [Number(v) || 0] }); const m = metrics.get(idOf.get(this)); if (m) m[i + 4] = Number(v) || 0; } } }));
  def(EP, 'offsetParent', { get() { return this.parentElement; } });
  const call = (method, args = []) => function (...a) { const id = idOf.get(this); if (id !== undefined) { flushSoon(); post({ t: 'call', id, method, args: args.length ? args : a.filter((x) => typeof x !== 'object' && typeof x !== 'function') }); } };
  for (const m of ['focus', 'blur', 'select', 'scrollIntoView', 'setPointerCapture', 'releasePointerCapture']) def(EP, m, { value: call(m), writable: true });
  def(EP, 'hasPointerCapture', { value() { return false; }, writable: true });
  def(EP, 'animate', { value() { return { finished: Promise.resolve(), cancel() {}, play() {}, pause() {}, onfinish: null }; }, writable: true });
  def(EP, 'requestFullscreen', { value() { return Promise.reject(security('fullscreen')); }, writable: true });
  def(EP, 'click', { value() { fire(this, new MouseEvent('click', { bubbles: true, cancelable: true })); }, writable: true });
  // dialog
  def(EP, 'showModal', { value() { if (this.localName !== 'dialog') return; this.setAttribute('open', ''); flush(); post({ t: 'call', id: idOf.get(this), method: 'showModal', args: [] }); }, writable: true });
  def(EP, 'show', { value() { if (this.localName === 'dialog') this.setAttribute('open', ''); }, writable: true });
  def(EP, 'close', { value(rv) { if (this.localName !== 'dialog') return; this.removeAttribute('open'); this.returnValue = rv; flush(); post({ t: 'call', id: idOf.get(this), method: 'close', args: [] }); fire(this, new Event('close')); }, writable: true });
  // shadow roots, open or closed, so the page gets them too
  const attach = EP.attachShadow;
  def(EP, 'attachShadow', { value(init) { const r = attach.call(this, init); shadows.set(this, r); flushSoon(); return r; }, writable: true });
  // Markup set inside an SVG element is SVG, as in a browser (linkedom parses it as HTML unless it sees an <svg> tag).
  const SVGURI = 'http://www.w3.org/2000/svg';
  const mathMade = new WeakSet(); const DPR = Object.getPrototypeOf(document); const cNS = DPR.createElementNS;
  def(DPR, 'createElementNS', { value(ns, name) { const e = cNS.call(this, ns === 'http://www.w3.org/1998/Math/MathML' ? 'http://www.w3.org/1999/xhtml' : ns, name); if (ns === 'http://www.w3.org/1998/Math/MathML') { mathMade.add(e); def(e, 'namespaceURI', { value: ns }); } return e; }, writable: true });
  const IH = Object.getOwnPropertyDescriptor(EP, 'innerHTML');
  if (IH && IH.set) def(EP, 'innerHTML', { get: IH.get, set(html) { if (this.namespaceURI === SVGURI && this.localName !== 'foreignObject') { const tmp = document.createElement('div'); IH.set.call(tmp, '<svg>' + html + '</svg>'); const s = tmp.firstChild; while (this.firstChild) this.removeChild(this.firstChild); while (s && s.firstChild) this.appendChild(s.firstChild); } else IH.set.call(this, html); } });
  // Form controls: linkedom keeps no state for these, so the attribute is the state; the guard sets the page's property from it.
  const boolAttr = (n) => ({ get() { return this.hasAttribute(n); }, set(v) { if (v) this.setAttribute(n, ''); else this.removeAttribute(n); } });
  const IPP = linkWindow.HTMLInputElement && linkWindow.HTMLInputElement.prototype;
  if (IPP) {
    const box = (el) => /^(checkbox|radio)$/i.test(el.getAttribute('type') || '');
    def(IPP, 'checked', { get() { return this.hasAttribute('checked'); }, set(v) { if (v) { this.setAttribute('checked', ''); if (/^radio$/i.test(this.getAttribute('type') || '') && this.name) for (const o of document.querySelectorAll('input[type=radio]')) if (o !== this && o.name === this.name) o.removeAttribute('checked'); } else this.removeAttribute('checked'); } });
    def(IPP, 'defaultChecked', boolAttr('checked'));
    def(IPP, 'value', { get() { const v = this.getAttribute('value'); return v === null ? (box(this) ? 'on' : '') : v; }, set(v) { this.setAttribute('value', String(v ?? '')); } });
    def(IPP, 'valueAsNumber', { get() { const v = this.value; return v === '' ? NaN : Number(v); }, set(n) { this.value = String(n); } });
    for (const k of ['min', 'max', 'step', 'placeholder', 'name', 'pattern']) if (!Object.getOwnPropertyDescriptor(IPP, k)) def(IPP, k, { get() { return this.getAttribute(k) ?? ''; }, set(v) { this.setAttribute(k, String(v)); } });
    const step = (dir) => function (n = 1) { const st = Number(this.getAttribute('step')) || 1, min = this.getAttribute('min'), max = this.getAttribute('max'); let v = (Number(this.value) || 0) + dir * st * n; if (max !== null && v > Number(max)) v = Number(max); if (min !== null && v < Number(min)) v = Number(min); this.value = String(+v.toFixed(10)); };
    def(IPP, 'stepUp', { value: step(1), writable: true }); def(IPP, 'stepDown', { value: step(-1), writable: true });
  }
  const OPP = linkWindow.HTMLOptionElement && linkWindow.HTMLOptionElement.prototype;
  if (OPP) {
    def(OPP, 'selected', boolAttr('selected')); def(OPP, 'defaultSelected', boolAttr('selected'));
    def(OPP, 'value', { get() { const v = this.getAttribute('value'); return v === null ? this.textContent.trim() : v; }, set(v) { this.setAttribute('value', String(v)); } });
    def(OPP, 'text', { get() { return this.textContent; }, set(v) { this.textContent = String(v); } });
    def(OPP, 'index', { get() { const s = this.closest('select'); return s ? [...s.querySelectorAll('option')].indexOf(this) : 0; } });
  }
  const SPP = linkWindow.HTMLSelectElement && linkWindow.HTMLSelectElement.prototype;
  if (SPP) {
    const opts = (s) => [...s.querySelectorAll('option')];
    def(SPP, 'options', { get() { return opts(this); } });
    def(SPP, 'length', { get() { return opts(this).length; } });
    def(SPP, 'selectedIndex', { get() { const o = opts(this); const i = o.findIndex((x) => x.hasAttribute('selected')); return i < 0 ? (o.length && !this.hasAttribute('multiple') ? 0 : -1) : i; }, set(i) { opts(this).forEach((o, j) => { if (j === Number(i)) o.setAttribute('selected', ''); else o.removeAttribute('selected'); }); } });
    def(SPP, 'value', { get() { const o = opts(this)[this.selectedIndex]; return o ? o.value : ''; }, set(v) { this.selectedIndex = opts(this).findIndex((o) => o.value === String(v)); } });
    def(SPP, 'selectedOptions', { get() { return opts(this).filter((o) => o.hasAttribute('selected')); } });
  }
  defineWin('getComputedStyle', (el) => {
    if (sync) { const id = idOf.get(el); return new Proxy({}, { get(_, p) { if (p === 'getPropertyValue') return (n) => (flush(), sync('style', [id, String(n)])); if (typeof p !== 'string') return undefined; return (flush(), sync('style', [id, p.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())])); } }); }
    return el.style; // the element's own style only
  });
  // Observers the page runs on its real nodes
  const observers = new Map(); let obsN = 0;
  class IntersectionObserver { constructor(cb, o = {}) { this.cb = cb; this.n = ++obsN; observers.set(this.n, this); post({ t: 'io', op: 'new', n: this.n, kind: 'intersection', options: { rootMargin: String(o.rootMargin || '0px'), threshold: [].concat(o.threshold ?? 0).map(Number) } }); }
    observe(el) { const id = idOf.get(el); if (id !== undefined) { flushSoon(); post({ t: 'io', op: 'observe', n: this.n, id }); } } unobserve(el) { post({ t: 'io', op: 'unobserve', n: this.n, id: idOf.get(el) }); } disconnect() { post({ t: 'io', op: 'disconnect', n: this.n }); } takeRecords() { return []; } }
  class ResizeObserver extends IntersectionObserver { constructor(cb) { super(cb); post({ t: 'io', op: 'kind', n: this.n, kind: 'resize' }); } }
  defineWin('IntersectionObserver', IntersectionObserver); defineWin('ResizeObserver', ResizeObserver);

  // ---- canvas ----
  const CP = linkWindow.HTMLCanvasElement ? linkWindow.HTMLCanvasElement.prototype : null;
  const canvasOf = new WeakMap();
  const dimAttr = (k, d) => ({ get() { const v = parseInt(this.getAttribute(k), 10); return v >= 0 ? v : d; }, set(v) { this.setAttribute(k, String(v >>> 0)); const c = canvasOf.get(this); if (c) c.resize(); } });
  if (CP) {
    def(CP, 'width', dimAttr('width', 300)); def(CP, 'height', dimAttr('height', 150));
    def(CP, 'getContext', { value(type, opts) { if (type !== '2d') return null; let c = canvasOf.get(this); if (!c) { c = env.canvas(this, opts); canvasOf.set(this, c); canvases.add(this); } return c.ctx; }, writable: true });
    def(CP, 'toDataURL', { value() { return 'data:,'; }, writable: true });
    def(CP, 'transferControlToOffscreen', { value() { throw security('transferControlToOffscreen'); }, writable: true });
  }

  // ---- events from the page ----
  const LISTEN_ALL = ['click', 'dblclick', 'input', 'change', 'submit', 'keydown', 'keyup', 'keypress', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'wheel', 'focus', 'blur', 'focusin', 'focusout', 'scroll', 'toggle', 'contextmenu', 'touchstart', 'touchmove', 'touchend', 'resize', 'hashchange', 'close', 'cancel'];
  function listen(type) { type = String(type); if (!listenTypes.has(type) && LISTEN_ALL.includes(type)) { listenTypes.add(type); post({ t: 'listen', types: [type] }); } }
  const ETP = EventTarget.prototype; const add0 = ETP.addEventListener;
  ETP.addEventListener = function (t, f, o) { listen(t); return add0.call(this, t, f, o); };
  // DOM level 0 handlers set as properties (el.onclick = f) also need the page to send that event
  const HP = HTMLElement.prototype;
  for (const t of LISTEN_ALL) { const d = Object.getOwnPropertyDescriptor(HP, 'on' + t); if (d && d.set) def(HP, 'on' + t, { get: d.get, set(f) { listen(t); d.set.call(this, f); } }); }
  function fire(target, ev) { try { return target.dispatchEvent(ev); } catch (e) { report('event ' + ev.type, e); return true; } }
  const CTOR = { click: MouseEvent, dblclick: MouseEvent, mousedown: MouseEvent, mouseup: MouseEvent, mousemove: MouseEvent, mouseover: MouseEvent, mouseout: MouseEvent, mouseenter: MouseEvent, mouseleave: MouseEvent, contextmenu: MouseEvent, wheel: WheelEvent, keydown: KeyboardEvent, keyup: KeyboardEvent, keypress: KeyboardEvent, focus: FocusEvent, blur: FocusEvent, focusin: FocusEvent, focusout: FocusEvent, input: InputEvent };
  function onEvent(m) {
    const target = m.id === 0 ? winET : m.id === -1 ? document : byId.get(m.id);
    if (!target) return false;
    if (m.value !== undefined && target.setAttribute) syncValue(target, m.value, m.checked, m.selected);
    if (m.sync) return false; // a value change with no handler listening
    if (m.win) Object.assign(win, m.win);
    if (m.type === 'hashchange' && (m.hash || '') === win.hash) return false;
    if (m.type === 'hashchange') { const oldURL = loc.href; win.hash = m.hash || ''; m.init.oldURL = oldURL; m.init.newURL = loc.href; }
    const C = m.type === 'hashchange' ? HashChangeEvent : (m.type.startsWith('pointer') ? PointerEvent : CTOR[m.type] || Event);
    const ev = new C(m.type, { bubbles: m.bubbles, cancelable: m.cancelable });
    Object.assign(ev, m.init || {});
    if (m.related !== undefined) ev.relatedTarget = byId.get(m.related) || null;
    let prevented = false;
    turn(m.type, () => { fire(target, ev); prevented = ev.defaultPrevented; if (m.type === 'click') runJsHref(target); });
    return prevented;
  }
  // A click on a static javascript: link runs its code like a handler.
  function runJsHref(t) { for (let n = t; n && n.getAttribute; n = n.parentNode) { if (n.localName === 'a') { const k = handlerKey(n, 'href'); if (k && env.handlers[k]) { try { env.handlers[k].call(n, null); } catch (e) { report('javascript: link', e); } } return; } } }
  function syncValue(el, value, checked, selected) {
    const id = idOf.get(el); const s = sent.get(id);
    if (el.localName === 'select') { const opts = el.querySelectorAll('option'); opts.forEach((o, i) => { if (i === selected) o.setAttribute('selected', ''); else o.removeAttribute('selected'); const so = sent.get(idOf.get(o)); if (so) { if (i === selected) so.attrs.set('selected', ''); else so.attrs.delete('selected'); } }); return; }
    if (el.localName === 'textarea') { el.textContent = value; const t = el.firstChild; if (t && idOf.has(t)) { sent.get(idOf.get(t)) && (sent.get(idOf.get(t)).data = value); } else if (t) { ensure(t); } return; }
    el.setAttribute('value', value); if (s) s.attrs.set('value', value);
    if (checked !== undefined) { if (checked) el.setAttribute('checked', ''); else el.removeAttribute('checked'); if (s) { if (checked) s.attrs.set('checked', ''); else s.attrs.delete('checked'); } }
  }
  // Handler attributes (onclick="...") and javascript: links: compiled by the environment.
  const handlerKey = (n, attr) => { const id = idOf.get(n); return id === undefined ? null : id + ':' + attr; };
  function bindHandlers() {
    for (const k of Object.keys(env.handlers || {})) {
      const [id, attr] = k.split(':'); const n = byId.get(Number(id)); if (!n || attr === 'href') continue;
      const t = attr.slice(2); listen(t);
      const f = env.handlers[k];
      add0.call(t === 'load' && n.localName === 'body' ? winET : n, t, function (ev) { const r = f.call(n, ev); if (r === false) ev.preventDefault(); });
    }
  }

  // ---- the tree: built from the page's, and sent back as differences ----
  function build(t, parent) {
    let n;
    if (t.x !== undefined) n = document.createTextNode(t.x);
    else if (t.m !== undefined) n = document.createComment(t.m);
    else {
      n = t.s ? document.createElementNS(t.s, t.g) : document.createElement(t.g);
      for (const [k, v] of t.a) n.setAttribute(k, v);
    }
    byId.set(t.i, n); idOf.set(n, t.i);
    const kids = [];
    if (t.c) for (const c of t.c) { const k = build(c, t.g === 'template' && n.content ? n.content : n); kids.push(c.i); }
    if (parent) parent.appendChild(n);
    sent.set(t.i, { attrs: new Map(t.a || []), kids: kids.join(','), data: t.x !== undefined ? t.x : t.m });
    return n;
  }
  function hydrate(tree) {
    const html = document.documentElement;
    while (html.firstChild) html.removeChild(html.firstChild);
    for (const a of [...html.attributes]) html.removeAttribute(a.name);
    for (const [k, v] of tree.a) html.setAttribute(k, v);
    byId.set(tree.i, html); idOf.set(html, tree.i);
    for (const c of tree.c) build(c, html);
    sent.set(tree.i, { attrs: new Map(tree.a), kids: tree.c.map((c) => c.i).join(','), data: undefined });
    byId.set(-1, document);
  }
  // linkedom has no MathML namespace: an element made with it, or under a <math> element, is MathML, as the page would parse it.
  const mathOf = (n) => { if (mathMade.has(n)) return true; for (let p = n; p && p.localName; p = p.parentNode) { if (p.localName === 'math') return true; if (p.localName === 'svg' || p.localName === 'foreignObject') return false; } return false; };
  const NS = { 'http://www.w3.org/1999/xhtml': 0, 'http://www.w3.org/2000/svg': 1, 'http://www.w3.org/1998/Math/MathML': 2 };
  let ops = [];
  function ensure(n) {
    let id = idOf.get(n);
    if (id !== undefined) return id;
    id = nextId++; idOf.set(n, id); byId.set(id, n);
    if (n.nodeType === 3) { ops.push(['text', id, n.data]); sent.set(id, { attrs: new Map(), kids: '', data: n.data }); }
    else if (n.nodeType === 8) { ops.push(['comment', id]); sent.set(id, { attrs: new Map(), kids: '', data: '' }); }
    else if (n.nodeType === 11) { sent.set(id, { attrs: new Map(), kids: '', data: undefined }); }
    else { const ns = mathOf(n) ? 2 : NS[n.namespaceURI] ?? (n.ownerSVGElement || (n.parentNode && n.parentNode.namespaceURI === 'http://www.w3.org/2000/svg') ? 1 : 0); ops.push(['create', id, ns, n.localName]); sent.set(id, { attrs: new Map(), kids: '', data: undefined }); }
    return id;
  }
  let reached = null; // the ids this flush's walk met
  function diff(n) {
    const id = ensure(n);
    if (reached) reached.add(id);
    const s = sent.get(id);
    if (n.nodeType === 3 || n.nodeType === 8) { if (n.nodeType === 3 && n.data !== s.data) { s.data = n.data; ops.push(['data', id, n.data]); } return id; }
    if (n.attributes) {
      const seen = new Set();
      for (const a of n.attributes) { seen.add(a.name); if (s.attrs.get(a.name) !== a.value) { s.attrs.set(a.name, a.value); ops.push(['attr', id, a.name, a.value]); } }
      for (const k of [...s.attrs.keys()]) if (!seen.has(k)) { s.attrs.delete(k); ops.push(['attr', id, k, null]); }
    }
    const holder = n.localName === 'template' && n.content ? n.content : n;
    const kids = [];
    for (let c = holder.firstChild; c; c = c.nextSibling) kids.push(diff(c));
    const k = kids.join(',');
    if (k !== s.kids) { s.kids = k; ops.push(['children', id, kids]); }
    const sr = shadows.get(n);
    if (sr) { const had = idOf.has(sr); const sid = ensure(sr); if (!had) ops.push(['shadow', id, sid]); diff(sr); }
    return id;
  }
  function flush() {
    flushQueued = false;
    ops = [];
    reached = new Set([-1]);
    let walked = false;
    try { diff(document.documentElement); walked = true; } catch (e) { report('flush', e); }
    // A node the walk no longer meets is gone from the page: forgetting it here and in the guard lets both free it. A walk that failed halfway proves nothing, so it forgets nothing.
    const gone = [];
    if (walked) for (const [id, n] of byId) if (!reached.has(id)) { byId.delete(id); sent.delete(id); metrics.delete(id); idOf.delete(n); gone.push(id); }
    reached = null;
    if (gone.length) ops.push(['drop', gone]);
    if (sync) env.flushCanvases && env.flushCanvases();
    if (ops.length) { stats.flushes++; stats.ops += ops.length; post({ t: 'patch', ops }); }
    if (!sync) for (const c of canvases) { const s = canvasOf.get(c); if (s && s.dirty && idOf.has(c)) s.send(idOf.get(c)); }
  }
  function flushSoon() { if (!flushQueued) { flushQueued = true; Promise.resolve().then(flush); } }
  // Every piece of the document's code runs inside a turn; the page gets the differences at its end.
  function turn(what, f) { try { f(); } catch (e) { report(what, e); } flushSoon(); }

  // ---- messages from the page ----
  function onHost(m) {
    if (m.t === 'event') return onEvent(m);
    if (m.t === 'metrics') { for (const [id, v] of m.list) metrics.set(id, v); if (m.win) Object.assign(win, m.win); return; }
    if (m.t === 'io') { const o = observers.get(m.n); if (!o) return; const entries = m.entries.map((e) => ({ ...e, target: byId.get(e.id), boundingClientRect: rect(e.rect), intersectionRect: rect(e.irect), rootBounds: null, contentRect: rect([0, 0, e.rect[2], e.rect[3]]), time: e.time })); turn('observer', () => o.cb(entries, o)); return; }
    if (m.t === 'win') { Object.assign(win, m.win); return; }
  }

  function run(init) {
    Object.assign(win, init.win || {});
    hydrate(init.tree);
    bindHandlers();
    let rs = 'loading';
    try { Object.defineProperty(Object.getPrototypeOf(document), 'readyState', { get: () => rs, configurable: true }); } catch (x) {}
    try { Object.defineProperty(Object.getPrototypeOf(document), 'currentScript', { get: () => current, configurable: true }); } catch (x) {}
    try { const DP = Object.getPrototypeOf(document); DP.write = DP.writeln = function (...s) { const t = document.createElement('template'); t.innerHTML = s.join(''); const at = current && (written.get(current) || current); const last = t.content.lastChild; if (at && at.parentNode) { at.parentNode.insertBefore(t.content, at.nextSibling); if (last) written.set(current, last); } else document.body.appendChild(t.content); }; const written = new WeakMap(); /* while a script runs, its markup goes after it, as in a browser */ DP.open = function () { return document; }; DP.close = function () {}; DP.hasFocus = () => true; } catch (x) {}
    let current = null;
    const finish = () => {
      rs = 'interactive';
      turn('DOMContentLoaded', () => fire(document, new Event('DOMContentLoaded', { bubbles: true })));
      rs = 'complete';
      turn('load', () => fire(winET, new Event('load')));
      flush();
      post({ t: 'ready', stats });
    };
    return { scripts: init.scripts, setCurrent: (id) => { current = (id !== null && byId.get(id)) || null; }, finish };
  }
  return { run, onHost, flush, stats, byId, idOf, turn, report, document };
}

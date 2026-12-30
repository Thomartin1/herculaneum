// What both runners share on the frame's main thread, next to the guard: events from the real page to the runtime,
// layout readings, observers. Everything the runtime sends is checked here or in the guard; nothing it sends is trusted.
const LISTEN = new Set(['click', 'dblclick', 'input', 'change', 'submit', 'keydown', 'keyup', 'keypress', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'wheel', 'focus', 'blur', 'focusin', 'focusout', 'scroll', 'toggle', 'contextmenu', 'touchstart', 'touchmove', 'touchend', 'resize', 'hashchange', 'close', 'cancel']);
const FIELDS = ['clientX', 'clientY', 'pageX', 'pageY', 'offsetX', 'offsetY', 'screenX', 'screenY', 'movementX', 'movementY', 'button', 'buttons', 'pointerId', 'pointerType', 'isPrimary', 'pressure', 'width', 'height', 'altKey', 'ctrlKey', 'metaKey', 'shiftKey', 'key', 'code', 'keyCode', 'which', 'charCode', 'repeat', 'location', 'deltaX', 'deltaY', 'deltaZ', 'deltaMode', 'detail', 'inputType', 'data', 'isComposing', 'timeStamp', 'newState', 'oldState'];

export function makeHost({ guard, toRuntime, sync }) {
  const listening = new Set();
  const watched = new Set();
  const win = () => ({ innerWidth, innerHeight, devicePixelRatio, scrollX, scrollY });
  const metrics = (el) => {
    if (!el || el.nodeType !== 1) return null;
    const r = el.getBoundingClientRect();
    return [r.left, r.top, r.width, r.height, el.offsetWidth || 0, el.offsetHeight || 0, el.clientWidth, el.clientHeight, el.scrollWidth, el.scrollHeight, el.scrollTop, el.scrollLeft, el.offsetTop || 0, el.offsetLeft || 0];
  };
  let metricsQueued = false;
  function sendMetrics() {
    metricsQueued = false;
    if (sync || !watched.size) return;
    const list = [];
    for (const id of watched) { const m = metrics(guard.nodes.get(id)); if (m) list.push([id, m]); }
    toRuntime({ t: 'metrics', list, win: win() });
  }
  const metricsSoon = () => { if (!metricsQueued && !sync) { metricsQueued = true; requestAnimationFrame(sendMetrics); } };
  function idFor(ev) {
    const path = ev.composedPath ? ev.composedPath() : [ev.target];
    for (const n of path) { if (n === window) return 0; if (n === document) return -1; if (guard.ids.has(n)) return guard.ids.get(n); }
    return null;
  }
  function onReal(ev) {
    if (ev.type === 'submit') ev.preventDefault(); // form-action 'none' refuses it anyway; this keeps the page from logging a violation
    const t = ev.composedPath ? ev.composedPath()[0] : ev.target;
    if (ev.type === 'click' && t && t.closest && t.closest('a[href^="javascript:" i]')) ev.preventDefault();
    if (!listening.has(ev.type)) { if (ev.type === 'input' || ev.type === 'change') syncOnly(ev); return; }
    const id = idFor(ev);
    if (id === null) return;
    const init = {};
    for (const k of FIELDS) if (k in ev && typeof ev[k] !== 'object' && typeof ev[k] !== 'function') init[k] = ev[k];
    const m = { t: 'event', id, type: ev.type, bubbles: ev.bubbles, cancelable: ev.cancelable, init };
    if (ev.relatedTarget && guard.ids.has(ev.relatedTarget)) m.related = guard.ids.get(ev.relatedTarget);
    const el = id > 0 ? guard.nodes.get(id) : null;
    if (el && ('value' in el) && /^(input|textarea|select)$/.test(el.localName)) { m.value = String(el.value); if (el.localName === 'input' && /^(checkbox|radio)$/.test(el.type)) m.checked = el.checked; if (el.localName === 'select') m.selected = el.selectedIndex; }
    if (ev.type === 'hashchange') m.hash = location.hash;
    if (ev.type === 'scroll' || ev.type === 'resize') { m.win = win(); metricsSoon(); }
    const prevented = toRuntime(m);
    if (prevented === true && ev.cancelable) ev.preventDefault();
  }
  // Radio and checkbox clicks, and select changes, also change sibling state the runtime must see before its handlers run.
  addEventListener('submit', onReal, true);
  addEventListener('click', onReal, true);
  // A control's new value reaches the runtime even when no handler listens, since a script may read it later (a loop reading a slider).
  addEventListener('input', onReal, true);
  addEventListener('change', onReal, true);
  function syncOnly(ev) {
    const t = ev.composedPath ? ev.composedPath()[0] : ev.target;
    if (!t || !guard.ids.has(t) || !/^(input|textarea|select)$/.test(t.localName)) return;
    const m = { t: 'event', id: guard.ids.get(t), type: ev.type, sync: true, value: String(t.value) };
    if (t.localName === 'input' && /^(checkbox|radio)$/.test(t.type)) m.checked = t.checked;
    if (t.localName === 'select') m.selected = t.selectedIndex;
    toRuntime(m);
  }
  function listen(types) {
    for (const t of [].concat(types)) {
      if (!LISTEN.has(t) || listening.has(t)) continue;
      listening.add(t);
      if (t !== 'submit' && t !== 'click') addEventListener(t, onReal, { capture: true, passive: false });
    }
  }
  const obs = new Map();
  function io(m) {
    const n = Number(m.n);
    if (m.op === 'new') { obs.set(n, { kind: m.kind === 'resize' ? 'resize' : 'intersection', options: m.options || {}, real: null }); return; }
    const o = obs.get(n); if (!o) return;
    if (m.op === 'kind') { o.kind = 'resize'; return; }
    if (m.op === 'disconnect') { o.real && o.real.disconnect(); o.real = null; return; }
    const el = guard.nodes.get(m.id); if (!el || el.nodeType !== 1) return;
    if (!o.real) {
      const cb = (entries) => toRuntime({ t: 'io', n, entries: entries.map((e) => ({ id: guard.ids.get(e.target), isIntersecting: !!e.isIntersecting, intersectionRatio: e.intersectionRatio || 0, rect: rectOf(e.boundingClientRect || e.target.getBoundingClientRect()), irect: rectOf(e.intersectionRect || e.contentRect), time: e.time || performance.now() })) });
      try {
        const th = (o.options.threshold || [0]).filter((x) => x >= 0 && x <= 1);
        o.real = o.kind === 'resize' ? new ResizeObserver(cb) : new IntersectionObserver(cb, { rootMargin: /^[-\d.%pxem\s]+$/.test(o.options.rootMargin) ? o.options.rootMargin : '0px', threshold: th.length ? th : [0] });
      } catch (e) { return; }
    }
    if (m.op === 'observe') o.real.observe(el); else o.real.unobserve(el);
  }
  const rectOf = (r) => (r ? [r.left || r.x || 0, r.top || r.y || 0, r.width, r.height] : [0, 0, 0, 0]);
  /** Messages from the runtime that are not page changes. */
  function message(m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'patch') { guard.apply(m.ops); metricsSoon(); }
    else if (m.t === 'listen') listen(m.types);
    else if (m.t === 'call') guard.call(m.id, m.method, Array.isArray(m.args) ? m.args : []);
    else if (m.t === 'hash') guard.hash(m.value);
    else if (m.t === 'watch') { if (guard.nodes.get(m.id)) { watched.add(m.id); metricsSoon(); } }
    else if (m.t === 'io') io(m);
  }
  function answer(op, a) {
    if (op === 'metrics') return metrics(guard.nodes.get(a));
    if (op === 'win') return win()[a] ?? 0;
    if (op === 'mq') { try { return matchMedia(String(a)).matches; } catch (e) { return false; } }
    if (op === 'style') { const el = guard.nodes.get(a && a[0]); if (!el || el.nodeType !== 1) return ''; return getComputedStyle(el).getPropertyValue(String(a[1])); }
    if (op === 'now') return performance.now();
    if (op === 'intl') { const [kind, l, o, v] = a || []; try { if (kind === 'number') return new Intl.NumberFormat(l || undefined, o).format(v); if (kind === 'date') return new Intl.DateTimeFormat(l || undefined, o).format(v); if (kind === 'relative') return new Intl.RelativeTimeFormat(l || undefined, o).format(v[0], v[1]); if (kind === 'zone') return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return null; } return null; }
    return null;
  }
  addEventListener('resize', () => { if (!sync) toRuntime({ t: 'win', win: win() }); metricsSoon(); });
  return { message, answer, win, metricsSoon };
}

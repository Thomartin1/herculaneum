// Runs inside QuickJS before the document's code. The engine has no browser objects at all: no fetch, no sockets, no WebRTC.
// It reaches the page only through the five functions the frame gives it (__hostPost, __hostSync, __hostTimer, __hostClear, __hostRaf).
import './qjs-polyfill.js';
import { start } from './runtime.js';
const hostPost = globalThis.__hostPost, hostSync = globalThis.__hostSync, hostTimer = globalThis.__hostTimer, hostClear = globalThis.__hostClear, hostRaf = globalThis.__hostRaf;
const post = (m) => hostPost(JSON.stringify(m));
const sync = (op, a) => { const r = hostSync(op, JSON.stringify(a === undefined ? null : a)); return r === undefined || r === '' ? null : JSON.parse(r); };

// Timers and frames, run by the frame's own clock.
const timers = new Map(); let tn = 0;
let rt = null;
globalThis.setTimeout = (f, ms, ...a) => { const n = ++tn; timers.set(n, { f, a, every: false }); hostTimer(n, Number(ms) || 0, false); return n; };
globalThis.setInterval = (f, ms, ...a) => { const n = ++tn; timers.set(n, { f, a, every: true }); hostTimer(n, Math.max(4, Number(ms) || 0), true); return n; };
globalThis.clearTimeout = globalThis.clearInterval = (n) => { if (timers.delete(n)) hostClear(n); };
const rafQ = new Map(); let rafN = 0, rafPending = false;
globalThis.requestAnimationFrame = (f) => { rafQ.set(++rafN, f); if (!rafPending) { rafPending = true; hostRaf(); } return rafN; };
globalThis.cancelAnimationFrame = (n) => rafQ.delete(n);
globalThis.performance = { now: () => sync('now'), timeOrigin: Date.now(), mark() {}, measure() {}, getEntriesByType: () => [] };
globalThis.navigator = { userAgent: 'Mozilla/5.0', language: 'en', languages: ['en'], hardwareConcurrency: 4, onLine: false, platform: '' };
globalThis.queueMicrotask = (f) => Promise.resolve().then(f);
globalThis.console = { log() {}, info() {}, warn() {}, error() {}, debug() {}, table() {}, group() {}, groupEnd() {}, time() {}, timeEnd() {} };
globalThis.TextEncoder = globalThis.TextEncoder || class { encode(s) { s = unescape(encodeURIComponent(String(s))); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; } };
globalThis.structuredClone = globalThis.structuredClone || ((v) => JSON.parse(JSON.stringify(v)));

// Canvas: the drawing calls are recorded and sent with each turn's changes; reads ask the frame.
const PROPS = ['fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'miterLimit', 'globalAlpha', 'globalCompositeOperation', 'font', 'textAlign', 'textBaseline', 'direction', 'shadowBlur', 'shadowColor', 'shadowOffsetX', 'shadowOffsetY', 'imageSmoothingEnabled', 'lineDashOffset', 'filter', 'letterSpacing', 'wordSpacing'];
const DEFAULTS = { fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', miterLimit: 10, globalAlpha: 1, globalCompositeOperation: 'source-over', font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic', direction: 'inherit', shadowBlur: 0, shadowColor: 'rgba(0, 0, 0, 0)', shadowOffsetX: 0, shadowOffsetY: 0, imageSmoothingEnabled: true, lineDashOffset: 0, filter: 'none', letterSpacing: '0px', wordSpacing: '0px' };
const METHODS = ['fillRect', 'strokeRect', 'clearRect', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'arcTo', 'bezierCurveTo', 'quadraticCurveTo', 'rect', 'roundRect', 'ellipse', 'fill', 'stroke', 'clip', 'translate', 'rotate', 'scale', 'transform', 'setTransform', 'resetTransform', 'fillText', 'strokeText', 'drawImage', 'putImageData', 'reset'];
const drawn = new Set(); let gradN = 0;
function canvas(el) {
  const cmds = [];
  let state = { ...DEFAULTS, dash: [] }; const stack = [];
  const val = (v) => (v && typeof v === 'object' && v.__g ? { g: v.__g } : v && typeof v === 'object' && v.localName ? { n: rt.idOf.get(v) } : v);
  const grad = (kind, a) => { const g = { __g: ++gradN, addColorStop(o, c) { cmds.push(['stop', g.__g, Number(o), String(c)]); } }; cmds.push(['grad', g.__g, kind, a.map(val)]); drawn.add(el); return g; };
  const ctx = {
    canvas: el,
    save() { stack.push({ ...state, dash: state.dash.slice() }); cmds.push(['save']); },
    restore() { if (stack.length) state = stack.pop(); cmds.push(['restore']); },
    setLineDash(d) { state.dash = [...d].map(Number); cmds.push(['setLineDash', state.dash]); },
    getLineDash() { return state.dash.slice(); },
    createLinearGradient: (...a) => grad('linear', a), createRadialGradient: (...a) => grad('radial', a), createConicGradient: (...a) => grad('conic', a),
    createPattern: (img, rep) => grad('pattern', [img, rep]),
    measureText(text) { flushCanvases(); return sync('measureText', [rt.idOf.get(el), String(text)]) || { width: 0 }; },
    getImageData(x, y, w, h) { flushCanvases(); const d = sync('getImageData', [rt.idOf.get(el), x, y, w, h]); return { width: w, height: h, data: new Uint8ClampedArray(d || w * h * 4) }; },
    createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
    isPointInPath(...a) { flushCanvases(); return !!sync('isPointInPath', [rt.idOf.get(el), a.filter((x) => typeof x === 'number')]); },
    getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; },
  };
  for (const m of METHODS) ctx[m] = (...a) => { cmds.push([m, ...a.map((x) => (x && typeof x === 'object' && x.data && x.width ? { img: [x.width, x.height, Array.from(x.data)] } : val(x)))]); drawn.add(el); };
  for (const p of PROPS) Object.defineProperty(ctx, p, { get: () => state[p], set: (v) => { state[p] = v && v.__g ? v : (typeof v === 'number' ? v : String(v)); cmds.push(['set', p, val(v)]); drawn.add(el); } });
  return { ctx, cmds, resize() { state = { ...DEFAULTS, dash: [] }; stack.length = 0; cmds.length = 0; }, dirty: false, send() {} };
}
const states = new WeakMap();
function flushCanvases() {
  for (const el of drawn) { const s = states.get(el); if (s && s.cmds.length) { const id = rt.idOf.get(el); hostPost(JSON.stringify({ t: 'draw', id, cmds: s.cmds.splice(0) })); } }
  drawn.clear();
}
globalThis.__hercBoot = (initJSON) => {
  const handlers = {};
  rt = start({ post, sync, handlers, canvas: (el, o) => { const s = canvas(el, o); states.set(el, s); return s; }, flushCanvases });
  const init = JSON.parse(initJSON);
  for (const [k, code] of Object.entries(init.handlers || {})) { try { handlers[k] = new Function('event', code); } catch (e) { rt.report('handler ' + k, e); } }
  const r = rt.run(init);
  globalThis.__hercTimer = (n) => { const t = timers.get(n); if (!t) return; if (!t.every) timers.delete(n); rt.turn('timer', () => (typeof t.f === 'function' ? t.f(...t.a) : (0, eval)(String(t.f)))); };
  globalThis.__hercFrame = (t) => { rafPending = false; const q = [...rafQ.values()]; rafQ.clear(); rt.stats.frames++; rt.turn('frame', () => { for (const f of q) { try { f(t); } catch (e) { rt.report('requestAnimationFrame', e); } } }); };
  globalThis.__hercEvent = (json) => !!rt.onHost(JSON.parse(json));
  globalThis.__hercMsg = (json) => { rt.onHost(JSON.parse(json)); };
  globalThis.__hercFinish = () => r.finish();
  globalThis.__hercCur = (id) => r.setCurrent(id);
  globalThis.__hercStats = () => JSON.stringify(rt.stats);
  globalThis.__hercFlush = () => rt.flush();
};

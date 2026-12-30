// Frame side of the runner: QuickJS compiled to WebAssembly runs the document's code on the frame's main thread.
// The engine has no browser objects; the five functions below are its only way to the page, and every page change goes
// through the guard. The frame's policy adds 'wasm-unsafe-eval' to the nonce for the runner script, to compile the engine.
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';
import baseVariant from '@jitl/quickjs-singlefile-browser-release-sync';
import { makeGuard, cssAddressRefused } from './guard.js';
import { makeHost } from './host-common.js';
const RUNTIME = __RUNTIME__;
const BUDGET_MS = 1000; // longest one turn of the document's code may run; a longer one is a runaway script and the engine halts for good
// The engine's WebAssembly memory cannot grow past this, so any allocation beyond it fails inside the engine as an out-of-memory error. In this build QuickJS's own setMemoryLimit counts no allocation's bytes and refuses only a single request above it.
const MEMORY_BYTES = 256 * 1024 * 1024;
const MAX_ERRORS = 100; // the page's own heap holds the error list, outside the engine's memory limit
const MAX_IMAGE_PIXELS = 512 * 512; // getImageData is copied out of the page, so it too stays small beside the engine's limit

(function () {
  const me = document.currentScript, nonce = me && me.nonce;
  const foreign = (n) => n === me || (n.nodeType === 1 && nonce && n.nonce === nonce);
  // What the checks read. The frame's own page runs no document code, so only the guard and the runner can write here; the document, inside QuickJS, cannot reach it.
  const lab = { state: 'starting', errors: [], refusals: null };
  Object.defineProperty(window, 'hercRunner', { get: () => lab, configurable: false });
  const guard = makeGuard(document, { foreign });
  lab.refusals = guard.refusals;
  const snap = guard.snapshot();
  const memory = new WebAssembly.Memory({ initial: 256, maximum: MEMORY_BYTES / 65536 });
  Object.defineProperty(lab, 'heapBytes', { get: () => memory.buffer.byteLength }); // what the checks read: it never passes MEMORY_BYTES
  newQuickJSWASMModuleFromVariant(newVariant(baseVariant, { wasmMemory: memory })).then((Q) => {
    const rtm = Q.newRuntime();
    rtm.setMemoryLimit(MEMORY_BYTES);
    rtm.setMaxStackSize(1024 * 1024);
    let deadline = Infinity;
    let halted = false;
    // A turn can re-enter the engine (a focus event fires inside a handler). The inner turn runs on the outer turn's clock, never its own.
    let depth = 0;
    const fail = (text) => { if (lab.errors.length < MAX_ERRORS) lab.errors.push(text); };
    rtm.setInterruptHandler(() => { if (halted) return true; if (performance.now() > deadline) { halt(); return true; } return false; });
    // A turn over its budget is a runaway script: nothing of the document runs again, and the viewer is told so it can say it.
    function halt() {
      if (halted) return;
      halted = true; lab.state = 'stopped'; lab.errors.push('stopped: time');
      for (const t of timers.values()) { clearTimeout(t); clearInterval(t); }
      timers.clear();
      parent.postMessage({ herc: 1, stopped: true }, '*');
    }
    const vm = rtm.newContext();
    const host = makeHost({ guard, toRuntime: (m) => enter(m.t === 'event' ? '__hercEvent' : '__hercMsg', JSON.stringify(m)), sync: true });
    const fns = {};
    const def = (name, f) => { const h = vm.newFunction(name, f); vm.setProp(vm.global, name, h); h.dispose(); };
    def('__hostPost', (h) => { let m; try { m = JSON.parse(vm.getString(h)); } catch (e) { return; } onRuntime(m); });
    def('__hostSync', (op, a) => { let r = null; try { r = answer(vm.getString(op), JSON.parse(vm.getString(a))); } catch (e) {} return vm.newString(r === undefined || r === null ? '' : JSON.stringify(r)); });
    const timers = new Map();
    def('__hostTimer', (n, ms, every) => { const k = vm.getNumber(n), d = Math.max(0, Math.min(2147483647, vm.getNumber(ms))); const rep = vm.dump(every); timers.set(k, (rep ? setInterval : setTimeout)(() => { if (!rep) timers.delete(k); enter('__hercTimer', k); }, d)); });
    def('__hostClear', (n) => { const k = vm.getNumber(n); clearTimeout(timers.get(k)); clearInterval(timers.get(k)); timers.delete(k); });
    let rafOn = false;
    def('__hostRaf', () => { if (!rafOn) { rafOn = true; requestAnimationFrame((t) => { rafOn = false; enter('__hercFrame', t); }); } });
    // One way into the engine: call a runtime function with one argument, run its promise jobs, with a time budget.
    function enter(name, arg) {
      if (halted) return undefined;
      if (depth === 0) deadline = performance.now() + BUDGET_MS;
      depth++;
      let out;
      try {
        const f = vm.getProp(vm.global, name);
        const a = typeof arg === 'number' ? vm.newNumber(arg) : vm.newString(String(arg));
        const r = vm.callFunction(f, vm.undefined, a);
        a.dispose(); f.dispose();
        if (r.error) { fail(name + ': ' + JSON.stringify(vm.dump(r.error)).slice(0, 300)); r.error.dispose(); }
        else { out = vm.dump(r.value); r.value.dispose(); }
        if (depth === 1) pump();
      } finally { if (--depth === 0) deadline = Infinity; }
      return out;
    }
    function pump() { for (let i = 0; i < 100; i++) { const j = rtm.executePendingJobs(1000); if (j.error) { fail('job: ' + JSON.stringify(vm.dump(j.error)).slice(0, 200)); j.error.dispose(); } else if (j.value === 0) break; } }
    function evalCode(code, file) {
      if (halted) return;
      if (depth === 0) deadline = performance.now() + BUDGET_MS;
      depth++;
      try {
        const r = vm.evalCode(code, file);
        if (r.error) { const e = vm.dump(r.error); fail(file + ': ' + (e && e.name ? e.name + ': ' + e.message : JSON.stringify(e)).slice(0, 300)); r.error.dispose(); } else r.value.dispose();
        if (depth === 1) pump();
      } finally { if (--depth === 0) deadline = Infinity; }
    }
    // Canvas drawing the engine recorded: replayed on the real canvas, method by method, from a fixed list.
    const ctxs = new WeakMap(), grads = new Map();
    const METHODS = new Set(['fillRect', 'strokeRect', 'clearRect', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'arcTo', 'bezierCurveTo', 'quadraticCurveTo', 'rect', 'roundRect', 'ellipse', 'fill', 'stroke', 'clip', 'translate', 'rotate', 'scale', 'transform', 'setTransform', 'resetTransform', 'fillText', 'strokeText', 'drawImage', 'putImageData', 'save', 'restore', 'setLineDash', 'reset']);
    const PROPS = new Set(['fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'miterLimit', 'globalAlpha', 'globalCompositeOperation', 'font', 'textAlign', 'textBaseline', 'direction', 'shadowBlur', 'shadowColor', 'shadowOffsetX', 'shadowOffsetY', 'imageSmoothingEnabled', 'lineDashOffset', 'filter', 'letterSpacing', 'wordSpacing']);
    const ctxOf = (id) => { const c = guard.canvas(id); if (!c) return null; let x = ctxs.get(c); if (!x) { x = c.getContext('2d'); ctxs.set(c, x); } return x; };
    const arg = (v) => {
      if (v && typeof v === 'object') {
        if (v.g) return grads.get(v.g) || null;
        if (v.n !== undefined) { const el = guard.nodes.get(v.n); return el && (el.localName === 'canvas' || el.localName === 'img') && el.namespaceURI === 'http://www.w3.org/1999/xhtml' ? el : null; }
        if (v.img) { const [w, h, d] = v.img; try { return new ImageData(new Uint8ClampedArray(d), w, h); } catch (e) { return null; } }
        return null;
      }
      return v;
    };
    function draw(id, cmds) {
      const ctx = ctxOf(id); if (!ctx || !Array.isArray(cmds)) return;
      for (const c of cmds) {
        if (!Array.isArray(c)) continue;
        const [m, ...a] = c;
        try {
          if (m === 'set') { if (PROPS.has(a[0]) && !(a[0] === 'filter' && cssAddressRefused(String(a[1])))) ctx[a[0]] = arg(a[1]); }
          else if (m === 'grad') { const [n, kind, p] = a; const q = p.map(arg); const g = kind === 'linear' ? ctx.createLinearGradient(...q) : kind === 'radial' ? ctx.createRadialGradient(...q) : kind === 'conic' ? ctx.createConicGradient(...q) : q[0] ? ctx.createPattern(q[0], q[1]) : null; grads.set(n, g); }
          else if (m === 'stop') { const g = grads.get(a[0]); g && g.addColorStop(a[1], a[2]); }
          else if (METHODS.has(m)) { const q = a.map(arg); if (m === 'drawImage' && !q[0]) continue; if (m === 'setLineDash') ctx.setLineDash(Array.isArray(a[0]) ? a[0] : []); else ctx[m](...q); }
        } catch (e) { /* a bad argument is the document's own error */ }
      }
    }
    function answer(op, a) {
      if (op === 'measureText') { const ctx = ctxOf(a[0]); if (!ctx) return { width: 0 }; const t = ctx.measureText(String(a[1])); return { width: t.width, actualBoundingBoxAscent: t.actualBoundingBoxAscent, actualBoundingBoxDescent: t.actualBoundingBoxDescent, actualBoundingBoxLeft: t.actualBoundingBoxLeft, actualBoundingBoxRight: t.actualBoundingBoxRight, fontBoundingBoxAscent: t.fontBoundingBoxAscent, fontBoundingBoxDescent: t.fontBoundingBoxDescent }; }
      if (op === 'getImageData') { const ctx = ctxOf(a[0]); if (!ctx || !(a[3] * a[4] <= MAX_IMAGE_PIXELS)) return null; return Array.from(ctx.getImageData(a[1], a[2], a[3], a[4]).data); }
      if (op === 'isPointInPath') { const ctx = ctxOf(a[0]); return ctx ? ctx.isPointInPath(...a[1].slice(0, 2)) : false; }
      return host.answer(op, a);
    }
    function onRuntime(m) {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'draw') return draw(m.id, m.cmds);
      if (m.t === 'error') return fail(String(m.message).slice(0, 300));
      if (m.t === 'ready') { if (!halted) lab.state = 'ready'; return; }
      host.message(m);
    }
    evalCode(RUNTIME, 'herc-runtime.js');
    const win = host.win();
    enter('__hercBoot', JSON.stringify({ tree: snap.tree, handlers: snap.handlers, win: { ...win, url: location.href.replace(/#.*$/, ''), hash: location.hash } }));
    for (const s of snap.scripts) { enter('__hercCur', s.id); evalCode(s.code, 'script-' + s.id + '.js'); }
    enter('__hercCur', -2);
    setTimeout(() => enter('__hercFinish', 0), 0);
  }, (e) => { lab.state = 'failed'; lab.errors.push('engine: ' + (e && e.message)); });
})();

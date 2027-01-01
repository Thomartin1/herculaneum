// Runs a page's classic scripts once, on load, inside QuickJS (decision 0036's contained engine), so that Varro never proposes an edit that
// breaks the page when it opens. A parse check cannot see it: `const x = $$(...)` above `const $$ = ...` parses, and throws as the page loads.
// The engine has no browser objects and no way out: the page's DOM is stood in for by a forgiving object that never throws, so only the
// script's own mistakes (an undefined name, a name used before its declaration, a bad call on its own values) show. Nothing from this process
// is passed in, no timer runs, the whole run (every script and the load callbacks) gets one second, and the engine's memory cannot grow past 64 MB.
// It runs on the server's one thread, so each run blocks it for at most that second and yields to the event loop before it starts; the page as it was before an edit is checked once and remembered.

const BUDGET_MS = 1000;
const MEMORY_BYTES = 64 * 1024 * 1024;
const STACK_BYTES = 512 * 1024;

// Names a browser gives every script. A name missing here would read as an undefined name in the page, so the list is generous: each one is a forgiving stand-in.
const BROWSER_NAMES = [
  'document', 'navigator', 'location', 'history', 'screen', 'localStorage', 'sessionStorage', 'performance', 'crypto', 'console', 'visualViewport',
  'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback',
  'queueMicrotask', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'RTCPeerConnection', 'RTCSessionDescription', 'RTCIceCandidate', 'Worker', 'SharedWorker', 'BroadcastChannel', 'MessageChannel', 'postMessage',
  'getComputedStyle', 'matchMedia', 'scrollTo', 'scrollBy', 'scroll', 'alert', 'confirm', 'prompt', 'print', 'open', 'close', 'focus', 'blur', 'stop',
  'atob', 'btoa', 'structuredClone', 'TextEncoder', 'TextDecoder', 'URL', 'URLSearchParams', 'Blob', 'File', 'FileReader', 'FormData', 'Headers', 'Request', 'Response',
  'AbortController', 'AbortSignal', 'Event', 'CustomEvent', 'EventTarget', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'TouchEvent', 'WheelEvent', 'InputEvent', 'FocusEvent',
  'Node', 'Element', 'HTMLElement', 'SVGElement', 'Text', 'Comment', 'DocumentFragment', 'Document', 'ShadowRoot', 'NodeList', 'HTMLCollection', 'DOMParser', 'XMLSerializer', 'Range', 'Selection',
  'HTMLInputElement', 'HTMLButtonElement', 'HTMLCanvasElement', 'HTMLSelectElement', 'HTMLTemplateElement', 'HTMLDivElement', 'HTMLImageElement', 'HTMLFormElement', 'HTMLAnchorElement',
  'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'PerformanceObserver', 'Image', 'Audio', 'Option', 'Path2D', 'ImageData', 'ImageBitmap', 'OffscreenCanvas', 'DOMRect', 'DOMMatrix', 'DOMPoint',
  'AudioContext', 'webkitAudioContext', 'SpeechSynthesisUtterance', 'speechSynthesis', 'CSS', 'CSSStyleSheet', 'CustomElementRegistry', 'customElements', 'Intl', 'indexedDB', 'caches', 'Notification',
  'innerWidth', 'innerHeight', 'outerWidth', 'outerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'pageXOffset', 'pageYOffset', 'isSecureContext', 'origin', 'name', 'parent', 'top', 'opener', 'frames', 'frameElement', 'length',
];

// Runs inside the engine. `loads` collects the callbacks a page registers for the end of loading; they run once after every script, as a browser would.
const PRELUDE = `(() => {
const forgiving = () => new Proxy(function () {}, {
  get(_, p) {
    if (p === Symbol.iterator) return () => ({ next: () => ({ done: true }) });
    if (p === Symbol.toPrimitive) return () => 0;
    if (p === Symbol.hasInstance) return () => false;
    if (p === 'then') return undefined;
    if (p === 'length') return 0;
    return forgiving();
  },
  apply: () => forgiving(), construct: () => forgiving(), set: () => true,
});
const loads = [];
const listener = (type, fn) => { if ((type === 'DOMContentLoaded' || type === 'load') && typeof fn === 'function') loads.push(fn); };
for (const n of ${JSON.stringify(BROWSER_NAMES)}) if (typeof globalThis[n] === 'undefined') globalThis[n] = forgiving();
globalThis.window = globalThis.self = globalThis;
globalThis.addEventListener = listener;
globalThis.removeEventListener = () => {};
globalThis.dispatchEvent = () => true;
globalThis.document = new Proxy(forgiving(), { get(t, p, r) { return p === 'addEventListener' ? listener : Reflect.get(t, p, r); } });
globalThis.__fireLoads = () => { const out = []; for (const f of loads.splice(0)) { try { f(); } catch (e) { out.push(String(e && e.name) + ': ' + String(e && e.message)); } } return JSON.stringify(out); };
})();
`;

let engine = null;
async function quickjs() {
  if (!engine) {
    const [{ newQuickJSWASMModuleFromVariant, newVariant }, { default: variant }] = await Promise.all([import('quickjs-emscripten-core'), import('@jitl/quickjs-singlefile-browser-release-sync')]);
    // QuickJS's own memory limit counts no allocation in this build (decision 0036), so the cap is the WebAssembly memory itself: past it an allocation fails inside the engine.
    const memory = new WebAssembly.Memory({ initial: 256, maximum: MEMORY_BYTES / 65536 });
    engine = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory: memory }));
  }
  return engine;
}

/** The errors the page's scripts raise while loading: `{ errors: ['ReferenceError: x is not defined', ...], stopped: boolean }`. `scripts` is the code of each classic script, in page order. */
export async function loadErrors(scripts) {
  const Q = await quickjs();
  await new Promise((r) => setImmediate(r)); // resolved awaits are microtasks: without this, back-to-back runs would serve no request between them
  const rt = Q.newRuntime();
  rt.setMaxStackSize(STACK_BYTES);
  const deadline = Date.now() + BUDGET_MS; // one budget for the prelude, every script and the load callbacks together
  let stopped = false;
  rt.setInterruptHandler(() => { if (Date.now() > deadline) { stopped = true; return true; } return false; });
  const vm = rt.newContext();
  const errors = [];
  const text = (h) => { const e = vm.dump(h); return e && e.name ? `${e.name}: ${e.message}` : JSON.stringify(e); };
  try {
    const p = vm.evalCode(PRELUDE, 'prelude.js');
    if (p.error) { p.error.dispose(); throw new Error('the load check could not start'); }
    p.value.dispose();
    for (const code of scripts) {
        const r = vm.evalCode(code, 'script.js');
      if (r.error) { errors.push(text(r.error).slice(0, 200)); r.error.dispose(); } else r.value.dispose();
      if (stopped) break;
    }
    if (!stopped) {
        const r = vm.evalCode('__fireLoads()', 'loads.js');
      if (r.value) { errors.push(...JSON.parse(vm.getString(r.value)).map((m) => m.slice(0, 200))); r.value.dispose(); } else r.error.dispose();
    }
  } finally {
    vm.dispose();
    rt.dispose();
  }
  return { errors, stopped };
}

const remembered = new Map(); // before-page result by its scripts; the same page is checked again for every revision, attempt and refresh
async function loadErrorsOnce(scripts) {
  const key = JSON.stringify(scripts);
  if (!remembered.has(key)) {
    remembered.set(key, await loadErrors(scripts));
    if (remembered.size > 20) remembered.delete(remembered.keys().next().value);
  }
  return remembered.get(key);
}

/** The first error an edit adds to loading the page, as a message for the editor, or null. An error the page already had before the edit is not the edit's. */
export async function loadProblem(beforeScripts, afterScripts) {
  const was = await loadErrorsOnce(beforeScripts);
  const now = await loadErrors(afterScripts);
  const fresh = now.errors.find((e) => !was.errors.includes(e));
  if (fresh) return `after this edit the page's scripts fail when the page loads (${fresh}); a name must be declared before the code that uses it runs`;
  if (now.stopped && !was.stopped) return 'after this edit the page\'s scripts run for more than a second when the page loads';
  return null;
}

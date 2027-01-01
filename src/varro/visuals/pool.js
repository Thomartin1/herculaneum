// One worker thread, started when the first visual is drawn, and ended (so the next call starts a fresh one) when a render runs past its time.
import { Worker } from 'node:worker_threads';

export const RENDER_MS = 8000;
let worker = null, seq = 0;
const waiting = new Map();

function start() {
  const mine = new Worker(new URL('./worker.js', import.meta.url));
  worker = mine;
  mine.on('message', (m) => { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); clearTimeout(w.timer); m.error ? w.reject(new Error(m.error)) : w.resolve(m); } });
  // A worker ended on purpose exits later than its successor starts: only its own end may fail the jobs waiting.
  const gone = (e) => { if (worker !== mine) return; worker = null; for (const [id, w] of waiting) { waiting.delete(id); clearTimeout(w.timer); w.reject(new Error(e?.message ?? 'the renderer stopped')); } };
  mine.on('error', gone);
  mine.on('exit', () => gone());
  // After the listeners: adding a 'message' listener takes a reference on the worker's port, so unref() placed before it would not let the process end.
  mine.unref();
}

/** job: { job: 'chart' | 'diagram', ... }. Resolves { svg }; rejects on an error or after RENDER_MS. */
export function render(job, { ms = RENDER_MS } = {}) {
  if (!worker) start();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('the drawing took too long')); const w = worker; worker = null; w?.terminate(); }, ms);
    waiting.set(id, { resolve, reject, timer });
    worker.postMessage({ ...job, id });
  });
}

export async function stopRenderer() { const w = worker; worker = null; if (w) await w.terminate(); }

// One worker thread, started when the first visual is drawn. A render that runs past its time ends that worker (the next call starts a fresh one) and
// fails every job that was waiting on it; a job on another worker is never touched.
import { Worker } from 'node:worker_threads';

export const RENDER_MS = 8000;
let worker = null, seq = 0;
const waiting = new Map(); // id → { resolve, reject, timer, on: the worker the job was sent to }

/** Fails the jobs sent to `w`. */
function failJobsOf(w, message) {
  for (const [id, job] of waiting) if (job.on === w) { waiting.delete(id); clearTimeout(job.timer); job.reject(new Error(message)); }
}

function start() {
  const mine = new Worker(new URL('./worker.js', import.meta.url));
  worker = mine;
  mine.on('message', (m) => { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); clearTimeout(w.timer); m.error ? w.reject(new Error(m.error)) : w.resolve(m); } });
  const gone = (e) => { if (worker === mine) worker = null; failJobsOf(mine, e?.message ?? 'the renderer stopped'); };
  mine.on('error', gone);
  mine.on('exit', () => gone());
  // After the listeners: adding a 'message' listener takes a reference on the worker's port, so unref() placed before it would not let the process end.
  mine.unref();
  return mine;
}

/** job: { job: 'chart' | 'diagram', ... }. Resolves { svg }; rejects on an error or after RENDER_MS. */
export function render(job, { ms = RENDER_MS } = {}) {
  const on = worker ?? start();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { failJobsOf(on, 'the drawing took too long'); if (worker === on) worker = null; on.terminate(); }, ms);
    waiting.set(id, { resolve, reject, timer, on });
    on.postMessage({ ...job, id });
  });
}

export async function stopRenderer() { const w = worker; worker = null; if (w) await w.terminate(); }

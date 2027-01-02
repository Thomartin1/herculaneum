// The libraries run here, in a worker thread, never in the server's own: Mermaid needs a DOM (jsdom) and both libraries take as long as their input,
// so the caller can end a slow render by terminating the thread. The input is a spec the server built from a strict shape, never text the model wrote.
import { parentPort } from 'node:worker_threads';

let mermaid = null;
async function loadMermaid() {
  if (mermaid) return mermaid;
  const { JSDOM, VirtualConsole } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
  const w = dom.window;
  // jsdom draws nothing, so it cannot measure text: a fixed advance of 0.56 em per character stands in: wider than the 0.5 em the layout check assumes in svg.js, so a box is never tighter than that check expects.
  const size = (el) => { const fs = parseFloat(w.getComputedStyle(el).fontSize) || 16; return { fs, width: (el.textContent || '').length * fs * 0.56 }; };
  w.SVGElement.prototype.getBBox = function getBBox() { const { fs, width } = size(this); return { x: 0, y: 0, width, height: fs * 1.2 }; };
  w.SVGElement.prototype.getComputedTextLength = function getComputedTextLength() { return size(this).width; };
  for (const k of ['window', 'document', 'navigator', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'DOMParser', 'XMLSerializer']) {
    try { Object.defineProperty(globalThis, k, { value: k === 'window' ? w : k === 'document' ? w.document : w[k], configurable: true, writable: true }); } catch { /* a read-only global of this Node keeps its own */ }
  }
  mermaid = (await import('mermaid')).default;
  return mermaid;
}

async function run(job) {
  if (job.job === 'chart') {
    const vega = await import('vega');
    const vl = await import('vega-lite');
    const view = new vega.View(vega.parse(vl.compile(job.spec).spec), { renderer: 'none' });
    return { svg: await view.toSVG() };
  }
  if (job.job === 'diagram') {
    const m = await loadMermaid();
    // The layout config comes with the job (MERMAID_CONFIG in diagram.js); the security level and the theme are set after it, so it cannot change them.
    m.initialize({ ...job.config, startOnLoad: false, securityLevel: 'strict', theme: 'base', themeVariables: job.theme, fontFamily: job.font });
    const { svg } = await m.render(job.domId, job.source);
    return { svg };
  }
  throw new Error('unknown job');
}

parentPort.on('message', async (job) => {
  try { parentPort.postMessage({ id: job.id, ...(await run(job)) }); } catch (e) { parentPort.postMessage({ id: job.id, error: String(e?.message ?? e).slice(0, 300) }); }
});

// Shared by the visual tests: specs in the wire form the editor answers with, and the figure a renderer draws for one.
import { parseSpec } from '../src/varro/visuals/specs.js';
import { drawFigure } from '../src/varro/visuals/figure.js';

const blank = { title: 'Title', xTitle: null, yTitle: null, unit: null, panelMark: null, show: null, direction: null, series: [], nodes: [], edges: [], events: [], steps: [] };
export const pts = (rows) => rows.map(([label, y, x = null]) => ({ label, y, x }));
export const chartWire = (kind, series, o = {}) => ({ ...blank, kind, series, ...o });
export const diagramWire = (kind, o = {}) => ({ ...blank, kind, ...o });
export const node = (id, label, shape = null) => ({ id, label, shape });

/** The quarterly report's own numbers: twelve percent growth is in PAGE of helpers-varro.js. */
export const REVENUE = chartWire('bar', [{ name: 'Revenue', points: pts([['Q1', 10], ['Q2', 14], ['Q3', 20]]) }], { title: 'Revenue by quarter', yTitle: 'Revenue', unit: 'M€' });
export const CHANGE_FLOW = diagramWire('flow', {
  title: 'How a change flows', nodes: [node('draft', 'Draft'), node('review', 'Review', 'diamond'), node('merge', 'Merge', 'round')],
  edges: [{ from: 'draft', to: 'review', label: null }, { from: 'review', to: 'merge', label: 'approved' }, { from: 'review', to: 'draft', label: 'changes' }],
});

export async function figureOf(wire, { ref = 'v1', page = '<p>page</p>' } = {}) {
  const p = parseSpec(wire);
  if (!p.ok) throw new Error(p.error);
  const r = await drawFigure({ ref, spec: p.spec, page });
  if (!r.ok) throw new Error(r.error);
  return r.html;
}

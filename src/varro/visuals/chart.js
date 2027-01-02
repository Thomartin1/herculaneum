// A chart spec becomes a Vega-Lite spec built here from values only: the model's words reach the data rows as strings, never the spec's keys or
// its expressions. Every number a reader sees beyond the plotted ones (totals, shares) is computed in this file, not by the model.
import { COLUMN } from './svg.js';

export const FONT = 'Arial, Helvetica, sans-serif';

const fmt = (v) => new Intl.NumberFormat('en-US', { maximumSignificantDigits: 10 }).format(v);
export const valueText = (v, unit) => `${fmt(v)}${unit ? (/^[%°]$/.test(unit) ? unit : ` ${unit}`) : ''}`;
export const meanOf = (xs) => Number((xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2));
export const sumOf = (xs) => xs.reduce((a, b) => a + b, 0);
export const signed = (d, unit) => `${d > 0 ? '+' : d < 0 ? '−' : ''}${valueText(Math.abs(d), unit)}`;
/** A share as a whole percent, or one decimal below 10 percent. */
export const shareText = (part, whole) => { const p = (part / whole) * 100; return `${p < 10 ? p.toFixed(1) : Math.round(p)}%`; };

/** The rows the table, the labels and the marks all read: one row per plotted point, with what the renderer computed. */
export function rowsOf(spec) {
  const unit = spec.unit;
  const rows = [];
  spec.series.forEach((s, si) => s.points.forEach((p, pi) => rows.push({ series: s.name, si, pi, label: p.label, x: p.x ?? null, y: p.y, value: valueText(p.y, unit) })));
  const totals = new Map();
  for (const r of rows) totals.set(r.label, (totals.get(r.label) ?? 0) + r.y);
  const whole = sumOf(rows.map((r) => r.y));
  for (const r of rows) {
    r.total = totals.get(r.label);
    r.share = spec.kind === 'donut' || spec.show === 'share' ? shareText(r.y, spec.kind === 'donut' ? whole : totals.get(r.label)) : null;
  }
  return { rows, totals, whole };
}

// A line's or an area's category labels slant past 8 on the axis, a small multiple's past 4 in its narrower panel; a bar chart turns its bars instead.
const SLANT_FROM = { line: 8, area: 8, 'small-multiples': 4 };
const slanted = (spec) => spec.kind in SLANT_FROM && new Set(spec.series.flatMap((s) => s.points.map((p) => p.label))).size > SLANT_FROM[spec.kind];

/**
 * The layouts a chart is drawn in, in the order they are tried (figure.js takes the first that passes the layout check): its own size; fitted to the
 * column; fitted without the labels written beside the marks, which the data table carries, and with a legend for the series instead of their names
 * at the line ends; then, where the axis labels slant, the last one again with them upright, where each takes only its line's height along the axis.
 * A donut and small multiples keep their own size: their text does not grow with the data.
 */
export function chartLayouts(spec) {
  const upright = slanted(spec) ? [{ upright: true }] : [];
  if (spec.kind === 'donut' || spec.kind === 'small-multiples') return [{}, ...upright];
  const fitted = [{ fit: true }, { fit: true, direct: false }];
  return [{}, ...fitted, ...upright.map((u) => ({ ...fitted.at(-1), ...u }))];
}

/**
 * fit: the whole chart, axes, labels and padding included, made exactly COLUMN wide: Vega shrinks the plot, never the text. A fitted chart's legend
 * does not shrink either, so it wraps into rows the column holds.
 */
export function chartSpec(spec, theme, { fit = false, direct = true, upright = false } = {}) {
  const built = naturalSpec(spec, theme, direct, upright);
  if (!fit) return built;
  const legend = { ...built.config.legend, columns: legendColumns(spec) };
  return { ...built, width: COLUMN, autosize: { type: 'fit-x', contains: 'padding' }, config: { ...built.config, legend } };
}

// Vega places legend entries by its own width estimate of their text, 0.8 em a character with no canvas to measure (vega-scenegraph's
// estimateWidth), so the columns are counted in that measure: 12 px labels, a 10 px symbol, 4 px before the label and 10 px between columns.
function legendColumns(spec) {
  const entry = Math.ceil(0.8 * 12 * Math.max(...spec.series.map((s) => s.name.length))) + 10 + 4 + 10;
  return Math.max(1, Math.floor((COLUMN - 16) / entry));
}

function naturalSpec(spec, theme, direct, upright) {
  const { rows, totals, whole } = rowsOf(spec);
  const unit = spec.unit;
  const colours = theme.marks;
  const names = spec.series.map((s) => s.name);
  const labels = [...new Set(rows.map((r) => r.label))];
  const multi = spec.series.length > 1;
  const longest = Math.max(...labels.map((l) => l.length));
  const base = {
    $schema: 'https://vega.github.io/schema/vega-lite/v6.json',
    background: 'transparent',
    padding: { left: 8, right: 8, top: 8, bottom: 8 },
    // A legend writes each series name whole (labelLimit 0): Vega's own limit of 160 px cuts a name past about 16 characters.
    config: {
      font: FONT, view: { stroke: null },
      axis: { labelFont: FONT, titleFont: FONT, labelFontSize: 12, titleFontSize: 12, titleFontWeight: 'normal', labelColor: theme.ink, titleColor: theme.ink, domainColor: theme.muted, tickColor: theme.muted, gridColor: theme.muted, gridOpacity: 0.4, labelOverlap: false, labelPadding: 4 },
      legend: { labelFont: FONT, titleFont: FONT, labelFontSize: 12, titleFontSize: 12, labelColor: theme.ink, titleColor: theme.ink, orient: 'top', direction: 'horizontal', symbolType: 'square', labelLimit: 0 },
      header: { labelFont: FONT, labelFontSize: 12, labelColor: theme.ink, titleFontSize: 12, titleColor: theme.ink },
      text: { font: FONT, fontSize: 12, color: theme.ink },
    },
  };
  const colour = (legend) => ({ field: 'series', type: 'nominal', sort: null, scale: { domain: names, range: colours.slice(0, names.length) }, legend: legend ? { title: null } : null });
  const yEnc = (o = {}) => ({ field: 'y', type: 'quantitative', title: [spec.yTitle, unit && spec.yTitle ? `(${unit})` : unit].filter(Boolean).join(' ') || null, ...o });
  const xEnc = (o = {}) => ({ field: 'label', type: 'nominal', sort: null, title: spec.xTitle ?? null, axis: { labelAngle: 0 }, ...o });
  const text = (o) => ({ mark: { type: 'text', fontSize: 12, color: theme.ink, font: FONT, ...o.mark }, encoding: { ...o.encoding, color: { value: theme.ink } }, ...(o.transform ? { transform: o.transform } : {}) });
  const W = 470, H = 280;
  const data = (vals) => ({ values: vals });

  if (spec.kind === 'donut') {
    const vals = rows.map((r) => ({ ...r, txt: `${r.label} ${r.share}` }));
    const side = 300;
    return { ...base, width: side, height: side, data: data(vals), encoding: { theta: { field: 'y', type: 'quantitative', stack: true } },
      layer: [{ mark: { type: 'arc', innerRadius: 70, outerRadius: 120, stroke: theme.bg, strokeWidth: 2 }, encoding: { color: { ...colour(false), field: 'label', scale: { domain: labels, range: colours.slice(0, labels.length) } } } }, text({ mark: { radius: 148 }, encoding: { text: { field: 'txt' }, theta: { field: 'y', type: 'quantitative', stack: true } } })],
      padding: { left: 80, right: 80, top: 20, bottom: 20 } };
  }

  if (spec.kind === 'scatter') {
    const vals = rows.map((r) => ({ ...r, txt: r.label }));
    const layers = [{ mark: { type: 'point', filled: true, size: 90, opacity: 1 }, encoding: { color: colour(multi) } }];
    if (direct && rows.length <= 14) layers.push(text({ mark: { align: 'left', dx: 9, dy: -7 }, encoding: { text: { field: 'txt' } } }));
    return { ...base, width: W, height: H, data: data(vals), encoding: { x: { field: 'x', type: 'quantitative', title: spec.xTitle ?? null, scale: { zero: false, nice: true } }, y: yEnc({ scale: { zero: false, nice: true } }) }, layer: layers, padding: { left: 8, right: direct ? 70 : 8, top: 8, bottom: 8 } };
  }

  if (spec.kind === 'line' || spec.kind === 'area') {
    const vals = rows.map((r) => ({ ...r, txt: multi ? `${r.series} ${r.value}` : r.value }));
    const lastLabel = labels.at(-1);
    const lastVals = vals.filter((r) => r.label === lastLabel);
    const stackedArea = spec.kind === 'area' && multi;
    const layers = [];
    if (spec.kind === 'area') layers.push({ mark: { type: 'area', opacity: 0.55, line: { strokeWidth: 2 }, point: false }, encoding: { y: yEnc({ stack: stackedArea ? 'zero' : null }) } });
    else layers.push({ mark: { type: 'line', strokeWidth: 2.5, point: { filled: true, size: 60 } } });
    const ends = direct && !stackedArea;
    if (ends) layers.push({ data: data(lastVals), ...text({ mark: { align: 'left', dx: 10 }, encoding: { text: { field: 'txt' } } }) });
    return { ...base, width: W, height: H, data: data(vals), encoding: { x: xEnc({ axis: { labelAngle: !slanted(spec) ? 0 : upright ? -90 : -40 } }), y: yEnc(), color: colour(stackedArea || (!ends && multi)) }, layer: layers, padding: { left: 8, right: ends ? 20 + 7.2 * Math.max(...lastVals.map((r) => r.txt.length)) : 8, top: 8, bottom: 8 } };
  }

  if (spec.kind === 'small-multiples') {
    const vals = rows.map((r) => ({ ...r, txt: r.value }));
    const bar = (spec.panelMark ?? 'bar') === 'bar';
    const lay = bar
      ? [{ mark: { type: 'bar' }, encoding: { color: colour(false) } }, text({ mark: { dy: -6, baseline: 'bottom' }, encoding: { text: { field: 'txt' } } })]
      : [{ mark: { type: 'line', strokeWidth: 2.5, point: { filled: true, size: 50 } }, encoding: { color: colour(false) } }, text({ mark: { dy: -9 }, encoding: { text: { field: 'txt' } } })];
    const cols = 2;
    return { ...base, data: data(vals), facet: { field: 'series', type: 'nominal', sort: null, title: null, header: { labelOrient: 'top' } }, columns: cols,
      spec: { width: 240, height: 170, layer: lay, encoding: { x: xEnc({ axis: { labelAngle: !slanted(spec) ? 0 : upright ? -90 : -40 } }), y: yEnc({ scale: { zero: true, nice: true } }) } }, resolve: { scale: { y: 'independent' } } };
  }

  // bar, grouped, stacked
  const horizontal = labels.length > 8 || longest > 12;
  const stacked = spec.kind === 'stacked';
  const grouped = spec.kind === 'grouped';
  const catKey = horizontal ? 'y' : 'x', valKey = horizontal ? 'x' : 'y';
  const cat = { field: 'label', type: 'nominal', sort: null, title: spec.xTitle ?? null, axis: { labelAngle: 0, labelLimit: 220 } };
  // A value label sits past its bar's end, on the far side of zero for a negative bar; the scale keeps room for it inside the plot on that side.
  const negative = !stacked && direct && rows.some((r) => r.y < 0);
  const val = { field: 'y', type: 'quantitative', title: [spec.yTitle, unit && spec.yTitle ? `(${unit})` : unit].filter(Boolean).join(' ') || null, ...(negative ? { scale: { padding: 48 } } : {}), ...(horizontal ? { axis: { labelFlush: false } } : {}) };
  const vals = rows.map((r) => ({ ...r, txt: stacked && spec.show === 'share' ? `${r.share}` : r.value }));
  const enc = { [catKey]: cat, [valKey]: { ...val, stack: stacked ? 'zero' : null }, color: colour(multi) };
  if (grouped) enc[horizontal ? 'yOffset' : 'xOffset'] = { field: 'series', type: 'nominal', sort: null };
  const layers = [{ mark: { type: 'bar' }, encoding: enc }];
  const past = horizontal ? { align: { expr: "datum.y < 0 ? 'right' : 'left'" }, dx: { expr: 'datum.y < 0 ? -5 : 5' } } : { baseline: { expr: "datum.y < 0 ? 'top' : 'bottom'" }, dy: { expr: 'datum.y < 0 ? 5 : -5' } };
  if (!stacked) {
    if (direct) layers.push(text({ mark: past, encoding: { [catKey]: cat, [valKey]: { ...val, stack: null }, text: { field: 'txt' }, ...(grouped ? { [horizontal ? 'yOffset' : 'xOffset']: { field: 'series', type: 'nominal', sort: null } } : {}) } }));
  } else if (spec.show === 'total' && direct) {
    // Segment values are not written on a stacked bar: the table below carries every one. A stacked chart takes no negative value (specs.js).
    const totalsRows = labels.map((l) => ({ label: l, y: totals.get(l), txt: `total ${valueText(totals.get(l), unit)}` }));
    layers.push({ data: data(totalsRows), ...text({ mark: horizontal ? { align: 'left', dx: 5 } : { baseline: 'bottom', dy: -5 }, encoding: { [catKey]: cat, [valKey]: { ...val, stack: null }, text: { field: 'txt' } } }) });
  }
  const w = horizontal ? W : Math.max(W, labels.length * 70), h = horizontal ? Math.max(120, labels.length * (grouped ? 22 * spec.series.length : 30)) : H;
  return { ...base, width: Math.min(w, 620), height: h, data: data(vals), layer: layers, padding: { left: 8, right: horizontal ? 90 : 16, top: multi ? 8 : 20, bottom: 8 } };
}

/** The table a chart always carries: what is plotted, and what the renderer computed from it. */
export function tableOf(spec) {
  const { rows, totals, whole } = rowsOf(spec);
  const labels = [...new Set(rows.map((r) => r.label))];
  const head = spec.kind === 'scatter' ? ['Point', 'Series', spec.xTitle ?? 'x', spec.yTitle ?? 'y'] : spec.kind === 'donut' ? ['Label', 'Value', 'Share'] : ['Label', ...spec.series.map((s) => s.name)];
  let body;
  if (spec.kind === 'scatter') body = rows.map((r) => [r.label, r.series, fmt(r.x), r.value]);
  else if (spec.kind === 'donut') body = rows.map((r) => [r.label, r.value, r.share]);
  else body = labels.map((l) => [l, ...spec.series.map((s) => rows.find((r) => r.series === s.name && r.label === l)?.value ?? '–')]);
  const foot = spec.kind === 'donut' ? ['Total', valueText(whole, spec.unit), '100%'] : null;
  if (spec.show === 'total' && spec.kind !== 'donut' && spec.kind !== 'scatter') { head.push('Total'); body.forEach((r) => r.push(valueText(totals.get(r[0]), spec.unit))); }
  // Derived values of one series, computed here and shown in the table and the description: the change from the point before, and the mean.
  if (spec.show === 'difference') { head.push('Change'); const ys = spec.series[0].points.map((p) => p.y); body.forEach((r, i) => r.push(i ? signed(ys[i] - ys[i - 1], spec.unit) : '–')); }
  const mean = spec.show === 'mean' ? ['Mean', valueText(meanOf(spec.series[0].points.map((p) => p.y)), spec.unit)] : null;
  return { head, body, foot: foot ?? mean, totals };
}

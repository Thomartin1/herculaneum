// A chart spec becomes a Vega-Lite spec built here from values only: the model's words reach the data rows as strings, never the spec's keys or
// its expressions. Every number a reader sees beyond the plotted ones (totals, shares) is computed in this file, not by the model.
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

export function chartSpec(spec, theme) {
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
    config: {
      font: FONT, view: { stroke: null },
      axis: { labelFont: FONT, titleFont: FONT, labelFontSize: 12, titleFontSize: 12, titleFontWeight: 'normal', labelColor: theme.ink, titleColor: theme.ink, domainColor: theme.muted, tickColor: theme.muted, gridColor: theme.muted, gridOpacity: 0.4, labelOverlap: false, labelPadding: 4 },
      legend: { labelFont: FONT, titleFont: FONT, labelFontSize: 12, titleFontSize: 12, labelColor: theme.ink, titleColor: theme.ink, orient: 'top', direction: 'horizontal', symbolType: 'square' },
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
    if (rows.length <= 14) layers.push(text({ mark: { align: 'left', dx: 9, dy: -7 }, encoding: { text: { field: 'txt' } } }));
    return { ...base, width: W, height: H, data: data(vals), encoding: { x: { field: 'x', type: 'quantitative', title: spec.xTitle ?? null, scale: { zero: false, nice: true } }, y: yEnc({ scale: { zero: false, nice: true } }) }, layer: layers, padding: { left: 8, right: 70, top: 8, bottom: 8 } };
  }

  if (spec.kind === 'line' || spec.kind === 'area') {
    const vals = rows.map((r) => ({ ...r, txt: multi ? `${r.series} ${r.value}` : r.value }));
    const lastLabel = labels.at(-1);
    const lastVals = vals.filter((r) => r.label === lastLabel);
    const stackedArea = spec.kind === 'area' && multi;
    const layers = [];
    if (spec.kind === 'area') layers.push({ mark: { type: 'area', opacity: 0.55, line: { strokeWidth: 2 }, point: false }, encoding: { y: yEnc({ stack: stackedArea ? 'zero' : null }) } });
    else layers.push({ mark: { type: 'line', strokeWidth: 2.5, point: { filled: true, size: 60 } } });
    if (!stackedArea) layers.push({ data: data(lastVals), ...text({ mark: { align: 'left', dx: 10 }, encoding: { text: { field: 'txt' } } }) });
    const many = labels.length > 8;
    return { ...base, width: W, height: H, data: data(vals), encoding: { x: xEnc({ axis: { labelAngle: many ? -40 : 0 } }), y: yEnc(), color: colour(stackedArea) }, layer: layers, padding: { left: 8, right: stackedArea ? 8 : 20 + 7.2 * Math.max(...lastVals.map((r) => r.txt.length)), top: 8, bottom: 8 } };
  }

  if (spec.kind === 'small-multiples') {
    const vals = rows.map((r) => ({ ...r, txt: r.value }));
    const bar = (spec.panelMark ?? 'bar') === 'bar';
    const lay = bar
      ? [{ mark: { type: 'bar' }, encoding: { color: colour(false) } }, text({ mark: { dy: -6, baseline: 'bottom' }, encoding: { text: { field: 'txt' } } })]
      : [{ mark: { type: 'line', strokeWidth: 2.5, point: { filled: true, size: 50 } }, encoding: { color: colour(false) } }, text({ mark: { dy: -9 }, encoding: { text: { field: 'txt' } } })];
    const cols = 2;
    return { ...base, data: data(vals), facet: { field: 'series', type: 'nominal', sort: null, title: null, header: { labelOrient: 'top' } }, columns: cols,
      spec: { width: 240, height: 170, layer: lay, encoding: { x: xEnc({ axis: { labelAngle: labels.length > 4 ? -40 : 0 } }), y: yEnc({ scale: { zero: true, nice: true } }) } }, resolve: { scale: { y: 'independent' } } };
  }

  // bar, grouped, stacked
  const horizontal = labels.length > 8 || longest > 12;
  const stacked = spec.kind === 'stacked';
  const grouped = spec.kind === 'grouped';
  const catKey = horizontal ? 'y' : 'x', valKey = horizontal ? 'x' : 'y';
  const cat = { field: 'label', type: 'nominal', sort: null, title: spec.xTitle ?? null, axis: { labelAngle: 0, labelLimit: 220 } };
  const val = { field: 'y', type: 'quantitative', title: [spec.yTitle, unit && spec.yTitle ? `(${unit})` : unit].filter(Boolean).join(' ') || null };
  const vals = rows.map((r) => ({ ...r, txt: stacked && spec.show === 'share' ? `${r.share}` : r.value }));
  const enc = { [catKey]: cat, [valKey]: { ...val, stack: stacked ? 'zero' : null }, color: colour(multi) };
  if (grouped) enc[horizontal ? 'yOffset' : 'xOffset'] = { field: 'series', type: 'nominal', sort: null };
  const layers = [{ mark: { type: 'bar' }, encoding: enc }];
  if (!stacked) {
    const pos = horizontal ? { align: 'left', dx: 5 } : { baseline: 'bottom', dy: -5 };
    layers.push(text({ mark: pos, encoding: { [catKey]: cat, [valKey]: { ...val, stack: null }, text: { field: 'txt' }, ...(grouped ? { [horizontal ? 'yOffset' : 'xOffset']: { field: 'series', type: 'nominal', sort: null } } : {}) } }));
  } else {
    // Segment values sit inside their segment only when it is tall enough to hold them: the table below carries every one.
    const totalsRows = labels.map((l) => ({ label: l, y: totals.get(l), txt: spec.show === 'total' ? `total ${valueText(totals.get(l), unit)}` : '' }));
    if (spec.show === 'total') layers.push({ data: data(totalsRows), ...text({ mark: horizontal ? { align: 'left', dx: 5 } : { baseline: 'bottom', dy: -5 }, encoding: { [catKey]: cat, [valKey]: { ...val, stack: null }, text: { field: 'txt' } } }) });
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

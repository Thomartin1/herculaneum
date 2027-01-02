// A diagram spec becomes Mermaid source written here. The model's words only ever appear as quoted labels made of plain words (specs.js allows no
// quote, bracket, hash or semicolon), and its ids are replaced by n0, n1, … so no word of the model's is a Mermaid keyword.
export const nid = (spec) => new Map((spec.nodes ?? []).map((n, i) => [n.id, `n${i}`]));

// Mermaid's own sizes would shrink most diagrams below 11 px text in a 640 px column: boxes at least 180 px wide and 50 px apart put four one-word
// boxes in a row at 886 px, sequence actors take 200 px each, and a timeline keeps 50 px of margin on every side. One config serves every diagram:
// Mermaid measures text with its own font tables and wraps a box's label at wrappingWidth (and a sequence's labels at the actor width) on its own.
export const MERMAID_CONFIG = {
  flowchart: { htmlLabels: false, useMaxWidth: false, minNodeWidth: 60, padding: 8, nodeSpacing: 24, rankSpacing: 36, wrappingWidth: 120, diagramPadding: 8 },
  sequence: { useMaxWidth: false, width: 90, actorMargin: 12, wrap: true, diagramMarginX: 8, diagramMarginY: 8, boxMargin: 8, messageMargin: 30 },
  timeline: { useMaxWidth: false, padding: 8 },
};
// Mermaid does not wrap an edge's label, so the server breaks it between words: <br> is the one piece of markup in the source, and only the server
// writes it (specs.js allows no < in a label).
const EDGE_WRAP = 16;
export function wrapLabel(s, width = EDGE_WRAP) {
  const lines = [];
  for (const w of s.split(' ')) { const last = lines.at(-1); if (last !== undefined && last.length + 1 + w.length <= width) lines[lines.length - 1] = `${last} ${w}`; else lines.push(w); }
  return lines.join('<br>');
}

/**
 * The directions a diagram is laid out in, in the order they are tried: the one the spec asks for (or the usual one) first, then the other, taken when
 * the first fails the layout check, most often with text under 11 px in the page column: a row of boxes too wide for the column fits as a column.
 * A sequence has one layout.
 */
export function directionsOf(spec) {
  if (spec.kind === 'sequence') return [null];
  const across = 'LR', down = spec.kind === 'timeline' ? 'TD' : 'TB';
  const first = spec.direction === 'TB' ? down : spec.direction === 'LR' ? across : spec.kind === 'flow' && spec.nodes.length > 5 ? down : across;
  return [first, first === across ? down : across];
}

export function mermaidSource(spec, direction = directionsOf(spec)[0]) {
  const q = (s) => `"${s}"`;
  if (spec.kind === 'timeline') {
    // Mermaid reads a colon as the separator between a period and its events; #58; is its entity for a colon, which only the server writes (specs.js
    // allows no hash in a label).
    const clean = (s) => s.replace(/:/g, '#58;');
    return [`timeline ${direction}`, ...spec.events.map((e) => `  ${clean(e.when)} : ${clean(e.label)}`)].join('\n');
  }
  const ids = nid(spec);
  if (spec.kind === 'sequence') {
    return ['sequenceDiagram', ...spec.nodes.map((n) => `  participant ${ids.get(n.id)} as ${n.label}`), ...spec.edges.map((e) => `  ${ids.get(e.from)}->>${ids.get(e.to)}: ${e.label}`)].join('\n');
  }
  const shape = (n) => { const i = ids.get(n.id); return n.shape === 'diamond' ? `${i}{${q(n.label)}}` : n.shape === 'round' ? `${i}(${q(n.label)})` : `${i}[${q(n.label)}]`; };
  const edges = spec.kind === 'cycle' ? spec.nodes.map((n, i) => ({ from: n.id, to: spec.nodes[(i + 1) % spec.nodes.length].id })) : spec.edges;
  return [`flowchart ${direction}`, ...spec.nodes.map((n) => `  ${shape(n)}`), ...edges.map((e) => `  ${ids.get(e.from)} -->${e.label ? `|${q(wrapLabel(e.label))}|` : ''} ${ids.get(e.to)}`)].join('\n');
}

/** Mermaid's theme variables: every colour the diagram uses is given, so none is left to the library's own derivation. */
export function mermaidTheme(theme) {
  const cs = {};
  theme.fills.forEach((c, i) => { cs[`cScale${i}`] = c; cs[`cScaleLabel${i}`] = theme.label; cs[`cScaleInv${i}`] = theme.muted; });
  for (let i = theme.fills.length; i < 12; i++) { cs[`cScale${i}`] = theme.fills[i % theme.fills.length]; cs[`cScaleLabel${i}`] = theme.label; cs[`cScaleInv${i}`] = theme.muted; }
  return {
    background: theme.bg, primaryColor: theme.soft, primaryTextColor: theme.ink, primaryBorderColor: theme.edge, lineColor: theme.muted, secondaryColor: theme.soft, tertiaryColor: theme.soft,
    textColor: theme.ink, nodeTextColor: theme.ink, nodeBorder: theme.edge, mainBkg: theme.soft, edgeLabelBackground: theme.bg, flowchartEdgeLabelColor: theme.ink, flowchartEdgeLabelBackground: theme.bg,
    actorBkg: theme.soft, actorBorder: theme.edge, actorTextColor: theme.ink, actorLineColor: theme.muted, signalColor: theme.ink, signalTextColor: theme.ink, labelBoxBkgColor: theme.soft, labelBoxBorderColor: theme.edge, labelTextColor: theme.ink,
    noteBkgColor: theme.soft, noteTextColor: theme.ink, noteBorderColor: theme.edge, sequenceNumberColor: theme.ink, arrowheadColor: theme.ink, fontSize: '14px', ...cs,
  };
}

/** The steps list a diagram carries for readers who do not see the drawing: its nodes and how they connect, or its events. */
export function outlineOf(spec) {
  if (spec.kind === 'timeline') return spec.events.map((e) => `${e.when}: ${e.label}`);
  const byId = new Map(spec.nodes.map((n) => [n.id, n.label]));
  if (spec.kind === 'cycle') return spec.nodes.map((n, i) => `${n.label} leads to ${spec.nodes[(i + 1) % spec.nodes.length].label}`);
  if (spec.kind === 'sequence') return spec.edges.map((e) => `${byId.get(e.from)} to ${byId.get(e.to)}: ${e.label}`);
  return spec.edges.map((e) => `${byId.get(e.from)} leads to ${byId.get(e.to)}${e.label ? ` (${e.label})` : ''}`);
}

// A diagram spec becomes Mermaid source written here. The model's words only ever appear as quoted labels made of plain words (specs.js allows no
// quote, bracket, hash or semicolon), and its ids are replaced by n0, n1, … so no word of the model's is a Mermaid keyword.
export const nid = (spec) => new Map((spec.nodes ?? []).map((n, i) => [n.id, `n${i}`]));

export function mermaidSource(spec) {
  const q = (s) => `"${s}"`;
  if (spec.kind === 'timeline') {
    // Mermaid reads a colon as the separator between a period and its events.
    const clean = (s) => s.replace(/:/g, ' –');
    return ['timeline', ...spec.events.map((e) => `  ${clean(e.when)} : ${clean(e.label)}`)].join('\n');
  }
  const ids = nid(spec);
  if (spec.kind === 'sequence') {
    return ['sequenceDiagram', ...spec.nodes.map((n) => `  participant ${ids.get(n.id)} as ${n.label}`), ...spec.edges.map((e) => `  ${ids.get(e.from)}->>${ids.get(e.to)}: ${e.label}`)].join('\n');
  }
  const shape = (n) => { const i = ids.get(n.id); return n.shape === 'diamond' ? `${i}{${q(n.label)}}` : n.shape === 'round' ? `${i}(${q(n.label)})` : `${i}[${q(n.label)}]`; };
  const edges = spec.kind === 'cycle' ? spec.nodes.map((n, i) => ({ from: n.id, to: spec.nodes[(i + 1) % spec.nodes.length].id })) : spec.edges;
  const dir = spec.direction ?? (spec.kind === 'cycle' ? 'LR' : spec.nodes.length > 5 ? 'TB' : 'LR');
  return [`flowchart ${dir}`, ...spec.nodes.map((n) => `  ${shape(n)}`), ...edges.map((e) => `  ${ids.get(e.from)} -->${e.label ? `|${q(e.label)}|` : ''} ${ids.get(e.to)}`)].join('\n');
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

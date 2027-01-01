import fs from 'node:fs';
import { Engine } from '../src/engine.js';

/**
 * The orbit page of bench/corpus/30-orbit-simulation with two
 * comments: c1 on the picture, c2 on the controls, and the two edits an agent would write for them.
 */
export const ORBIT = fs.readFileSync(new URL('../bench/corpus/30-orbit-simulation/doc.html', import.meta.url), 'utf8');

/** The block ids of the page's parts, read from its stored html (ids are assigned when the page is added). */
export function orbitIds(html) {
  const idOf = (re) => re.exec(html)[1];
  return {
    style: idOf(/<style data-b="(b\d+)"/), script: idOf(/<script data-b="(b\d+)"/), canvas: idOf(/<canvas[^>]* data-b="(b\d+)"/),
    controls: idOf(/<div class="controls" data-b="(b\d+)"/), circle: idOf(/<button type="button" id="circle" data-b="(b\d+)"/),
    legend: idOf(/<p class="legend" data-b="(b\d+)"/),
  };
}

/** The two items an agent would write for the two comments: one answers the colours, one the options. */
export function orbitItems(ids, colours, options) {
  return {
    colourItem: {
      threadId: colours, title: 'Yellow and green orbits', summary: 'The near-circle orbit turns yellow and the long ellipse green.',
      ops: [
        { op: 'patch', block: ids.style, find: '--a: #4cc9f0', replace: '--a: #ffd400' },
        { op: 'patch', block: ids.style, find: '--b: #f72585', replace: '--b: #2ecc71' },
        { op: 'patch', block: ids.script, find: "a: '#4cc9f0', b: '#f72585'", replace: "a: '#ffd400', b: '#2ecc71'" },
      ],
    },
    optionItem: {
      threadId: options, title: 'A button for a comet', summary: 'A third orbit joins the two defaults: a comet that starts far out and moves slowly.',
      ops: [
        { op: 'insert', after: ids.circle, html: '<button type="button" id="comet">Add a comet</button>' },
        { op: 'patch', block: ids.script, find: "$('circle').addEventListener(", replace: "$('comet').addEventListener('click', () => { bodies.push({ x: 300, y: 0, vx: 0, vy: 40, color: COLORS.c, trail: [], min: 300, max: 300 }); e0 = null; });\n  $('circle').addEventListener(" },
      ],
    },
  };
}

export const COMMENT_COLOURS = 'Change the colors to yellow and green';
export const COMMENT_OPTIONS = 'We should enable more options beyond the default two';

export function orbit(opts = {}) {
  const e = new Engine(opts);
  const d = e.createDoc({ title: 'Why orbits are ellipses', html: ORBIT, owner: 'thomas' });
  e.addMember(d.id, 'atlas', 'commenter', { agent: true });
  e.addMember(d.id, 'ines', 'editor');
  const ids = orbitIds(e.doc(d.id).html);
  const colours = e.addComment({ docId: d.id, user: 'thomas', body: COMMENT_COLOURS, blockId: ids.canvas }).comment.id;
  const options = e.addComment({ docId: d.id, user: 'thomas', body: COMMENT_OPTIONS, blockId: ids.controls }).comment.id;
  return { e, id: d.id, ids, colours, options, ...orbitItems(ids, colours, options) };
}

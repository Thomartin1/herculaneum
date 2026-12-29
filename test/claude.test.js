import test from 'node:test';
import assert from 'node:assert/strict';
import { OPS } from '../src/claude.js';
import { validateShape } from '../src/ops.js';

// The op list in Varro's prompt once offered insert and move "before", split "at", merge without html and a transform
// scope as a bare list of ids, all refused by validateShape, so a model that followed it wrote edits that failed.

function leadingJson(line) {
  const start = line.indexOf('{');
  let depth = 0;
  let inString = false;
  for (let i = start; i < line.length; i++) {
    const ch = line[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return JSON.parse(line.slice(start, i + 1));
  }
  throw new Error(`op line never closes: ${line}`);
}

test("each op Varro's prompt shows is one validateShape accepts as written", () => {
  const lines = OPS.split('\n').filter((line) => line.trimStart().startsWith('{"op"'));
  assert.ok(lines.length > 0, 'no op lines found');
  const refused = [];
  for (const line of lines) {
    try {
      validateShape([leadingJson(line)]);
    } catch (e) {
      refused.push(`${line.trim()} -> ${e.message}`);
    }
  }
  assert.deepEqual(refused, []);
  assert.equal(lines.length, OPS.split('{"op"').length - 1, 'an op that does not start its own line is not checked here');
});

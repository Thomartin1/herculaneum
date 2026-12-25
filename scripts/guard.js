// Prints the Node a run uses and refuses one the project does not support.
//   node scripts/guard.js   refuse below package.json "engines" (npm test, bench, start.command)
//   guard({ pinned: true }) also refuses another major than .nvmrc (scripts/check.js)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const parse = (v) => String(v).replace(/^[^\d]*/, '').split('.').map((n) => parseInt(n, 10) || 0);
const atLeast = (have, want) => { for (let i = 0; i < 3; i++) { if ((have[i] ?? 0) !== (want[i] ?? 0)) return (have[i] ?? 0) > (want[i] ?? 0); } return true; };

export function guard({ pinned = false, node = process.version } = {}) {
  const min = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).engines.node.replace(/^>=/, '');
  const have = parse(node);
  console.log(`Node ${node.replace(/^v/, '')}`);
  if (!atLeast(have, parse(min))) {
    console.error(`Herculaneum needs Node ${min} or newer (this is ${node}). Switch with: nvm use`);
    return 1;
  }
  if (pinned) {
    const pin = fs.readFileSync(path.join(ROOT, '.nvmrc'), 'utf8').trim();
    if (have[0] !== parse(pin)[0]) {
      console.error(`npm run check runs on Node ${pin}, the version the project pins (this is ${node}). Switch with: nvm use ${pin}`);
      return 1;
    }
  }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(guard());

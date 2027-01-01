// The newest scratch folder of `npm run try` that holds a database, shared by the scripts that read a local try back.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function newestTryFolder() {
  const tmp = fs.realpathSync(os.tmpdir());
  const dirs = fs.readdirSync(tmp).filter((n) => n.startsWith('herc-try-')).map((n) => path.join(tmp, n)).filter((d) => fs.existsSync(path.join(d, 'herculaneum.db')));
  return dirs.sort((a, b) => fs.statSync(path.join(b, 'herculaneum.db')).mtimeMs - fs.statSync(path.join(a, 'herculaneum.db')).mtimeMs)[0];
}

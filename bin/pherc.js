#!/usr/bin/env node
// pherc from a source checkout: start and stop the server in this folder, then hand every other command to the client in cli/, which
// is what npm publishes as `pherc`. Server state lives in ./.herculaneum when that exists, otherwise in the project folder (override with HERC_DATA).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hereDir = path.join(process.cwd(), '.herculaneum');
const dataDir = path.resolve(process.env.HERC_DATA ?? (fs.existsSync(hereDir) ? hereDir : path.join(root, '.herculaneum')));
const port = Number(process.env.PORT ?? 4180);
const localBase = `http://127.0.0.1:${port}`;
const pidFile = path.join(dataDir, 'server.pid');
const logFile = path.join(dataDir, 'server.log');
const cmd = process.argv[2];
// Where client commands go: the same order the client uses (HERC_URL, the last server signed in to, this machine's server).
const commandsGoTo = () => {
  let current; try { current = JSON.parse(fs.readFileSync(path.join(process.env.HERC_CONFIG ?? path.join(os.homedir(), '.config', 'herculaneum'), 'credentials.json'), 'utf8')).current; } catch { /* never signed in */ }
  return (process.env.HERC_URL || current || localBase).replace(/\/$/, '');
};
const out = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2));
const healthy = async () => { try { return (await fetch(localBase + '/health', { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; } };
const readPid = () => { try { return Number(fs.readFileSync(pidFile, 'utf8')); } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function server() {
  if (cmd === 'up') {
    if (await healthy()) return out(`already running at ${localBase}`);
    await (await import('../scripts/build.js')).buildApp(); // the server needs dist/ssr.mjs and dist/app.js
    fs.mkdirSync(dataDir, { recursive: true });
    const log = fs.openSync(logFile, 'a');
    const child = spawn(process.execPath, [path.join(root, 'src/server.js')], {
      detached: true, stdio: ['ignore', log, log],
      env: { ...process.env, PORT: String(port), HERC_DATA: dataDir, HERC_DB: process.env.HERC_DB ?? path.join(dataDir, 'herculaneum.db'), HERC_STATE: path.join(dataDir, 'state.json') },
    });
    child.unref();
    fs.writeFileSync(pidFile, String(child.pid));
    for (let i = 0; i < 40; i++) { if (await healthy()) return out(`up at ${localBase} (pid ${child.pid}, log ${logFile})`); await sleep(150); }
    throw new Error(`server did not come up; see ${logFile}`);
  }
  if (cmd === 'down') {
    const pid = readPid();
    if (!pid || !alive(pid)) { fs.rmSync(pidFile, { force: true }); return out('not running'); }
    process.kill(pid, 'SIGTERM');
    for (let i = 0; i < 40 && alive(pid); i++) await sleep(100);
    if (alive(pid)) throw new Error(`pid ${pid} did not exit`);
    fs.rmSync(pidFile, { force: true });
    return out(`stopped (pid ${pid})`);
  }
  if (cmd === 'status') { const pid = readPid(); return out({ running: await healthy(), url: localBase, pid: pid && alive(pid) ? pid : null, data: dataDir, commandsGoTo: commandsGoTo() }); }
  return out(fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').slice(-40).join('\n') : 'no log yet');
}

if (['up', 'down', 'status', 'logs'].includes(cmd)) {
  server().catch((e) => { console.error(e.message); process.exit(1); });
} else {
  process.env.HERC_DATA ??= dataDir;
  process.env.PHERC_EXTRA_USAGE = 'pherc up | down | status | logs\n';
  await import('../cli/bin/pherc.js');
}

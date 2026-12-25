// npm run check: the tests and the bench on the Node the project pins; non-zero if either fails.
import { guard } from './guard.js';
import { runNode, runTests } from './test.js';

if (guard({ pinned: true })) process.exit(1);

const tests = await runTests({ capture: true });
const num = (re, s) => Number((s.match(re) ?? [])[1] ?? 0);
const passed = num(/^# pass (\d+)/m, tests.out); const failed = num(/^# fail (\d+)/m, tests.out);
if (tests.code !== 0 || failed || !passed) process.stdout.write(tests.out);

const bench = await runNode(['bench/run.js'], { capture: true });
const m = bench.out.match(/^(\d+)\/(\d+) checks/m);
if (bench.code !== 0 || !m) process.stdout.write(bench.out);

const ok = tests.code === 0 && !failed && passed > 0 && bench.code === 0 && m;
console.log(`${ok ? 'check passed' : 'check FAILED'}: Node ${process.versions.node}, ${passed} tests passed${failed ? `, ${failed} failed` : ''}, bench ${m ? `${m[1]}/${m[2]} checks` : 'did not finish'}${bench.code === 0 ? ' (no regression against the baseline)' : ' (regressions or errors)'}`);
process.exit(ok ? 0 : 1);

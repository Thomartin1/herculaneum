// Intent (HERC-150, approved on its card): test runs use Playwright's Chrome for Testing, not the installed Google Chrome,
// so they no longer crash through Chrome's code-sign clone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { launchChrome } from './launch.js';

test('the Chrome journeys run on Chrome for Testing from Playwright, not on the installed Google Chrome', async () => {
  const b = await launchChrome();
  try {
    const page = await b.newPage();
    assert.equal(await page.evaluate(() => 6 * 7), 42, 'the launched browser runs a page');
    const processes = execFileSync('ps', ['-axo', 'ppid=,command='], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').map((l) => l.trim()).filter((l) => l.startsWith(`${process.pid} `) && l.includes(".app/Contents/MacOS/"));
    assert.ok(processes.length > 0, 'the browser is a child of the test process');
    assert.ok(processes.every((l) => /Chrome for Testing/.test(l) && !/Google Chrome\.app/.test(l)), `a browser other than Chrome for Testing runs:\n${processes.join('\n')}`);
  } finally { await b.close(); }
});

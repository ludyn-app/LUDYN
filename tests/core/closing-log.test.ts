import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { closingLog, noteStillThere, startClosingLog } from '../../src/core/closing-log.ts';
import { startTestCore } from './helpers.ts';

// How far closing got: always written, the steps' names only. With LUDYN_LOG_CLOSING=1 in a development build also the
// details, for an automatic shift note that does not appear.

const LINE = /^\d{4}-\d\d-\d\dT[\d:.]+Z \+\d+ms (core|main): /;
const read = (home: string) => readFileSync(path.join(home, 'state', 'closing-log.txt'), 'utf8').trim().split('\n');
const homeOf = (t: TestContext) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'ludyn-closing-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
};

describe('the closing log', () => {
  test('the steps of closing are always written, in order, and nothing but their names', async () => {
    const core = await startTestCore({ env: { ...process.env, LUDYN_LOG_CLOSING: '' } });
    await core.core.close();
    const lines = read(core.dataDir);
    assert.ok(lines.every((line) => LINE.test(line)), lines.join('\n'));
    assert.deepEqual(lines.map((line) => line.replace(LINE, '')), ['close started', 'shift notes done', 'embedding model closed', 'roster closed', 'sessions told to end (the CLIs are not waited for)', 'browser entrance closed', 'phone closed', 'server closed', 'server and database closed']);
    await core.stop();
  });

  test('with LUDYN_LOG_CLOSING=1 the details too', async () => {
    const core = await startTestCore({ env: { ...process.env, LUDYN_LOG_CLOSING: '1' } });
    await core.core.close();
    const lines = read(core.dataDir);
    assert.match(lines[0]!, /core: close started$/);
    assert.ok(lines.some((line) => /closing work finished within the budget|budget of 5000 ms for pushing ran out/.test(line)));
    assert.match(lines.at(-1)!, /core: server and database closed$/);
    assert.ok(lines.every((line) => LINE.test(line)), lines.join('\n'));
    await core.stop();
  });

  test('the next start says when the run before did not close to the end, and only then', (t) => {
    const home = homeOf(t);
    startClosingLog(home);
    assert.equal(read(home).length, 1, 'the first start has nothing to say');
    const main = closingLog(home, {}, 'main');
    main.step('quitting');
    main.step('process ending');
    startClosingLog(home);
    assert.ok(!read(home).join('\n').includes('did not close'));
    closingLog(home, {}, 'main').step('will quit');
    startClosingLog(home);
    assert.match(read(home).at(-2)!, /^\S+Z the run before did not close to the end; its last step: will quit$/);
    assert.match(read(home).at(-1)!, /main: started$/);
    // Ended from outside, or the computer went off: it never began to close.
    startClosingLog(home);
    assert.match(read(home).at(-2)!, /its last step: started$/);
    for (let n = 0; n < 300; n++) main.step('window closed');
    startClosingLog(home);
    assert.equal(read(home).length, 201, 'the old lines go');
  });

  test('started again while the one before is still closing, also after its very last step', (t) => {
    const home = homeOf(t);
    noteStillThere(home);
    startClosingLog(home);
    noteStillThere(home);
    assert.equal(read(home).length, 1, 'one that is simply open is nothing to write down');
    closingLog(home, {}, 'main').step('process ending');
    noteStillThere(home);
    assert.match(read(home).at(-1)!, /^\S+Z started again while the one before is still there, \d+ s after its last step: process ending$/);
    // One that has really ended is nothing to write down.
    const ended = spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
    writeFileSync(path.join(home, 'state', 'main-process.txt'), String(ended.pid));
    closingLog(home, {}, 'main').step('process ending');
    const before = read(home).length;
    noteStillThere(home);
    assert.equal(read(home).length, before);
  });
});

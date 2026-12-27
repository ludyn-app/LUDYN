import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore } from '../../tests/core/helpers.ts';

// Diagnostic, run by hand: BURNERS=11 node --test scripts/diagnostics/lines-under-load.test.ts. under load, are the
// 1,000 lines lost or only late? Where are they when the test gives up? Without a time limit of 8 s: records when each
// check point arrives, and checks every line 1..1000 once, in order.

const burners = Number(process.env['BURNERS'] ?? '0');

function missing(text: string): { got: number; gaps: number[]; outOfOrder: boolean } {
  const numbers = [...text.matchAll(/line (\d+)\r?\n/g)].map((match) => Number(match[1]));
  const seen = new Set(numbers);
  const gaps: number[] = [];
  for (let n = 1; n <= 1000; n++) if (!seen.has(n)) gaps.push(n);
  return { got: seen.size, gaps: gaps.slice(0, 10), outOfOrder: numbers.some((n, i) => i > 0 && n < numbers[i - 1]!) };
}

test('1,000 lines under load: late or lost', async () => {
  const load = Array.from({ length: burners }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
  try {
    const clis = makeFakeClis(['claude']);
    const core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body;
    const member = await addMember(core, project.id, { roleId: 'engineer', cli: 'claude-code' });
    const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: { columns: 80, rows: 24 } })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY', 120_000);
    const typed = Date.now();
    terminal.type('lines 1000\r');
    const marks: Record<string, number> = {};
    for (const n of [100, 500, 900, 1000]) {
      await terminal.waitFor(new RegExp(`line ${n}\\r?\\n`), 120_000);
      marks[`line ${n}`] = Date.now() - typed;
    }
    const first = missing(terminal.text());
    const late = await openTerminal(core, session.id);
    await late.waitFor(/line 1000\r?\n/, 120_000);
    const replay = missing(late.text());
    console.log(`[diag] burners ${burners}: arrival ${JSON.stringify(marks)}; live client got ${first.got}, gaps ${JSON.stringify(first.gaps)}, out of order ${first.outOfOrder}; replay got ${replay.got}, gaps ${JSON.stringify(replay.gaps)}`);
    assert.equal(first.got, 1000);
    assert.equal(replay.got, 1000);
    await terminal.close();
    await late.close();
    await core.stop();
  } finally {
    for (const child of load) child.kill();
  }
});

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore } from '../../tests/core/helpers.ts';

// Diagnostic (tools.test.ts:140 waits 4.2 s with or without load, 2026-12-16), run by hand:
//   node --test scripts/diagnostics/deliver-wait.test.ts
// The same as tools.test 1.1 → 1.2 (a note let through to 程式, a codex stand-in): when the note is let through, when
// LUDYN pastes it and presses Enter (LUDYN_LOG_INPUT's input log), and every piece of the receiver's terminal output from
// then on with its time and bytes. Session-manager's deliver presses Enter once the paste has shown as output and the
// terminal has been still 300 ms, or at the latest 4 s after the paste: which one happened, and why. Only measures.

process.env['LUDYN_LOG_INPUT'] = '1';
const clis = makeFakeClis(['claude', 'codex']);

test('deliver into a codex stand-in: paste, output, Enter', { timeout: 120_000 }, async () => {
  const core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  try {
    const projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body.id;
    const planner = await addMember(core, projectId, { roleId: 'designer', name: '企劃' });
    const engineer = await addMember(core, projectId, { roleId: 'engineer', cli: (process.env['RECEIVER'] ?? 'codex') as 'codex', name: '程式' });
    const start = async (memberId: string) => {
      const session = (await call(core, `/members/${memberId}/sessions`, { method: 'POST', body: {} })).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor(/FAKE (claude|codex) READY/);
      return { session, terminal };
    };
    const from = await start(planner);
    const to = await start(engineer);
    from.terminal.type('call hand_over {"to":"程式","kind":"pass","note":"規格在 docs/save.md"}\r');
    await from.terminal.waitFor(/call hand_over -> \{ "result": "on_boss_desk"/);
    const desk = (await call(core, '/desk')).body.items;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    // Every output message to the receiver from here on, with its time.
    const seenBefore = to.terminal.messages.length;
    const timed: Array<{ at: number; data: string }> = [];
    const watch = setInterval(() => {
      while (seenBefore + timed.length < to.terminal.messages.length) {
        const message = to.terminal.messages[seenBefore + timed.length]!;
        timed.push({ at: Date.now(), data: message.type === 'output' ? message.data : `<${message.type}>` });
      }
    }, 5);
    const t0 = Date.now();
    await call(core, `/desk/${desk[0].id}/let-through`, { method: 'POST', body: { openLine: true } });
    const released = Date.now() - t0;
    await to.terminal.waitFor('echo:[LUDYN quest', 30_000);
    const echoed = Date.now() - t0;
    await new Promise((resolve) => setTimeout(resolve, 300));
    clearInterval(watch);
    const log = readFileSync(path.join(core.dataDir, 'state', 'input-log.txt'), 'utf8').trim().split('\n');
    console.log(`let-through answered ${released} ms; echo:[LUDYN quest seen ${echoed} ms`);
    for (const line of log.filter((one) => one.includes(to.session.id))) {
      const [when, , , source] = line.split(' ');
      console.log(`input ${Date.parse(when!) - t0} ms ${source} (${line.split(' ').slice(4).length} bytes)`);
    }
    for (const piece of timed) console.log(`output ${piece.at - t0} ms ${JSON.stringify(piece.data.slice(0, 160))}${piece.data.length > 160 ? ` …(${piece.data.length})` : ''}`);
  } finally {
    await core.stop();
  }
});

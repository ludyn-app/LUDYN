// Diagnostic (time-outs, 2026-12-15), run by hand:
//   BURNERS=0 node scripts/diagnostics/run-sheet-6000-exit.mjs
//   BURNERS=11 node scripts/diagnostics/run-sheet-6000-exit.mjs
// The run sheet's command for the 6,000-line case (cmd /d /s /c "node -e ...6000 rows"), through node-pty as LUDYN
// starts it, without LUDYN. Records when each point comes: the first output, "row 6000", the process exit node-pty's
// native side reports (_$onProcessExit), the last output, and the exit node-pty emits (which 1.1.0 holds back until no
// output has come for 1 s). Which of them is late under load says where the time goes. No time limit is changed
// anywhere: this is only a measurement, ended after 120 s.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pty = require('node-pty');
const burners = Number(process.env['BURNERS'] ?? '0');
const rounds = Number(process.env['ROUNDS'] ?? '3');
const node = process.execPath;
// WRITE=once: the same 6,000 rows in one write (Array.from(...).join), instead of one console.log a row.
const command = process.env['WRITE'] === 'once'
  ? `"${node}" -e "process.stdout.write(Array.from({ length: 6000 }, (_, i) => 'row ' + (i + 1) + '\\n').join(''))"`
  : `"${node}" -e "for (let i = 1; i <= 6000; i++) console.log('row ' + i)"`;
const shell = process.env['ComSpec'] ?? 'C:\\Windows\\System32\\cmd.exe';

function once() {
  return new Promise((resolve) => {
    const start = Date.now();
    const at = (ms) => (ms === null ? null : ms - start);
    const marks = { firstData: null, row6000: null, nativeExit: null, lastData: null, emittedExit: null };
    let chunks = 0;
    let chunksAfterNativeExit = 0;
    let bytes = 0;
    let tail = '';
    const terminal = pty.spawn(shell, `/d /s /c "${command}"`, { name: 'xterm-256color', cols: 120, rows: 30, cwd: process.cwd(), env: process.env });
    const agent = terminal._agent;
    const original = agent?._$onProcessExit?.bind(agent);
    if (original) {
      agent._$onProcessExit = (code) => {
        marks.nativeExit = Date.now();
        original(code);
      };
    }
    terminal.onData((data) => {
      const now = Date.now();
      chunks++;
      bytes += data.length;
      if (marks.firstData === null) marks.firstData = now;
      if (marks.nativeExit !== null) chunksAfterNativeExit++;
      marks.lastData = now;
      tail = (tail + data).slice(-200);
      if (marks.row6000 === null && /row 6000/.test(tail)) marks.row6000 = now;
    });
    const done = (why) => {
      clearTimeout(limit);
      resolve({
        why,
        hooked: Boolean(original),
        ms: Object.fromEntries(Object.entries(marks).map(([key, value]) => [key, at(value)])),
        chunks,
        chunksAfterNativeExit,
        bytes,
      });
    };
    terminal.onExit(() => {
      marks.emittedExit = Date.now();
      done('exit');
    });
    const limit = setTimeout(() => {
      try {
        terminal.kill();
      } catch {
        // Already gone.
      }
      done('not ended after 120 s');
    }, 120_000);
  });
}

const load = Array.from({ length: burners }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
try {
  for (let round = 1; round <= rounds; round++) {
    const result = await once();
    console.log(`[diag] burners ${burners}, round ${round}: ${JSON.stringify(result)}`);
  }
} finally {
  for (const burner of load) burner.kill();
}
process.exit(0);

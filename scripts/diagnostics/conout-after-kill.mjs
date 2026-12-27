// Diagnostic: like conout-after-exit.mjs, but the way a test's teardown ends a terminal: the program is still
// printing when core.stop() ends it with taskkill /T /F and runs LUDYN's tidy-up at once (endTree with wait). Counts
// errors from node-pty's conout worker thread, and when each came relative to the kill and to node-pty destroying
// the main thread's end of the output pipe.
//   node scripts/diagnostics/conout-after-kill.mjs [rounds] [busy-threads] [nolisten|listen] [notidy|tidy|ludyn|<steps>]
// ludyn: LUDYN's own tidyAfterExit from src/main/pty-host.ts (what endTree runs after taskkill when LUDYN quits).
// <steps> is a comma list of in,close,dispose: which of the tidy-up's three steps to run (in: destroy the input pipe;
// close: close the pseudoconsole; dispose: dispose the conout worker).
// With nolisten the worker has no error listener, as in LUDYN: the error then reaches the main thread as uncaught.
import pty from 'node-pty';
import { spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';

const rounds = Number(process.argv[2] ?? 15);
const busy = Number(process.argv[3] ?? 0);
const listen = process.argv[4] !== 'nolisten';
// With notidy only taskkill runs (no LUDYN tidy-up): is the error node-pty's own, or does the tidy-up cause it?
const tidy = process.argv[5] !== 'notidy';
const useLudyn = process.argv[5] === 'ludyn';
const { tidyAfterExit } = useLudyn ? await import(new URL('../../src/main/pty-host.ts', import.meta.url).href) : {};
const steps = useLudyn ? ['ludyn'] : !tidy ? [] : !process.argv[5] || process.argv[5] === 'tidy' ? ['in', 'close', 'dispose'] : process.argv[5].split(',');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let uncaught = 0;
process.on('uncaughtException', (error) => {
  uncaught++;
  if (uncaught === 1) console.log(`  [uncaught in main, first] ${error.stack}`);
});
// Optional load: threads that spin, standing in for a busy computer.
const spinners = Array.from({ length: busy }, () => new Worker('for (;;) {}', { eval: true }));

const printer = 'let n = 0; setInterval(() => process.stdout.write("line " + (n++) + " " + "x".repeat(60) + "\n"), 1);';
let withError = 0;
for (let index = 0; index < rounds; index++) {
  const terminal = pty.spawn(process.execPath, ['-e', printer], { name: 'xterm-256color', cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
  const agent = terminal._agent;
  const errors = [];
  let outDestroyedAt = null;
  agent._outSocket.on('close', () => (outDestroyedAt = Date.now()));
  if (listen) agent._conoutSocketWorker._worker.on('error', (error) => errors.push({ at: Date.now(), message: error.message }));
  terminal.onData(() => {});
  await sleep(800);
  const killedAt = Date.now();
  spawnSync('taskkill', ['/PID', String(terminal.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  if (useLudyn) tidyAfterExit(terminal);
  else if (tidy) {
    if (steps.includes('in')) try { agent._inSocket.destroy(); } catch {}
    if (steps.includes('close')) try { agent._ptyNative.kill(agent._pty, agent._useConptyDll); } catch {}
    if (steps.includes('dispose')) try { agent._conoutSocketWorker.dispose(); } catch {}
  }
  await sleep(3000);
  if (errors.length) {
    withError++;
    const out = outDestroyedAt === null ? 'never' : `${outDestroyedAt - killedAt} ms`;
    console.log(`  round ${index + 1}: main end of output destroyed after ${out}; worker error after ${errors.map((e) => `${e.at - killedAt} ms: ${e.message}`).join(' | ')}`);
  }
}
console.log(`${withError} of ${rounds} rounds had a worker error (busy threads: ${busy}; tidy-up steps: ${steps.join(',') || 'none'}); uncaught in main: ${uncaught}`);
for (const spinner of spinners) await spinner.terminate();
process.exit(0);

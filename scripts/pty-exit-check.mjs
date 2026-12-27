// Diagnostic: which way of ending a ConPTY terminal leaves this Node process alive, and whether the tidy-up after
// a natural exit sends anything to a process ID.
//   node scripts/pty-exit-check.mjs natural|kill|taskkill-then-kill|taskkill-only|natural-tidy|natural-tidy-keep-in|endtree
// natural-tidy-keep-in: the tidy-up without destroying the input pipe. The long-running program is ping (a command with
// inner quotes ended at once under cmd /c and spoiled the first runs).
import childProcess, { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
// Watch for what must not happen in "natural-tidy": the console-list helper (it attaches to a PID) or process.kill.
let forks = 0;
let kills = 0;
const fork = childProcess.fork;
childProcess.fork = (...args) => {
  forks++;
  return fork(...args);
};
const kill = process.kill;
process.kill = (...args) => {
  kills++;
  return kill.apply(process, args);
};
const pty = require('node-pty');
const mode = process.argv[2];
const host = mode === 'endtree' ? await import(new URL('../src/main/pty-host.ts', import.meta.url).href) : null;
let ended = false;
const start = Date.now();
const natural = mode === 'natural' || mode.startsWith('natural-tidy');
const t = pty.spawn(process.env.ComSpec, natural ? ['/c', 'echo hi'] : ['/c', 'ping -n 30 127.0.0.1'], { cols: 80, rows: 20, cwd: process.cwd(), env: process.env });
t.onData(() => {});
t.onExit(({ exitCode }) => {
  ended = true;
  if (mode === 'endtree') host.tidyAfterExit(t);
  console.log(`[${mode}] onExit ${exitCode} at ${Date.now() - start} ms`);
  if (mode.startsWith('natural-tidy')) {
    // The same steps as src/main/pty-host.ts tidyAfterExit: handles only, no PID.
    const agent = t._agent;
    if (mode === 'natural-tidy') agent._inSocket?.destroy();
    agent._ptyNative.kill(agent._pty, agent._useConptyDll);
    agent._conoutSocketWorker?.dispose();
  }
});
setTimeout(() => {
  if (mode === 'kill') t.kill();
  if (mode === 'taskkill-then-kill') {
    spawnSync('taskkill', ['/PID', String(t.pid), '/T', '/F'], { stdio: 'ignore' });
    t.kill();
  }
  if (mode === 'endtree') host.endTree(t, false, () => ended);
  if (mode === 'taskkill-only') spawnSync('taskkill', ['/PID', String(t.pid), '/T', '/F'], { stdio: 'ignore' });
}, 1500);
setTimeout(() => console.log(`[${mode}] still alive at 15 s: ${JSON.stringify(process.getActiveResourcesInfo())}`), 15000).unref();
process.on('exit', () => console.log(`[${mode}] process exits at ${Date.now() - start} ms; console-list helpers forked: ${forks}; process.kill calls: ${kills}`));

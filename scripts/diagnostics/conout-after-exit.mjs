// Diagnostic ("This socket has been ended by the other party"): the stack is Pipe.onStreamRead → Socket.ondata →
// writeAfterFIN, the shape of node-pty's conout worker thread, where conoutSocket.pipe(workerSocket) forwards the
// pseudoconsole's output to the main thread. After a program exits, node-pty destroys the main thread's end
// (_outSocket) once output has been quiet for 1 s, then emits exit; LUDYN's tidyAfterExit then closes the
// pseudoconsole and disposes the worker (which node-pty terminates 1 s later). Does closing the pseudoconsole after
// the main end is gone make the worker write into the ended socket? Counts worker errors with and without that step.
//   node scripts/diagnostics/conout-after-exit.mjs [rounds]
import pty from 'node-pty';

const rounds = Number(process.argv[2] ?? 15);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let uncaught = 0;
process.on('uncaughtException', (error) => {
  uncaught++;
  console.log(`  [uncaught in main] ${error.message}`);
});

async function round(tidy) {
  const terminal = pty.spawn('cmd.exe', ['/d', '/c', 'echo hello'], { name: 'xterm-256color', cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
  const agent = terminal._agent;
  const worker = agent._conoutSocketWorker._worker;
  const errors = [];
  // Listening here keeps the error from becoming uncaught, so that every round can be counted.
  worker.on('error', (error) => errors.push(error.message));
  terminal.onData(() => {});
  const begun = Date.now();
  await new Promise((resolve) => terminal.onExit(resolve));
  const exitAfter = Date.now() - begun;
  if (tidy) {
    // The same steps as LUDYN's tidyAfterExit (src/main/pty-host.ts).
    try { agent._inSocket.destroy(); } catch {}
    try { agent._ptyNative.kill(agent._pty, agent._useConptyDll); } catch {}
    try { agent._conoutSocketWorker.dispose(); } catch {}
  }
  await sleep(2500);
  return { exitAfter, errors };
}

for (const tidy of [false, true]) {
  let withError = 0;
  for (let index = 0; index < rounds; index++) {
    const { exitAfter, errors } = await round(tidy);
    if (errors.length) withError++;
    if (errors.length) console.log(`  round ${index + 1}: exit after ${exitAfter} ms; worker error: ${errors.join(' | ')}`);
  }
  console.log(`${tidy ? 'with' : 'without'} LUDYN's tidy-up after exit: ${withError} of ${rounds} rounds had a worker error`);
}
console.log(`uncaught in main: ${uncaught}`);
process.exit(0);

// Diagnostic ("socket ended by the other party"): what happens when LUDYN writes to a terminal whose program has
// already ended, before or after node-pty reports the exit. Prints every error and on which socket it came.
//   node scripts/diagnostics/pty-write-after-exit.mjs
import pty from 'node-pty';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
process.on('uncaughtException', (error) => console.log(`[uncaught] ${error.code ?? ''} ${error.message}`));

for (const when of ['after the exit was reported', 'right away, before the exit is reported']) {
  const terminal = pty.spawn('cmd.exe', ['/d', '/c', 'exit 0'], { name: 'xterm-256color', cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
  const agent = terminal._agent;
  agent._inSocket.on('end', () => console.log('[inSocket] end (the other side finished)'));
  let exited = false;
  terminal.onExit(() => {
    exited = true;
  });
  if (when.startsWith('after')) {
    while (!exited) await sleep(20);
    await sleep(200);
  } else {
    while (!agent._inSocket.readableEnded && !exited) await sleep(5);
  }
  console.log(`--- write ${when} (exit reported: ${exited}; inSocket readableEnded: ${agent._inSocket.readableEnded}, writable: ${agent._inSocket.writable})`);
  try {
    terminal.write('hello\r');
    console.log('write returned without throwing');
  } catch (error) {
    console.log(`[thrown] ${error.code ?? ''} ${error.message}`);
  }
  await sleep(500);
}
console.log('done');
process.exit(0);

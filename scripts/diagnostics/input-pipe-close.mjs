// Diagnostic: LUDYN's tidy-up no longer destroys a terminal's input pipe. When does that pipe close, then? Prints, for
// a terminal that ends by itself and for one ended while printing (taskkill, then the tidy-up at once, as when LUDYN
// quits), when the input pipe's 'close' came relative to the tidy-up, and its state.
//   node scripts/diagnostics/input-pipe-close.mjs
import { spawnSync } from 'node:child_process';
import pty from 'node-pty';

const { tidyAfterExit } = await import(new URL('../../src/main/pty-host.ts', import.meta.url).href);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const printer = 'let n = 0; setInterval(() => process.stdout.write("line " + (n++) + "\n"), 1);';

for (const how of ['ends by itself', 'ended while printing']) {
  for (let round = 1; round <= 3; round++) {
    const terminal = pty.spawn(process.execPath, ['-e', how === 'ends by itself' ? 'console.log("hi")' : printer], { cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
    terminal.onData(() => {});
    const input = terminal._agent._inSocket;
    let tidiedAt = null;
    let closedAt = null;
    input.on('close', () => (closedAt = Date.now()));
    input.on('error', () => {});
    const exited = new Promise((resolve) => terminal.onExit(resolve));
    if (how === 'ended while printing') {
      await sleep(500);
      spawnSync('taskkill', ['/PID', String(terminal.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      tidiedAt = Date.now();
      tidyAfterExit(terminal);
      await exited;
    } else {
      await exited;
      tidiedAt = Date.now();
      tidyAfterExit(terminal);
    }
    await sleep(3000);
    const closed = closedAt === null ? 'not closed after 3 s' : `closed ${closedAt - tidiedAt} ms after the tidy-up`;
    console.log(`${how}, round ${round}: input pipe ${closed}; destroyed=${input.destroyed}, writable=${input.writable}`);
  }
}
console.log(`active resources at the end: ${JSON.stringify(process.getActiveResourcesInfo().filter((name) => name !== 'TTYWrap'))}`);
process.exit(0);

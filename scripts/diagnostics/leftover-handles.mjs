// Diagnostic (waiting list, handle count): opens 20 terminals the way run sheet entries run (cmd.exe /d /s /c), half
// ending by themselves and half ended with endTree, tidies them with LUDYN's tidyAfterExit, then lists every active
// handle that is left, tagged when it is a terminal's input or output pipe or a stream of a child started by execFile.
//   node scripts/diagnostics/leftover-handles.mjs
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
const require = createRequire(new URL('../../package.json', import.meta.url));
const pty = require('node-pty');
const cp = require('node:child_process');
const realExecFile = cp.execFile;
let execCount = 0;
cp.execFile = (...args) => { const child = realExecFile(...args); const n = ++execCount; for (const [name, stream] of [['stdin', child.stdin], ['stdout', child.stdout], ['stderr', child.stderr]]) if (stream) stream.__tag = 'execFile#' + n + ' ' + String(args[0]).split(/[\/]/).pop() + ' ' + name + ' (exit ' + 'pending' + ')'; child.on('exit', (code) => { for (const stream of [child.stdin, child.stdout, child.stderr]) if (stream) stream.__tag = stream.__tag.replace('pending', String(code)); }); return child; };
require('node:module').syncBuiltinESMExports();
const { tidyAfterExit, endTree } = await import(new URL('../../src/main/pty-host.ts', import.meta.url).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const printer = "let n = 0; setInterval(() => process.stdout.write('line ' + (n++) + '\n'), 1);";
const rows = [];
for (let i = 0; i < 20; i++) {
  const t = pty.spawn(process.env.ComSpec, `/d /s /c ""${process.execPath}" -e "${i % 2 ? printer : 'console.log(1)'}""`, { cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
  const w = t._agent._conoutSocketWorker._worker;
  const input = t._agent._inSocket;
  input.__tag = `in#${i}`; t._agent._outSocket.__tag = `out#${i}`;
  const row = { i, killed: i % 2 === 1, threadEndedBeforeTidy: null, threadIdAtTidy: null, inputClosed: false };
  let threadEnded = false;
  w.once('exit', () => (threadEnded = true));
  input.on('close', () => (row.inputClosed = true));
  t.onData(() => {});
  let ended = false;
  const done = new Promise((r) => t.onExit(() => { ended = true; row.threadEndedBeforeTidy = threadEnded; row.threadIdAtTidy = w.threadId; tidyAfterExit(t); r(); }));
  if (row.killed) { await sleep(300); endTree(t, false, () => ended); }
  await done;
  rows.push(row);
}
await sleep(3000);
for (const row of rows.filter((r) => !r.inputClosed || r.threadEndedBeforeTidy)) console.log(JSON.stringify(row));
for (const h of process._getActiveHandles()) { if (h.constructor?.name === "WriteStream" || h.constructor?.name === "ReadStream") continue; console.log("handle", h.__tag ?? "(untagged)", h.constructor?.name, JSON.stringify({ readable: h.readable, writable: h.writable, destroyed: h.destroyed, pending: h.pending, connecting: h.connecting, bytesRead: h.bytesRead, bytesWritten: h.bytesWritten, server: !!h.server, path: h._pipeName ?? h.path ?? null, spawnfile: h.spawnfile ?? null })); }
console.log(`input pipes left open: ${rows.filter((r) => !r.inputClosed).length} of ${rows.length}; active: ${JSON.stringify(process.getActiveResourcesInfo().filter((n) => n !== 'TTYWrap'))}`);
process.exit(0);

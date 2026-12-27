// Diagnostic (waiting list, handle growth): about 3 Windows handles stay behind for every terminal opened and
// closed. Which part leaves them? Each mode repeats one ingredient of a terminal's life N times and prints this
// process's handle count before and after (after a garbage collection, and again 5 s later).
//   node --expose-gc scripts/diagnostics/handle-sources.mjs <mode> [count]
// modes:
//   worker      start and end a worker thread (node-pty reads each terminal's output in one)
//   child       start a child process that ends by itself (execFile cmd /c exit)
//   taskkill    end a running child process with execFile taskkill /T /F (what endTree does)
//   pty-raw     node-pty terminal that ends by itself, without LUDYN's tidy-up (handles left open on purpose)
//   pty-tidy    node-pty terminal that ends by itself, then LUDYN's tidyAfterExit
//   pty-kill    node-pty terminal still running, ended with LUDYN's endTree (taskkill, then the tidy-up)
//   pty-close-first  node-pty terminal still running: the pseudoconsole is closed by handle first (native kill while
//               the program runs), then the rest of the tidy-up after the exit
//   pty-dll     like pty-tidy, with node-pty's own bundled conpty.dll (useConptyDll)
//   pty-taskkill-close  still running: taskkill /T /F (synchronous), then at once the pseudoconsole closed by handle,
//               before the exit is reported
//   host        LUDYN's NodePtyHost: half end by themselves, half are ended (as pty-handles.mjs)
//   pipe-worker the shape of node-pty's output thread without a terminal: a worker connects to a named pipe served by
//               this thread, serves a second named pipe that this thread connects to, pipes one into the other, and is
//               then ended with worker.terminate() a second after (as node-pty's dispose does)
//   pipe-worker-exit  the same, but the worker closes its pipes and ends by itself
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const mode = process.argv[2];
const count = Number(process.argv[3] ?? 30);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const handles = () => Number(execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${process.pid}).HandleCount`], { encoding: 'utf8' }).trim());
const settle = async () => {
  globalThis.gc?.();
  await sleep(1500);
  globalThis.gc?.();
};
const cmd = process.env.ComSpec ?? 'cmd.exe';
const host = await import(new URL('../../src/main/pty-host.ts', import.meta.url).href);
const pty = require('node-pty');

async function once() {
  if (mode === 'worker') {
    const worker = new Worker('setTimeout(() => {}, 10)', { eval: true });
    await new Promise((resolve) => worker.once('exit', resolve));
  } else if (mode === 'child') {
    await new Promise((resolve) => execFile(cmd, ['/d', '/c', 'exit 0'], { windowsHide: true }, resolve));
  } else if (mode === 'taskkill') {
    const child = spawn(cmd, ['/d', '/c', 'ping -n 30 127.0.0.1 >nul'], { windowsHide: true, stdio: 'ignore' });
    await sleep(200);
    await new Promise((resolve) => execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, resolve));
    await new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once('exit', resolve)));
  } else if (mode === 'pty-raw' || mode === 'pty-tidy') {
    const terminal = pty.spawn(cmd, ['/d', '/c', 'echo hi'], { cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
    terminal.onData(() => {});
    await new Promise((resolve) => terminal.onExit(resolve));
    if (mode === 'pty-tidy') host.tidyAfterExit(terminal);
  } else if (mode === 'pty-kill') {
    const terminal = pty.spawn(cmd, ['/d', '/c', 'ping -n 30 127.0.0.1'], { cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
    terminal.onData(() => {});
    let ended = false;
    const exited = new Promise((resolve) =>
      terminal.onExit(() => {
        ended = true;
        host.tidyAfterExit(terminal);
        resolve();
      }),
    );
    await sleep(300);
    host.endTree(terminal, false, () => ended);
    await exited;
  } else if (mode === 'pipe-worker' || mode === 'pipe-worker-exit') {
    const net = await import('node:net');
    const tag = `ludyn-handle-test-${process.pid}-${(once.k = (once.k ?? 0) + 1)}`;
    const first = '\\\\.\\pipe\\' + `${tag}-a`;
    const second = '\\\\.\\pipe\\' + `${tag}-b`;
    const server = net.createServer((socket) => socket.write('x'));
    await new Promise((resolve) => server.listen(first, resolve));
    const code = `const net = require('node:net'); const { parentPort, workerData } = require('node:worker_threads');
      const a = new net.Socket(); a.connect(workerData.first, () => {
        a.on('error', () => {}); const s = net.createServer((w) => { w.on('error', () => {}); a.pipe(w); }); s.listen(workerData.second, () => parentPort.postMessage('ready'));
        parentPort.on('message', (m) => { if (m === 'close') { a.destroy(); s.close(); parentPort.close(); } });
      });`;
    const worker = new Worker(code, { eval: true, workerData: { first, second } });
    await new Promise((resolve) => worker.once('message', resolve));
    const client = net.connect(second);
    await new Promise((resolve) => client.once('connect', resolve));
    client.destroy();
    if (mode === 'pipe-worker') {
      await sleep(1000);
      await worker.terminate();
    } else {
      worker.postMessage('close');
      await new Promise((resolve) => worker.once('exit', resolve));
    }
    await new Promise((resolve) => server.close(resolve));
  } else if (mode === 'pty-close-first') {
    const terminal = pty.spawn(cmd, ['/d', '/c', 'ping -n 30 127.0.0.1'], { cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
    terminal.onData(() => {});
    const exited = new Promise((resolve) => terminal.onExit(() => { host.tidyAfterExit(terminal); resolve(); }));
    await sleep(300);
    const agent = terminal._agent;
    agent._ptyNative.kill(agent._pty, agent._useConptyDll);
    await exited;
  } else if (mode === 'pty-dll') {
    const terminal = pty.spawn(cmd, ['/d', '/c', 'echo hi'], { cols: 80, rows: 24, cwd: process.cwd(), env: process.env, useConptyDll: true });
    terminal.onData(() => {});
    await new Promise((resolve) => terminal.onExit(resolve));
    host.tidyAfterExit(terminal);
  } else if (mode === 'pty-taskkill-close') {
    const { spawnSync } = await import('node:child_process');
    const terminal = pty.spawn(cmd, ['/d', '/c', 'ping -n 30 127.0.0.1'], { cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
    terminal.onData(() => {});
    const exited = new Promise((resolve) => terminal.onExit(resolve));
    await sleep(300);
    spawnSync('taskkill', ['/PID', String(terminal.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    host.tidyAfterExit(terminal);
    await exited;
  } else if (mode === 'host') {
    const hosted = (once.host ??= new host.NodePtyHost());
    const byItself = (once.n = (once.n ?? 0) + 1) % 2 === 1;
    const terminal = hosted.spawn({ file: cmd, args: byItself ? '/d /c "echo hi"' : '/d /c "ping -n 30 127.0.0.1"', columns: 80, rows: 24, cwd: process.cwd(), env: process.env });
    terminal.onData(() => {});
    const exited = new Promise((resolve) => terminal.onExit(resolve));
    if (!byItself) {
      await sleep(300);
      terminal.kill();
    }
    await exited;
  } else {
    throw new Error(`unknown mode ${mode}`);
  }
}

await once(); // the first one loads what is loaded once (modules, the console-list helper's code, thread pools)
await settle();
const before = handles();
for (let index = 0; index < count; index++) await once();
await settle();
const after = handles();
await sleep(5000);
await settle();
const later = handles();
const conhosts = execFileSync('powershell', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid}" | Where-Object { $_.Name -match 'conhost|OpenConsole' }).Count`], { encoding: 'utf8' }).trim();
console.log(`${mode}: active resources at the end: ${JSON.stringify(process.getActiveResourcesInfo().filter((name) => name !== "TTYWrap"))}`);
console.log(`${mode}: console hosts still running under this process: ${conhosts}`);
console.log(`${mode}: ${count} times; handles ${before} -> ${after} (${((after - before) / count).toFixed(2)} each), ${later} 5 s later (${((later - before) / count).toFixed(2)} each)`);
process.exit(0);

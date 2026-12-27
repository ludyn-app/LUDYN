import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

// A terminal whose program ended by itself is tidied up, so a Node process using LUDYN's terminal host exits on its
// own, and the tidy-up sends nothing to any process ID.

const host = pathToFileURL(path.resolve(import.meta.dirname, '..', '..', 'src', 'main', 'pty-host.ts')).href;

/** Runs a script in a child Node process that watches fork and process.kill; resolves when it exits by itself. */
async function runWatched(body: string, limitMs = 40_000, onOutput: (out: string, child: ChildProcess) => void = () => {}): Promise<{ out: string; timedOut: boolean; ms: number }> {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'pty-exit-'));
  const script = path.join(folder, 'run.mjs');
  writeFileSync(
    script,
    `import childProcess from 'node:child_process';
let forks = 0;
let kills = 0;
const fork = childProcess.fork;
childProcess.fork = (...args) => { forks++; return fork(...args); };
const kill = process.kill;
process.kill = (...args) => { kills++; return kill.apply(process, args); };
const host = await import(${JSON.stringify(host)});
const started = Date.now();
process.on('exit', () => console.log('forks ' + forks + ' kills ' + kills + ' exit-at ' + (Date.now() - started)));
${body}
`,
  );
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script], { windowsHide: true });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      out += chunk;
      onOutput(out, child);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => (out += chunk));
    const limit = setTimeout(() => {
      child.kill();
      resolve({ out, timedOut: true, ms: Date.now() - started });
    }, limitMs);
    child.on('close', () => {
      clearTimeout(limit);
      resolve({ out, timedOut: false, ms: Date.now() - started });
    });
  });
}

// A terminal whose program keeps running until it is ended.
const longRunning = JSON.stringify({ file: process.env['ComSpec'], args: ['/c', 'ping -n 30 127.0.0.1'], columns: 80, rows: 20 }).replace(/}$/, ', cwd: process.cwd(), env: process.env }');

test('ending a running terminal (the user ends it): taskkill while it runs, then handles only; no helper, no process.kill', async () => {
  const result = await runWatched(`
const terminal = new host.NodePtyHost().spawn(${longRunning});
terminal.onData(() => {});
terminal.onExit((code) => console.log('exit ' + code));
setTimeout(() => terminal.kill(), 1500);
`);
  assert.equal(result.timedOut, false, `did not exit by itself:
${result.out}`);
  assert.match(result.out, /exit /);
  assert.match(result.out, /forks 0 kills 0/, result.out);
  assert.doesNotMatch(result.out, /AttachConsole/);
});

test('after taskkill, if no exit comes within the wait, the handle-only tidy-up runs anyway, never node-pty kill()', async () => {
  const result = await runWatched(`
const { createRequire } = await import('node:module');
const pty = createRequire(${JSON.stringify(path.resolve(import.meta.dirname, '..', '..', 'package.json'))})('node-pty');
const terminal = pty.spawn(process.env.ComSpec, ['/c', 'ping -n 30 127.0.0.1'], { cols: 80, rows: 20, cwd: process.cwd(), env: process.env });
terminal.onData(() => {});
let killed = 0;
terminal.kill = () => { killed++; };
const asked = Date.now();
// "ended" never turns true here, as if the exit never came.
setTimeout(() => host.endTree(terminal, false, () => false, (t) => { console.log('tidy after ' + (Date.now() - asked) + ' ms; node-pty kill calls ' + killed); host.tidyAfterExit(t); }), 1000);
`);
  assert.equal(result.timedOut, false, result.out);
  const tidy = /tidy after (\d+) ms; node-pty kill calls (\d+)/.exec(result.out);
  assert.ok(tidy, result.out);
  assert.ok(Number(tidy[1]) >= 3000, `waited ${tidy[1]} ms`);
  assert.equal(tidy[2], '0');
  assert.match(result.out, /forks 0 kills 0/, result.out);
});

interface Program {
  pid: number;
  parent: number;
  name: string;
  started: string;
}

/** Every program now running. A process ID alone says nothing: Windows gives it to another program once it is free. */
function programs(): Program[] {
  const list = execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | ForEach-Object { '{0}|{1}|{2}|{3:o}' -f $_.ProcessId, $_.ParentProcessId, $_.Name, $_.CreationDate }"], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return list
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [pid, parent, name, started] = line.split('|');
      return { pid: Number(pid), parent: Number(parent), name: name ?? '', started: started ?? '' };
    });
}
const same = (one: Program, other: Program) => one.pid === other.pid && one.name === other.name && one.started === other.started;

test('quitting (killAll) with three running terminals: nothing waits for an exit, nothing is left, no helper, no process.kill', async () => {
  // It goes on only once this test has seen which programs run in its terminals.
  let before: Program[] = [];
  const result = await runWatched(
    `
const ptyHost = new host.NodePtyHost();
const terminals = [1, 2, 3].map(() => ptyHost.spawn(${longRunning}));
for (const terminal of terminals) terminal.onData(() => {});
setTimeout(() => console.log('pids ' + ptyHost.runningPids().join(',') + ' seen-by-now'), 1500);
process.stdin.once('data', () => {
  process.stdin.destroy();
  const asked = Date.now();
  ptyHost.killAll();
  console.log('killAll took ' + (Date.now() - asked) + ' ms');
});
`,
    40_000,
    (out, child) => {
      const pids = /pids ([\d,]+) seen-by-now/.exec(out)?.[1]?.split(',').map(Number);
      if (!pids || before.length > 0) return;
      const all = programs();
      // The terminals' programs and everything they started, each by its ID, its name and when it started. A program
      // that is older than the one with its parent's ID was started by an earlier holder of that ID: not ours.
      const ours = new Set(pids);
      const startOf = new Map(all.map((one) => [one.pid, one.started]));
      for (let found = true; found; ) {
        found = false;
        for (const one of all) if (ours.has(one.parent) && !ours.has(one.pid) && one.started >= (startOf.get(one.parent) ?? '')) found = Boolean(ours.add(one.pid));
      }
      before = all.filter((one) => ours.has(one.pid));
      child.stdin?.write('go\n');
    },
  );
  assert.equal(result.timedOut, false, `did not exit by itself:
${result.out}`);
  assert.match(result.out, /forks 0 kills 0/, result.out);
  const took = Number(/killAll took (\d+) ms/.exec(result.out)?.[1]);
  console.log(`killAll took ${took} ms; the process exited ${/exit-at (\d+)/.exec(result.out)?.[1]} ms after start`);
  assert.ok(took < 10_000, `killAll took ${took} ms`);
  // Three command prompts and the ping each runs: none of them is still there.
  assert.equal(before.filter((one) => /^cmd\.exe$/i.test(one.name)).length, 3, JSON.stringify(before));
  assert.equal(before.filter((one) => /^ping\.exe$/i.test(one.name)).length, 3, JSON.stringify(before));
  const after = programs();
  const left = before.filter((one) => after.some((now) => same(one, now)));
  const reused = before.flatMap((one) => after.filter((now) => now.pid === one.pid && !same(one, now)));
  if (reused.length > 0) console.log(`process IDs that belong to other programs now: ${JSON.stringify(reused)}`);
  assert.deepEqual(left, [], 'still running after LUDYN ended them');
});

test('after the program ends by itself, the process exits on its own; no console-list helper, no process.kill', async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'pty-exit-'));
  const script = path.join(folder, 'run.mjs');
  writeFileSync(
    script,
    `import childProcess from 'node:child_process';
let forks = 0;
let kills = 0;
const fork = childProcess.fork;
childProcess.fork = (...args) => { forks++; return fork(...args); };
const kill = process.kill;
process.kill = (...args) => { kills++; return kill.apply(process, args); };
const { NodePtyHost } = await import(${JSON.stringify(host)});
const terminal = new NodePtyHost().spawn({ file: process.env.ComSpec, args: ['/c', 'echo hi'], columns: 80, rows: 20, cwd: process.cwd(), env: process.env });
terminal.onData(() => {});
terminal.onExit((code) => console.log('exit ' + code));
process.on('exit', () => console.log('forks ' + forks + ' kills ' + kills));
`,
  );
  const started = Date.now();
  const result = await new Promise<{ code: number | null; out: string; timedOut: boolean }>((resolve) => {
    const child = spawn(process.execPath, [script], { windowsHide: true });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (out += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (out += chunk));
    // A generous limit only to fail the test instead of hanging it; the process should end in a few seconds.
    const limit = setTimeout(() => {
      child.kill();
      resolve({ code: null, out, timedOut: true });
    }, 30_000);
    child.on('close', (code) => {
      clearTimeout(limit);
      resolve({ code, out, timedOut: false });
    });
  });
  assert.equal(result.timedOut, false, `the process did not exit by itself:\n${result.out}`);
  assert.match(result.out, /exit 0/);
  assert.match(result.out, /forks 0 kills 0/, 'the tidy-up attached to no process ID and signalled none');
  assert.ok(Date.now() - started < 15_000, `took ${Date.now() - started} ms`);
});

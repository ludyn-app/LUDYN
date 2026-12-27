// Measures the desk pet's full-screen watch on its own, before any screen uses it: whether it answers right, and what
// its PowerShell child costs in CPU and memory. Reports only.
//
//   node scripts/diagnostics/fullscreen-watch.mjs
//
// 1. Correctness, on a window this script opens itself: a nearly invisible window covering the primary screen that never
//    takes the keyboard or the mouse (fullscreen-window/main.cjs). The watch is pointed at that window's handle; it must
//    say "full" while the window covers the screen and "not" once it is moved to a corner. The window in front (what the
//    user is using) is not touched; what the watch says about it is printed, not checked.
// 2. Cost: the child's processor time and memory over 60 s, asked once at the start and once at the end (two separate
//    Get-Process calls, not counted), at the default interval of 2 s.
// Ends only what it started: its own watch child (by its process id, with its tree) and its own window.

import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PowerShellFullscreenWatch } from '../../src/main/fullscreen-watch.ts';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lines = [];
const say = (line) => {
  lines.push(line);
  console.log(line);
};
/** Processor time (ms) and memory (bytes) of one process, asked through a separate Get-Process call. */
const usage = (pid) => {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p = Get-Process -Id ${pid}; "$([int64]$p.TotalProcessorTime.TotalMilliseconds) $($p.WorkingSet64) $($p.PrivateMemorySize64)"`], { encoding: 'utf8', windowsHide: true }).trim();
  const [cpu, working, privateBytes] = out.split(/\s+/).map(Number);
  return { cpu, working, privateBytes };
};
const until = async (read, what, timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (read()) return Date.now();
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
};

// ---- 1. correctness on a window of our own --------------------------------------------------------
const electronPath = createRequire(import.meta.url)('electron');
const windowApp = spawn(electronPath, [path.join(import.meta.dirname, "fullscreen-window", "main.cjs")], { stdio: ["ignore", "pipe", "ignore"], windowsHide: false });
let shrunkAt = 0;
const handle = await new Promise((resolve, reject) => {
  let text = '';
  windowApp.stdout.setEncoding('utf8');
  windowApp.stdout.on('data', (chunk) => {
    text += chunk;
    if (!shrunkAt && text.includes('shrunk')) shrunkAt = Date.now();
    const found = /handle (\d+)/.exec(text);
    if (found) resolve(BigInt(found[1]));
  });
  windowApp.on('exit', () => reject(new Error('the test window ended before it showed')));
  setTimeout(() => reject(new Error('no window handle within 20 s')), 20_000);
});
let answers = [];
const onWindow = new PowerShellFullscreenWatch({ intervalMs: 500, windowHandle: handle });
const startedAt = Date.now();
onWindow.start((full) => answers.push({ full, at: Date.now() - startedAt }));
await until(() => answers.length > 0, 'the first answer', 20_000);
say('1. Correctness (a window of this script\'s own, 1% opaque, never activated)');
say(`- covering the primary screen: first answer "${answers[0].full ? 'full' : 'not'}" (${onWindow.reason}) after ${answers[0].at} ms (PowerShell start included)`);
const coveredOk = answers[0].full === true;
// The window shrinks to a corner by itself after 4 s: from then the answer must turn to "not".
await until(() => shrunkAt > 0, 'the window to shrink', 15_000);
await until(() => answers.some((answer) => !answer.full), 'the answer after the window shrank', 10_000).catch(() => undefined);
const after = answers.find((answer) => !answer.full);
say(`- shrunk to 200×200 in a corner: answer "not" (${onWindow.reason}) ${after ? `${after.at - (shrunkAt - startedAt)} ms later (interval 500 ms)` : 'never came within 10 s'}`);
onWindow.stop();
const foreground = new PowerShellFullscreenWatch({ intervalMs: 500 });
let frontAnswer = null;
foreground.start((full) => (frontAnswer = full));
await until(() => frontAnswer !== null, 'an answer about the window in front', 20_000).catch(() => undefined);
foreground.stop();
say(`- the window in front (the user's; printed, not checked): "${frontAnswer === null ? 'no answer' : frontAnswer ? 'full' : 'not'}" (${foreground.reason})`);

// ---- 2. cost over 60 s at the default interval ------------------------------------------------------
let pid = 0;
const watch = new PowerShellFullscreenWatch({ onStarted: (started) => (pid = started) });
let first = null;
watch.start((full) => (first ??= full));
await until(() => first !== null, 'the first answer', 20_000);
await sleep(3000);
const begin = usage(pid);
const beganAt = Date.now();
await sleep(60_000);
const end = usage(pid);
const seconds = (Date.now() - beganAt) / 1000;
watch.stop();
const cpuOneCore = ((end.cpu - begin.cpu) / 1000 / seconds) * 100;
say('');
say(`2. Cost of the PowerShell child, interval 2000 ms, over ${seconds.toFixed(1)} s (${os.cpus().length} logical processors)`);
say(`- processor time used: ${end.cpu - begin.cpu} ms = ${cpuOneCore.toFixed(2)}% of one processor = ${(cpuOneCore / os.cpus().length).toFixed(3)}% of the whole machine`);
say(`- memory at the end: working set ${(end.working / 1048576).toFixed(1)} MB, private ${(end.privateBytes / 1048576).toFixed(1)} MB (at the start ${(begin.working / 1048576).toFixed(1)} / ${(begin.privateBytes / 1048576).toFixed(1)} MB)`);
await sleep(1500);
let leftOver = true;
try {
  process.kill(pid, 0);
} catch {
  leftOver = false;
}
say(`- after stop(): the child is ${leftOver ? 'STILL RUNNING' : 'gone'}`);
process.exitCode = coveredOk && after && !leftOver ? 0 : 1;

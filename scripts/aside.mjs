// Runs one script of this folder on a Windows desktop of its own: its windows are at their normal place and size, and
// the user neither sees them nor loses the keyboard to them. Nothing in the script changes. (A window put far off the
// screen instead is 16 px wider and 8 px higher than asked after every change of its size.)
//   node scripts/aside.mjs <script> [its own arguments]          e.g. node scripts/aside.mjs smoke-board
//   node scripts/aside.mjs --limit <seconds> <script> [...]      15 minutes when not given, as in smoke-all.mjs
// What it prints is passed on as it comes, and its exit code is this one's. When the time runs out (124), when this is
// stopped or killed, and when the script has ended, every process it started is ended with it. 125: it could not start.
//
// What it is not for:
// - The clipboard is the user's own: every desktop of a session shares one.
// - Nothing can be captured from the screen there, so a script that takes a screen region (smoke.mjs) times out.
// - Windows says "busy" there, as while a full-screen program runs: the desk pet hides itself (smoke-desk-pet.mjs).
// - A test that needs the focus inside LUDYN's own window runs there (smoke-focus, smoke-ink-focus and smoke-design
//   passed). Whether one that must be in front of the user's other programs can be trusted there is not known: there
//   are no other programs on that desktop.
// - One Electron test at a time still holds: they share the processors, and some share a port.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const LIMIT_S = 15 * 60;

/** One argument as Windows programs read it from a command line. */
const quoted = (text) => (/^[^\s"]+$/.test(text) ? text : `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`);

/** Runs a command on a desktop of its own. Resolves to its exit code. */
export function aside(command, { cwd = root, limitMs = LIMIT_S * 1000, stdio = ['ignore', 'inherit', 'inherit'] } = {}) {
  const desktop = `ludyn-aside-${process.pid}-${randomBytes(4).toString('hex')}`;
  const line = Buffer.from(command.map(quoted).join(' '), 'utf16le').toString('base64');
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'lib', 'aside.ps1'), '-Command', line, '-Folder', cwd, '-Desktop', desktop, '-LimitMs', String(limitMs), '-Parent', String(process.pid)],
    { stdio, windowsHide: true, env: { ...process.env, ASIDE_DESKTOP: desktop } },
  );
  return { child, ended: new Promise((resolve, reject) => child.once('error', reject).once('close', (code) => resolve(code ?? 1))) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const args = process.argv.slice(2);
  let limit = LIMIT_S;
  if (args[0] === '--limit') limit = Number(args.splice(0, 2)[1]);
  const [name, ...rest] = args;
  const file = name && [path.resolve(name), path.join(import.meta.dirname, name), path.join(import.meta.dirname, `${name}.mjs`)].find((one) => /\.mjs$/.test(one) && existsSync(one));
  if (!file || !(limit > 0)) {
    console.error('node scripts/aside.mjs [--limit <seconds>] <script> [its own arguments]');
    process.exit(125);
  }
  const { child, ended } = aside([process.execPath, file, ...rest], { cwd: process.cwd(), limitMs: Math.round(limit * 1000) });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(signal, () => child.kill());
  process.exitCode = await ended;
}

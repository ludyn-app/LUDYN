// Diagnostic, never part of the app: which processes are ended by their process id, and by whom. For the question
// whether LUDYN can end a program that got the id of one that had ended (2026-12-19).
//
//   LUDYN_PID_LOG=<file> node --import ./scripts/diagnostics/pid-watch.mjs --test ...    in every test file's process
//   node scripts/diagnostics/pid-watch.mjs sample <file>                                  beside it: what each id is
//
// Nothing is looked up before a kill: that would take time and hide what is being looked for. Instead each taskkill is
// written down with its target, and afterwards with every id it says it ended; the sampler keeps name and start time of
// every id, several times a second. Columns, tab separated: time (ms), own id, what, target, more.

import cp from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { isMainThread } from 'node:worker_threads';

const log = process.env['LUDYN_PID_LOG'];
const note = (...columns) => {
  try {
    appendFileSync(log, `${[Date.now(), process.pid, ...columns].join('\t')}\n`);
  } catch {
    // Only a diagnostic.
  }
};

if (process.argv[2] === 'sample' && process.argv[3]) sample(process.argv[3]);
else if (log && isMainThread) watch();

function watch() {
  const file = process.argv.find((arg) => /\.test\.ts$/.test(arg));
  if (!file) return; // The runner itself.
  note('file', path.basename(file));
  process.on('exit', (code) => note('file-exit', code, path.basename(file)));
  const isTaskkill = (command) => /(^|[\\/])taskkill(\.exe)?$/i.test(String(command));
  const target = (args) => args[args.indexOf('/PID') + 1];
  // One line for each process ended: its id, then its parent's. The parent is only named, not ended.
  const ids = (text) => String(text ?? '').split('\n').map((line) => line.match(/\d+/g)).filter(Boolean).map(([id, parent]) => `${id}${parent ? ` (child of ${parent})` : ''}`).join(', ');
  const from = () => (new Error().stack ?? '').split('\n').slice(3).map((line) => line.match(/([\w-]+\.ts):(\d+)/)?.[0]).filter(Boolean).slice(0, 3).join(' < ');
  const { spawn, execFile, spawnSync } = cp;
  cp.spawn = function (command, args, options) {
    if (!isTaskkill(command)) return spawn.apply(this, arguments);
    note('taskkill', target(args), from());
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk.toString('latin1')));
    child.stderr.on('data', () => {});
    child.on('close', (code) => note('taskkill-done', target(args), `code ${code}`, `ended ${ids(out)}`));
    return child;
  };
  cp.execFile = function (command, args, options, done) {
    if (!isTaskkill(command)) return execFile.apply(this, arguments);
    note('taskkill', target(args), from());
    return execFile(command, args, options, (error, stdout, stderr) => {
      note('taskkill-done', target(args), `code ${error ? error.code : 0}`, `ended ${ids(stdout)}`);
      done?.(error, stdout, stderr);
    });
  };
  cp.spawnSync = function (command, args, options) {
    if (!isTaskkill(command)) return spawnSync.apply(this, arguments);
    note('taskkill', target(args), from());
    const result = spawnSync(command, args, { ...options, stdio: 'pipe' });
    note('taskkill-done', target(args), `code ${result.status}`, `ended ${ids(result.stdout?.toString('latin1'))}`);
    return result;
  };
  syncBuiltinESMExports();
  const { kill } = process;
  process.kill = function (pid, signal) {
    if (signal !== 0) note('process.kill', pid, String(signal ?? 'SIGTERM'), from());
    return kill.call(process, pid, signal);
  };
  const childKill = cp.ChildProcess.prototype.kill;
  cp.ChildProcess.prototype.kill = function (signal) {
    note('child.kill', this.pid, `by handle, ${this.exitCode === null && this.signalCode === null ? 'running' : 'already ended'}`, from());
    return childKill.call(this, signal);
  };
}

/** Writes a line when an id appears (name, start time) and when it is gone, until a file named <file>.stop is there. */
function sample(file) {
  const script = `
$known = @{}
while (-not (Test-Path -LiteralPath '${path.resolve(file).replaceAll("'", "''")}.stop')) {
  $now = [DateTimeOffset]::Now.ToUnixTimeMilliseconds(); $seen = @{}; $lines = New-Object System.Collections.Generic.List[string]
  foreach ($p in [System.Diagnostics.Process]::GetProcesses()) {
    $start = 0; try { $start = [DateTimeOffset]::new($p.StartTime).ToUnixTimeMilliseconds() } catch {}
    $key = "$($p.Id)\`t$($p.ProcessName)\`t$start"; $seen[$key] = 1
    if (-not $known.ContainsKey($key)) { $known[$key] = 1; $lines.Add("$now\`tis\`t$key") }
    $p.Dispose()
  }
  foreach ($key in @($known.Keys)) { if (-not $seen.ContainsKey($key)) { $known.Remove($key); $lines.Add("$now\`tgone\`t$key") } }
  if ($lines.Count) { [IO.File]::AppendAllLines('${path.resolve(file).replaceAll("'", "''")}', $lines) }
  Start-Sleep -Milliseconds 200
}`;
  const child = cp.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'inherit', windowsHide: true });
  child.on('exit', (code) => process.exit(code ?? 0));
}

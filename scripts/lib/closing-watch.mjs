// What closing LUDYN did in a smoke (once, the main process was still there 5 minutes after everything of LUDYN's had
// ended). Every app.close() is written down, step by step with its time, in %TEMP%/ludyn-closings/log.txt. One that
// takes longer than HANG_MS is looked at before anything is ended: the open handles, the child processes and the
// windows, the main process's threads and modules, and LUDYN's own closing log go to a file of their own there; then
// the processes of this run are ended and the smoke fails, whatever it does next.

import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// LUDYN's own closing is done within about 20 s at the most (15 s for the roster, then core is ended).
const HANG_MS = 60_000;
const folder = path.join(os.tmpdir(), 'ludyn-closings');
const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('no answer'), ms))]);

const LOOK = `param($main, $one)
$all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,CreationDate)
$ids = @([int]$main); do { $n = $ids.Count; $ids += @($all | ? { $ids -contains [int]$_.ParentProcessId -and $ids -notcontains [int]$_.ProcessId } | % { [int]$_.ProcessId }) } while ($ids.Count -gt $n)
foreach ($p in $all | ? { $ids -contains [int]$_.ProcessId }) {
  $g = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
  $kind = [regex]::Match([string]$p.CommandLine, '--type=\\S+( --utility-sub-type=\\S+)?').Value
  '{0} parent={1} {2} {3} threads={4} handles={5} cpu={6}' -f $p.ProcessId, $p.ParentProcessId, $p.Name, $kind, $g.Threads.Count, $g.HandleCount, $g.CPU
}
# Electron may have been started through cmd.exe: LUDYN's main process is the electron.exe without a --type.
$own = $all | ? { $ids -contains [int]$_.ProcessId -and $_.Name -ne 'cmd.exe' -and [string]$_.CommandLine -notlike '*--type=*' -and (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).Modules.Count -gt 60 } | Sort-Object CreationDate | Select-Object -First 1
$m = if ($own) { Get-Process -Id $own.ProcessId -ErrorAction SilentlyContinue }
if ($m) {
  'main process: {0} {1}' -f $m.Id, $m.ProcessName
  'threads: ' + (($m.Threads | % { '{0}:{1}/{2}' -f $_.Id, $_.ThreadState, $(if ($_.ThreadState -eq 'Wait') { $_.WaitReason })}) -join '; ')
  'modules: ' + (($m.Modules | % { '{0}@{1:x}+{2:x}' -f $_.ModuleName, $_.BaseAddress.ToInt64(), $_.ModuleMemorySize }) -join ' ')
}`;

function lookAt(pid) {
  mkdirSync(folder, { recursive: true });
  const script = path.join(folder, 'look.ps1');
  writeFileSync(script, LOOK);
  const { stdout, stderr } = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, String(pid)], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
  return `${stdout ?? ''}${stderr ?? ''}`.trim();
}

/** LUDYN's lines of this run in its own closing log (names of steps and times only). */
function ownLog(args) {
  const profile = (args ?? []).find((arg) => String(arg).startsWith('--profile='))?.slice('--profile='.length);
  try {
    const lines = readFileSync(path.join(profile, 'state', 'closing-log.txt'), 'utf8').trim().split('\n');
    return lines.slice(lines.findLastIndex((line) => line.endsWith('main: started')));
  } catch {
    return ['(none)'];
  }
}

/** @param {number} hangMs only for checking this file itself */
export async function watchClosing(app, args, hangMs = HANG_MS) {
  const child = app.process();
  const name = path.basename(process.argv[1] ?? 'smoke', '.mjs');
  const steps = [];
  let asked = 0;
  const step = (text) => steps.push(`${asked ? `+${Date.now() - asked} ms` : 'before'} ${text}`);
  let said = '';
  const hear = (chunk) => (said = (said + chunk).slice(-8000));
  child.stdout?.on('data', hear);
  child.stderr?.on('data', hear);
  child.once('exit', (code, signal) => step(`the main process ended (${code ?? signal})`));
  const watched = (page) => page.once('close', () => step('a window closed'));
  app.windows().forEach(watched);
  app.on('window', watched);
  // The last thing the main process does that can still be written down: what is open just before it ends.
  await within(
    app
      .evaluate(({ app: electronApp, BrowserWindow }) => {
        const open = () => ({ handles: process.getActiveResourcesInfo(), windows: BrowserWindow.getAllWindows().map((one) => one.id), processes: electronApp.getAppMetrics().map((one) => `${one.pid} ${one.type} ${one.serviceName ?? ''}`.trim()) });
        for (const name of ['before-quit', 'will-quit', 'quit']) electronApp.on(name, () => console.log(`[closing-watch] ${name} ${JSON.stringify(open())}`));
        process.on('exit', (code) => console.log(`[closing-watch] exit ${code} ${JSON.stringify(process.getActiveResourcesInfo())}`));
      })
      .catch(() => undefined),
    5000,
  );

  const close = app.close.bind(app);
  let closing = null;
  app.close = () => (closing ??= closeOnce());
  async function closeOnce() {
    asked = Date.now();
    step('asked to close');
    let timer;
    const ended = close().then(() => 'closed');
    const outcome = await Promise.race([ended, new Promise((resolve) => (timer = setTimeout(() => resolve('hang'), hangMs)))]);
    clearTimeout(timer);
    step(outcome === 'closed' ? 'closed' : 'still there');
    mkdirSync(folder, { recursive: true });
    appendFileSync(path.join(folder, 'log.txt'), `${new Date().toISOString()} ${name} pid ${child.pid}: ${steps.join('; ')}\n`);
    if (outcome === 'closed') return;
    // Before anything is ended. What the process itself still answers first, then what Windows says of it.
    const answered = await within(app.evaluate(({ BrowserWindow }) => JSON.stringify({ handles: process.getActiveResourcesInfo(), windows: BrowserWindow.getAllWindows().map((one) => ({ id: one.id, shown: one.isVisible() })) })).catch((error) => `no: ${String(error).split('\n')[0]}`), 3000);
    const file = path.join(folder, `${name}-${Date.now()}.txt`);
    const text = [`${name}: LUDYN was still there ${hangMs} ms after it was asked to close`, '', ...steps, '', `the main process answers: ${answered}`, '', "LUDYN's own closing log:", ...ownLog(args), '', 'processes of this run, then the main one (threads: id:state/why; modules: name@base+size):', lookAt(child.pid), '', 'what the main process printed last:', said].join('\n');
    writeFileSync(file, text);
    console.error(`\n[closing-watch] ${text}\n[closing-watch] kept in ${file}`);
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    // The smoke fails, also when it catches this error.
    process.on('exit', () => (process.exitCode = process.exitCode || 1));
    throw new Error(`LUDYN did not close within ${hangMs} ms; what it looked like: ${file}`);
  }
}

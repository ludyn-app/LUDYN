// Every smoke, one after another (every delivery runs all of them). Prints each one's result, how long it took and
// the CPU load just before it, and keeps each one's whole output.
//   node scripts/smoke-all.mjs [--out <folder>]
// smoke-p2.mjs is not run on its own: it is a part of smoke.mjs and does nothing alone. Nothing is retried and no time
// limit is changed; a run that failed under load is recorded as it is. Each smoke has 15 minutes at most (there was no
// limit at all and one smoke once waited 3.5 hours; the longest smoke in the saved runs takes about 5 minutes). One
// that runs out is recorded as 逾時 (timed out): the scene is printed (its processes and their windows, its last lines),
// its node and Electron processes are ended, and the next smoke starts.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { waitForNoElectronTests } from './electron-busy.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { out: { type: 'string' } } });
const out = path.resolve(root, options.out ?? path.join(os.tmpdir(), `ludyn-smoke-all-${Date.now()}`));
mkdirSync(out, { recursive: true });
const PART_OF_ANOTHER = new Set(['smoke-p2.mjs']);
const smokes = readdirSync(path.join(root, 'scripts'))
  .filter((name) => /^smoke(-[\w-]+)?\.mjs$/.test(name) && name !== 'smoke-all.mjs' && !PART_OF_ANOTHER.has(name))
  .sort();
// Saved outputs never carry the user's account name (folder paths under the user's home).
const user = os.userInfo().username;
const mask = (text) => (user ? text.split(user).join('<user>') : text);

function cpuLoad() {
  const result = spawnSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average'], { encoding: 'utf8', timeout: 10_000 });
  return result.stdout?.trim() ? `${result.stdout.trim()}%` : '?';
}

const SMOKE_LIMIT_MS = 15 * 60_000;

/**
 * What a timed-out smoke left on the machine: every process under it (name, start time, the start of its command line)
 * and each top-level window those processes own (title, shown, minimized, in front). Read before anything is ended.
 */
function sceneOf(pid) {
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -Namespace LudynSmoke -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();'
$all = Get-CimInstance Win32_Process
$tree = @(${pid}); $more = $true
while ($more) { $more = $false; foreach ($p in $all) { if ($tree -contains $p.ParentProcessId -and -not ($tree -contains $p.ProcessId)) { $tree += $p.ProcessId; $more = $true } } }
$front = [LudynSmoke.Win]::GetForegroundWindow()
foreach ($p in $all | Where-Object { $tree -contains $_.ProcessId }) {
  $cmd = if ($p.CommandLine) { $p.CommandLine.Substring(0, [Math]::Min(140, $p.CommandLine.Length)) } else { '' }
  "  process $($p.ProcessId) $($p.Name) started $($p.CreationDate.ToString('HH:mm:ss')): $cmd"
  $g = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
  if ($g -and $g.MainWindowHandle -ne 0) { $h = $g.MainWindowHandle; "    window '$($g.MainWindowTitle)': shown $([LudynSmoke.Win]::IsWindowVisible($h)), minimized $([LudynSmoke.Win]::IsIconic($h)), in front $($h -eq $front)" }
}
$fg = Get-Process | Where-Object { $_.MainWindowHandle -eq $front } | Select-Object -First 1
"  in front of everything: $(if ($fg) { "$($fg.ProcessName) '$($fg.MainWindowTitle)'" } else { '(not known)' })"
`;
  const result = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 30_000 });
  return (result.stdout ?? '').trimEnd().replace(/^\s*\n/, '') || `  could not be read: ${(result.stderr ?? String(result.error ?? '')).trim().split('\n')[0]}`;
}

function run(name) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join('scripts', name)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    let timedOut = false;
    child.stdout.on('data', (chunk) => (text += chunk));
    child.stderr.on('data', (chunk) => (text += chunk));
    const limit = setTimeout(() => {
      timedOut = true;
      const last = text.split(/\r?\n/).filter(Boolean).slice(-15).map((line) => `  | ${line}`).join('\n');
      text += `\n[smoke-all] 逾時 (timed out): no end within ${SMOKE_LIMIT_MS / 60_000} minutes; the scene before its processes are ended:\n${sceneOf(child.pid)}\n  its last lines:\n${last}\n`;
      // The whole tree: the smoke's node and every Electron process it started.
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8', timeout: 30_000 });
    }, SMOKE_LIMIT_MS);
    child.on('close', (code) => {
      clearTimeout(limit);
      resolve({ code: timedOut ? 'timeout' : code, text });
    });
  });
}

// Not while another Electron test runs: they would take the foreground from each other.
await waitForNoElectronTests();

const rows = [];
const began = Date.now();
console.log(`${smokes.length} smokes, outputs in ${mask(out)}`);
for (const name of smokes) {
  const load = cpuLoad();
  const start = Date.now();
  const { code, text } = await run(name);
  const seconds = Math.round((Date.now() - start) / 1000);
  writeFileSync(path.join(out, name.replace(/\.mjs$/, '.txt')), mask(text));
  const lines = text.split(/\r?\n/).filter(Boolean);
  const summary = code === 'timeout' ? `逾時 (timed out) after ${SMOKE_LIMIT_MS / 60_000} minutes; scene in its output` : [...lines].reverse().find((line) => /checks passed|passed:|FAILED|Smoke test passed|No contrast|^SKIPPED/i.test(line)) ?? lines.at(-1) ?? '';
  // A smoke that needs the development build says SKIPPED on the formal one (scripts/lib/build-kind.mjs): neither
  // passed nor failed.
  const skipped = code === 0 && lines.some((line) => line.startsWith('SKIPPED on the formal build'));
  // One step skipped inside a smoke that ran: the smoke counts by its other steps, and the step is listed.
  const steps = lines.filter((line) => line.startsWith('STEP SKIPPED on the formal build'));
  const row = `${skipped ? 'skip' : code === 0 ? 'pass' : code === 'timeout' ? '逾時' : 'FAIL'}  ${name.padEnd(24)} ${String(seconds).padStart(4)} s  load before ${load.padStart(4)}  ${mask(summary.trim()).slice(0, 110)}${steps.map((line) => `
      ${mask(line)}`).join('')}`;
  rows.push({ name, code, skipped, steps: steps.length, row });
  console.log(row);
}
const failed = rows.filter((row) => row.code !== 0);
const total = Math.round((Date.now() - began) / 1000);
const stepped = rows.filter((row) => row.code === 0 && !row.skipped && row.steps > 0);
const skips = rows.filter((row) => row.skipped);
const end = `\n${rows.length - failed.length - skips.length} of ${rows.length} passed in ${total} s${skips.length ? `; skipped whole (development build only): ${skips.map((row) => row.name).join(', ')}` : ''}${stepped.length ? `; passed with a step skipped (development build only): ${stepped.map((row) => row.name).join(', ')}` : ''}${failed.length ? `; failed: ${failed.map((row) => `${row.name}${row.code === 'timeout' ? ' (逾時)' : ''}`).join(', ')}` : ''}`;
console.log(end);
writeFileSync(path.join(out, 'summary.txt'), `${rows.map((row) => row.row).join('\n')}\n${end}\n`);
process.exit(failed.length ? 1 : 0);

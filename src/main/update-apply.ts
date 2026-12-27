import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Swapping LUDYN's files for an update. LUDYN closes as it always does; a small PowerShell program (Windows' own,
// nothing added) then:
//   1. waits for that one LUDYN process to end, by its process id only (no program names, nothing is ended);
//   2. unpacks the update (Windows' own tar.exe) next to the install's resources, swaps the two folders, keeps the old;
//   3. starts LUDYN again and waits up to 90 s for the new version to say it started (a file in the profile); then the
//      old folder is removed; if it never says so, the old folder is put back and the version before is started.
// It only ever touches the resources folders of the install it was given, which must hold the LUDYN program itself.

export interface ApplyPlan {
  /** The LUDYN process to wait for (this one). */
  pid: number;
  /** The install folder (where the program is). */
  installDir: string;
  /** The program, inside installDir. */
  exe: string;
  /** Arguments to start it with again (the profile, say). */
  args: string[];
  /** The checked update file. */
  zip: string;
  /** The file the new version writes once it has started. */
  marker: string;
  /** Where the program writes what it did (in the profile), for when something goes wrong. */
  log?: string;
  /**
   * Where it writes how it ended, one word, for LUDYN to read at its next start (src/core/update/update.ts):
   * started, rolled-back, no-app, in-use or stuck.
   */
  result?: string;
}

const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

/** The program, as text (tests read it). Refuses a plan whose program is not in the install folder. */
export function applyScript(plan: ApplyPlan): string {
  const install = path.resolve(plan.installDir);
  if (path.dirname(path.resolve(plan.exe)) !== install) throw new Error('The program is not in the install folder.');
  if (!Number.isInteger(plan.pid) || plan.pid <= 0) throw new Error('A process id is needed.');
  const args = plan.args.length > 0 ? `@(${plan.args.map(quote).join(', ')})` : '@()';
  return `$ErrorActionPreference = 'Stop'
$install = ${quote(install)}
$exe = ${quote(path.resolve(plan.exe))}
$zip = ${quote(path.resolve(plan.zip))}
$marker = ${quote(path.resolve(plan.marker))}
$startArgs = ${args}
$log = ${plan.log ? quote(path.resolve(plan.log)) : '$null'}
$result = ${plan.result ? quote(path.resolve(plan.result)) : '$null'}
function Write-Result([string]$outcome) { if ($result) { try { Set-Content -LiteralPath $result -Value $outcome } catch {} } }
function Write-Log([string]$text) { if ($log) { try { Add-Content -LiteralPath $log -Value ((Get-Date).ToUniversalTime().ToString('s') + ' ' + $text) } catch {} } }
$resources = Join-Path $install 'resources'
$new = Join-Path $install 'resources-new'
$old = Join-Path $install 'resources-old'
$failed = Join-Path $install 'resources-failed'
function Start-Ludyn { if ($startArgs.Count -gt 0) { Start-Process -FilePath $exe -ArgumentList $startArgs } else { Start-Process -FilePath $exe } }
# 1. This one LUDYN process, by its id; nothing else is looked for or ended.
Write-Log 'the update program started; waiting for LUDYN (process ${plan.pid}) to close'
Wait-Process -Id ${plan.pid} -ErrorAction SilentlyContinue
Write-Log 'LUDYN closed'
# 2. Unpack next to the resources and swap; the old ones are kept.
if (Test-Path -LiteralPath $new) { Remove-Item -LiteralPath $new -Recurse -Force }
New-Item -ItemType Directory -Path $new | Out-Null
& (Join-Path $env:SystemRoot 'System32\\tar.exe') -xf $zip -C $new
if (-not (Test-Path -LiteralPath (Join-Path $new 'app')) -and -not (Test-Path -LiteralPath (Join-Path $new 'app.asar'))) {
  Write-Log 'the update file holds no app; nothing changed'
  Remove-Item -LiteralPath $new -Recurse -Force
  Write-Result 'no-app'
  Start-Ludyn
  Write-Log 'the old version started again'
  exit 1
}
if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
# A file of the old version can stay open a moment after LUDYN ended (its helper processes closing): tried for 30 s.
$moved = $false
for ($try = 0; $try -lt 60 -and -not $moved; $try++) {
  try { Rename-Item -LiteralPath $resources -NewName 'resources-old'; $moved = $true } catch { Start-Sleep -Milliseconds 500 }
}
if (-not $moved) {
  Write-Log 'the old files stayed in use; nothing changed'
  Remove-Item -LiteralPath $new -Recurse -Force
  Write-Result 'in-use'
  Start-Ludyn
  Write-Log 'the old version started again'
  exit 3
}
Rename-Item -LiteralPath $new -NewName 'resources'
Write-Log 'files swapped; starting the new version'
# 3. Start it and wait for the new version to say it started. The process this program starts is kept (its id and
#    when it started): it is the only one this program may ever end.
$started = $null
$startedAt = $null
try {
  if ($startArgs.Count -gt 0) { $started = Start-Process -FilePath $exe -ArgumentList $startArgs -PassThru } else { $started = Start-Process -FilePath $exe -PassThru }
  $startedAt = $started.StartTime
} catch { Write-Log 'the new version could not be started' }
$deadline = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $deadline -and -not (Test-Path -LiteralPath $marker)) { Start-Sleep -Milliseconds 500 }
if (Test-Path -LiteralPath $marker) {
  Remove-Item -LiteralPath $old -Recurse -Force
  Write-Log 'the new version started; the old files removed'
  Write-Result 'started'
  exit 0
}
# It did not start: back to the old version.
Write-Log 'the new version did not start in 90 s; putting the old one back'
# Still running (stuck, holding the new files): end it, but only if that id is still the very process started above
# (same start time; an id can be given to another program once its process has ended). Nothing else is ended.
if ($started -ne $null -and $startedAt -ne $null) {
  $same = $null
  try { $same = Get-Process -Id $started.Id -ErrorAction Stop } catch { $same = $null }
  if ($same -ne $null -and $same.StartTime -eq $startedAt) {
    Write-Log ('the new version (process ' + $started.Id + ') is still running; ending that one process')
    Stop-Process -Id $started.Id -Force -ErrorAction SilentlyContinue
    Wait-Process -Id $started.Id -Timeout 15 -ErrorAction SilentlyContinue
  } elseif ($same -ne $null) {
    Write-Log ('process ' + $started.Id + ' is now another program; nothing ended')
  }
}
if (Test-Path -LiteralPath $failed) { Remove-Item -LiteralPath $failed -Recurse -Force }
$moved = $false
for ($try = 0; $try -lt 60 -and -not $moved; $try++) {
  try { Rename-Item -LiteralPath $resources -NewName 'resources-failed'; $moved = $true } catch { Start-Sleep -Milliseconds 500 }
}
if (-not $moved) {
  Write-Log 'the new files stayed in use; the old ones are kept in resources-old'
  Write-Result 'stuck'
  exit 4
}
Rename-Item -LiteralPath $old -NewName 'resources'
Write-Log 'the old files put back'
Write-Result 'rolled-back'
Start-Ludyn
Write-Log 'the old version started again'
exit 2
`;
}

/**
 * Starts the program so that it outlives this LUDYN, and resolves once it is on its way (main then closes).
 *
 * Found while testing the swap: PowerShell started with no console at all (Node's `detached`) exits at once without
 * running anything, and one started normally is in the job Node keeps for LUDYN's children, which Windows ends
 * together with LUDYN. So the program is written to a file next to the update, and `cmd /c start /b` starts it in
 * cmd's hidden console; a process cmd starts is outside that job. cmd ends at once; LUDYN waits for that (up to 10 s)
 * before it closes.
 */
export function startApplyHelper(plan: ApplyPlan): Promise<void> {
  const note = (text: string) => {
    if (!plan.log) return;
    try {
      mkdirSync(path.dirname(plan.log), { recursive: true });
      appendFileSync(plan.log, `${new Date().toISOString().slice(0, 19)} ${text}\r\n`);
    } catch {
      // Only a note.
    }
  };
  const file = path.join(path.dirname(path.resolve(plan.marker)), 'apply-update.ps1');
  try {
    // cmd reads these two characters in its own way even inside quotes.
    if (/["%]/.test(file)) throw new Error(`the profile's path has a character cmd cannot take: ${file}`);
    mkdirSync(path.dirname(file), { recursive: true });
    // With a byte order mark, so Windows PowerShell reads the paths as UTF-8.
    writeFileSync(file, `﻿${applyScript(plan).replace(/\r?\n/g, '\r\n')}`);
  } catch (error) {
    note(`the update program could not be written: ${error instanceof Error ? error.message : String(error)}`);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = (text: string) => {
      clearTimeout(timer);
      note(text);
      resolve();
    };
    const timer = setTimeout(() => done('the update program did not say it started within 10 s'), 10_000);
    try {
      const command = `"start "" /b powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${file}""`;
      const child = spawn('cmd.exe', ['/d', '/s', '/c', command], { windowsVerbatimArguments: true, windowsHide: true, stdio: 'ignore' });
      child.on('error', (error) => done(`the update program could not start: ${error.message}`));
      child.on('exit', (code) => done(code === 0 ? 'LUDYN started the update program' : `starting the update program ended with ${code}`));
    } catch (error) {
      done(`the update program could not start: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

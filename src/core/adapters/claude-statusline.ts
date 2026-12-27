import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Claude Code's statusLine through LUDYN.
//
// LUDYN's statusLine forwards Claude Code's JSON to LUDYN, then runs the user's own statusLine command with the same
// JSON and prints what it prints, so the line in the terminal looks as it did without LUDYN.
//
// Official facts it rests on (https://code.claude.com/docs/en/statusline.md, https://code.claude.com/docs/en/settings.md):
// - On Windows the command runs in Git Bash when it is installed, otherwise in PowerShell. So the command may not begin
//   with a quoted path (PowerShell needs "&", bash refuses it) or hold back slashes (bash eats them):
//   `powershell -NoProfile -NonInteractive -EncodedCommand <base64>` works in both, and an encoded command is not a
//   script file, so the execution policy does not apply.
// - Whether the statusLine command inherits Claude Code's environment is not documented, so nothing is passed that way.
// - Settings precedence: managed > --settings > .claude/settings.local.json > .claude/settings.json > ~/.claude/settings.json.

export interface UserStatusLine {
  command: string;
  padding?: number;
  refreshInterval?: number;
}

export interface StatusLineSettings {
  /** The user's own statusLine (only that key is taken), or null. */
  user: UserStatusLine | null;
  /** Managed settings hold a statusLine: --settings cannot replace it, so LUDYN gets no report. */
  managed: boolean;
}

function statusLineOf(file: string): UserStatusLine | null | undefined {
  if (!existsSync(file)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined; // Unreadable: as if it were not there (Claude Code reports that itself).
  }
  const line = (parsed as { statusLine?: unknown } | null)?.statusLine as Record<string, unknown> | undefined;
  if (line === undefined || line === null || typeof line !== 'object') return undefined;
  if (line['type'] !== 'command' || typeof line['command'] !== 'string' || line['command'].trim() === '') return null;
  const found: UserStatusLine = { command: line['command'] };
  if (typeof line['padding'] === 'number') found.padding = line['padding'];
  if (typeof line['refreshInterval'] === 'number') found.refreshInterval = line['refreshInterval'];
  return found;
}

/** Managed settings files on Windows: managed-settings.json and the managed-settings.d drop-ins (managed-settings docs). */
export function managedSettingsFiles(env: NodeJS.ProcessEnv): string[] {
  const folder = path.join(env['ProgramFiles'] ?? 'C:\\Program Files', 'ClaudeCode');
  const dropIns = path.join(folder, 'managed-settings.d');
  let extra: string[] = [];
  try {
    extra = readdirSync(dropIns)
      .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
      .sort()
      .map((name) => path.join(dropIns, name));
  } catch {
    // No drop-in folder.
  }
  return [path.join(folder, 'managed-settings.json'), ...extra];
}

/** The managed policy in the registry (HKLM, then HKCU), value "Settings" (managed-settings docs): has it a statusLine? */
function registryHasStatusLine(): boolean {
  if (process.platform !== 'win32') return false;
  for (const key of ['HKLM\\SOFTWARE\\Policies\\ClaudeCode', 'HKCU\\SOFTWARE\\Policies\\ClaudeCode']) {
    const result = spawnSync('reg.exe', ['query', key, '/v', 'Settings'], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
    if (result.status === 0 && /"statusLine"\s*:/.test(result.stdout)) return true;
  }
  return false;
}

/** Reads, never writes, the user's statusLine in the order Claude Code applies it. */
export function readStatusLineSettings(projectFolder: string, env: NodeJS.ProcessEnv): StatusLineSettings {
  const managed = managedSettingsFiles(env).some((file) => statusLineOf(file) !== undefined) || registryHasStatusLine();
  // The sign-in's own folder; the user's is never looked at.
  const configDir = env['CLAUDE_CONFIG_DIR'];
  const files = [
    path.join(projectFolder, '.claude', 'settings.local.json'),
    path.join(projectFolder, '.claude', 'settings.json'),
    ...(configDir ? [path.join(configDir, 'settings.json')] : []),
  ];
  for (const file of files) {
    const found = statusLineOf(file);
    if (found !== undefined) return { user: found, managed };
  }
  return { user: null, managed };
}

/**
 * Git Bash: CLAUDE_CODE_GIT_BASH_PATH (env-vars docs), else next to git on PATH. How Claude Code itself looks when the
 * variable is unset is not documented; this is LUDYN's guess (c note). With no Git Bash, PowerShell is used.
 */
export function findGitBash(env: NodeJS.ProcessEnv): string | null {
  const configured = env['CLAUDE_CODE_GIT_BASH_PATH'];
  if (configured && existsSync(configured)) return configured;
  for (const folder of (env['PATH'] ?? env['Path'] ?? '').split(path.delimiter)) {
    if (folder === '' || !existsSync(path.join(folder, 'git.exe'))) continue;
    // git.exe lives in <Git>\cmd or <Git>\bin; bash.exe in <Git>\bin.
    for (const bash of [path.join(folder, '..', 'bin', 'bash.exe'), path.join(folder, 'bash.exe')]) {
      if (existsSync(bash)) return path.resolve(bash);
    }
  }
  return null;
}

/** A PowerShell single-quoted string: only ' needs doubling. */
const psString = (value: string) => `'${value.replace(/'/g, "''")}'`;

export interface RelayInput {
  statusUrl: string;
  statusToken: string;
  user: UserStatusLine | null;
  /** Where to run the user's command: Git Bash, else PowerShell (as Claude Code does). */
  gitBash: string | null;
}

/** The PowerShell program behind LUDYN's statusLine. Exported for tests. */
export function relayScript(input: RelayInput): string {
  const lines = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$utf8 = New-Object System.Text.UTF8Encoding $false',
    '[Console]::InputEncoding = $utf8',
    '[Console]::OutputEncoding = $utf8',
    '$json = [Console]::In.ReadToEnd()',
    // 1. To LUDYN, at most 2 s; a failure changes nothing on the line.
    'try {',
    `  $request = [System.Net.HttpWebRequest]::Create(${psString(input.statusUrl)})`,
    "  $request.Method = 'POST'",
    '  $request.Timeout = 2000',
    "  $request.ContentType = 'application/json'",
    `  $request.Headers.Add('Authorization', ${psString(`Bearer ${input.statusToken}`)})`,
    '  $bytes = $utf8.GetBytes($json)',
    '  $stream = $request.GetRequestStream(); $stream.Write($bytes, 0, $bytes.Length); $stream.Close()',
    '  $request.GetResponse().Close()',
    '} catch {}',
  ];
  if (input.user) {
    // 2. The user's own command, with the same JSON on stdin, printed as it prints.
    lines.push(`$env:LUDYN_USER_STATUSLINE = ${psString(input.user.command)}`, '$start = New-Object System.Diagnostics.ProcessStartInfo');
    if (input.gitBash) lines.push(`$start.FileName = ${psString(input.gitBash)}`, `$start.Arguments = '-c "eval \\"$LUDYN_USER_STATUSLINE\\""'`);
    else lines.push("$start.FileName = 'powershell.exe'", "$start.Arguments = '-NoProfile -NonInteractive -Command \"Invoke-Expression $env:LUDYN_USER_STATUSLINE\"'");
    lines.push(
      '$start.UseShellExecute = $false',
      '$start.RedirectStandardInput = $true',
      '$start.RedirectStandardOutput = $true',
      '$start.StandardOutputEncoding = $utf8',
      '$process = [System.Diagnostics.Process]::Start($start)',
      '$process.StandardInput.Write($json)',
      '$process.StandardInput.Close()',
      '$out = $process.StandardOutput.ReadToEnd()',
      '$process.WaitForExit()',
      '[Console]::Out.Write($out)',
      'exit $process.ExitCode',
    );
  } else {
    // A failed POST must not make the exit code 1 (Claude Code shows only a line that exits 0).
    lines.push('exit 0');
  }
  return lines.join('\n');
}

/** LUDYN's statusLine setting for one session. */
export function relayStatusLine(input: RelayInput): Record<string, unknown> {
  const encoded = Buffer.from(relayScript(input), 'utf16le').toString('base64');
  const setting: Record<string, unknown> = { type: 'command', command: `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}` };
  if (input.user?.padding !== undefined) setting['padding'] = input.user.padding;
  if (input.user?.refreshInterval !== undefined) setting['refreshInterval'] = input.user.refreshInterval;
  return setting;
}

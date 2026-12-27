import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// LUDYN's tools for agy members. agy reads MCP servers only from files, so with the user's consent LUDYN puts
// <project>/.agents/mcp_config.json there (https://antigravity.google/docs/mcp?tab=cli, read 2026-12-19). That file is
// the same for every member and session and holds no address, port, token or member ID: it starts the relay below,
// which passes agy's messages on to LUDYN (POST /sessions/:id/tools) and the answers back.
//
// Which member is calling:
// 1. LUDYN_TOOLS_URL and LUDYN_TOOLS_TOKEN, which LUDYN sets when it starts agy. Whether agy hands its environment to a
//    tool server is not documented.
// 2. Otherwise the "seat": a small file LUDYN writes in its own folder, named after the process ID of the terminal's
//    program. The relay looks for one along its own parent processes. Every program of this Windows account can read that
//    file, other members too, so there is no token in it, only a code to change for one (POST …/tools/seat): good once,
//    and only for a program that this session's agy started, which LUDYN looks up itself (caller-program.ts). A used code
//    is gone from the file and the next one is there, so a relay that agy starts again gets in the same way.
// Neither: agy runs outside LUDYN, and the relay answers that there are no tools, without an error.

export const AGY_MCP_FILE = '.agents/mcp_config.json';

export const TOOLS_URL_ENV = 'LUDYN_TOOLS_URL';
export const TOOLS_TOKEN_ENV = 'LUDYN_TOOLS_TOKEN';

/** The seats' folder inside the profile. */
export const SEATS_FOLDER = 'agy-seats';

/** agy stops waiting for a tool after this long: longer than LUDYN's longest wait for the user, 10 minutes. */
export const TOOL_TIMEOUT_SECONDS = 900;

/** The tools a quest needs, listed to the model directly; agy loads the others when asked for. */
const EAGER = ['quest_open', 'whats_in_my_hands', 'quest_read', 'team_list', 'hand_over', 'split_up'];

/** What a call gets when LUDYN cannot be reached. Nothing is sent again by itself. */
export const NO_ANSWER = 'LUDYN 沒有回應，不確定這次有沒有收到。不要自己重送，請告訴使用者。 / LUDYN did not answer, so it may not have received this. Do not send it again; tell the person you work for.';

const quoted = (text: string) => `'${text.replace(/'/g, "''")}'`;

/**
 * The relay: a PowerShell program, as for Codex's hooks (nothing to install, no program file in the project). Messages
 * come one JSON per line on stdin. A call that waits for the user does not hold up the others.
 * `seats`: where the seats are; null: in LUDYN's usual profile folder.
 */
export function relayProgram(seats: string | null): string {
  return [
    // Kept short: the whole command stays under the 8191 characters cmd.exe takes, whichever way agy starts it.
    "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'",
    'Add-Type -AssemblyName System.Net.Http',
    '$u8=New-Object Text.UTF8Encoding $false',
    '$in=New-Object IO.StreamReader([Console]::OpenStandardInput(),$u8)',
    '$out=New-Object IO.StreamWriter([Console]::OpenStandardOutput(),$u8)',
    '$out.AutoFlush=$true',
    '$web=New-Object Net.Http.HttpClient (New-Object Net.Http.HttpClientHandler -Property @{UseProxy=$false})',
    // "Never", as .NET writes it.
    "$web.Timeout='-00:00:00.001'",
    'function Post($url,$key,$text){',
    " $q=New-Object Net.Http.HttpRequestMessage 'POST',([string]$url)",
    " $q.Headers.Add('Authorization','Bearer '+$key)",
    " $q.Content=New-Object Net.Http.StringContent $text,$u8,'application/json'",
    ' $web.SendAsync($q)',
    '}',
    'function Find-Seat{',
    ` if($env:${TOOLS_URL_ENV} -and $env:${TOOLS_TOKEN_ENV}){return @{url=$env:${TOOLS_URL_ENV};token=$env:${TOOLS_TOKEN_ENV}}}`,
    seats === null ? ` $dir=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'LUDYN\\${SEATS_FOLDER}'` : ` $dir=${quoted(seats)}`,
    ' if(-not (Test-Path -LiteralPath $dir)){return}',
    ' $all=@{}',
    " ([wmisearcher]'select ProcessId,ParentProcessId from Win32_Process').Get()|%{$all[[int]$_.ProcessId]=[int]$_.ParentProcessId}",
    ' $p=$PID',
    ' for($n=0;$p -and $n -lt 16;$n++){',
    '  $file="$dir\\$p.json"',
    '  if(Test-Path -LiteralPath $file){',
    // Another program may have used the code up between the reading and the asking: the next one is in the file.
    '   for($k=0;$k -lt 8;$k++){',
    '    try{',
    '     $s=Get-Content -Raw -LiteralPath $file|ConvertFrom-Json',
    "     $r=(Post ($s.url+'/seat') $s.code '{}').Result",
    '     if($r.IsSuccessStatusCode){return @{url=$s.url;token=($r.Content.ReadAsStringAsync().Result|ConvertFrom-Json).token}}',
    '    }catch{}',
    '    Start-Sleep -m 500',
    '   }',
    '   return',
    '  }',
    '  $p=$all[$p]',
    ' }',
    '}',
    // One answer made here: to message $m, member $key ("result" or "error") with $value.
    "function Say($m,$key,$value){if($null -ne $m.id){$out.WriteLine((ConvertTo-Json -Compress -Depth 8 @{jsonrpc='2.0';id=$m.id;$key=$value}))}}",
    `function Lost($line){$m=$line|ConvertFrom-Json;if($m.method -eq 'tools/call'){Say $m 'result' @{isError=$true;content=@(@{type='text';text=${quoted(NO_ANSWER)}})}}else{Say $m 'error' @{code=-32000;message='LUDYN did not answer.'}}}`,
    'try{$seat=Find-Seat}catch{$seat=$null}',
    '$wait=New-Object Collections.ArrayList',
    '$read=$in.ReadLineAsync()',
    'while($true){',
    ' $i=[Threading.Tasks.Task]::WaitAny(@($read)+@($wait|%{$_.task}))',
    ' if($i -gt 0){',
    '  $w=$wait[$i-1];$wait.RemoveAt($i-1)',
    '  try{',
    '   $r=$w.task.Result',
    '   if(-not $r.IsSuccessStatusCode){Lost $w.line}else{$t=$r.Content.ReadAsStringAsync().Result;if($t){$out.WriteLine($t)}}',
    '  }catch{Lost $w.line}',
    '  continue',
    ' }',
    ' $line=$read.Result',
    ' if($null -eq $line){break}',
    ' $read=$in.ReadLineAsync()',
    " if($line.Trim() -eq ''){continue}",
    ' if($seat){',
    '  [void]$wait.Add(@{task=(Post $seat.url $seat.token $line);line=$line})',
    '  continue',
    ' }',
    ' try{$m=$line|ConvertFrom-Json}catch{continue}',
    ' switch($m.method){',
    "  'initialize'{Say $m 'result' @{protocolVersion=$m.params.protocolVersion;capabilities=@{tools=@{}};serverInfo=@{name='ludyn';version='1'}}}",
    "  'tools/list'{Say $m 'result' @{tools=@()}}",
    "  'ping'{Say $m 'result' @{}}",
    "  default{Say $m 'error' @{code=-32601;message='LUDYN has no tools here.'}}",
    ' }',
    '}',
  ].map((line) => line.trimStart()).join('\n');
}

/** The seats' folder as the file must name it: null in LUDYN's usual profile, which the relay finds by itself. */
export function seatsToName(home: string, env: NodeJS.ProcessEnv): string | null {
  const usual = env['LOCALAPPDATA'] ? path.join(env['LOCALAPPDATA'], 'LUDYN') : null;
  return usual !== null && path.resolve(home).toLowerCase() === path.resolve(usual).toLowerCase() ? null : path.join(path.resolve(home), SEATS_FOLDER);
}

/** The whole content of <project>/.agents/mcp_config.json. */
export function agyMcpJson(seats: string | null): string {
  const server = {
    command: 'powershell',
    args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(relayProgram(seats), 'utf16le').toString('base64')],
    timeoutSeconds: TOOL_TIMEOUT_SECONDS,
    tools: Object.fromEntries(EAGER.map((name) => [name, { eager: true }])),
  };
  return JSON.stringify({ mcpServers: { ludyn: server } }, null, 2) + '\n';
}

/** Lets only the Windows account LUDYN runs as into a folder; false when that did not work. */
export function onlyThisAccount(dir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (process.platform !== 'win32') return true;
  const account = env['USERNAME'];
  if (!account) return false;
  const domain = env['USERDOMAIN'];
  const icacls = path.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'icacls.exe');
  const ran = spawnSync(icacls, [dir, '/inheritance:r', '/grant:r', `${domain ? `${domain}\\` : ''}${account}:(OI)(CI)F`], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
  return ran.status === 0;
}

/**
 * The seats (above, 2). Each holds one session's address and the code that is good now, never a token. It goes when the
 * session ends, and all of them when LUDYN starts. Never written to a log, name or content.
 */
export class AgySeats {
  #dir: string;
  #closeFolder: (dir: string) => boolean;
  #isClosed = false;

  constructor(home: string, closeFolder = onlyThisAccount) {
    this.#dir = path.join(home, SEATS_FOLDER);
    this.#closeFolder = closeFolder;
    try {
      for (const name of readdirSync(this.#dir)) rmSync(path.join(this.#dir, name), { force: true });
    } catch {
      // No folder yet.
    }
  }

  /** The folder, closed to other Windows accounts; asked once per LUDYN start, and again after a failure. */
  #closed(): boolean {
    if (this.#isClosed) return true;
    mkdirSync(this.#dir, { recursive: true });
    this.#isClosed = this.#closeFolder(this.#dir);
    return this.#isClosed;
  }

  /**
   * Writes the seat, or the next code in the place of a used one. False: nothing was written. A folder that cannot be
   * closed to others gets no seat: agy then has no tools, unless it hands its own environment on.
   */
  put(pid: number, url: string, code: string): boolean {
    try {
      if (!this.#closed()) {
        console.error('[core] the folder of the agy seats could not be closed to other accounts; no seat was written');
        return false;
      }
      const file = path.join(this.#dir, `${pid}.json`);
      // Given its name only once it is whole: the relay may look at any moment.
      writeFileSync(`${file}.part`, JSON.stringify({ url, code }), { encoding: 'utf8', mode: 0o600 });
      renameSync(`${file}.part`, file);
      return true;
    } catch {
      console.error('[core] an agy seat could not be written');
      return false;
    }
  }

  remove(pid: number): void {
    rmSync(path.join(this.#dir, `${pid}.json`), { force: true });
  }
}

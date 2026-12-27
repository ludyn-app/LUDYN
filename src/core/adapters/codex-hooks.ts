// Codex's project hooks for the worksheet: the file LUDYN may put at <project>/.codex/hooks.json once the user agrees.
// Format and events: https://learn.chatgpt.com/codex/hooks (and a run of the real CLI: PermissionRequest answered with
// decision.behavior allow, measured).
//
// The file is the same for every session and every member, and holds no secret, no address and no session id:
// - the address and the token come from environment variables LUDYN sets when it starts Codex (LUDYN_SIGNAL_URL,
//   LUDYN_SIGNAL_TOKEN, LUDYN_ANSWER_URL, LUDYN_ANSWER_TOKEN);
// - with no such variables (the user runs Codex outside LUDYN), the hook prints nothing and Codex goes on as usual.
// So the user reviews it once in Codex's /hooks and it stays reviewed. Whether Codex passes its environment to hooks is
// not documented: that is a hands-on check.
//
// On Windows a hook command may not start with a quoted path (research: it then does not run); `powershell` with an
// encoded command needs no quotes at all, and an encoded command is not a script file, so no execution policy applies.

export const CODEX_HOOKS_FILE = '.codex/hooks.json';

/** How long the permission hook may wait for the user's click (seconds), as for Claude Code. */
const ASK_TIMEOUT_SECONDS = 3600;

/** The tools the check before acting looks at; Codex's names, https://learn.chatgpt.com/docs/hooks. */
export const CODEX_GUARD_MATCHER = '^(Bash|apply_patch)$';

/**
 * The PowerShell program behind one hook: POST stdin to LUDYN and print what LUDYN answers (not for reports). `guard`
 * asks the session's lesson-guard, beside its signals, and prints `nothing` when LUDYN has nothing to say, is not there
 * or fails, so the tool goes on: Codex takes no output as success, agy wants JSON every time.
 */
export function hookScript(urlVariable: string, tokenVariable: string, query: string, use: 'report' | 'ask' | 'guard', nothing: '' | '{}' = ''): string {
  const wait = use === 'ask' ? ASK_TIMEOUT_SECONDS * 1000 : 5000;
  const print = {
    report: '',
    ask: '  $reader = New-Object System.IO.StreamReader($response.GetResponseStream(), $utf8); [Console]::Out.Write($reader.ReadToEnd()); $reader.Close()',
    guard: '  $reader = New-Object System.IO.StreamReader($response.GetResponseStream(), $utf8); $said = $reader.ReadToEnd(); $reader.Close()',
  }[use];
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    use === 'guard' ? `$url = $env:${urlVariable} -replace '/signals$', '/lesson-guard'` : `$url = $env:${urlVariable}`,
    `$token = $env:${tokenVariable}`,
    // Outside LUDYN: nothing to do, nothing printed, Codex decides as usual.
    `if (-not $url -or -not $token) { ${nothing ? `[Console]::Out.Write('${nothing}'); ` : ''}exit 0 }`,
    '$utf8 = New-Object System.Text.UTF8Encoding $false',
    '[Console]::InputEncoding = $utf8',
    '[Console]::OutputEncoding = $utf8',
    '$json = [Console]::In.ReadToEnd()',
    'try {',
    `  $request = [System.Net.HttpWebRequest]::Create($url + '${query}')`,
    "  $request.Method = 'POST'",
    `  $request.Timeout = ${wait}`,
    `  $request.ReadWriteTimeout = ${wait}`,
    "  $request.ContentType = 'application/json'",
    "  $request.Headers.Add('Authorization', 'Bearer ' + $token)",
    '  $bytes = $utf8.GetBytes($json)',
    '  $stream = $request.GetRequestStream(); $stream.Write($bytes, 0, $bytes.Length); $stream.Close()',
    '  $response = $request.GetResponse()',
    print,
    '  $response.Close()',
    '} catch {}',
    use === 'guard' ? `if (-not $said -or $said -eq '{}') { $said = '${nothing}' }\n[Console]::Out.Write($said)` : '',
    'exit 0',
  ]
    .filter(Boolean)
    .join('\n');
}

export const hookCommand = (program: string) => `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(program, 'utf16le').toString('base64')}`;

/**
 * The hooks.json content: the permission request waits for the user's click; before a command or a patch the shelf's
 * pitfalls are checked (a deny with its reason, or a note); the others only report.
 */
export function codexHooksJson(): string {
  const report = (kind: string) => {
    const line = hookCommand(hookScript('LUDYN_SIGNAL_URL', 'LUDYN_SIGNAL_TOKEN', `?kind=${kind}`, 'report'));
    return [{ matcher: '.*', hooks: [{ type: 'command', command: line, commandWindows: line, timeout: 10 }] }];
  };
  const ask = hookCommand(hookScript('LUDYN_ANSWER_URL', 'LUDYN_ANSWER_TOKEN', '?kind=permission', 'ask'));
  const guard = hookCommand(hookScript('LUDYN_SIGNAL_URL', 'LUDYN_SIGNAL_TOKEN', '', 'guard'));
  const hooks = {
    UserPromptSubmit: report('turn-started'),
    PreToolUse: [...report('activity'), { matcher: CODEX_GUARD_MATCHER, hooks: [{ type: 'command', command: guard, commandWindows: guard, timeout: 10 }] }],
    PostToolUse: report('activity'),
    PermissionRequest: [{ matcher: '.*', hooks: [{ type: 'command', command: ask, commandWindows: ask, timeout: ASK_TIMEOUT_SECONDS }] }],
  };
  return JSON.stringify({ hooks }, null, 2) + '\n';
}

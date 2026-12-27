import path from 'node:path';
import type { SignalKind } from '../status/status-tracker.ts';
import { newEnough } from '../outside/version.ts';
import { typableInAgy } from './agy-typing.ts';
import type { CliAdapter, LaunchRequest } from './adapter.ts';
import { TOOLS_TOKEN_ENV, TOOLS_URL_ENV } from './agy-tools-relay.ts';

// Antigravity CLI (Google; command `agy`). Its behaviour was measured with the real CLI. Sources (official
// documentation and the CLI's own --help only):
// - `agy --help` (1.5.1): --settings ("Settings for this session only, never saved: a JSON object of settings.json
//   keys, inline or as a file path"), -i / --prompt-interactive, --conversation, --continue, --model, --effort,
//   --mode (accept-edits, auto, plan). The flag named "dangerously" is never used.
// - Settings: https://antigravity.google/docs/settings?tab=cli — `statusLine` (a command; on Windows it runs through
//   cmd /c), `notifications` (a bell on approval requests).
// - Status line JSON: https://antigravity.google/docs/cli/statusline — conversation_id, model, context_window, quota.
// - Where it is installed: https://antigravity.google/docs/cli/troubleshooting/ ("Configure your shell PATH", Cause:
//   C:\Users\<username>\AppData\Local\agy\bin), checked 2026-11-22; the quickstart's Windows tabs give the same path.
//
// agy reads hooks and MCP servers only from files, in the user's project or in its own folder under ~/.gemini
// (https://antigravity.google/docs/hooks, https://antigravity.google/docs/mcp). LUDYN never touches the latter; the two
// files in the project (agy-tools-relay.ts, agy-hooks.ts) are there only once the user agreed. Without them an agy
// member gets no hooks and none of LUDYN's tools. LUDYN still hears about the member through:
// - the status line: a curl that POSTs each update's JSON (agent_state, conversation_id, model, usage) to LUDYN;
// - the bell agy rings on approval requests (and at the end of a turn), read like Codex's ring.

export const ANTIGRAVITY_SETTINGS_FILE = 'agy-settings.json';
/** The first version with the shared server, and with --no-server. */
export const SHARED_SERVER_VERSION = '1.6.0';

/** The status line command: Windows' own curl posts the JSON on stdin to LUDYN, prints nothing. */
export function antigravityStatusCommand(request: LaunchRequest, env: NodeJS.ProcessEnv): string {
  const curl = path.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'curl.exe');
  // No quotes anywhere: with the real agy, quotes reached curl as part of the address (curl exit 3, "bad URL"), so the
  // token goes as --oauth2-bearer (curl sends "Authorization: Bearer …") and the header has no space.
  return [curl, '--silent', '--output', 'NUL', '--max-time', '2', '--request', 'POST', '--oauth2-bearer', request.statusToken, '--header', 'Content-Type:application/json', '--data-binary', '@-', request.statusUrl].join(' ');
}

/** The first message of a fresh session: the role instructions and the opening brief. */
export function antigravityBriefMessage(instructions: string): string {
  return `這是 LUDYN 給你的開場簡報（角色與專案的說明），讀完只要回答一句「收到」。\nThis is LUDYN's opening brief (your role and the project). Read it and reply only "OK".\n\n${instructions}`;
}

const BUSY = new Set(['working', 'tool_use']);

/** From one status report to a signal: idle to busy is a turn starting, busy to idle a turn finishing. */
export function antigravitySignalFrom(state: string, previous: string | null): SignalKind | null {
  if (BUSY.has(state) && !(previous && BUSY.has(previous))) return 'turn-started';
  if (state === 'idle' && previous !== null && BUSY.has(previous)) return 'turn-finished';
  return null;
}

export const antigravityAdapter: CliAdapter = {
  id: 'antigravity',
  displayName: 'Antigravity CLI',
  installUrl: 'https://antigravity.google/docs/install?tab=cli',
  executableName: 'agy',
  // Turn starts come from the status line (agent_state), not guessed from the Enter key.
  reportsTurnStart: true,
  // Its status (agent_state) may be told while it still asks whether to trust the folder; the docs do not say.
  reportsAtPrompt: 'turn',
  ringsForAttention: true,
  typable: typableInAgy,
  refreshesBriefOnResume: false,
  // Hooks and tools need LUDYN's files in the project (above). The hook holds a command, but whether its reason reaches
  // the model is not documented, so agy still counts as not reminded.
  warnsBeforeActing: false,
  hasLudynTools: false,
  asksVersion: true,
  needsSeat: true,

  installFolders: (env) => (env['LOCALAPPDATA'] ? [path.join(env['LOCALAPPDATA'], 'agy', 'bin')] : []),

  plan(request: LaunchRequest) {
    const settingsFile = path.join(request.handoffDir, ANTIGRAVITY_SETTINGS_FILE);
    const settings = {
      statusLine: { type: 'command', command: antigravityStatusCommand(request, process.env), enabled: true },
      notifications: true,
      // "Ask" is said outright: since v1.5.7 agy's own default is "auto" where it is available, and "" is the mode that
      // asks for each action (https://antigravity.google/docs/settings?tab=cli, read 2026-12-19). This session only.
      ...(request.permissionMode === 'ask' ? { agentMode: '' } : {}),
    };
    const args: string[] = ['--settings', settingsFile];
    // Not the shared server a user may have turned on (v1.6.0): it would start the tool server outside this member's own
    // agy, and the relay could not tell whose it is (https://antigravity.google/docs/changelog/, read 2026-12-19).
    if (newEnough(request.cliVersion ?? null, SHARED_SERVER_VERSION)) args.push('--no-server');
    if (request.mode === 'resume') args.push(...(request.conversationId ? ['--conversation', request.conversationId] : ['--continue']));
    // A quest's own branch is in a folder of its own (agy --help: --add-dir, repeatable).
    // So is what LUDYN shares with members; in an added folder agy reads without asking and asks before it changes a file.
    for (const folder of [...(request.extraFolders ?? []), ...(request.readFolders ?? [])]) args.push('--add-dir', folder);
    if (request.permissionMode === 'auto') args.push('--mode', 'accept-edits');
    if (request.model !== '') args.push('--model', request.model);
    // --effort: low, medium, high, xhigh, max (agy --help; the values depend on the model).
    if (request.effort) args.push('--effort', request.effort);
    if (request.mode === 'fresh' && request.instructions.trim() !== '') args.push('-i', antigravityBriefMessage(request.instructions));
    return {
      args,
      // No update work in a member's terminal (https://antigravity.google/docs/cli/troubleshooting).
      // The signal address and token are for the hooks file (agy-hooks.ts), as with Codex's.
      env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true', LUDYN_SIGNAL_URL: request.signalUrl, LUDYN_SIGNAL_TOKEN: request.signalToken, ...(request.toolsToken ? { [TOOLS_URL_ENV]: request.toolsUrl, [TOOLS_TOKEN_ENV]: request.toolsToken } : {}) },
      files: [{ path: settingsFile, content: JSON.stringify(settings, null, 2) }],
      conversationId: request.conversationId,
    };
  },

  signalFromStatus: (body, previous) => {
    const state = typeof body['agent_state'] === 'string' ? body['agent_state'] : null;
    return { kind: state ? antigravitySignalFrom(state, previous) : null, state: state ?? previous };
  },

  conversationIdFrom: (body) => (typeof body['conversation_id'] === 'string' ? body['conversation_id'] : typeof body['conversationId'] === 'string' ? body['conversationId'] : null),
};

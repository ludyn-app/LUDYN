import path from 'node:path';
import { TOOL_SERVER_NAME } from '../teamwork/tools.ts';
import { SESSION_TOKEN_ENV, type CliAdapter, type LaunchRequest } from './adapter.ts';

// Codex. Sources (official documentation and the CLI's own --help only):
// - `codex --help`, `codex resume --help` (codex-cli 0.166.0): -c key=value (value parsed as
//   TOML), -m, `codex resume [SESSION_ID] | --last`, --ask-for-approval on-request ("the model
//   decides when to ask"), --approve-for-me ("route approval requests through automatic
//   review using the workspace-write sandbox"). The flags named "dangerously" are never used.
// - Config: https://developers.openai.com/codex/config-advanced and the configuration reference
//   there: `developer_instructions` ("Additional developer instructions injected into the
//   session"), `notify` (a program run with one JSON argument on "agent-turn-complete";
//   fields include "thread-id"), `tui.notifications`, `tui.notification_method`,
//   `tui.notification_condition`
//
// Everything is passed with -c for that run only. ~/.codex/config.toml is never written.
//
// Codex's lifecycle hooks are not used: a hook that Codex has not seen before is skipped until
// the user approves it with /hooks, and skipping that check needs a flag named "dangerously".
//
// So Codex tells LUDYN two things:
// - a finished turn, through `notify` (a POST made with the curl that ships with Windows);
// - "look at me", through the terminal notification (OSC 9) that Codex's interface emits for
//   finished turns and for approval requests. A ring that is not followed by the `notify` call
//   is taken to be an approval request.
// The start of a turn is inferred from the terminal (status/status-tracker.ts).

/** A JSON string is also a valid TOML basic string; a JSON array of strings a valid TOML array. */
const toml = (value: string | string[]) => JSON.stringify(value);

export function codexNotifyCommand(request: LaunchRequest, env: NodeJS.ProcessEnv): string[] {
  const curl = path.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'curl.exe');
  // Codex appends the JSON payload as the last argument, which becomes the value of -d.
  return [
    curl,
    '--silent',
    '--output',
    'NUL',
    '--max-time',
    '5',
    '--request',
    'POST',
    '--header',
    `Authorization: Bearer ${request.signalToken}`,
    '--header',
    'Content-Type: application/json',
    `${request.signalUrl}?kind=turn-finished`,
    '-d',
  ];
}

export const codexAdapter: CliAdapter = {
  id: 'codex',
  displayName: 'Codex',
  installUrl: 'https://developers.openai.com/codex/cli',
  executableName: 'codex',
  takesFirstMessage: true,
  takesFirstMessageOnResume: true,
  reportsTurnStart: false,
  ringsForAttention: true,
  // The documentation does not say whether -c developer_instructions reaches a resumed thread.
  refreshesBriefOnResume: false,
  // Not until its hook is tried by hand.
  warnsBeforeActing: false,
  hasLudynTools: true,

  picksConversation: true,

  installFolders: (env) =>
    env['LOCALAPPDATA'] ? [path.join(env['LOCALAPPDATA'], 'Programs', 'OpenAI', 'Codex', 'bin')] : [],

  plan(request: LaunchRequest) {
    const args: string[] =
      // `codex resume` without an ID opens its own list to choose from (Codex CLI reference).
      request.mode === 'resume' ? (request.pick ? ['resume'] : ['resume', request.conversationId ?? '--last']) : [];

    args.push(
      '-c',
      `developer_instructions=${toml(request.instructions)}`,
      '-c',
      `notify=${toml(codexNotifyCommand(request, process.env))}`,
      '-c',
      `tui.notifications=${toml(['agent-turn-complete', 'approval-requested'])}`,
      '-c',
      `tui.notification_method=${toml('osc9')}`,
      '-c',
      `tui.notification_condition=${toml('always')}`,
      // LUDYN's tool server, for this run only (the official MCP page documents these keys for
      // config.toml; here they are given as overrides so the user's own file is not touched).
      '-c',
      `mcp_servers.${TOOL_SERVER_NAME}.url=${toml(request.toolsUrl)}`,
      '-c',
      `mcp_servers.${TOOL_SERVER_NAME}.bearer_token_env_var=${toml(SESSION_TOKEN_ENV)}`,
      '-c',
      `mcp_servers.${TOOL_SERVER_NAME}.default_tools_approval_mode=${toml('approve')}`,
    );
    if (request.permissionMode === 'auto') args.push('--approve-for-me');
    else args.push('--ask-for-approval', 'on-request');
    // --add-dir: more folders to write in beside the workspace (Codex CLI reference).
    for (const folder of request.extraFolders ?? []) args.push('--add-dir', folder);
    if (request.model !== '') args.push('-m', request.model);
    // model_reasoning_effort (https://learn.chatgpt.com/docs/config-file/config-reference), for this run only.
    if (request.effort) args.push('-c', `model_reasoning_effort=${toml(request.effort)}`);
    // The opening prompt: `codex "<prompt>"` starts the interactive TUI with it (Codex CLI docs). After "--", so a
    // message that begins with a dash is not read as an option.
    // Going on with a conversation takes one too: `codex resume [SESSION_ID] [PROMPT]` (codex resume --help, 0.166.0).
    if (request.firstMessage) args.push('--', request.firstMessage);

    // For LUDYN's project hooks, when the user agreed to them (adapters/codex-hooks.ts): where to report and ask.
    // Nothing of this is in the project's file; without these variables the hooks do nothing.
    const env: Record<string, string> = { [SESSION_TOKEN_ENV]: request.signalToken, LUDYN_SIGNAL_URL: request.signalUrl };
    if (request.answerUrl && request.answerToken) Object.assign(env, { LUDYN_ANSWER_URL: request.answerUrl, LUDYN_ANSWER_TOKEN: request.answerToken });
    // What it was told, for the conversation page (conversation/conversations.ts); Codex is not pointed at it. A continued
    // conversation keeps what it was started with, so the file is left as it is.
    const files = request.mode === 'fresh' && request.instructions !== '' ? [{ path: path.join(request.handoffDir, 'instructions.md'), content: request.instructions }] : [];
    return { args, env, files, conversationId: request.conversationId };
  },

  conversationIdFrom: (body) => (typeof body['thread-id'] === 'string' ? body['thread-id'] : null),
};

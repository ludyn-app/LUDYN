import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SignalKind } from '../status/status-tracker.ts';
import type { CliAdapter, LaunchRequest } from './adapter.ts';
import { relayStatusLine } from './claude-statusline.ts';

// Claude Code. Sources (official documentation only):
// - CLI flags: https://code.claude.com/docs/en/cli-reference
//   --session-id, --resume, --continue, --model, --settings, --append-system-prompt-file,
//   --permission-mode ("default" asks before acting; "auto" is Claude Code's own automatic
//   approval, which still reviews what it lets through)
// - Hooks, including HTTP hooks: https://code.claude.com/docs/en/hooks
// - Resumed conversations keep the system prompt recorded on their first request (cli-reference,
//   "System prompt flags in resumed conversations"). A SessionStart hook runs again on resume
//   with source "resume", and its standard output is added as context the model sees (hooks).
//   SessionStart takes only "command" and "mcp_tool" hooks, and mcp_tool hooks are skipped at
//   launch, so the current brief is printed by a command hook.
//
// Nothing is written to the user's own Claude Code settings. The hooks arrive through a
// settings file passed with --settings, which adds to the user's settings for that run only.

import { TOOL_SERVER_NAME } from '../teamwork/tools.ts';
import { FILE_WRITING_MATCHER } from '../design/guard.ts';
import { LESSON_GUARD_MATCHER } from '../knowledge/lesson-guard.ts';
import { confinedArgs, confinedPermissions } from '../outside/confine.ts';
import { SESSION_TOKEN_ENV } from './adapter.ts';

const SIGNAL_TOKEN_ENV = SESSION_TOKEN_ENV;
/** The environment variable with the token that only asks the user. */
export const ANSWER_TOKEN_ENV = 'LUDYN_ANSWER_TOKEN';
/**
 * How long a held hook waits for the user's click (seconds). Past this Claude Code stops waiting and shows its own
 * question in the terminal (no answer is made up meanwhile).
 */
export const ASK_TIMEOUT_SECONDS = 3600;

/** Which hook event means what. The meaning travels in the URL, so no payload parsing is needed. */
const HOOKS: Array<{ event: string; kind: SignalKind; matcher?: string }> = [
  { event: 'UserPromptSubmit', kind: 'turn-started' },
  { event: 'PostToolUse', kind: 'activity' },
  { event: 'PostToolUseFailure', kind: 'activity' },
  { event: 'PermissionRequest', kind: 'needs-answer' },
  {
    event: 'Notification',
    kind: 'needs-answer',
    matcher: 'permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input',
  },
  { event: 'Stop', kind: 'turn-finished' },
  { event: 'StopFailure', kind: 'turn-finished' },
];

/** Claude Code caps a hook's output at 10,000 characters (hooks); beyond that it passes a file path and a preview. */
export const HOOK_OUTPUT_LIMIT = 10_000;

/** What the resume hook prints: the brief as it is now, said to replace the one from the start. */
export function briefOnResume(brief: string): string {
  const head = 'LUDYN: the team data and Shelf lessons below are newer than the ones given when this conversation started. Use these instead.';
  let text = `${head}\n\n${brief}\n`;
  if (text.length > HOOK_OUTPUT_LIMIT) {
    // Cut at a line so that no lesson is half there.
    const cut = text.lastIndexOf('\n', HOOK_OUTPUT_LIMIT - 200);
    text = `${text.slice(0, cut)}\n(LUDYN: the rest did not fit. A new conversation gets all of it.)\n`;
  }
  return text;
}

/**
 * The SessionStart hook for a resume: curl prints the brief file (a file: URL, so no shell
 * quoting or escaping of the text is needed). Forward slashes keep the path the same in Git Bash
 * and in PowerShell, either of which Claude Code may use for a command hook on Windows (hooks).
 */
export function resumeBriefHook(briefFile: string, env: NodeJS.ProcessEnv): unknown {
  const curl = path.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'curl.exe').split(path.sep).join('/');
  return { matcher: 'resume', hooks: [{ type: 'command', command: `${curl} --silent ${pathToFileURL(briefFile).href}`, timeout: 5 }] };
}

export function claudeCodeSettings(signalUrl: string, resumeBrief?: unknown, answerUrl?: string): Record<string, unknown> {
  const hooks: Record<string, unknown[]> = {};
  for (const { event, kind, matcher } of HOOKS) {
    // With the worksheet, the permission request is asked on it instead (below), which also marks "asking".
    if (answerUrl && event === 'PermissionRequest') continue;
    hooks[event] = [
      {
        ...(matcher ? { matcher } : {}),
        hooks: [
          {
            type: 'http',
            url: `${signalUrl}?kind=${kind}`,
            timeout: 5,
            headers: { Authorization: `Bearer $${SIGNAL_TOKEN_ENV}` },
            allowedEnvVars: [SIGNAL_TOKEN_ENV],
          },
        ],
      },
    ];
  }
  // The CLI compacting its context by itself (PreCompact, matcher "auto"; hooks): the carry-over strip says so (接續單).
  hooks['PreCompact'] = [
    {
      matcher: 'auto',
      hooks: [{ type: 'http', url: `${signalUrl}?kind=compacted`, timeout: 5, headers: { Authorization: `Bearer $${SIGNAL_TOKEN_ENV}` }, allowedEnvVars: [SIGNAL_TOKEN_ENV] }],
    },
  ];
  // The worksheet's cards: the hook is held until the user answers in LUDYN; Claude Code's own question shows in the
  // terminal only if it stops waiting. PermissionRequest decides allow/deny; PreToolUse on AskUserQuestion hands the
  // answers back (https://code.claude.com/docs/en/hooks#permissionrequest-decision-control,
  // https://code.claude.com/docs/en/hooks#tools-that-require-user-interaction).
  if (answerUrl) {
    const held = (kind: 'permission' | 'question') => ({
      type: 'http',
      url: `${answerUrl}?kind=${kind}`,
      timeout: ASK_TIMEOUT_SECONDS,
      headers: { Authorization: `Bearer $${ANSWER_TOKEN_ENV}` },
      allowedEnvVars: [ANSWER_TOKEN_ENV],
    });
    hooks['PermissionRequest'] = [{ hooks: [held('permission')] }];
    hooks['PreToolUse'] = [{ matcher: 'AskUserQuestion', hooks: [held('question')] }];
  }
  // Every tool as it starts: the worksheet's "step under way" line. Only reported, decides nothing.
  if (answerUrl) {
    (hooks['PreToolUse'] ??= []).push({
      matcher: '*',
      hooks: [{ type: 'http', url: `${signalUrl}?kind=activity`, timeout: 5, headers: { Authorization: `Bearer $${SIGNAL_TOKEN_ENV}` }, allowedEnvVars: [SIGNAL_TOKEN_ENV] }],
    });
  }
  // The design doc folder (best effort): before Claude Code's file-writing tools run, LUDYN is asked; a write into that
  // folder is denied with the reason (the member hands in a redraft instead). Bash cannot be recognised, so this is not
  // a guarantee.6 is.
  if (signalUrl.endsWith('/signals')) {
    (hooks['PreToolUse'] ??= []).push({
      matcher: FILE_WRITING_MATCHER,
      hooks: [{ type: 'http', url: `${signalUrl.slice(0, -'/signals'.length)}/design-guard`, timeout: 5, headers: { Authorization: `Bearer $${SIGNAL_TOKEN_ENV}` }, allowedEnvVars: [SIGNAL_TOKEN_ENV] }],
    });
    // The check before acting: commands (Bash, and PowerShell where there is no Git Bash) and file writes are matched
    // to the shelf's pitfalls. The same 5 seconds as the other hooks; an http hook that fails or times out does not
    // block the tool (https://code.claude.com/docs/en/hooks), so LUDYN's trouble never stops work.
    hooks['PreToolUse'].push({
      matcher: LESSON_GUARD_MATCHER,
      hooks: [{ type: 'http', url: `${signalUrl.slice(0, -'/signals'.length)}/lesson-guard`, timeout: 5, headers: { Authorization: `Bearer $${SIGNAL_TOKEN_ENV}` }, allowedEnvVars: [SIGNAL_TOKEN_ENV] }],
    });
  }
  // LUDYN's own tools run without a confirmation each time: they only move quests and notes
  // inside LUDYN, under the rules the user set there.
  if (resumeBrief) hooks['SessionStart'] = [resumeBrief];
  return { hooks, permissions: { allow: [`mcp__${TOOL_SERVER_NAME}`, `mcp__${TOOL_SERVER_NAME}__*`] } };
}

/**
 * The file handed to --mcp-config (https://code.claude.com/docs/en/mcp): LUDYN's tool server,
 * for this run only. Nothing is written to the user's own Claude Code configuration, and the
 * servers the user has set up themself stay as they are.
 */
/**
 * The LUDYN tool that Claude Code refused to run because of the user's own settings, from the tail of a
 * conversation's transcript (the Stop hook hands over its path), or null. Seen on Claude Code 2.1.326:
 * the tool_result entry of a refused call carries "toolDenialKind" (for example "permission-rule").
 * That field is not in the documentation, so this is a best effort: when it is missing, nothing is
 * shown.
 */
export function ludynToolRefused(transcriptTail: string): string | null {
  const ludynCalls = new Map<string, string>();
  let refused: string | null = null;
  for (const line of transcriptTail.split('\n')) {
    if (!line.startsWith('{')) continue;
    let entry: { toolDenialKind?: unknown; message?: { content?: unknown } };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = Array.isArray(entry.message?.content) ? (entry.message!.content as Array<Record<string, unknown>>) : [];
    for (const part of content) {
      if (part['type'] === 'tool_use' && typeof part['name'] === 'string' && part['name'].startsWith(`mcp__${TOOL_SERVER_NAME}__`)) ludynCalls.set(String(part['id']), part['name']);
      if (part['type'] === 'tool_result' && typeof entry.toolDenialKind === 'string' && ludynCalls.has(String(part['tool_use_id']))) refused = ludynCalls.get(String(part['tool_use_id']))!;
    }
  }
  return refused;
}

export function claudeCodeToolServers(toolsUrl: string): unknown {
  return { mcpServers: { [TOOL_SERVER_NAME]: { type: 'http', url: toolsUrl, headers: { Authorization: `Bearer ${'$'}{${SIGNAL_TOKEN_ENV}}` } } } };
}

/**
 * A folder outside the project that a member only reads. Not --add-dir: Claude Code asks the user about such a folder at
 * every start, and would load skills, commands and git settings from it. A Read rule lets it be read, an Edit rule keeps
 * it from being changed: "//c/…" is a whole path on Windows, "Edit" stands for every built-in tool that changes files, and
 * a deny comes before any allow (https://code.claude.com/docs/en/permissions). Whether the Read rule reaches outside the
 * project is not in the docs; seen with 2.1.352: no question at the start, texts and pictures read and searched without
 * asking, a write refused; also with spaces, Chinese and brackets in the path ([ and ] escaped, as they are a pattern).
 */
function readOnly(settings: Record<string, unknown>, folders: readonly string[]): Record<string, unknown> {
  if (folders.length === 0) return settings;
  const inside = folders.map((folder) => `(//${folder.replace(/^([A-Za-z]):/, (_, drive: string) => drive.toLowerCase()).replace(/\\/g, '/').replace(/[[\]]/g, '\\$&')}/**)`);
  const given = settings['permissions'] as { allow?: string[] } | undefined;
  return { ...settings, permissions: { ...given, allow: [...(given?.allow ?? []), ...inside.map((one) => `Read${one}`)], deny: inside.map((one) => `Edit${one}`) } };
}

/** LUDYN's settings with what keeps the member outside every project in her own folder added. */
function confined(settings: Record<string, unknown>, confine: LaunchRequest['confine']): Record<string, unknown> {
  return confine ? { ...settings, permissions: { ...(settings['permissions'] as Record<string, unknown>), ...confinedPermissions(confine) } } : settings;
}

export const claudeCodeAdapter: CliAdapter = {
  id: 'claude-code',
  displayName: 'Claude Code',
  installUrl: 'https://code.claude.com/docs/en/setup',
  executableName: 'claude',
  takesFirstMessage: true,
  // Printed by the real 2.1.352, which then ends with 1 (2026-12-26): a conversation nothing was ever said in is not kept.
  noSuchConversation: /No conversation found with session ID/,
  reportsTurnStart: true,
  reportsAtPrompt: true,
  ringsForAttention: false,
  refreshesBriefOnResume: true,
  warnsBeforeActing: true,
  hasLudynTools: true,

  // The native installer's location (https://code.claude.com/docs/en/setup).
  picksConversation: true,

  installFolders: (env) => (env['USERPROFILE'] ? [path.join(env['USERPROFILE'], '.local', 'bin')] : []),

  plan(request: LaunchRequest) {
    const instructionsFile = path.join(request.handoffDir, 'instructions.md');
    const settingsFile = path.join(request.handoffDir, 'claude-code-settings.json');
    const toolsFile = path.join(request.handoffDir, 'claude-code-tools.json');
    const briefFile = path.join(request.handoffDir, 'brief-on-resume.md');
    const resumeBrief = request.mode === 'resume' && request.brief.trim() !== '' ? resumeBriefHook(briefFile, process.env) : undefined;

    // A fresh conversation gets an ID chosen here, so it can be resumed by ID later.
    const conversationId =
      request.mode === 'resume' ? request.conversationId : request.forkOf ? null : randomUUID();
    // A copy of a conversation gets an ID of its own from Claude Code; its first report says which.
    const args = request.forkOf
      ? ['--resume', request.forkOf, '--fork-session']
      : // Without an ID, `claude --resume` opens its own list to choose from (https://code.claude.com/docs/en/cli-reference).
        request.pick
        ? ['--resume']
      : request.mode === 'fresh'
        ? ['--session-id', conversationId!]
        : conversationId
          ? ['--resume', conversationId]
          : ['--continue'];

    args.push('--append-system-prompt-file', instructionsFile, '--settings', settingsFile, '--mcp-config', toolsFile, ...(request.serversFile && !request.onlyLudynTools ? [request.serversFile] : []));
    // Only LUDYN's tool server, when the user asked for that.
    if (request.onlyLudynTools) args.push('--strict-mcp-config');
    if (request.confine) args.push(...confinedArgs());
    // --add-dir: more folders to read and edit in (https://code.claude.com/docs/en/cli-reference). Asking first stays as it is.
    else for (const folder of request.extraFolders ?? []) args.push('--add-dir', folder);
    args.push('--permission-mode', request.permissionMode === 'auto' ? 'auto' : 'default');
    if (request.model !== '') args.push('--model', request.model);
    // --effort: low, medium, high, xhigh, max (https://code.claude.com/docs/en/model-config#adjust-effort-level).
    if (request.effort) args.push('--effort', request.effort);
    // The opening prompt: `claude "query"` starts the interactive session with it (https://code.claude.com/docs/en/cli-reference).
    // After "--", so a message that begins with a dash is not read as an option.
    // (Also on a resume, `claude -r <id> "query"`, for the one who is only ever started by what the user sends.)
    if ((request.mode === 'fresh' || request.confine) && request.firstMessage) args.push('--', request.firstMessage);

    return {
      args,
      env: { [SIGNAL_TOKEN_ENV]: request.signalToken, ...(request.answerToken ? { [ANSWER_TOKEN_ENV]: request.answerToken } : {}) },
      files: [
        { path: instructionsFile, content: request.instructions },
        {
          path: settingsFile,
          content:
            JSON.stringify(
              {
                ...confined(readOnly(claudeCodeSettings(request.signalUrl, resumeBrief, request.answerToken ? request.answerUrl : undefined), request.readFolders ?? []), request.confine),
                // Fast mode for this start only, said either way: what the member's switch shows is what it is
                // (https://code.claude.com/docs/en/fast-mode). The user's own settings file is not changed.
                ...(request.fastMode === undefined ? {} : { fastMode: request.fastMode }),
                // LUDYN's statusLine forwards Claude Code's report, then prints the user's own line.
                statusLine: relayStatusLine({
                  statusUrl: request.statusUrl,
                  statusToken: request.statusToken,
                  user: request.claudeStatusLine?.user ?? null,
                  gitBash: request.claudeStatusLine?.gitBash ?? null,
                }),
              },
              null,
              2,
            ) + '\n',
        },
        ...(resumeBrief ? [{ path: briefFile, content: briefOnResume(request.brief) }] : []),
        { path: toolsFile, content: JSON.stringify(claudeCodeToolServers(request.toolsUrl), null, 2) + '\n' },
      ],
      conversationId,
    };
  },

  conversationIdFrom: (body) => (typeof body['session_id'] === 'string' ? body['session_id'] : null),
};

import type { CliId } from '../../shared/api-types.ts';

// How a copy of a member's conversation is started for a call. Two things hold for each: the member's own conversation is
// only read (it is forked, never resumed), and the copy can read but not change anything, by the CLI's own switches.
//
// - Claude Code: --fork-session gives the copy an ID of its own and leaves the original as it is
//   (https://code.claude.com/docs/en/sessions); --tools names the only tools there are: no writing, no commands. Plan mode is
//   not used: a command run while planning can change files (https://code.claude.com/docs/en/permission-modes).
//   --no-session-persistence keeps the copy off the disk; its use together with --fork-session is not written down, so what
//   may be left is removed too (copies.ts). Hooks of the project's settings would run commands: they are off for this run.
// - Codex: `codex exec fork` starts a new session from an earlier one. --sandbox read-only: it reads by running commands,
//   and the sandbox keeps those from writing. --ephemeral: no session file. Never `exec resume`: that goes on in the
//   member's own conversation, with or without --ephemeral. (codex exec --help, 0.166.0)
// - Antigravity CLI: /fork is not there in print mode (https://antigravity.google/docs/fork): it cannot be called.

/** What may stand on a command line as a conversation's ID: never an option, a path or a pattern. */
export const isConversationId = (id: string): boolean => /^[A-Za-z0-9][A-Za-z0-9-]{3,63}$/.test(id);

/** Whether a member on this CLI can be called at all. */
export const canBeCalled = (cli: CliId): boolean => cli === 'claude-code' || cli === 'codex';

/** The start of a copy; `conversationId` is the member's own, only read. Null when this CLI has no way to do it. */
export function callArgs(cli: CliId, conversationId: string, model = ''): string[] | null {
  if (!canBeCalled(cli)) return null;
  if (!isConversationId(conversationId)) throw new Error('Not a conversation ID.');
  const withModel = model === '' ? [] : ['--model', model];
  if (cli === 'claude-code') {
    return [
      '-p',
      '--resume',
      conversationId,
      '--fork-session',
      '--no-session-persistence',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'dontAsk',
      '--tools',
      'Read,Grep,Glob',
      '--disallowedTools',
      'mcp__*',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--settings',
      JSON.stringify({ disableAllHooks: true }),
      ...withModel,
    ];
  }
  // --ignore-user-config leaves out the MCP servers members were given; where the sign-in is kept is said here instead.
  return ['--ask-for-approval', 'never', 'exec', '--sandbox', 'read-only', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '-c', 'cli_auth_credentials_store="file"', '--json', ...withModel, 'fork', conversationId, '-'];
}

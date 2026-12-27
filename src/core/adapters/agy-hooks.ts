import { AGY_TOOLS } from '../knowledge/lesson-guard.ts';
import { hookCommand, hookScript } from './codex-hooks.ts';

// Antigravity CLI's workspace hooks: the file LUDYN may put at <project>/.agents/hooks.json once the user agrees, on
// the same card as the tools' file (agy-tools-relay.ts). Format, tool names and answers:
// https://antigravity.google/docs/hooks/ (read 2026-12-19).
//
// The file maps a name to its hooks. A project has one such file, so LUDYN's features do not each write one: each has its
// named parts in AGY_HOOKS below, and agyHooksJson() puts them together.
//
// Two things are not documented and wait for a hands-on check: whether agy passes its environment to hooks, and whether
// the reason reaches the model or only the user.
//
// Like Codex's file it holds no secret and no address, and outside LUDYN it prints {} (nothing decided). agy logs and
// ignores a hook that fails, so LUDYN's trouble never stops the work. On Windows agy runs the command through cmd.exe,
// whose line may be 8191 characters at most
// (https://learn.microsoft.com/en-us/troubleshoot/windows-client/shell-experience/command-line-string-limitation).

export const AGY_HOOKS_FILE = '.agents/hooks.json';

type AgyHooks = Record<string, Array<{ matcher: string; hooks: Array<{ type: 'command'; command: string; timeout: number }> }>>;

/** The check before acting. */
function beforeActing(): AgyHooks {
  const command = hookCommand(hookScript('LUDYN_SIGNAL_URL', 'LUDYN_SIGNAL_TOKEN', '', 'guard', '{}'));
  return { PreToolUse: [{ matcher: `^(${Object.values(AGY_TOOLS).join('|')})$`, hooks: [{ type: 'command', command, timeout: 10 }] }] };
}

/** Every feature's hooks, by the name agy knows them by. Another feature adds its line here. */
const AGY_HOOKS: Record<string, () => AgyHooks> = {
  'ludyn-before-acting': beforeActing,
};

export function agyHooksJson(): string {
  return JSON.stringify(Object.fromEntries(Object.entries(AGY_HOOKS).map(([name, hooks]) => [name, hooks()])), null, 2) + '\n';
}

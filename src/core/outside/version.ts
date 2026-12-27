import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { startCommand } from '../adapters/locate.ts';

// The version of Claude Code that has everything LUDYN asks of it to keep the member outside every project in her own
// folder (https://code.claude.com/docs/en/permissions and /cli-reference): --restricted from 2.1.248, refusing reads
// outside the working folder from 2.1.257, refusing writes from 2.1.314. An older one would run without them.
export const NEEDED_VERSION = '2.1.314';

const known = new Map<string, string | null>();

/** What a CLI says its version is, or null when it does not say. Asked again when the program file changes. */
export function cliVersion(executable: string, env: NodeJS.ProcessEnv): string | null {
  let key = executable;
  try {
    const { mtimeMs, size } = statSync(executable);
    key = `${executable}|${mtimeMs}|${size}`;
  } catch {
    return null;
  }
  const before = known.get(key);
  if (before !== undefined) return before;
  let version: string | null = null;
  try {
    const { file, args } = startCommand(executable, ['--version'], env);
    // As at every other start of agy: asking must not set off its update, which would exchange the program being asked
    // (https://antigravity.google/docs/cli/troubleshooting). The other CLIs do not know this name.
    const ran = spawnSync(file, typeof args === 'string' ? [args] : args, { env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }, encoding: 'utf8', timeout: 15_000, windowsHide: true, windowsVerbatimArguments: typeof args === 'string', stdio: ['ignore', 'pipe', 'ignore'] });
    version = ran.status === 0 ? (/(\d+\.\d+\.\d+)/.exec(ran.stdout)?.[1] ?? null) : null;
  } catch {
    version = null;
  }
  // "Does not say" is not remembered: it may have been a moment's trouble.
  if (version !== null) known.set(key, version);
  return version;
}

export function newEnough(version: string | null, needed = NEEDED_VERSION): boolean {
  if (version === null) return false;
  const a = version.split('.').map(Number);
  const b = needed.split('.').map(Number);
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index]! > b[index]!;
  return true;
}

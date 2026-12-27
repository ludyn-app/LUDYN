import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { CliInfo } from '../../shared/api-types.ts';
import type { CliAdapter } from './adapter.ts';

const DEFAULT_EXTENSIONS = ['.exe', '.cmd', '.bat'];

function isFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/**
 * Finds a CLI the way a command prompt would (PATH, then PATHEXT order limited to things that
 * can be started), then in the folders the vendor's installer is documented to use.
 */
export function locateCli(adapter: CliAdapter, env: NodeJS.ProcessEnv): string | null {
  const pathValue = env['PATH'] ?? env['Path'] ?? '';
  const folders = [
    ...pathValue.split(path.delimiter).filter((folder) => folder.trim() !== ''),
    ...adapter.installFolders(env),
  ];
  for (const folder of folders) {
    for (const extension of DEFAULT_EXTENSIONS) {
      const candidate = path.join(folder.replace(/^"|"$/g, ''), adapter.executableName + extension);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

/** A path the user set by hand wins over searching; it must point at an existing file. */
export function resolveCli(adapter: CliAdapter, env: NodeJS.ProcessEnv, configuredPath: string): string | null {
  const configured = configuredPath.trim().replace(/^"|"$/g, '');
  if (configured !== '') return isFile(configured) ? configured : null;
  return locateCli(adapter, env);
}

export function describeCli(adapter: CliAdapter, env: NodeJS.ProcessEnv, configuredPath = ''): CliInfo {
  const executablePath = resolveCli(adapter, env, configuredPath);
  return {
    id: adapter.id,
    displayName: adapter.displayName,
    available: executablePath !== null,
    executablePath,
    installUrl: adapter.installUrl,
    warnsBeforeActing: adapter.warnsBeforeActing,
  };
}

// ---- starting a .cmd / .bat ---------------------------------------------------------------------------------------
// A batch file cannot be started directly; it has to go through cmd.exe, which re-reads the command line with its own
// rules. The functions below quote arguments so that they arrive in the program unchanged.

/** Quotes one argument the way the Microsoft C runtime splits a command line. */
function quoteForProgram(argument: string): string {
  if (argument !== '' && !/[\s"]/.test(argument)) return argument;
  let quoted = '"';
  let backslashes = 0;
  for (const character of argument) {
    if (character === '\\') {
      backslashes += 1;
      continue;
    }
    if (character === '"') {
      quoted += '\\'.repeat(backslashes * 2 + 1) + '"';
    } else {
      quoted += '\\'.repeat(backslashes) + character;
    }
    backslashes = 0;
  }
  return quoted + '\\'.repeat(backslashes * 2) + '"';
}

/** Puts a caret before every character cmd.exe would otherwise act on. */
const escapeForCmd = (text: string) => text.replace(/([()%!^"<>&|])/g, '^$1');

export interface StartCommand {
  file: string;
  /** An array is quoted by the terminal host; a string is used as the raw command line. */
  args: string[] | string;
}

/** Windows' limit for a program's command line, and cmd.exe's for the line it reads. */
export const PROGRAM_LINE_LIMIT = 32_767;
export const CMD_LINE_LIMIT = 8_191;

/** The start command would be longer than Windows allows: the CLI would not start at all. */
export class StartCommandTooLong extends Error {
  readonly length: number;
  readonly limit: number;

  constructor(length: number, limit: number) {
    super(`Start command of ${length} characters; this way of starting a CLI on Windows takes at most ${limit}.`);
    this.length = length;
    this.limit = limit;
  }
}

/**
 * The program and script an npm .cmd shim runs. npm writes shims that run "%dp0%\\node.exe" (or
 * node from PATH) with a script path relative to the shim's folder. Running that pair directly
 * skips cmd.exe and its 8191-character limit. Anything unexpected → null, and the shim is run
 * through cmd.exe as before.
 */
export function resolveShim(shimPath: string, env: NodeJS.ProcessEnv): { node: string; script: string } | null {
  let text: string;
  try {
    text = readFileSync(shimPath, 'utf8');
  } catch {
    return null;
  }
  const scripts = [...text.matchAll(/"%~?dp0%?\\([^"%*]+?\.(?:c|m)?js)"/gi)].map((match) => match[1]!);
  if (scripts.length !== 1) return null;
  const folder = path.dirname(shimPath);
  const script = path.join(folder, scripts[0]!);
  if (!isFile(script)) return null;
  const besideIt = path.join(folder, 'node.exe');
  const node = isFile(besideIt) ? besideIt : searchPath('node.exe', env);
  return node ? { node, script } : null;
}

function searchPath(name: string, env: NodeJS.ProcessEnv): string | null {
  for (const folder of (env['PATH'] ?? env['Path'] ?? '').split(path.delimiter)) {
    if (folder === '') continue;
    const candidate = path.join(folder, name);
    if (isFile(candidate)) return candidate;
  }
  return null;
}

/** The length of the start command and the limit of the way it would start, without starting anything. */
export function measureStartCommand(executable: string, args: string[], env: NodeJS.ProcessEnv): { length: number; limit: number } {
  try {
    const command = startCommand(executable, args, env);
    return typeof command.args === 'string' ? { length: command.args.length, limit: CMD_LINE_LIMIT } : { length: programLineLength(command.file, command.args), limit: PROGRAM_LINE_LIMIT };
  } catch (error) {
    if (error instanceof StartCommandTooLong) return { length: error.length, limit: error.limit };
    throw error;
  }
}

/** How long Windows sees a program's command line once the terminal host has quoted it. */
export function programLineLength(file: string, args: string[]): number {
  return [file, ...args].map(quoteForProgram).join(' ').length + 1;
}

export function startCommand(executable: string, args: string[], env: NodeJS.ProcessEnv): StartCommand {
  const direct = (file: string, list: string[]): StartCommand => {
    const length = programLineLength(file, list);
    if (length > PROGRAM_LINE_LIMIT) throw new StartCommandTooLong(length, PROGRAM_LINE_LIMIT);
    return { file, args: list };
  };
  if (!/\.(cmd|bat)$/i.test(executable)) return direct(executable, args);
  const shim = resolveShim(executable, env);
  if (shim) return direct(shim.node, [shim.script, ...args]);

  if (args.some((argument) => /[\r\n]/.test(argument))) {
    throw new Error('An argument with a line break cannot be passed to a batch file.');
  }
  // The batch file forwards its arguments with %*, which makes cmd.exe read them a second
  // time, so they are escaped twice.
  const forwarded = args.map((argument) => escapeForCmd(escapeForCmd(quoteForProgram(argument))));
  const commandLine = [escapeForCmd(quoteForProgram(executable)), ...forwarded].join(' ');
  if (commandLine.length > CMD_LINE_LIMIT) throw new StartCommandTooLong(commandLine.length, CMD_LINE_LIMIT);
  // /v:off: delayed expansion off for this cmd.exe whatever the registry says. With it on, a "!" in an argument makes
  // cmd.exe read the line once more after the carets are gone, and a following & runs as a command. The later switch
  // wins, so it overrides a default turned on in the registry.
  return {
    file: env['ComSpec'] ?? 'cmd.exe',
    args: `/d /v:off /s /c "${commandLine}"`,
  };
}

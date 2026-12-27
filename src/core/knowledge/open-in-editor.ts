import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { startCommand } from '../adapters/locate.ts';
import { unprocessable } from '../errors.ts';
import { parseFileRef, type KeptFile } from './sources.ts';

// "Open the source at its line". Only a file inside the project folder is opened. Nothing goes
// through a shell except cmd.exe for a batch file (code.cmd), with the same escaping LUDYN uses to
// start CLIs.

export type EditorChoice = 'system' | 'vscode' | 'custom';

/** Splits a command line into words, keeping "quoted parts" together. */
export function splitCommand(command: string): string[] {
  const words: string[] = [];
  let current = '';
  let quoted = false;
  let started = false;
  for (const character of command) {
    if (character === '"') {
      quoted = !quoted;
      started = true;
    } else if (/\s/.test(character) && !quoted) {
      if (started) words.push(current);
      current = '';
      started = false;
    } else {
      current += character;
      started = true;
    }
  }
  if (started) words.push(current);
  return words;
}

function findOnPath(name: string, env: NodeJS.ProcessEnv): string | null {
  if (path.isAbsolute(name)) return existsSync(name) ? name : null;
  const extensions = path.extname(name) ? [''] : ['.exe', '.cmd', '.bat'];
  for (const folder of (env['PATH'] ?? env['Path'] ?? '').split(path.delimiter)) {
    if (folder === '') continue;
    for (const extension of extensions) {
      const candidate = path.join(folder, name + extension);
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/** What would be run: program and arguments (exposed for tests). */
export function editorCommand(choice: EditorChoice, custom: string, file: string, line: number | null): { program: string; args: string[] } {
  if (choice === 'vscode') return { program: 'code', args: ['--goto', line ? `${file}:${line}` : file] };
  if (choice === 'custom') {
    const words = splitCommand(custom.trim());
    if (words.length === 0) throw unprocessable('editor_not_set', 'Set the command for your editor in Settings first.');
    const fill = (word: string) => word.split('{file}').join(file).split('{line}').join(String(line ?? 1));
    return { program: fill(words[0]!), args: words.slice(1).map(fill) };
  }
  return { program: 'explorer.exe', args: [file] };
}

export function openInEditor(options: { folder: string | undefined; kept?: KeptFile; ref: string; choice: EditorChoice; custom: string; env: NodeJS.ProcessEnv }): { file: string; line: number | null } {
  if (!options.folder) throw unprocessable('project_folder_missing', "The project's folder cannot be found.");
  const parsed = parseFileRef(options.ref);
  const kept = options.kept?.(parsed.file);
  const full = kept ?? path.resolve(options.folder, parsed.file.replace(/^\/+/, ''));
  if ((kept === undefined && !full.startsWith(path.resolve(options.folder) + path.sep)) || !existsSync(full) || !statSync(full).isFile()) {
    throw unprocessable('source_missing', `The file ${parsed.file} is not in the project.`);
  }
  const line = parsed.range?.from ?? null;
  const { program, args } = editorCommand(options.choice, options.custom, full, line);
  const executable = findOnPath(program, options.env);
  if (!executable) throw unprocessable('editor_not_found', `${program} was not found. Check the editor in Settings.`);
  const command = startCommand(executable, args, options.env);
  const child =
    typeof command.args === 'string'
      ? spawn(command.file, [command.args], { env: options.env, detached: true, stdio: 'ignore', windowsVerbatimArguments: true, windowsHide: true })
      : spawn(command.file, command.args, { env: options.env, detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
  return { file: full, line };
}

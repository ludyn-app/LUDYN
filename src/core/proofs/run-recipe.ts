import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { endChild, whenEnded } from '../process-tree.ts';
import { terminalEnvironment } from '../sessions/session-manager.ts';

// Running one check recipe. LUDYN runs it itself, not in anyone's terminal:
// - `cmd.exe /d /s /c "<command>"`, the same shape as the dev commands, with the command exactly as approved;
// - standard input is closed from the start: a command that waits for input gets nothing and LUDYN answers nothing;
// - the environment is filtered like the dev commands' (no LUDYN_ token of any kind);
// - past its timeout only the process tree LUDYN started is ended (by its pid, never by a name), and only while the
//   command still runs: once it has ended, its own exit code is the result, though something it left keeps the output;
// - everything it prints is kept as the exhibit, at most 10 MB (then the last 10 MB, said so).

export const MAX_EXHIBIT_BYTES = 10 * 1024 * 1024;
/** Not for commands either: the Antigravity CLI's own switch. */
const NOT_FOR_COMMANDS = ['AGY_CLI_DISABLE_AUTO_UPDATE'];

export interface RecipeRun {
  exitCode: number | null;
  timedOut: boolean;
  /** The command could not be started at all (a missing shell, a bad folder). */
  error: string | null;
  bytes: number;
  truncated: boolean;
  /** Something the command left running still held its output: what came later is not in the exhibit. */
  outputHeld: boolean;
  sha256: string;
  ms: number;
  /** The process id it ran as (tests check that only this one is ever ended). */
  pid: number | undefined;
}

export function recipeEnvironment(base: NodeJS.ProcessEnv): Record<string, string> {
  const env = terminalEnvironment(base, {});
  for (const name of NOT_FOR_COMMANDS) delete env[name];
  return env;
}

export function runRecipe(input: { command: string; cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; outFile: string; maxBytes?: number }): Promise<RecipeRun> {
  const max = input.maxBytes ?? MAX_EXHIBIT_BYTES;
  const env = recipeEnvironment(input.env);
  const shell = env['ComSpec'] ?? env['COMSPEC'] ?? 'C:\\Windows\\System32\\cmd.exe';
  const started = Date.now();
  return new Promise((resolve) => {
    // The last `max` bytes of everything printed, in the order it came (both streams).
    const chunks: Buffer[] = [];
    let kept = 0;
    let total = 0;
    const keep = (chunk: Buffer) => {
      total += chunk.length;
      chunks.push(chunk);
      kept += chunk.length;
      while (kept > max && chunks.length > 0) {
        const first = chunks[0]!;
        const over = kept - max;
        if (first.length <= over) {
          chunks.shift();
          kept -= first.length;
        } else {
          chunks[0] = first.subarray(over);
          kept -= over;
        }
      }
    };
    let timedOut = false;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (exitCode: number | null, error: string | null, pid: number | undefined, outputHeld = false) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const content = Buffer.concat(chunks);
      mkdirSync(path.dirname(input.outFile), { recursive: true });
      writeFileSync(input.outFile, content);
      resolve({ exitCode: timedOut ? null : exitCode, timedOut, error, bytes: total, truncated: total > content.length, outputHeld, sha256: createHash('sha256').update(content).digest('hex'), ms: Date.now() - started, pid });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shell, ['/d', '/s', '/c', `"${input.command}"`], { cwd: input.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: true });
    } catch (error) {
      finish(null, (error as Error).message, undefined);
      return;
    }
    timer = setTimeout(() => {
      timedOut = true;
      endChild(child);
    }, input.timeoutMs);
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    child.on('error', (error) => finish(null, error.message, child.pid));
    whenEnded(child, (code, outputHeld) => finish(code, null, child.pid, outputHeld), () => clearTimeout(timer));
  });
}

/** Windows console code pages LUDYN can read, to the names TextDecoder knows. */
const CODE_PAGES: Record<number, string> = { 950: 'big5', 936: 'gbk', 932: 'shift_jis', 949: 'euc-kr', 866: 'ibm866', 1252: 'windows-1252', 65001: 'utf-8' };
let consoleDecoder: TextDecoder | null = null;

/**
 * What a recipe printed, as text. Programs that print UTF-8 are read as it; the console's own messages (cmd's built-in
 * commands on a Chinese Windows, say) come in the console's code page, so output that is not valid UTF-8 is read with
 * that code page instead (asked once with chcp). The exhibit file keeps the bytes as they came; only the reading differs.
 */
export function outputText(content: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    if (!consoleDecoder) {
      let page = 0;
      if (process.platform === 'win32') {
        const asked = spawnSync(process.env['ComSpec'] ?? 'cmd.exe', ['/d', '/c', 'chcp'], { windowsHide: true, encoding: 'latin1' });
        page = Number(/(\d+)\s*$/.exec(asked.stdout ?? '')?.[1] ?? 0);
      }
      consoleDecoder = new TextDecoder(CODE_PAGES[page] ?? 'windows-1252');
    }
    return consoleDecoder.decode(content);
  }
}

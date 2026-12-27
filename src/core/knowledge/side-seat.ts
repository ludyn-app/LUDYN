import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CliId } from '../../shared/api-types.ts';
import type { CliAdapter } from '../adapters/adapter.ts';
import { resolveCli, startCommand } from '../adapters/locate.ts';
import { unprocessable } from '../errors.ts';
import { runGit } from '../people/git.ts';
import { endChild, whenEnded } from '../process-tree.ts';

// The side seat (臨時席): a CLI LUDYN starts for one activity, without a terminal, in the project
// folder, read-only, that must answer with JSON of a given shape. It is not a member: no quests,
// no drawer, no tool server.
//
// Read-only, per the official documentation (not tried with the real CLIs):
// - Claude Code: -p, --permission-mode dontAsk, --tools "Read,Grep,Glob", --disallowedTools "mcp__*",
//   --output-format json, --json-schema (https://code.claude.com/docs/en/cli-reference,
//   https://code.claude.com/docs/en/permission-modes).
// - Codex: exec --sandbox read-only, --ask-for-approval never, --output-schema, --output-last-message
//   (https://developers.openai.com/codex/cli/reference, https://developers.openai.com/codex/sandboxing).
// - Antigravity CLI (measured): -p <prompt>, --output-format json, --json-schema, --mode plan
//   (https://antigravity.google/docs/cli/headless, https://antigravity.google/docs/cli/modes).
// And LUDYN's own check: `git status --porcelain` and HEAD before and after; a difference is reported.

type JsonType = 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean';

export interface JsonSchema {
  /** One type, or one type and null (a field that may be empty: strict answer shapes have no optional fields). */
  type: JsonType | [JsonType, 'null'];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  additionalProperties?: boolean;
  description?: string;
}

export interface SideSeatRun {
  ok: boolean;
  output: unknown;
  /** Every prompt as it was sent, retries included (the round table's debug view). */
  prompts: string[];
  attempts: number;
  error: string | null;
  /** The CLI had ended, but something it started still held its output: what came later was not collected. */
  outputHeld?: true;
  /** No answer, because the CLI reached for something it may not do without asking the user. */
  needsPermission?: true;
  /** The project's files or HEAD were different afterwards. */
  touchedProject: boolean;
  engine: CliId;
  ms: number;
}

export interface SideSeatOptions {
  adapters: Record<CliId, CliAdapter>;
  /** The environment of the sign-in to use; throws when the CLI may not start. There is no other environment to fall back to. */
  signedIn(cli: CliId): Promise<NodeJS.ProcessEnv>;
  executablePath(cli: CliId): string;
  /** How many side seats may run at once (setting sideSeat.max). */
  maxAtOnce(): number;
  /** Puts the user's name where LUDYN's words have its mark (shared/user-name.ts). */
  named?(text: string): string;
}

const RETRIES = 2;

/** A small check of the shapes LUDYN asks for: object fields, required keys, types, arrays. */
/**
 * Whether an answer shape is one the CLIs accept in strict mode (OpenAI structured outputs, which
 * Codex uses): every object says additionalProperties: false and lists all its properties as
 * required. Null when it is; else what is wrong, with where.
 */
export function strictProblem(schema: JsonSchema, at = 'schema'): string | null {
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === 'object') {
    if (schema.additionalProperties !== false) return `${at}: additionalProperties must be false`;
    const keys = Object.keys(schema.properties ?? {});
    const missing = keys.filter((key) => !(schema.required ?? []).includes(key));
    if (missing.length > 0) return `${at}: every property must be required (make it nullable instead): ${missing.join(', ')}`;
    for (const key of keys) {
      const problem = strictProblem(schema.properties![key]!, `${at}.${key}`);
      if (problem) return problem;
    }
  }
  if (type === 'array' && schema.items) return strictProblem(schema.items, `${at}[]`);
  return null;
}

/** The same shape with additionalProperties: false on every object, as strict mode wants. */
export function closed(schema: JsonSchema): JsonSchema {
  return {
    ...schema,
    ...(schema.properties ? { properties: Object.fromEntries(Object.entries(schema.properties).map(([key, inner]) => [key, closed(inner)])), additionalProperties: false } : {}),
    ...(schema.items ? { items: closed(schema.items) } : {}),
  };
}

export function fitsSchema(value: unknown, schema: JsonSchema, at = 'answer'): string | null {
  if (Array.isArray(schema.type)) {
    if (value === null) return null;
    return fitsSchema(value, { ...schema, type: schema.type[0] }, at);
  }
  switch (schema.type) {
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return `${at} is not an object`;
      for (const key of schema.required ?? []) if (!(key in (value as Record<string, unknown>))) return `${at}.${key} is missing`;
      if (schema.additionalProperties === false) {
        const extra = Object.keys(value as Record<string, unknown>).find((key) => !(key in (schema.properties ?? {})));
        if (extra) return `${at}.${extra} is not asked for`;
      }
      for (const [key, inner] of Object.entries(schema.properties ?? {})) {
        if (key in (value as Record<string, unknown>)) {
          const problem = fitsSchema((value as Record<string, unknown>)[key], inner, `${at}.${key}`);
          if (problem) return problem;
        }
      }
      return null;
    }
    case 'array':
      if (!Array.isArray(value)) return `${at} is not a list`;
      for (const [index, item] of value.entries()) {
        const problem = schema.items ? fitsSchema(item, schema.items, `${at}[${index}]`) : null;
        if (problem) return problem;
      }
      return null;
    case 'string':
      return typeof value === 'string' ? null : `${at} is not text`;
    case 'number':
    case 'integer':
      return typeof value === 'number' ? null : `${at} is not a number`;
    case 'boolean':
      return typeof value === 'boolean' ? null : `${at} is not true or false`;
  }
}

/** A Windows command line holds 32,767 characters; room is left for the program, the schema and the other flags. */
export const ANTIGRAVITY_PROMPT_MAX = 24_000;

/** Why a prompt was not sent to an Antigravity CLI side seat (shown under "Details"). */
export const antigravityTooLong = (length: number, limit: number) => `this prompt has ${length} characters, more than the ${limit} that fit: an Antigravity CLI side seat is handed its prompt as a command-line argument`;

/** The command line for one non-interactive, read-only run (exposed for tests). */
export function sideSeatArgs(cli: CliId, schema: JsonSchema, files: { schema: string; answer: string }, prompt = '', toolless = false, model = '', readFolders: string[] = []): string[] {
  // A model the member uses, when one is set; otherwise the CLI's own default.
  const withModel = model === '' ? [] : ['--model', model];
  // --add-dir: more folders to read; the seat's tools write nothing.
  const alsoRead = readFolders.flatMap((folder) => ['--add-dir', folder]);
  if (cli === 'antigravity') {
    // Antigravity CLI: the prompt goes on the command line (agy -p does not read standard input: asked to, it
    // tried to run a command and was denied); plan mode writes nothing in the project. It has no option to leave
    // out the user's own MCP servers.
    return ['-p', prompt, '--output-format', 'json', '--json-schema', JSON.stringify(schema), '--mode', 'plan', ...alsoRead, ...withModel];
  }
  if (cli === 'claude-code') {
    // --strict-mcp-config with no --mcp-config: no MCP server at all, not even the user's own. toolless: --tools ""
    // leaves no built-in tool at all ("Use \"\" to disable all", cli-reference).
    // --no-session-persistence (print mode only): the run leaves no conversation behind (cli-reference).
    return ['-p', 'Follow the instructions given on standard input.', '--no-session-persistence', '--output-format', 'json', '--json-schema', JSON.stringify(schema), '--permission-mode', 'dontAsk', '--tools', toolless ? '' : 'Read,Grep,Glob', '--disallowedTools', 'mcp__*', '--strict-mcp-config', ...alsoRead, ...withModel];
  }
  // --ephemeral: no session file is left behind. --ignore-user-config: the MCP servers members were given are not this
  // run's; the sign-in is still found by CODEX_HOME, and where it is kept is said here instead (codex exec --help, 0.166.0).
  return ['--ask-for-approval', 'never', 'exec', '--ephemeral', '--ignore-user-config', '-c', 'cli_auth_credentials_store="file"', ...withModel, '--sandbox', 'read-only', '--output-schema', files.schema, '--output-last-message', files.answer, '-'];
}

/** What a run printed or wrote, as the JSON answer. */
export function answerOf(cli: CliId, stdout: string, answerFile: string): unknown {
  if (cli === 'codex') return JSON.parse(readFileSync(answerFile, 'utf8'));
  if (cli === 'antigravity') {
    // Structured_output; when a run made a plan first it came without it, so the last JSON object in
    // `response` is the answer (it still has to fit the shape).
    const printed = JSON.parse(stdout.trim().split('\n').filter(Boolean).at(-1) ?? '{}') as { structured_output?: unknown; response?: string };
    if (printed.structured_output !== undefined) return printed.structured_output;
    const text = printed.response ?? '';
    const last = text.lastIndexOf('{');
    for (let at = last; at >= 0; at = text.lastIndexOf('{', at - 1)) {
      try {
        return JSON.parse(text.slice(at, text.lastIndexOf('}') + 1));
      } catch {
        // an earlier brace, then
      }
    }
    return undefined;
  }
  const printed = JSON.parse(stdout.trim().split('\n').filter(Boolean).at(-1) ?? '{}') as { structured_output?: unknown; result?: unknown };
  if (printed.structured_output !== undefined) return printed.structured_output;
  return typeof printed.result === 'string' ? JSON.parse(printed.result) : printed.result;
}

/**
 * Antigravity CLI ends without an answer, and with exit code 0, when a tool it reached for needs a permission: run this
 * way it cannot ask, so it is refused. The names of what it reached for; none when that is not what happened.
 */
export function refusedActions(cli: CliId, stdout: string): string[] {
  if (cli !== 'antigravity') return [];
  try {
    const printed = JSON.parse(stdout.trim().split('\n').filter(Boolean).at(-1) ?? '{}') as { denied_actions?: Array<{ action?: unknown }> };
    return [...new Set((printed.denied_actions ?? []).map((one) => String(one.action ?? '').replace(/[^\w.-]/g, '').slice(0, 40)).filter(Boolean))];
  } catch {
    return [];
  }
}

export class SideSeat {
  #o: SideSeatOptions;
  #running = 0;
  #waiting: Array<() => void> = [];
  #children = new Set<ReturnType<typeof spawn>>();

  constructor(options: SideSeatOptions) {
    this.#o = options;
  }

  get running(): number {
    return this.#running;
  }

  async #slot(): Promise<() => void> {
    if (this.#running >= Math.max(1, this.#o.maxAtOnce())) await new Promise<void>((resolve) => this.#waiting.push(resolve));
    this.#running++;
    return () => {
      this.#running--;
      this.#waiting.shift()?.();
    };
  }

  async #state(folder: string): Promise<string> {
    const status = await runGit(folder, ['status', '--porcelain']);
    const head = await runGit(folder, ['rev-parse', 'HEAD']);
    return `${status.stdout.toString()}\n${head.stdout.toString()}`;
  }

  /** Stops every side seat now (the round table's "wrap up now"), each with everything it started. */
  stopAll(filter?: (child: ReturnType<typeof spawn>) => boolean): void {
    for (const child of this.#children) if (!filter || filter(child)) endChild(child);
  }

  async run(input: {
    cli: CliId;
    folder: string;
    prompt: string;
    schema: JsonSchema;
    timeoutMs: number;
    signal?: AbortSignal;
    /** Where the CLI runs, when not in the project folder (#30 runs it in an empty folder). The project folder is still
     * compared before and after. */
    cwd?: string;
    /** Folders outside the project's that the CLI may read too (Claude Code, Antigravity CLI). */
    readFolders?: string[];
    /** How many times a wrong answer is asked again (default 2; #30 asks none). */
    retries?: number;
    /** No tool at all where the CLI allows it (Claude Code). */
    toolless?: boolean;
    /** The model to ask for; '' (default) leaves it to the CLI. */
    model?: string;
    /** LUDYN's own check of an answer that fits the shape (too long, say): what is wrong, asked again like a shape problem; null when it is fine. */
    check?: (output: unknown) => string | null;
  }): Promise<SideSeatRun> {
    const adapter = this.#o.adapters[input.cli];
    const cliEnv = await this.#o.signedIn(input.cli);
    const executable = resolveCli(adapter, cliEnv, this.#o.executablePath(input.cli));
    if (!executable) throw unprocessable('cli_not_found', `${adapter.displayName} is not installed on this computer.`);
    // A shape the CLI would refuse is LUDYN's own mistake: say so plainly, without spending the user's quota.
    const shapeProblem = strictProblem(input.schema);
    if (shapeProblem) return { ok: false, output: null, prompts: [], attempts: 0, error: `LUDYN's answer shape is not one the CLIs accept (${shapeProblem})`, touchedProject: false, engine: input.cli, ms: 0 };
    const release = await this.#slot();
    const started = Date.now();
    const scratch = mkdtempSync(path.join(os.tmpdir(), 'ludyn-side-seat-'));
    const files = { schema: path.join(scratch, 'schema.json'), answer: path.join(scratch, 'answer.json') };
    writeFileSync(files.schema, JSON.stringify(input.schema));
    const prompts: string[] = [];
    let error: string | null = null;
    let output: unknown = null;
    let ok = false;
    let outputHeld = false;
    let needsPermission = false;
    const before = await this.#state(input.folder).catch(() => '');
    try {
      for (let attempt = 0; attempt <= (input.retries ?? RETRIES) && !ok; attempt++) {
        if (input.signal?.aborted) {
          error = 'stopped';
          break;
        }
        const asked = attempt === 0 ? input.prompt : `${input.prompt}\n\n[LUDYN] Your previous answer was not accepted: ${error}. Answer again with JSON of exactly the shape asked for.`;
        const prompt = this.#o.named?.(asked) ?? asked;
        prompts.push(prompt);
        rmSync(files.answer, { force: true });
        let stdout: string;
        try {
          if (input.cli === 'antigravity' && prompt.length > ANTIGRAVITY_PROMPT_MAX) throw new Error(antigravityTooLong(prompt.length, ANTIGRAVITY_PROMPT_MAX));
          stdout = await this.#once(cliEnv, executable, sideSeatArgs(input.cli, input.schema, files, prompt, input.toolless ?? false, input.model ?? '', input.readFolders), input.cwd ?? input.folder, prompt, input.timeoutMs, input.signal, () => (outputHeld = true));
        } catch (failure) {
          // The CLI itself failed (exit code, timeout, stopped): asking again would fail the same way.
          error = failure instanceof Error ? failure.message : String(failure);
          break;
        }
        try {
          output = answerOf(input.cli, stdout, files.answer);
          const refused = output === undefined ? refusedActions(input.cli, stdout) : [];
          needsPermission = refused.length > 0;
          const problem = fitsSchema(output, input.schema);
          const own = problem ? null : (input.check?.(output) ?? null);
          if (needsPermission) error = `there was no answer, because you reached for something that needs a permission (${refused.join(', ')}) and nobody can be asked here. Run no command: work with what is written here and with your tools that read files`;
          else if (problem) error = `the answer does not fit: ${problem}`;
          else if (own) error = own;
          else ok = true;
        } catch (failure) {
          error = `the answer is not JSON: ${failure instanceof Error ? failure.message : String(failure)}`;
        }
      }
    } finally {
      release();
      rmSync(scratch, { recursive: true, force: true });
    }
    const after = await this.#state(input.folder).catch(() => '');
    return { ok, output: ok ? output : null, prompts, attempts: prompts.length, error: ok ? null : error, ...(outputHeld ? { outputHeld } : {}), ...(!ok && needsPermission ? { needsPermission: true as const } : {}), touchedProject: before !== after, engine: input.cli, ms: Date.now() - started };
  }

  #once(cliEnv: NodeJS.ProcessEnv, executable: string, args: string[], folder: string, prompt: string, timeoutMs: number, signal: AbortSignal | undefined, onHeld: () => void): Promise<string> {
    const command = startCommand(executable, args, cliEnv);
    return new Promise((resolve, reject) => {
      // No member token: the side seat cannot reach LUDYN's tool server.
      const env = { ...Object.fromEntries(Object.entries(cliEnv).filter(([name]) => !/^LUDYN_/.test(name))), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
      const child =
        typeof command.args === 'string'
          ? spawn(command.file, [command.args], { cwd: folder, env, windowsVerbatimArguments: true, windowsHide: true })
          : spawn(command.file, command.args, { cwd: folder, env, windowsHide: true });
      this.#children.add(child);
      let stdout = '';
      let stderr = '';
      let done = false;
      const finish = (failure: Error | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.#children.delete(child);
        if (failure) reject(failure);
        else resolve(stdout);
      };
      // Out of time or stopped: the CLI ends with everything it started.
      const timer = setTimeout(() => {
        endChild(child);
        const last = `${stdout}\n${stderr}`.trim().slice(-600);
        finish(new Error(`timed out after ${timeoutMs} ms${last ? `; it last printed: ${last}` : ''}`));
      }, timeoutMs);
      const onAbort = () => {
        endChild(child);
        finish(new Error('stopped'));
      };
      signal?.addEventListener('abort', onAbort);
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
      child.on('error', (failure) => finish(failure));
      // The CLI's own error is at the end of what it printed (Codex prints a banner first).
      whenEnded(
        child,
        (code, outputHeld) => {
          if (outputHeld && !done) onHeld();
          finish(code === 0 ? null : new Error(`exited with code ${code}: ${stderr.trim().length > 1200 ? `${stderr.trim().split('\n')[0]} … ${stderr.trim().slice(-1000)}` : stderr.trim()}`));
        },
        () => clearTimeout(timer),
      );
      child.stdin.end(prompt, 'utf8');
    });
  }
}

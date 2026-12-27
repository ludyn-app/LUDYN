import { existsSync } from 'node:fs';
import path from 'node:path';
import { commandKey, dataLossOf, meetsMatch, onlyReads, type Action } from './before-acting.ts';
import type { TriggerMatch } from './shelf.ts';

// The check before acting, answered to the PreToolUse hook of Claude Code, Codex and Antigravity CLI. A command or a
// file write that meets a pitfall's match is denied before it runs, with the pitfall in the reason:
// - one that would delete or overwrite data: each time, but the same command from the same session within
//   HOLD_MINUTES goes through (the CLI's own permissions still apply);
// - any other: once for each pitfall in a session. After that the pitfall is only noted as additionalContext, which
//   reaches the member with the tool's result; that is why the first time cannot be a note;
// - one that only reads (cat, ls, git diff) and meets a pitfall that is only paths: only noted, reading does no harm.
// Nothing met: no answer, as before. Whatever goes wrong here lets the command through: LUDYN's own trouble must never
// stop a member's work.

/** How long a hold lasts: the same command again within it goes through. */
export const HOLD_MINUTES = 10;
/** A pitfall's title and claim as they go into the reason: control characters out, at most this long. */
export const WARNING_TEXT_MAX = 200;

/** The tools the hook is asked for (Claude Code's tool names). */
export const COMMAND_TOOLS = ['Bash', 'PowerShell'] as const;
export const WRITE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'] as const;
export const LESSON_GUARD_MATCHER = [...COMMAND_TOOLS, ...WRITE_TOOLS].join('|');
/** Codex's: Bash is in COMMAND_TOOLS; its file edits come as one patch text (https://learn.chatgpt.com/docs/hooks). */
export const PATCH_TOOL = 'apply_patch';
/** Antigravity CLI's, with their argument names (https://antigravity.google/docs/hooks/). */
export const AGY_TOOLS = { command: 'run_command', write: 'write_file', edit: 'edit_file' } as const;

type Language = 'zh-TW' | 'en';

// What the member reads (English written here).
const SAY = {
  held: {
    'zh-TW': (lines: string) => `LUDYN：書架上記過這個坑，先看一下再決定。\n${lines}\n確認沒問題的話，同一個指令再送一次就會放行。`,
    en: (lines: string) => `LUDYN: the shelf has this pitfall on record; look at it before deciding.\n${lines}\nIf it is fine, send the same command again and it will go through.`,
  },
  noted: {
    'zh-TW': (lines: string) => `LUDYN：書架上記過和這個指令有關的坑，留意一下。\n${lines}`,
    en: (lines: string) => `LUDYN: the shelf has a pitfall on record about this command; keep it in mind.\n${lines}`,
  },
};

export interface Pitfall {
  id: string;
  title: string;
  claim: string;
  match: TriggerMatch;
}

export interface GuardDeps {
  /** The pitfalls with a match this member's project may be warned with (its own and the studio shelf's). */
  pitfalls(projectId: string): Pitfall[];
  /** One use row per lesson; row ids (held rows wait for what the member does next). */
  warned(memberId: string, lessonIds: string[], held: boolean): number[];
  warningThen(rowIds: number[], report: 'resent' | 'changed' | 'dropped'): void;
  /**
   * Something LUDYN relays itself that this action would go around (the game engine, core/engine/guard.ts): what to say
   * instead, or null. Denied each time; sending it again does not let it through.
   */
  goesAround?(who: Who, action: Action, cwd: string): string | null;
  clock?: () => number;
  /** Whether a file is there (a Write over it, a > onto it). */
  exists?: (file: string) => boolean;
}

export interface Who {
  sessionId: string;
  memberId: string;
  projectId: string;
  projectFolder: string;
  language: Language;
}

interface Hold {
  key: string;
  lessonIds: string[];
  rowIds: number[];
  at: number;
  /** What the member did next is known (resent or changed). */
  settled: boolean;
}

/** A line of text a member wrote, made safe for one line of the reason: no control characters, at most `max`. */
export function oneLine(text: string, max = WARNING_TEXT_MAX): string {
  const clean = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...clean];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : clean;
}

/** `〔lesson:id〕標題：主張`, title and claim together cut to WARNING_TEXT_MAX. */
function lessonLine(pitfall: Pitfall): string {
  const title = oneLine(pitfall.title);
  const claim = oneLine(pitfall.claim);
  return `〔lesson:${pitfall.id}〕${oneLine(title && claim ? `${title}：${claim}` : title || claim)}`;
}

const objectOf = (value: unknown) => (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
const textOf = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value : null);

/**
 * The files a Codex patch names. Its hooks page does not give the patch's format; these header lines are from Codex's own
 * source (https://github.com/openai/codex/blob/main/codex-rs/apply-patch/src/parser.rs). Nothing read: null.
 */
export function patchAction(patch: string): Action | null {
  const files: string[] = [];
  const over: string[] = [];
  for (const [, header, name] of patch.matchAll(/^\*\*\* (Add File|Update File|Delete File|Move to): (.+?)\r?$/gm)) {
    files.push(name!);
    if (header !== 'Update File') over.push(name!);
  }
  return files.length > 0 ? { kind: 'write', files, over } : null;
}

/** What the hook says the member is about to do, or null for anything the guard does not look at. */
export function actionOf(body: Record<string, unknown>): Action | null {
  const command = (value: unknown): Action | null => (textOf(value) ? { kind: 'command', line: String(value) } : null);
  const write = (value: unknown, whole: boolean): Action | null => (textOf(value) ? { kind: 'write', files: [String(value)], over: whole ? [String(value)] : [] } : null);
  if (fromAgy(body)) {
    const call = objectOf(body['toolCall']);
    const args = objectOf(call['args']);
    if (call['name'] === AGY_TOOLS.command) return command(args['CommandLine']);
    if (call['name'] === AGY_TOOLS.write) return write(args['Path'], args['Append'] !== true);
    return call['name'] === AGY_TOOLS.edit ? write(args['Path'], false) : null;
  }
  const tool = body['tool_name'];
  const input = objectOf(body['tool_input']);
  if (typeof tool !== 'string') return null;
  if ((COMMAND_TOOLS as readonly string[]).includes(tool)) return command(input['command']);
  if (tool === PATCH_TOOL) return typeof input['command'] === 'string' ? patchAction(input['command']) : null;
  if ((WRITE_TOOLS as readonly string[]).includes(tool)) return write(input['file_path'] ?? input['notebook_path'], tool === 'Write');
  return null;
}

/** Antigravity CLI's hook body: the call is under toolCall, and its answer has another shape. */
const fromAgy = (body: Record<string, unknown>) => body['toolCall'] !== undefined;
/** A no with its reason, as the CLI that asked reads it. */
const denied = (agy: boolean, reason: string): Record<string, unknown> =>
  agy ? { decision: 'deny', reason } : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };

export class LessonGuard {
  readonly #deps: GuardDeps;
  readonly #clock: () => number;
  readonly #exists: (file: string) => boolean;
  /** Holds by session (one session cannot let another's command through). */
  readonly #holds = new Map<string, Hold[]>();
  /** The pitfalls each session has been held with, for as long as LUDYN runs: a command that loses nothing is held once. */
  readonly #seen = new Map<string, Set<string>>();

  constructor(deps: GuardDeps) {
    this.#deps = deps;
    this.#clock = deps.clock ?? Date.now;
    this.#exists = deps.exists ?? existsSync;
  }

  /** The hook's answer; {} (go on as usual) for anything unexpected, an error included. */
  answer(who: Who | undefined, body: Record<string, unknown>): Record<string, unknown> {
    try {
      return who ? this.#decide(who, body) : {};
    } catch {
      return {};
    }
  }

  /** Holds whose time is up with nothing sent after them: the member dropped it. Called on every answer and by a timer. */
  sweep(): void {
    const now = this.#clock();
    for (const [sessionId, holds] of this.#holds) {
      const kept = holds.filter((hold) => {
        if (now - hold.at < HOLD_MINUTES * 60_000) return true;
        if (!hold.settled) this.#deps.warningThen(hold.rowIds, 'dropped');
        return false;
      });
      if (kept.length > 0) this.#holds.set(sessionId, kept);
      else this.#holds.delete(sessionId);
    }
  }

  #decide(who: Who, body: Record<string, unknown>): Record<string, unknown> {
    this.sweep();
    const action = actionOf(body);
    if (!action) return {};
    const key = commandKey(action);
    const holds = this.#holds.get(who.sessionId) ?? [];
    // What the member did after a hold: the next command it sends is either the same one or another.
    for (const hold of holds.filter((one) => !one.settled)) {
      hold.settled = true;
      this.#deps.warningThen(hold.rowIds, hold.key === key ? 'resent' : 'changed');
    }
    const cwd = typeof body['cwd'] === 'string' && body['cwd'] !== '' ? body['cwd'] : who.projectFolder;
    const agy = fromAgy(body);
    const around = this.#deps.goesAround?.(who, action, cwd) ?? null;
    if (around !== null) return denied(agy, around);
    const met = this.#deps.pitfalls(who.projectId).filter((pitfall) => meetsMatch(action, pitfall.match, { projectFolder: who.projectFolder, cwd }));
    if (met.length === 0) return {};
    const loses =
      action.kind === 'command'
        ? dataLossOf(action.line, (target) => this.#exists(path.resolve(cwd, target))) !== null
        : (action.over ?? []).some((file) => this.#exists(path.resolve(cwd, file)));
    const heldBefore = new Set(holds.filter((hold) => hold.key === key).flatMap((hold) => hold.lessonIds));
    const seen = this.#seen.get(who.sessionId) ?? new Set<string>();
    const reads = action.kind === 'command' && onlyReads(action.line);
    const toHold = met.filter((pitfall) => !heldBefore.has(pitfall.id) && (loses || (!seen.has(pitfall.id) && !(reads && pitfall.match.commands.length === 0))));
    if (toHold.length > 0) {
      const lessonIds = toHold.map((pitfall) => pitfall.id);
      const rowIds = this.#deps.warned(who.memberId, lessonIds, true);
      this.#holds.set(who.sessionId, [...holds, { key, lessonIds, rowIds, at: this.#clock(), settled: false }]);
      this.#seen.set(who.sessionId, new Set([...seen, ...lessonIds]));
      const reason = SAY.held[who.language](toHold.map(lessonLine).join('\n'));
      return denied(agy, reason);
    }
    // Sent again within the time: the CLI's own permissions decide, LUDYN says nothing more.
    const toNote = met.filter((pitfall) => !heldBefore.has(pitfall.id));
    // Antigravity CLI has no way to add a note without deciding, so nothing is said and nothing recorded.
    if (toNote.length === 0 || agy) return {};
    this.#deps.warned(who.memberId, toNote.map((pitfall) => pitfall.id), false);
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: SAY.noted[who.language](toNote.map(lessonLine).join('\n')) } };
  }
}

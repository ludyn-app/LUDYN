import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { CliId, SheetItem, SheetQuestion, SheetTurn, SlipVoid } from '../../shared/api-types.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';
import { judgePermission, realPath, type HeavyReason } from './heavy.ts';
import type { AllowList, AllowRule, RuleProposal } from './always-allow.ts';
import type { YoloMark } from '../yolo/yolo.ts';
import { planCovers, type PlanPart } from './plan-edits.ts';
import { coverKeys } from '../conversation/cover.ts';

/** How long "allow once" is held to approve a heavy item. */
export const HOLD_TO_ALLOW_MS = 800;
/** Wet ink: how long a stamped answer can still be taken back before it goes to the CLI. */
export const INK_MS = 1500;
export const HEAVY_INK_MS = 3000;

// The worksheet (#13).
//
// Each turn of a member's CLI becomes a row; what happens in it (commands, changed files, question cards, permission
// cards) becomes rows under it. What LUDYN shows comes from the CLI's own reports (hooks), never from the terminal's
// text. Answers come only from the user's own click in LUDYN: a card waits, holding the CLI's hook open, until the
// user answers or the CLI stops waiting; then it goes to the terminal. What the CLI really got is taken from its later
// reports and shown over what LUDYN sent.

type Json = Record<string, unknown>;
const object = (value: unknown): Json | null => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Tools whose PostToolUse means a file changed (Claude Code's own tool names). */
const CHANGE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/** Why a clearance slip was sent back, as the CLI is told: who decided, and where. */
export const DENIED_MESSAGE = 'Declined by the person you work for, on the clearance slip in LUDYN. Do not run it; ask them if it is still needed.';

/** The hook's answer handed back to Claude Code (https://code.claude.com/docs/en/hooks). Empty: no decision. */
export type HookOutput = Record<string, unknown>;

/** A card in the waiting tray: whose it is, the card, and up to three lines of what its turn did before it. */
export interface WaitingCard {
  memberId: string;
  item: SheetItem;
  soFar: string[];
}

interface Waiting {
  sessionId: string;
  resolve(output: HookOutput): void;
  /** Wet ink: the user's answer, stamped, held back until the ink is dry. */
  ink?: { output: HookOutput; timer: ReturnType<typeof setTimeout> };
}

interface ItemRow {
  id: string;
  turn_id: string;
  member_id: string;
  kind: SheetItem['kind'];
  state: SheetItem['state'];
  data: string;
  created_at: string;
}

/** A turn as it is kept, for what puts it together with the CLI's own record (conversation/conversations.ts). */
export interface SheetRound {
  id: string;
  sessionId: string;
  cli: CliId;
  startedAt: string;
  endedAt: string | null;
  prompt: string;
  report: string;
  items: number;
  steps: number;
}

interface TurnRow {
  id: string;
  session_id: string;
  member_id: string;
  cli: CliId;
  started_at: string;
  ended_at: string | null;
  prompt: string;
  report: string;
}

/** A question card's questions, from AskUserQuestion's tool_input. Anything malformed is left out. */
export function questionsOf(input: unknown): SheetQuestion[] {
  const list = object(input)?.['questions'];
  if (!Array.isArray(list)) return [];
  return list
    .map((entry) => object(entry))
    .filter((entry): entry is Json => entry !== null && text(entry['question']) !== '')
    .map((entry) => ({
      question: text(entry['question']),
      header: text(entry['header']),
      options: (Array.isArray(entry['options']) ? entry['options'] : [])
        .map((option) => object(option))
        .filter((option): option is Json => option !== null && text(option['label']) !== '')
        .map((option) => ({ label: text(option['label']), description: text(option['description']) })),
      multiSelect: entry['multiSelect'] === true,
    }));
}

/** A short line for what a tool would do: the command, the file, or the tool's name. */
function summaryOf(tool: string, input: unknown): string {
  const fields = object(input) ?? {};
  return text(fields['command']) || text(fields['file_path']) || text(fields['notebook_path']) || text(fields['url']) || tool;
}

const sameInput = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The last lines of a text (a failed command's output: the last 10 lines show by themselves). */
export function lastLines(value: string, count = 10): string {
  const lines = value.replace(/\s+$/, '').split(/\r?\n/);
  return lines.slice(-count).join('\n');
}

/**
 * Lines added and removed by a file tool, from Claude Code's tool_response: the hunks of structuredPatch (lines starting
 * with "+" or "-"), or every line of a new file (type "create"). Null when the response says neither (not guessed).
 */
export function lineCounts(response: unknown): { added: number; removed: number } | null {
  const fields = object(response);
  if (!fields) return null;
  const patch = fields['structuredPatch'];
  if (fields['type'] === 'create' && typeof fields['content'] === 'string') {
    const content = fields['content'];
    return { added: content === '' ? 0 : content.replace(/\n$/, '').split('\n').length, removed: 0 };
  }
  if (!Array.isArray(patch)) return null;
  let added = 0;
  let removed = 0;
  for (const hunk of patch) {
    const lines = object(hunk)?.['lines'];
    if (!Array.isArray(lines)) return null;
    for (const line of lines) {
      if (typeof line !== 'string') continue;
      if (line.startsWith('+')) added++;
      else if (line.startsWith('-')) removed++;
    }
  }
  return { added, removed };
}

export class Worksheet {
  #db: DatabaseSync;
  #events: EventHub;
  /** Cards whose hook LUDYN is holding open, by item id. */
  #waiting = new Map<string, Waiting>();
  /** The open turn of each session. */
  #open = new Map<string, string>();
  /** The step under way in each session (PreToolUse until its PostToolUse). */
  #current = new Map<string, NonNullable<SheetTurn['current']>>();

  /** The folder of a member's project, for telling heavy items; undefined when unknown. */
  #folderOfMember: (memberId: string) => string | undefined;

  /** The always-allow list, set by the core. Null or switched off: every permission waits for the user. */
  alwaysAllow: {
    enabled(): boolean;
    pausedAll(): boolean;
    list: AllowList;
    projectOf(memberId: string): { id: string; folder: string } | undefined;
  } | null = null;

  /** The plan part a member works on whose file changes the user already said yes to, or null (set by the core). */
  planPart: ((memberId: string) => PlanPart | null) | null = null;

  /**
   * A request slip is settled (the decision wall): its stamped answer went to the CLI (answer), or it went to the
   * terminal, where LUDYN does not see what was chosen (answer null). Set by the core.
   */
  onDecided: ((card: { itemId: string; memberId: string; questions: SheetQuestion[]; answer: SheetItem['answer'] | null; at: string; yoloSince: string | null }) => void) | null = null;

  /** YOLO (set by the core): told of every card that comes in waiting, before anyone is; it may stamp it. */
  onArrived: ((card: { itemId: string; kind: SheetItem['kind']; questions: SheetQuestion[] }) => void) | null = null;

  /** A YOLO pick was taken back: its member waits for the user again (set by the core, for the member's status). */
  onWaitsAgain: ((memberId: string) => void) | null = null;

  /** A new request slip came in (set by the core: "send members' slips to the assistant first"). */
  onAsked: ((itemId: string, memberId: string) => void) | null = null;

  #decided(row: ItemRow, answer: SheetItem['answer'] | null): void {
    if (row.kind !== 'question' || !this.onDecided) return;
    const data = JSON.parse(row.data) as SheetItem;
    try {
      const yoloSince = answer && data.yolo?.state === 'picked' ? data.yolo.since : null;
      this.onDecided({ itemId: row.id, memberId: row.member_id, questions: data.questions ?? [], answer, at: new Date().toISOString(), yoloSince });
    } catch (error) {
      console.error('[core] the decision wall could not record a slip', error);
    }
  }

  /** The quest a member is working on now (set by the core once teamwork exists; quest order). */
  questOf: (memberId: string) => string | null = () => null;

  constructor(db: DatabaseSync, events: EventHub, folderOfMember: (memberId: string) => string | undefined = () => undefined) {
    this.#db = db;
    this.#events = events;
    this.#folderOfMember = folderOfMember;
  }

  #announce(memberId: string): void {
    this.#events.publish('sheet.changed', memberId, { memberId });
  }

  #turnOf(sessionId: string, memberId: string, cli: CliId, prompt = ''): string {
    const open = this.#open.get(sessionId);
    if (open) return open;
    const id = newId('trn');
    this.#db
      .prepare('INSERT INTO sheet_turns (id, session_id, member_id, cli, started_at, prompt) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, sessionId, memberId, cli, new Date().toISOString(), prompt);
    this.#open.set(sessionId, id);
    return id;
  }

  #addItem(turnId: string, memberId: string, kind: SheetItem['kind'], state: SheetItem['state'], data: Partial<SheetItem>): string {
    const id = newId('itm');
    this.#db
      .prepare('INSERT INTO sheet_items (id, turn_id, member_id, kind, state, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, turnId, memberId, kind, state, JSON.stringify(data), new Date().toISOString());
    return id;
  }

  #item(id: string): ItemRow | undefined {
    return this.#db.prepare('SELECT * FROM sheet_items WHERE id = ?').get(id) as ItemRow | undefined;
  }

  #update(row: ItemRow, state: SheetItem['state'], change: Partial<SheetItem>): void {
    const data = { ...JSON.parse(row.data), ...change };
    this.#db.prepare('UPDATE sheet_items SET state = ?, data = ? WHERE id = ?').run(state, JSON.stringify(data), row.id);
  }

  /** A turn began (Claude Code: UserPromptSubmit, with the prompt). */
  turnStarted(sessionId: string, memberId: string, cli: CliId, body: Json): void {
    const open = this.#open.get(sessionId);
    if (open) this.#close(open, '');
    this.#turnOf(sessionId, memberId, cli, text(body['prompt']));
    this.#announce(memberId);
  }

  /** A tool is about to run (Claude Code: PreToolUse): the round's "step under way" line. */
  toolStarting(sessionId: string, memberId: string, cli: CliId, body: Json): void {
    const tool = text(body['tool_name']);
    if (tool === '' || tool === 'AskUserQuestion') return;
    this.#turnOf(sessionId, memberId, cli);
    this.#current.set(sessionId, { tool, summary: summaryOf(tool, body['tool_input']), since: new Date().toISOString() });
    this.#announce(memberId);
  }

  /**
   * A tool ran (Claude Code: PostToolUse, or PostToolUseFailure when it failed). A command, a changed file or another
   * step; or the real result of a card.
   */
  toolRan(sessionId: string, memberId: string, cli: CliId, body: Json): void {
    const tool = text(body['tool_name']);
    if (tool === '') return;
    this.#current.delete(sessionId);
    const turnId = this.#turnOf(sessionId, memberId, cli);
    const failed = body['hook_event_name'] === 'PostToolUseFailure';
    const duration = typeof body['duration_ms'] === 'number' && Number.isFinite(body['duration_ms']) ? { durationMs: body['duration_ms'] } : {};
    const response = object(body['tool_response']);
    // What a failure said: the error the CLI reported, else what the command printed.
    const said = text(body['error']) || text(response?.['stderr']) || text(response?.['stdout']);
    const failure = failed ? { failed: true, ...(said ? { tail: lastLines(said) } : {}) } : {};
    const input = body['tool_input'];
    const at = new Date().toISOString();
    if (tool === 'AskUserQuestion') {
      const answers = object(object(body['tool_response'])?.['answers']);
      const card = this.#cards(turnId, 'question').find((row) => !JSON.parse(row.data).result);
      if (card) {
        const state = card.state === 'waiting' || card.state === 'stamped' ? 'terminal' : card.state;
        this.#settle(card, state, { result: { ran: true, answers: (answers ?? {}) as Record<string, string>, at } });
      }
    } else {
      // A permission card for this very call: the tool ran, whoever allowed it.
      const card = this.#cards(turnId, 'permission').find((row) => {
        const data = JSON.parse(row.data) as SheetItem & { input?: unknown };
        return !data.result && data.tool === tool && sameInput(data.input, input);
      });
      if (card) this.#settle(card, card.state === 'waiting' || card.state === 'stamped' ? 'terminal' : card.state, { result: { ran: true, at } });
      if (tool === 'Bash' || tool === 'PowerShell') this.#addItem(turnId, memberId, 'command', 'done', { source: 'hook', tool, command: summaryOf(tool, input), ...duration, ...failure });
      else if (CHANGE_TOOLS.has(tool) && !failed) this.#addItem(turnId, memberId, 'change', 'done', { source: 'hook', tool, path: summaryOf(tool, input), ...(lineCounts(response) ?? {}) });
      else this.#addItem(turnId, memberId, 'step', 'done', { source: 'hook', tool, summary: summaryOf(tool, input), ...duration, ...failure });
    }
    this.#announce(memberId);
  }

  /** The turn ended, with the member's last words. A card never answered becomes 另辦; one allowed but never run, "did not run". */
  turnFinished(sessionId: string, memberId: string, cli: CliId, report: string): void {
    const turnId = this.#turnOf(sessionId, memberId, cli);
    this.#close(turnId, report);
    this.#announce(memberId);
  }

  /** The session ended: its open turn closes, and cards still held go to the terminal. */
  sessionEnded(sessionId: string, memberId: string): void {
    for (const [id, waiting] of this.#waiting) if (waiting.sessionId === sessionId) this.#release(id, 'terminal');
    const open = this.#open.get(sessionId);
    if (open) this.#close(open, '');
    this.#announce(memberId);
  }

  #close(turnId: string, report: string): void {
    for (const [sessionId, open] of this.#open) if (open === turnId) this.#current.delete(sessionId);
    const at = new Date().toISOString();
    this.#db.prepare("UPDATE sheet_turns SET ended_at = ?, report = CASE WHEN ? = '' THEN report ELSE ? END WHERE id = ?").run(at, report, report, turnId);
    for (const row of this.#db.prepare("SELECT * FROM sheet_items WHERE turn_id = ? AND kind IN ('question', 'permission')").all(turnId) as unknown as ItemRow[]) {
      const data = JSON.parse(row.data) as SheetItem;
      if (row.state === 'waiting' || row.state === 'stamped') this.#release(row.id, 'moved-on');
      else if (!data.result && row.kind === 'permission' && (row.state === 'answered' || row.state === 'terminal')) this.#update(row, row.state, { result: { ran: false, at } });
    }
    for (const [sessionId, open] of this.#open) if (open === turnId) this.#open.delete(sessionId);
  }

  #cards(turnId: string, kind: 'question' | 'permission'): ItemRow[] {
    return this.#db.prepare('SELECT * FROM sheet_items WHERE turn_id = ? AND kind = ? ORDER BY created_at').all(turnId, kind) as unknown as ItemRow[];
  }

  #settle(row: ItemRow, state: SheetItem['state'], change: Partial<SheetItem>): void {
    const ink = this.#waiting.get(row.id)?.ink;
    if (ink) clearTimeout(ink.timer);
    this.#update(row, state, state === 'terminal' && row.state === 'stamped' ? { ...change, answer: null, inkUntil: null, ...this.#notSent(row) } : change);
    if (state !== 'waiting') this.#waiting.get(row.id)?.resolve({});
    this.#waiting.delete(row.id);
  }

  /** Lets a held hook go with no decision: the CLI shows its own question in the terminal. */
  #release(itemId: string, state: 'terminal' | 'moved-on'): void {
    const row = this.#item(itemId);
    const waiting = this.#waiting.get(itemId);
    this.#waiting.delete(itemId);
    // An answer still in wet ink is not sent: the CLI already went on.
    if (waiting?.ink) clearTimeout(waiting.ink.timer);
    if (row && (row.state === 'waiting' || row.state === 'stamped')) {
      this.#update(row, state, { answer: null, inkUntil: null, ...(row.state === 'stamped' ? this.#notSent(row) : {}) });
      // Gone to the terminal, it may be answered there; a turn that moved on answered nothing.
      if (state === 'terminal') this.#decided(row, null);
    }
    waiting?.resolve({});
  }

  /**
   * A card from a held hook (Claude Code's PermissionRequest, or PreToolUse for AskUserQuestion). Resolves with what to
   * hand back once the user answers in LUDYN; with nothing (the CLI decides) when the hook is given up (`closed`).
   */
  ask(sessionId: string, memberId: string, cli: CliId, kind: 'permission' | 'question', body: Json, closed?: AbortSignal, forcedHeavy?: HeavyReason[]): { itemId: string; output: Promise<HookOutput> } {
    const turnId = this.#turnOf(sessionId, memberId, cli);
    const tool = text(body['tool_name']);
    const input = body['tool_input'];
    const data: Partial<SheetItem> & { input?: unknown; hookEvent?: string; cwd?: string } =
      kind === 'question'
        ? { source: 'hook', tool, questions: questionsOf(input), input }
        : {
            source: 'hook',
            tool,
            summary: summaryOf(tool, input),
            input,
            cwd: text(body['cwd']),
            heavy: forcedHeavy ? { reasons: forcedHeavy } : this.#heavyOf(memberId, tool, input, text(body['cwd'])),
            // A play window action on a payment or account page: what the card names.
            ...(forcedHeavy?.includes('play-sensitive') ? { playAction: { action: tool, url: text(object(input)?.['url']), target: text(object(input)?.['target']) } } : {}),
          };
    // A plan the user agreed to covers the file changes in the folders it names (plan-edits.ts), always-allow list or not.
    const part = kind === 'permission' && !forcedHeavy ? (this.planPart?.(memberId) ?? null) : null;
    if (part && planCovers(part, tool, input, text(body['cwd']) || null)) {
      const at = new Date().toISOString();
      const itemId = this.#addItem(turnId, memberId, kind, 'answered', { ...data, heavy: null, answer: { behavior: 'allow', at }, allowedByPlan: { title: part.title, at } });
      this.#announce(memberId);
      return { itemId, output: Promise.resolve({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }) };
    }
    // The always-allow list: only for a permission that is not heavy, from this member's own session (the route takes
    // only that session's answer token), with the list on and nothing paused. Never a deny.
    const gate = this.alwaysAllow;
    if (kind === 'permission' && !data.heavy && gate?.enabled()) {
      const project = gate.projectOf(memberId);
      const cwd = text(body['cwd']) || null;
      if (project) {
        const rule = gate.pausedAll() || gate.list.paused(memberId) ? null : gate.list.match(memberId, tool, input, cwd, project.folder);
        if (rule) {
          const at = new Date().toISOString();
          const ruleText = rule.kind === 'edit-folder' ? rule.folder! : `${rule.command} @ ${rule.cwd}`;
          const itemId = this.#addItem(turnId, memberId, kind, 'answered', { ...data, answer: { behavior: 'allow', at }, alwaysAllowed: { ruleId: rule.id, kind: rule.kind, rule: ruleText, at } });
          gate.list.used(rule, itemId, data.summary ?? tool);
          this.#announce(memberId);
          return { itemId, output: Promise.resolve({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }) };
        }
        if (gate.list.proposal(memberId, tool, input, cwd, project.folder)) data.allowRuleOffer = true;
      }
    }
    const itemId = this.#addItem(turnId, memberId, kind, 'waiting', data);
    const output = new Promise<HookOutput>((resolve) => {
      this.#waiting.set(itemId, { sessionId, resolve });
    });
    // The CLI gave up waiting (its own timeout, or the user answered in the terminal): the card goes to the terminal.
    closed?.addEventListener('abort', () => {
      if (this.#waiting.has(itemId)) {
        this.#release(itemId, 'terminal');
        this.#announce(memberId);
      }
    });
    // YOLO looks first, so that a slip it stamps is never shown, counted or called about as waiting.
    try {
      this.onArrived?.({ itemId, kind, questions: data.questions ?? [] });
    } catch (error) {
      console.error('[core] YOLO could not look at a new card', error);
    }
    this.#announce(memberId);
    if (kind === 'question') {
      try {
        this.onAsked?.(itemId, memberId);
      } catch (error) {
        console.error('[core] a new slip could not be handed on', error);
      }
    }
    return { itemId, output };
  }

  /** A request slip, for the assistant's triage: whose, its questions, and whether it waits. */
  slipOf(itemId: string): { memberId: string; questions: Array<{ question: string; options: string[] }>; waiting: boolean } | null {
    const row = this.#item(itemId);
    if (!row || row.kind !== 'question') return null;
    const data = JSON.parse(row.data) as SheetItem;
    return { memberId: row.member_id, questions: (data.questions ?? []).map((one) => ({ question: one.question, options: one.options.map((option) => option.label) })), waiting: row.state === 'waiting' && this.#waiting.has(itemId) };
  }

  /** Whether a permission is a heavy item: without the project's folder nothing can be told, so it is heavy. */
  #heavyOf(memberId: string, tool: string, input: unknown, cwd: string): { reasons: HeavyReason[] } | null {
    const folder = this.#folderOfMember(memberId);
    // The folder the CLI's shell is in (the hook's cwd) is the base for relative paths; without it they are unknown.
    const verdict = folder ? judgePermission(tool, input, folder, cwd || null) : { heavy: true, reasons: ['unknown' as const] };
    return verdict.heavy ? { reasons: verdict.reasons } : null;
  }

  /** A card the CLI asked only in its terminal (no hook can answer it): shown with the terminal stamp. */
  terminalOnly(sessionId: string, memberId: string, cli: CliId, kind: 'permission' | 'question', data: Partial<SheetItem>): void {
    const turnId = this.#turnOf(sessionId, memberId, cli);
    const itemId = this.#addItem(turnId, memberId, kind, 'terminal', { ...data, source: 'terminal' });
    this.#decided(this.#item(itemId)!, null);
    this.#announce(memberId);
  }

  /** The user's own click in LUDYN. Only a waiting card takes an answer; the hook gets it at once. */
  answer(itemId: string, input: Json, yolo?: { mark: YoloMark; inkMs: number }): SheetItem {
    const row = this.#item(itemId);
    if (!row) throw notFound('sheet_item_not_found', 'No card has this ID.');
    const waiting = this.#waiting.get(itemId);
    if (row.state !== 'waiting' || !waiting) throw conflict('sheet_item_not_waiting', 'This card is no longer waiting for an answer.');
    const data = JSON.parse(row.data) as SheetItem & { input?: unknown };
    const at = new Date().toISOString();
    let output: HookOutput;
    let answer: NonNullable<SheetItem['answer']>;
    if (row.kind === 'permission') {
      const behavior = input['behavior'];
      if (behavior !== 'allow' && behavior !== 'deny') throw unprocessable('invalid_answer', 'behavior must be "allow" or "deny".');
      // A heavy item is approved only by holding "allow once" for 0.8 s: the screen says how long it was held.
      const held = input['heldMs'];
      if (behavior === 'allow' && data.heavy && !(typeof held === 'number' && held >= HOLD_TO_ALLOW_MS)) {
        throw unprocessable('hold_to_allow', `A heavy item is allowed by holding the button for ${HOLD_TO_ALLOW_MS / 1000} s.`);
      }
      answer = { behavior, at };
      // https://code.claude.com/docs/en/hooks#permissionrequest-decision-control
      output = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: behavior === 'allow' ? { behavior } : { behavior, message: DENIED_MESSAGE } } };
    } else {
      const given = object(input['answers']);
      const note = text(input['note']).trim();
      const answers: Record<string, string> = {};
      for (const question of data.questions ?? []) {
        const value = given?.[question.question];
        const picked = Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : typeof value === 'string' && value !== '' ? [value] : [];
        if (picked.length > 1 && !question.multiSelect) throw unprocessable('invalid_answer', `"${question.question}" takes one choice.`);
        const known = picked.filter((label) => question.options.some((option) => option.label === label));
        if (known.length !== picked.length) throw unprocessable('invalid_answer', 'An answer must be one of the options.');
        // 親批: words of the user's own, alone or after a choice.
        const parts = [...known, ...(note !== '' ? [note] : [])];
        if (parts.length === 0) throw unprocessable('invalid_answer', `"${question.question}" has no answer.`);
        answers[question.question] = parts.join(', ');
      }
      answer = { answers, ...(note !== '' ? { note } : {}), at };
      // https://code.claude.com/docs/en/hooks#tools-that-require-user-interaction: allow, with the answers added.
      output = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { ...(object(data.input) ?? {}), answers } } };
    }
    // Stamped, in wet ink: it goes to the CLI when the ink is dry, unless taken back first. YOLO's pick: the
    // same way, with its own longer ink and its mark on the card.
    const inkMs = yolo ? yolo.inkMs : row.kind === 'permission' && data.heavy ? HEAVY_INK_MS : INK_MS;
    this.#update(row, 'stamped', { answer, inkUntil: new Date(Date.now() + inkMs).toISOString(), ...(yolo ? { yolo: yolo.mark } : {}) });
    const timer = setTimeout(() => this.#dry(itemId), inkMs);
    timer.unref?.();
    waiting.ink = { output, timer };
    this.#announce(row.member_id);
    return this.#present(this.#item(itemId)!);
  }

  /** The ink is dry: the stamped answer goes to the CLI, and cannot be taken back any more. */
  #dry(itemId: string): void {
    const waiting = this.#waiting.get(itemId);
    const row = this.#item(itemId);
    if (!waiting?.ink || !row || row.state !== 'stamped') return;
    clearTimeout(waiting.ink.timer);
    this.#update(row, 'answered', { inkUntil: null });
    this.#waiting.delete(itemId);
    waiting.resolve(waiting.ink.output);
    if (!this.holds(waiting.sessionId)) this.onAnswered?.(row.member_id);
    this.#decided(row, (JSON.parse(row.data) as SheetItem).answer ?? null);
    this.#announce(row.member_id);
  }

  /** A slip the user allowed was not used: what it was for had changed by then, so nothing was sent. The card says why. */
  voided(itemId: string, why: SlipVoid): void {
    const row = this.#item(itemId);
    if (!row) return;
    this.#update(row, row.state, { result: { ran: false, voided: why, at: new Date().toISOString() } });
    this.#announce(row.member_id);
  }

  /**
   * "Allow this kind" on a slip: the rule that would be added, the folders it may be widened to, and whether the
   * warning about having both kinds applies. Only for a waiting permission the list may take.
   */
  allowRuleOffer(itemId: string): { proposal: RuleProposal; folders: string[]; bothKinds: boolean } {
    const { proposal } = this.#offer(itemId);
    const project = this.alwaysAllow!.projectOf(this.#item(itemId)!.member_id)!;
    const folders: string[] = [];
    if (proposal.kind === 'edit-folder') {
      const top = realPath(project.folder);
      for (let folder = proposal.folder; ; folder = path.dirname(folder)) {
        folders.push(folder);
        if (folder.toLowerCase() === top.toLowerCase() || path.dirname(folder) === folder) break;
      }
    }
    const memberId = this.#item(itemId)!.member_id;
    const kinds = new Set(this.alwaysAllow!.list.list(memberId, project.folder).map((rule) => rule.kind));
    kinds.add(proposal.kind);
    return { proposal, folders, bothKinds: kinds.has('edit-folder') && kinds.has('command') };
  }

  /** "Add" pressed in the confirmation: the rule is kept and this slip is allowed (in wet ink, like any answer). */
  addAllowRule(itemId: string, input: Json): { item: SheetItem; rule: AllowRule } {
    const { proposal, row } = this.#offer(itemId);
    const gate = this.alwaysAllow!;
    const project = gate.projectOf(row.member_id)!;
    const folder = typeof input['folder'] === 'string' && input['folder'] !== '' ? input['folder'] : undefined;
    let rule: AllowRule;
    try {
      rule = gate.list.add(row.member_id, project.id, project.folder, proposal, folder);
    } catch {
      throw unprocessable('invalid_folder', 'The folder must be inside the project and hold the file.');
    }
    return { item: this.answer(itemId, { behavior: 'allow' }), rule };
  }

  #offer(itemId: string): { proposal: RuleProposal; row: ItemRow } {
    const row = this.#item(itemId);
    if (!row) throw notFound('sheet_item_not_found', 'No card has this ID.');
    const gate = this.alwaysAllow;
    if (!gate?.enabled()) throw conflict('always_allow_off', 'The always-allow list is off.');
    if (row.kind !== 'permission' || row.state !== 'waiting' || !this.#waiting.has(itemId)) throw conflict('sheet_item_not_waiting', 'This card is no longer waiting for an answer.');
    const data = JSON.parse(row.data) as SheetItem & { input?: unknown; cwd?: string };
    const project = gate.projectOf(row.member_id);
    const proposal = !data.heavy && project ? gate.list.proposal(row.member_id, data.tool ?? '', data.input, data.cwd || null, project.folder) : null;
    if (!proposal) throw conflict('no_rule_for_this', 'No rule can be made from this card.');
    return { proposal, row };
  }

  /** A YOLO pick still in wet ink when its conversation went on without it: never sent, taken back by LUDYN. */
  #notSent(row: ItemRow): Partial<SheetItem> {
    const mark = (JSON.parse(row.data) as SheetItem).yolo;
    return mark?.state === 'picked' ? { yolo: { ...mark, state: 'system-back', back: 'not-sent' } } : {};
  }

  /** Taken back while the ink is wet (Esc, or "收回"): nothing was sent; the card waits again. */
  withdraw(itemId: string): SheetItem {
    return this.#withdraw(itemId, null);
  }

  /** Taken back by the user (`by` null), or by LUDYN for YOLO (away, or YOLO ended). */
  #withdraw(itemId: string, by: 'paused' | 'ended' | null): SheetItem {
    const row = this.#item(itemId);
    if (!row) throw notFound('sheet_item_not_found', 'No card has this ID.');
    const waiting = this.#waiting.get(itemId);
    if (row.state !== 'stamped' || !waiting?.ink) throw conflict('sheet_item_not_stamped', 'This answer has already gone, or was never given.');
    clearTimeout(waiting.ink.timer);
    waiting.ink = undefined;
    // YOLO's pick taken back: the card waits for the user, and YOLO never picks it again.
    const mark = (JSON.parse(row.data) as SheetItem).yolo;
    const yolo = mark?.state === 'picked' ? { yolo: by ? { ...mark, state: 'system-back' as const, back: by } : { ...mark, state: 'taken-back' as const } } : {};
    this.#update(row, 'waiting', { answer: null, inkUntil: null, ...yolo });
    this.#announce(row.member_id);
    if (mark?.state === 'picked') this.onWaitsAgain?.(row.member_id);
    return this.#present(this.#item(itemId)!);
  }

  /** YOLO stamps a slip with every question's crew pick (requirement 2). */
  stampAsYolo(itemId: string, answers: Record<string, string>, mark: YoloMark, inkMs: number): void {
    this.answer(itemId, { answers }, { mark, inkMs });
  }

  /** YOLO marks a card it left for the user, or that came while YOLO was paused. */
  markYolo(itemId: string, mark: YoloMark): void {
    const row = this.#item(itemId);
    if (row) this.#update(row, row.state, { yolo: mark });
  }

  /** YOLO ended or paused: its picks still in wet ink are taken back by LUDYN. How many. */
  takeBackYolo(runId: string, by: 'paused' | 'ended'): number {
    let count = 0;
    for (const [itemId, waiting] of [...this.#waiting]) {
      const row = this.#item(itemId);
      const mark = row ? (JSON.parse(row.data) as SheetItem).yolo : null;
      if (!waiting.ink || row?.state !== 'stamped' || mark?.runId !== runId || mark.state !== 'picked') continue;
      this.#withdraw(itemId, by);
      count += 1;
    }
    return count;
  }

  /**
   * LUDYN was closed while picks of this YOLO were in wet ink: their hooks are gone, so nothing was sent. At the next
   * start they are marked as taken back by LUDYN (YOLO ended) and their turn as moved on. How many.
   */
  yoloLeftWet(runId: string): number {
    let count = 0;
    for (const row of this.#db.prepare("SELECT * FROM sheet_items WHERE json_extract(data, '$.yolo.runId') = ? AND state = 'stamped'").all(runId) as unknown as ItemRow[]) {
      const mark = (JSON.parse(row.data) as SheetItem).yolo;
      if (mark?.state !== 'picked' || this.#waiting.has(row.id)) continue;
      this.#update(row, 'moved-on', { answer: null, inkUntil: null, yolo: { ...mark, state: 'system-back', back: 'ended' } });
      this.#announce(row.member_id);
      count += 1;
    }
    return count;
  }

  /** True while the card is YOLO's pick in wet ink (not told to anyone as waiting). */
  yoloInk(itemId: string): boolean {
    const row = this.#item(itemId);
    return row?.state === 'stamped' && (JSON.parse(row.data) as SheetItem).yolo?.state === 'picked';
  }

  /** The files a member's CLI said it changed since then (Claude Code; the other CLIs do not tell). */
  changedSince(memberId: string, since: string): string[] {
    const rows = this.#db.prepare("SELECT data FROM sheet_items WHERE member_id = ? AND kind = 'change' AND state = 'done' AND created_at >= ?").all(memberId, since) as Array<{ data: string }>;
    return rows.map((row) => (JSON.parse(row.data) as { path?: string }).path ?? '').filter((file) => file !== '');
  }

  /** A card of this session waits for the user's answer (or for its ink to dry). */
  holds(sessionId: string): boolean {
    return [...this.#waiting.values()].some((one) => one.sessionId === sessionId);
  }

  /** The user's answer went to the CLI: the member goes on, unless another card of theirs still waits. */
  onAnswered: ((memberId: string) => void) | null = null;

  /** The card is there for the user to answer: not let through at once, and not YOLO's pick in wet ink. */
  waitsForUser(itemId: string): boolean {
    const row = this.#item(itemId);
    return row !== undefined && row.state !== 'answered' && !this.yoloInk(itemId);
  }

  /** The cards a YOLO marked, oldest first (its summary is read from them). */
  yoloMarked(runId: string): Array<{ itemId: string; memberId: string; item: SheetItem }> {
    const rows = this.#db.prepare("SELECT * FROM sheet_items WHERE json_extract(data, '$.yolo.runId') = ? ORDER BY created_at, rowid").all(runId) as unknown as ItemRow[];
    return rows.map((row) => ({ itemId: row.id, memberId: row.member_id, item: this.#present(row) }));
  }

  /** Enter pressed again while the ink is wet: send it now. */
  sendNow(itemId: string): SheetItem {
    const row = this.#item(itemId);
    if (!row) throw notFound('sheet_item_not_found', 'No card has this ID.');
    if (row.state !== 'stamped' || !this.#waiting.get(itemId)?.ink) throw conflict('sheet_item_not_stamped', 'This answer has already gone, or was never given.');
    this.#dry(itemId);
    return this.#present(this.#item(itemId)!);
  }

  /** The member's turn that is open now (the newest one not ended), or null when there is none. */
  openTurnOf(memberId: string): string | null {
    const row = this.#db.prepare('SELECT id FROM sheet_turns WHERE member_id = ? AND ended_at IS NULL ORDER BY started_at DESC, rowid DESC LIMIT 1').get(memberId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  /**
   * The external sites the member read in the play window in a turn before a time, given by core once the play
   * window's log exists; a heavy card shows them as "本輪讀過".
   */
  readSites?: (memberId: string, turnId: string, before: string) => string[];

  #present(row: ItemRow): SheetItem {
    const data = JSON.parse(row.data) as SheetItem & { input?: unknown };
    delete data.input;
    delete (data as { cwd?: string }).cwd;
    // Keys are covered on the way out; what is kept, and what the rules and the CLI compare, is not.
    for (const field of ['command', 'path', 'summary', 'tail'] as const) if (data[field] !== undefined) data[field] = coverKeys(data[field]);
    if (data.playAction) data.playAction = { ...data.playAction, url: coverKeys(data.playAction.url), target: coverKeys(data.playAction.target) };
    const covered = (answers: Record<string, string>) => Object.fromEntries(Object.entries(answers).map(([question, given]) => [question, typeof given === 'string' ? coverKeys(given) : given]));
    if (data.answer) data.answer = { ...data.answer, ...(data.answer.answers ? { answers: covered(data.answer.answers) } : {}), ...(data.answer.note !== undefined ? { note: coverKeys(data.answer.note) } : {}) };
    if (data.result?.answers) data.result = { ...data.result, answers: covered(data.result.answers) };
    const item: SheetItem = { ...data, id: row.id, turnId: row.turn_id, kind: row.kind, state: row.state, createdAt: row.created_at };
    // Every heavy card of a turn that read external sites before it carries them (own tools' too).
    if (item.heavy && this.readSites) {
      const sites = this.readSites(row.member_id, row.turn_id, row.created_at);
      if (sites.length > 0) item.taint = sites;
    }
    return item;
  }

  /**
   * The waiting tray (候批匣): every card of every member that waits for the user (or is stamped, in wet ink), oldest
   * first, each with up to three lines of what its turn did so far.
   */
  waitingCards(): WaitingCard[] {
    const rows = this.#db
      .prepare("SELECT * FROM sheet_items WHERE kind IN ('question', 'permission') AND state IN ('waiting', 'stamped') ORDER BY created_at, rowid")
      .all() as unknown as ItemRow[];
    return rows
      .filter((row) => this.#waiting.has(row.id))
      .map((row) => {
        const before = this.#db
          .prepare("SELECT * FROM sheet_items WHERE turn_id = ? AND kind IN ('command', 'change', 'step') AND created_at <= ? ORDER BY created_at DESC, rowid DESC LIMIT 3")
          .all(row.turn_id, row.created_at) as unknown as ItemRow[];
        const soFar = before.reverse().map((step) => {
          const data = JSON.parse(step.data) as SheetItem;
          return coverKeys(data.command ?? data.path ?? data.summary ?? data.tool ?? '');
        });
        return { memberId: row.member_id, item: this.#present(row), soFar, questId: this.questOf(row.member_id) };
      });
  }

  /** The member's newest turns, newest last, each with its items in order. */
  turnsOf(memberId: string, limit = 20): SheetTurn[] {
    const turns = (this.#db.prepare('SELECT * FROM sheet_turns WHERE member_id = ? ORDER BY started_at DESC LIMIT ?').all(memberId, limit) as unknown as TurnRow[]).reverse();
    return turns.map((turn) => ({
      id: turn.id,
      sessionId: turn.session_id,
      memberId: turn.member_id,
      cli: turn.cli,
      startedAt: turn.started_at,
      endedAt: turn.ended_at,
      prompt: coverKeys(turn.prompt),
      report: coverKeys(turn.report),
      current: turn.ended_at === null ? this.stepUnderWay(turn.session_id) : null,
      items: this.itemsOfTurn(turn.id),
    }));
  }

  /** Every turn of the member, oldest first, as it is kept (keys not covered), with how much the hooks told of it. */
  roundsOf(memberId: string): SheetRound[] {
    return this.#db
      .prepare(
        `SELECT t.id, t.session_id AS sessionId, t.cli, t.started_at AS startedAt, t.ended_at AS endedAt, t.prompt, t.report,
           COUNT(i.id) AS items, COALESCE(SUM(i.kind IN ('command', 'change', 'step')), 0) AS steps
         FROM sheet_turns t LEFT JOIN sheet_items i ON i.turn_id = t.id WHERE t.member_id = ? GROUP BY t.id ORDER BY t.started_at, t.rowid`,
      )
      .all(memberId) as unknown as SheetRound[];
  }

  itemsOfTurn(turnId: string): SheetItem[] {
    return (this.#db.prepare('SELECT * FROM sheet_items WHERE turn_id = ? ORDER BY created_at, rowid').all(turnId) as unknown as ItemRow[]).map((row) => this.#present(row));
  }

  stepUnderWay(sessionId: string): NonNullable<SheetTurn['current']> | null {
    const current = this.#current.get(sessionId);
    return current ? { ...current, summary: coverKeys(current.summary) } : null;
  }
}

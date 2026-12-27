import { existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CliId, SessionUsage, SheetItem, SheetTurn } from '../../shared/api-types.ts';
import { estimateTokens, TALK_ROUNDS, type Conversation, type HandItem, type HandView, type TalkEntry } from '../../shared/conversation.ts';
import type { EventHub } from '../events.ts';
import { plain } from '../knowledge/boss-words.ts';
import type { SessionStore } from '../sessions/session-store.ts';
import { findCodexSessionFile } from '../usage/codex-session-file.ts';
import type { SheetRound, Worksheet } from '../worksheet/worksheet.ts';
import { coverKeys } from './cover.ts';
import { ConversationRecord, firstLine, onlyPutIn, type Part, type RecordTurn, type Step } from './record.ts';
import { picturesIn, whoSaid } from './said.ts';

// A member's rounds, for the three pages of its column: what the hooks reported (the worksheet) put together with
// what the CLI wrote down itself. The hooks come first wherever they say something; the record adds the words said
// in the middle, the full texts, and all of it for a CLI whose hooks say nothing. Where neither can say, the round
// says it is unread. Nothing read here is kept: not in the database, not in a file.

/** How many rounds the work page has at once (the newest, or from the one asked for on). */
const SHEET_ROUNDS = 20;
/**
 * How far a round LUDYN saw begin and the record's own time for it may be apart, in milliseconds: agy writes whole
 * seconds, and a report of a turn (Codex without hooks) comes after its last line.
 */
const BEFORE = 2000;
const AFTER = 20_000;
/** A round this close to the record's turn is that turn, whatever the first line looks like (a CLI may rewrite it). */
const CLOSE = 5000;
/** How often a running member's record is looked at for something new. */
const WATCH_MS = 2000;
/** Records held ready (where things are in them, not their words). */
const KEPT = 12;
/** Things on hand whose texts are read at once while searching. */
const AT_ONCE = 100;
/** The instructions LUDYN starts a CLI with, beside its other files for the member. */
export const INSTRUCTIONS_FILE = 'instructions.md';

export interface ConversationsOptions {
  env: NodeJS.ProcessEnv;
  /** `env` as a sign-in needs it; the sign-ins of Claude Code that have a folder of their own. */
  signIns?: { env(cli: CliId, signIn: string): NodeJS.ProcessEnv; claude(): string[] };
  store: SessionStore;
  worksheet: Worksheet;
  events: EventHub;
  member(memberId: string): { cli: CliId; folder: string | undefined } | undefined;
  /** Where LUDYN keeps the files it hands to the member's CLI. */
  handoffDir(memberId: string): string;
  /** Every folder pictures of this member's messages are or were kept in. */
  pictureFolders(memberId: string): string[];
  usage(memberId: string): SessionUsage | null;
  /** The members whose CLI is running now. */
  running(): string[];
}

/** One round: as LUDYN saw it, as the record has it, or both. */
interface Round {
  id: string;
  number: number;
  row: SheetRound | null;
  told: RecordTurn | null;
  record: ConversationRecord | null;
}
type Talked = Conversation['entries'];

const iso = (at: string) => (Number.isNaN(Date.parse(at)) ? at : new Date(at).toISOString());
const isStep = (item: SheetItem) => item.kind === 'command' || item.kind === 'change' || item.kind === 'step';
const steps = (turn: RecordTurn) => turn.parts.filter((part): part is Step => part.is === 'step');

/** Which turn of the record each round LUDYN saw is, by their times and first lines. */
export function matchRounds(rows: readonly SheetRound[], turns: readonly RecordTurn[]): Map<string, RecordTurn> {
  const found = new Map<string, RecordTurn>();
  let from = 0;
  for (const row of rows) {
    const started = Date.parse(row.startedAt);
    let last = -1;
    for (let at = from; at < turns.length && Date.parse(turns[at]!.at) <= started + BEFORE; at += 1) last = at;
    if (last < 0) continue;
    const turn = turns[last]!;
    if (started > Date.parse(turn.lastAt) + AFTER) continue;
    const close = Math.abs(started - Date.parse(turn.at)) <= CLOSE;
    const said = row.prompt === '' ? null : whoSaid(row.prompt);
    if (!close && said && turn.prompt && turn.prompt.first !== firstLine(said.title ?? said.text)) continue;
    found.set(row.id, turn);
    from = last + 1;
  }
  return found;
}

export class Conversations {
  #o: ConversationsOptions;
  #records = new Map<string, ConversationRecord>();
  /** Where Claude Code said a conversation's record is (its hooks name the file). */
  #named = new Map<string, string>();
  #found = new Map<string, string>();
  #seen = new Map<string, string>();
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: ConversationsOptions) {
    this.#o = options;
  }

  /** Looks at the running members' records now and then: what a CLI writes down has no event of its own. */
  start(): void {
    this.#timer ??= setInterval(() => this.look(), WATCH_MS);
    this.#timer.unref?.();
  }
  close(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
  look(): void {
    for (const memberId of this.#o.running()) {
      const id = this.#o.store.lastConversationId(memberId);
      const file = id === null ? null : this.#fileOf(memberId, id);
      let now = 'none';
      try {
        const found = file ? statSync(file) : null;
        if (found) now = `${id}:${found.size}:${found.mtimeMs}`;
      } catch {
        // Not there yet, or cleared.
      }
      const before = this.#seen.get(memberId);
      this.#seen.set(memberId, now);
      if (before !== undefined && before !== now) this.#o.events.publish('sheet.changed', memberId, { memberId });
    }
  }

  // ---- the CLI's files -------------------------------------------------------------------------------------------------

  #home(): string {
    return this.#o.env['USERPROFILE'] ?? os.homedir();
  }
  #claudeProjects(signIn = ''): string {
    return path.join((this.#o.signIns?.env('claude-code', signIn) ?? this.#o.env)['CLAUDE_CONFIG_DIR'] ?? 'none', 'projects');
  }
  /** A hook named the record of its conversation: kept when it is that conversation's file, in Claude Code's own folder. */
  named(conversationId: string, file: string): void {
    if (path.basename(file) !== `${conversationId}.jsonl`) return;
    const inside = ['', ...(this.#o.signIns?.claude() ?? [])].map((signIn) => path.relative(this.#claudeProjects(signIn), file));
    if (inside.some((one) => one !== '' && !one.startsWith('..') && !path.isAbsolute(one))) this.#named.set(conversationId, file);
  }

  /** The one file of this one conversation, by its ID; no folder is searched for a newest one. */
  #fileOf(memberId: string, conversationId: string): string | null {
    if (!/^[A-Za-z0-9-]+$/.test(conversationId)) return null;
    const member = this.#o.member(memberId);
    if (!member) return null;
    // https://antigravity.google/docs/hooks names this place; measured with agy 1.6.1.
    if (member.cli === 'antigravity') return path.join(this.#home(), '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl');
    if (member.cli === 'codex') {
      const known = this.#found.get(conversationId);
      if (known && existsSync(known)) return known;
      const first = this.#o.store.listOf(memberId).findLast((row) => row.conversation_id === conversationId);
      const file = first ? findCodexSessionFile(this.#o.signIns?.env('codex', first.sign_in ?? '') ?? this.#o.env, conversationId, new Date(first.started_at)) : null;
      if (file) this.#found.set(conversationId, file);
      return file;
    }
    // https://code.claude.com/docs/en/sessions: the working folder with everything but letters and digits as "-".
    return this.#named.get(conversationId) ?? (member.folder ? path.join(this.#claudeProjects(this.#o.store.signInOf(memberId, conversationId)), path.resolve(member.folder).replace(/[^A-Za-z0-9]/g, '-'), `${conversationId}.jsonl`) : null);
  }

  /** The record of a conversation as it is now, or null when it is not there or cannot be understood. */
  async #record(memberId: string, conversationId: string): Promise<ConversationRecord | null> {
    const file = this.#fileOf(memberId, conversationId);
    const member = this.#o.member(memberId);
    if (!file || !member) return null;
    let record = this.#records.get(file);
    this.#records.delete(file);
    record ??= new ConversationRecord(member.cli, file);
    this.#records.set(file, record);
    for (const old of this.#records.keys()) {
      if (this.#records.size <= KEPT) break;
      this.#records.delete(old);
    }
    await record.update();
    return record.state === 'read' ? record : null;
  }

  // ---- the rounds --------------------------------------------------------------------------------------------------------

  /**
   * The member's rounds, oldest first. The record is read for the current conversation always, for the older ones only
   * where `need` asks (the numbers stay the same either way: an older conversation counts the rounds LUDYN saw).
   */
  async #rounds(memberId: string, need: (round: number, total: number) => boolean): Promise<Round[]> {
    const rows = this.#o.worksheet.roundsOf(memberId);
    const conversationOf = new Map(this.#o.store.listOf(memberId).map((row) => [row.id, row.conversation_id]));
    const current = this.#o.store.lastConversationId(memberId);
    const now = current === null ? null : await this.#record(memberId, current);
    const own = rows.filter((row) => current !== null && conversationOf.get(row.sessionId) === current);
    const matched = now ? matchRounds(own, now.turns) : new Map<string, RecordTurn>();
    const rounds: Round[] = rows.map((row) => ({ id: row.id, number: 0, row, told: matched.get(row.id) ?? null, record: conversationOf.get(row.sessionId) === current ? now : null }));
    if (now) {
      const taken = new Set(matched.values());
      for (const turn of now.turns) {
        if (taken.has(turn) || onlyPutIn(turn)) continue;
        rounds.push({ id: `rec_${current}_${turn.n}`, number: 0, row: null, told: turn, record: now });
      }
      const when = (round: Round) => Date.parse(round.told?.at ?? round.row!.startedAt);
      rounds.sort((a, b) => when(a) - when(b));
    }
    rounds.forEach((round, at) => (round.number = at + 1));
    // The older conversations, where they are shown.
    const older = new Map<string, Round[]>();
    for (const round of rounds) {
      const id = round.row ? conversationOf.get(round.row.sessionId) : null;
      if (round.told || !id || id === current || !need(round.number, rounds.length)) continue;
      older.set(id, [...(older.get(id) ?? []), round]);
    }
    for (const [id, some] of older) {
      const record = await this.#record(memberId, id);
      if (!record) continue;
      const found = matchRounds(rows.filter((row) => conversationOf.get(row.sessionId) === id), record.turns);
      for (const round of some) Object.assign(round, { told: found.get(round.id) ?? null, record });
    }
    return rounds;
  }

  /** LUDYN's hooks report this member's steps: always Claude Code's, Codex's once the user reviewed them. */
  #hooked(rounds: Round[], round: Round): boolean {
    if (!round.row) return false;
    return round.row.cli === 'claude-code' || round.row.steps > 0 || rounds.some((one) => one.row?.sessionId === round.row!.sessionId && one.row.steps > 0);
  }
  /** LUDYN saw a turn that the record, read, knows nothing of: the CLI only looked busy for a moment. */
  #nothing(round: Round): boolean {
    return round.told === null && round.record !== null && round.row !== null && round.row.endedAt !== null && round.row.prompt === '' && round.row.report === '' && round.row.items === 0;
  }

  #itemsFrom(round: Round): SheetItem[] {
    const turn = round.told!;
    return steps(turn)
      .filter((step) => step.got !== null)
      .flatMap((step): SheetItem[] => {
        const shared = { turnId: round.id, source: 'record' as const, createdAt: iso(step.doneAt ?? step.at), tool: step.call.tool, state: 'done' as const };
        const failed = step.failed ? { failed: true, ...(step.tail ? { tail: step.tail } : {}) } : {};
        const id = `${round.id}.${step.seq}`;
        if (step.call.kind === 'command') return [{ ...shared, id, kind: 'command', command: step.call.summary, ...failed }];
        // A change that failed changed nothing: a step, as the hooks have it.
        if (step.call.kind === 'change' && !step.failed) return step.call.files!.map((file, at) => ({ ...shared, id: at === 0 ? id : `${id}-${at}`, kind: 'change', ...file }));
        return [{ ...shared, id, kind: 'step', summary: step.call.summary, ...failed }];
      });
  }

  /** The round's items, and whether they came from the record. */
  #itemsOf(rounds: Round[], round: Round): { items: SheetItem[]; fromRecord: boolean } {
    const kept = round.row && round.row.items > 0 ? this.#o.worksheet.itemsOfTurn(round.row.id) : [];
    if (!round.told || this.#hooked(rounds, round)) return { items: kept, fromRecord: false };
    const items = [...this.#itemsFrom(round), ...kept].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    return { items, fromRecord: true };
  }

  /** The words said after the round's last step: what it ended with. */
  #last(turn: RecordTurn): Array<Extract<Part, { is: 'words' }>> {
    const at = turn.parts.findLastIndex((part) => part.is === 'step');
    return turn.parts.slice(at + 1).filter((part) => part.is === 'words');
  }

  // ---- the work page ----------------------------------------------------------------------------------------------------

  /** The newest rounds, oldest first; with `from`, all of them from that one on. */
  async sheet(memberId: string, from: string | null = null): Promise<SheetTurn[]> {
    const rounds = await this.#rounds(memberId, (number, total) => number > total - SHEET_ROUNDS);
    const shown = rounds.filter((round) => !this.#nothing(round));
    const asked = from === null ? -1 : shown.findIndex((round) => round.id === from);
    const start = Math.max(0, asked < 0 ? shown.length - SHEET_ROUNDS : Math.min(asked, shown.length - SHEET_ROUNDS));
    const out: SheetTurn[] = [];
    for (const round of shown.slice(start)) out.push(await this.#sheetTurn(memberId, rounds, round));
    return out;
  }

  async #sheetTurn(memberId: string, rounds: Round[], round: Round): Promise<SheetTurn> {
    const { row, told, record } = round;
    const hooked = this.#hooked(rounds, round);
    const { items } = this.#itemsOf(rounds, round);
    const open = row !== null && row.endedAt === null;
    let prompt = row?.prompt ?? '';
    let report = row?.report ?? '';
    const brief = told?.prompt?.who === 'brief';
    if (told && record) {
      const last = open || report !== '' ? [] : this.#last(told);
      const [said, ...ended] = await record.texts([prompt === '' && !brief ? (told.prompt?.spot ?? null) : null, ...last.map((one) => one.spot)]);
      if (prompt === '' && !brief) prompt = said ?? '';
      if (last.length > 0) report = ended.filter((one) => one !== null).join('\n\n');
    }
    const step = open && told && told === record?.turns.at(-1) ? record.underWay() : null;
    return {
      id: round.id,
      sessionId: row?.sessionId ?? this.#o.store.latestOf(memberId)?.id ?? '',
      memberId,
      cli: row?.cli ?? record!.cli,
      startedAt: row?.startedAt ?? iso(told!.at),
      endedAt: row ? row.endedAt : iso(told!.lastAt),
      prompt: coverKeys(prompt),
      report: coverKeys(report),
      current: !open ? null : (this.#o.worksheet.stepUnderWay(row.sessionId) ?? (step ? { tool: step.call.tool, summary: step.call.summary, since: iso(step.at) } : null)),
      items,
      number: round.number,
      ...(brief ? { brief } : {}),
      ...(!told && !hooked ? { unread: true } : {}),
    };
  }

  // ---- the conversation -------------------------------------------------------------------------------------------------

  async conversation(memberId: string, before: string | null = null): Promise<Conversation> {
    // Which rounds are shown is known only once they are counted: the records of those before are read on the second pass.
    const counted = await this.#rounds(memberId, () => false);
    const end = before === null ? counted.length : counted.findIndex((round) => round.id === before);
    const start = Math.max(0, (end < 0 ? counted.length : end) - TALK_ROUNDS);
    const stop = end < 0 ? counted.length : end;
    const rounds = await this.#rounds(memberId, (number) => number > start && number <= stop);
    const shown = rounds.slice(start, stop).filter((round) => !this.#nothing(round));
    const last = rounds.filter((round) => !this.#nothing(round)).at(-1);
    // Nothing tells of the newest round: the conversation is in the terminal only.
    if (last && this.#unread(rounds, last)) return { source: 'terminal', entries: [], earlier: 0 };
    const opening = this.#opening(memberId, rounds);
    const entries: TalkEntry[] = [];
    for (const round of shown) {
      if (opening?.round === round) entries.push({ id: `${round.id}:brief`, turnId: round.id, round: round.number, at: this.#at(round), kind: 'brief', text: coverKeys(opening.text) });
      entries.push(...(await this.#entriesOf(memberId, rounds, round)));
    }
    return { source: 'read', entries, earlier: start };
  }

  #unread(rounds: Round[], round: Round): boolean {
    return round.told === null && !this.#hooked(rounds, round) && round.row!.prompt === '' && round.row!.report === '';
  }
  #at(round: Round): string {
    return round.row?.startedAt ?? iso(round.told!.at);
  }

  /**
   * The opening brief of the current conversation, for a CLI that takes it beside the conversation (Claude Code, Codex):
   * from LUDYN's own file of it, at the first round, when the conversation began in LUDYN. agy's is its first message.
   */
  #opening(memberId: string, rounds: Round[]): { round: Round; text: string } | null {
    const cli = this.#o.member(memberId)?.cli;
    const current = this.#o.store.lastConversationId(memberId);
    if (cli === 'antigravity' || current === null) return null;
    const sessions = this.#o.store.listOf(memberId).filter((row) => row.conversation_id === current);
    if (sessions.at(-1)?.launch_mode !== 'fresh') return null;
    const ids = new Set(sessions.map((row) => row.id));
    const round = rounds.find((one) => (one.row ? ids.has(one.row.sessionId) : true));
    if (!round) return null;
    try {
      const text = readFileSync(path.join(this.#o.handoffDir(memberId), INSTRUCTIONS_FILE), 'utf8').trim();
      return text === '' ? null : { round, text };
    } catch {
      return null;
    }
  }

  async #entriesOf(memberId: string, rounds: Round[], round: Round): Promise<Talked> {
    const { row, told, record } = round;
    const base = (id: string, at: string) => ({ id: `${round.id}:${id}`, turnId: round.id, round: round.number, at: iso(at) });
    if (this.#unread(rounds, round)) return [{ ...base('unread', this.#at(round)), kind: 'unread' }];
    const out: Talked = [];
    const words = told?.parts.filter((part) => part.is === 'words') ?? [];
    const read = told && record ? await record.texts([told.prompt?.spot ?? null, ...words.map((one) => one.spot)]) : [];
    const prompt = read[0] ?? row?.prompt ?? '';
    if (prompt !== '') {
      const { who, text, title, questId } = whoSaid(prompt);
      const at = base('prompt', this.#at(round));
      const cut = told?.prompt?.cut ? { cut: true } : {};
      if (who === 'brief') out.push({ ...at, id: `${round.id}:brief`, kind: 'brief', text: coverKeys(text), ...cut });
      else if (who === 'quest') out.push({ ...at, kind: 'quest', questId: questId!, title: coverKeys(title!), about: coverKeys(text) });
      else {
        const { text: said, pictures } = picturesIn(text, who === 'user' ? this.#o.pictureFolders(memberId) : []);
        out.push({ ...at, kind: 'said', who, text: coverKeys(said), ...(pictures.length > 0 ? { pictures } : {}), ...cut });
      }
    }

    // What was said and what was done, by when: of two things at once, the words come first.
    const { items } = this.#itemsOf(rounds, round);
    type Next = { at: string; entry: Extract<TalkEntry, { kind: 'said' }> } | { at: string; item: SheetItem };
    const all: Next[] = [];
    // The CLI writes its record a little late: the last words the hook carried may not be there yet, or only in part.
    const ending = told ? this.#last(told) : [];
    const ended = plain(words.map((one, at) => (ending.includes(one) ? (read[at + 1] ?? '') : '')).join(''));
    const report = row?.report ?? '';
    const reported = plain(report);
    const late = reported !== '' && !ended.includes(reported);
    words.forEach((one, n) => {
      const text = read[n + 1];
      if (text === null || text === undefined || (late && ending.includes(one) && reported.includes(plain(text)))) return;
      all.push({ at: iso(one.at), entry: { ...base(`word${n}`, one.at), kind: 'said', who: 'member', text: coverKeys(text), ...(one.cut ? { cut: true } : {}) } });
    });
    for (const item of items) all.push({ at: item.createdAt, item });
    all.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    let since: SheetItem[] = [];
    let part = 0;
    const flush = () => {
      const last = since.at(-1);
      if (last) out.push({ ...base(`did${part++}`, last.createdAt), kind: 'did', steps: since.length, changed: new Set(since.filter((one) => one.kind === 'change').map((one) => one.path)).size, failed: since.filter((one) => one.failed).length });
      since = [];
    };
    for (const next of all) {
      if ('entry' in next) {
        flush();
        out.push(next.entry);
      } else if (isStep(next.item)) since.push(next.item);
      else if (next.item.state !== 'waiting' && next.item.state !== 'stamped') {
        flush();
        out.push({ ...base(next.item.id, next.item.createdAt), kind: 'ruling', item: next.item });
      }
    }
    flush();
    if (late) out.push({ ...base('report', row!.endedAt ?? row!.startedAt), kind: 'said', who: 'member', text: coverKeys(report) });
    return out;
  }

  // ---- what is on hand ----------------------------------------------------------------------------------------------------

  /** What the current conversation put in, in order, with where each text is. */
  async #held(memberId: string): Promise<{ record: ConversationRecord; items: Array<{ item: HandItem; from: Part | RecordTurn['prompt'] | string }> } | null> {
    const rounds = await this.#rounds(memberId, () => false);
    const record = rounds.findLast((round) => round.record !== null)?.record;
    if (!record) return null;
    const items: Array<{ item: HandItem; from: Part | RecordTurn['prompt'] | string }> = [];
    const opening = this.#opening(memberId, rounds);
    for (const round of rounds) {
      const turn = round.told;
      if (!turn || round.record !== record) continue;
      const base = { turnId: round.id, round: round.number };
      if (opening?.round === round) items.push({ item: { ...base, id: `${round.id}.brief`, kind: 'brief', name: firstLine(opening.text), tokens: estimateTokens(opening.text), gone: false, entryId: `${round.id}:brief` }, from: opening.text });
      // The user went back to before it: the CLI no longer has it.
      if (turn.left) continue;
      const put = (part: { seq: number; tokens: number }, kind: HandItem['kind'], name: string, entryId: string | null) =>
        items.push({ item: { ...base, id: `${round.id}.${part.seq}`, kind, name, tokens: part.tokens, gone: part.seq < record.compactedAt, entryId }, from: part as Part });
      const { prompt } = turn;
      const asked = () => prompt && put(prompt, prompt.who === 'user' || prompt.who === 'quest' ? 'mine' : 'brief', prompt.first, `${round.id}:${prompt.who === 'brief' ? 'brief' : 'prompt'}`);
      // Only what came in before the first message stands above it.
      const before = prompt ? turn.parts.filter((part) => part.seq < prompt.seq).length : 0;
      if (before === 0) asked();
      let word = 0;
      for (const [at, part] of turn.parts.entries()) {
        if (before > 0 && at === before) asked();
        if (part.is === 'words') put(part, 'member', part.first, `${round.id}:word${word++}`);
        else if (part.is === 'step') put(part, part.call.kind === 'command' ? 'output' : part.call.tool === 'Read' ? 'file' : 'tool', part.call.summary.split('\n', 1)[0]!, null);
        else put(part, part.is, part.first, null);
      }
      if (before > 0 && before === turn.parts.length) asked();
    }
    return { record, items };
  }

  async onHand(memberId: string): Promise<HandView> {
    const context = this.#o.usage(memberId)?.context ?? null;
    const numbers = { usedPercent: context?.usedPercent ?? null, usedTokens: context?.usedTokens ?? null, windowTokens: context?.windowTokens ?? null };
    const held = await this.#held(memberId);
    if (held) return { unread: null, ...numbers, summaryUnread: held.record.compactedAt >= 0 && !held.record.summaryRead, items: held.items.map((one) => one.item) };
    const current = this.#o.store.lastConversationId(memberId);
    const sessions = new Set(this.#o.store.listOf(memberId).filter((row) => current === null || row.conversation_id === current).map((row) => row.id));
    const begun = this.#o.worksheet.roundsOf(memberId).some((row) => sessions.has(row.sessionId));
    return { unread: begun ? 'terminal' : 'not-started', ...numbers, summaryUnread: false, items: [] };
  }

  async #textOf(record: ConversationRecord, some: Array<Part | RecordTurn['prompt'] | string>): Promise<Array<string | null>> {
    const texts = await record.texts(some.flatMap((from) => (typeof from === 'string' || from === null ? [null, null] : from.is === 'step' ? [from.given, from.got] : [from.spot, null])));
    return some.map((from, at) => {
      if (typeof from === 'string') return from;
      const [first, second] = [texts[at * 2] ?? null, texts[at * 2 + 1] ?? null];
      if (first === null || from === null) return null;
      if (from.is !== 'step') return from.is === 'words' && 'who' in from ? whoSaid(first).text || first : first;
      // What was read is the file itself; for the others what was asked stands above what came back.
      if (from.call.tool === 'Read' && second !== null) return second;
      return second === null ? first : `${first}\n${from.call.kind === 'command' ? '' : '\n'}${second}`;
    });
  }

  /** The text of one thing on hand, keys covered; null when the CLI no longer has it. Undefined: there is no such thing. */
  async onHandText(memberId: string, itemId: string): Promise<string | null | undefined> {
    const held = await this.#held(memberId);
    if (!held) return null;
    const one = held.items.find((entry) => entry.item.id === itemId);
    if (!one) return undefined;
    const [text] = await this.#textOf(held.record, [one.from]);
    return text === null || text === undefined ? null : coverKeys(text);
  }

  /** The things on hand whose text has these words, looked for in the covered text. */
  async onHandSearch(memberId: string, words: string): Promise<string[]> {
    const wanted = words.trim().toLowerCase();
    const held = wanted === '' ? null : await this.#held(memberId);
    if (!held) return [];
    const ids: string[] = [];
    for (let at = 0; at < held.items.length; at += AT_ONCE) {
      const some = held.items.slice(at, at + AT_ONCE);
      const texts = await this.#textOf(held.record, some.map((one) => one.from));
      some.forEach((one, n) => {
        // Covering is the slow part: only for a text that has the words at all.
        const text = texts[n];
        if (!text?.toLowerCase().includes(wanted)) return;
        const covered = coverKeys(text);
        if (covered === text || covered.toLowerCase().includes(wanted)) ids.push(one.item.id);
      });
    }
    return ids;
  }
}

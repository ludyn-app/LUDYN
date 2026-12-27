import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CliId } from '../../shared/api-types.ts';
import type { TidyItem, TidyKind, TidyProposal, TidyWant } from '../../shared/tidy.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import type { Bench } from './bench.ts';
import type { JsonSchema, SideSeat, SideSeatRun } from './side-seat.ts';

// "Ask crew to tidy" (請隊員整理). A side seat reads the scraps in the chosen piles and proposes changes;
// nothing on the board changes until the user applies some of them, and the applied batch can be
// undone in one go.

export const WANTS: Record<TidyWant, TidyKind> = { 'same-thing': 'merge', 'another-pile': 'move', retitle: 'retitle', conflicts: 'conflict', done: 'done', tags: 'tag' };
const BODY_CHARS = 400;
const TAGS_PER_SCRAP = 2;
const AUTHOR = (proposalId: string) => ({ kind: 'tidy', id: proposalId });

export const TIDY_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        // Strict shape: every field is there; the ones a kind does not use are null.
        required: ['kind', 'scraps', 'scrap', 'to_pile', 'title', 'entry', 'quest', 'why'],
        additionalProperties: false,
        properties: {
          kind: { type: 'string' },
          scraps: { type: ['array', 'null'], items: { type: 'string' } },
          scrap: { type: ['string', 'null'] },
          to_pile: { type: ['string', 'null'] },
          title: { type: ['string', 'null'] },
          entry: { type: ['string', 'null'] },
          quest: { type: ['string', 'null'] },
          why: { type: 'string' },
        },
      },
    },
  },
};

type RawItem = { kind: TidyKind; scraps?: string[] | null; scrap?: string | null; to_pile?: string | null; title?: string | null; entry?: string | null; quest?: string | null; why: string };
/** Notes are codes the window words: not-applied:<item>, edited-merge, edited-retitle, pile-kept, undo-failed:<kind>. */
type Undo =
  | { kind: 'merge'; keep: string; before: number; after: number; gone: Array<{ id: string; pileId: string; position: number }> }
  | { kind: 'move'; scrap: string; pileId: string; position: number }
  | { kind: 'retitle'; scrap: string; before: number; after: number }
  | { kind: 'aside'; scrap: string }
  | { kind: 'pile'; pileId: string };

interface ProposalRow {
  id: string;
  project_id: string;
  scope: string;
  state: TidyProposal['state'];
  items: string;
  applied: string;
  undo: string;
  error: string;
  touched: number;
  created_at: string;
  cli: string;
  dropped: number;
  notes: string;
  seen: number;
}

export interface TidyOptions {
  db: DatabaseSync;
  events: EventHub;
  sideSeat: SideSeat;
  bench: Bench;
  projectFolder(projectId: string): string | undefined;
  defaultCli(): CliId;
  cliAvailable(cli: CliId): boolean;
  commonGround(projectId: string): Array<{ entryId: string; title: string; text: string }>;
  questTitle(questId: string): string | null;
  now?: () => number;
}

const newId = () => `tdy_${randomBytes(8).toString('hex')}`;
/** Older stored proposals used other names for two of the kinds of tidying. */
const newName = (want: string) => (want === 'duplicates' ? 'same-thing' : want === 'regroup' ? 'another-pile' : want);

export class Tidy {
  #o: TidyOptions;
  #db: DatabaseSync;
  #running = new Set<string>();

  constructor(options: TidyOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  #now(): string {
    return new Date(this.#o.now ? this.#o.now() : Date.now()).toISOString();
  }

  #row(proposalId: string): ProposalRow {
    const row = this.#db.prepare('SELECT * FROM tidy_proposals WHERE id = ?').get(proposalId) as ProposalRow | undefined;
    if (!row) throw notFound('tidy_not_found', 'No such tidy proposal.');
    return row;
  }

  #announce(row: { id: string; project_id: string }): void {
    this.#o.events.publish('tidy.changed', row.id, { projectId: row.project_id, proposalId: row.id });
  }

  /** Starts a proposal on a side seat; one per project at a time. */
  start(projectId: string, input: Record<string, unknown>): { id: string } {
    const folder = this.#o.projectFolder(projectId);
    if (!folder) throw notFound('project_not_found', 'No such project.');
    if (this.#running.has(projectId)) throw conflict('tidy_under_way', 'A tidy proposal is already being made for this project.');
    const wants = (Array.isArray(input['wants']) ? (input['wants'] as unknown[]).map((want) => newName(String(want))) : []).filter((want): want is TidyWant => want in WANTS);
    if (wants.length === 0) throw unprocessable('invalid_wants', 'Choose at least one thing to tidy.');
    const board = this.#o.bench.board(projectId);
    const pileIds = Array.isArray(input['pileIds']) && (input['pileIds'] as unknown[]).length > 0 ? (input['pileIds'] as unknown[]).map(String) : board.piles.map((pile) => pile.id);
    if (pileIds.some((pileId) => !board.piles.some((pile) => pile.id === pileId))) throw unprocessable('invalid_pile', 'A pile is not in this project.');
    const cli = (input['cli'] === 'claude-code' || input['cli'] === 'codex' || input['cli'] === 'antigravity' ? input['cli'] : this.#o.defaultCli()) as CliId;
    if (!this.#o.cliAvailable(cli)) throw unprocessable('cli_not_found', `${cli} is not installed on this computer.`);
    const id = newId();
    this.#db.prepare("INSERT INTO tidy_proposals (id, project_id, scope, state, cli, created_at) VALUES (?, ?, ?, 'running', ?, ?)").run(id, projectId, JSON.stringify({ pileIds, wants }), cli, this.#now());
    this.#running.add(projectId);
    this.#announce({ id, project_id: projectId });
    void this.#run(id, folder, cli).finally(() => this.#running.delete(projectId));
    return { id };
  }

  async #run(proposalId: string, folder: string, cli: CliId): Promise<void> {
    const row = this.#row(proposalId);
    const stored = JSON.parse(row.scope) as { pileIds: string[]; wants: string[] };
    const scope = { pileIds: stored.pileIds, wants: stored.wants.map(newName) as TidyWant[] };
    const board = this.#o.bench.board(row.project_id);
    const inScope = board.piles.filter((pile) => scope.pileIds.includes(pile.id));
    const scraps = inScope.flatMap((pile) => pile.scraps.map((scrap) => ({
      id: scrap.id,
      pile: pile.name,
      title: scrap.title,
      body: [...scrap.body].slice(0, BODY_CHARS).join(''),
      quests: scrap.stamps.filter((stamp) => stamp.questId).map((stamp) => ({ id: stamp.questId!, title: this.#o.questTitle(stamp.questId!) ?? '', done: stamp.state === 'finished' })),
      // Started at least once, and every stamp's quest accepted (a removed or dropped quest does not count).
      all_quests_accepted: scrap.stamps.some((stamp) => stamp.state === 'finished') && scrap.stamps.every((stamp) => stamp.state === 'finished' || stamp.state === 'dropped' || stamp.state === 'removed'),
    })));
    const commonGround = scope.wants.includes('conflicts') ? this.#o.commonGround(row.project_id).map((entry) => ({ id: entry.entryId, title: entry.title, text: entry.text })) : [];
    const kinds = scope.wants.map((want) => WANTS[want]);
    const input = { wants: kinds, piles: board.piles.map((pile) => pile.name), ...(kinds.includes('tag') ? { tags: board.tags.map((tag) => tag.name) } : {}), scraps, common_ground: commonGround };
    const prompt = [
      'You are tidying the user\'s idea board in LUDYN. Propose changes only; you change nothing yourself and you must not edit any file.',
      `Propose only these kinds: ${kinds.join(', ')}. merge (the user asked for scraps that say the same thing): two or more such scraps ("scraps", the one to keep first). move (the user asked for scraps that belong in another pile): a scrap to another pile, an existing one or a new pile name ("scrap", "to_pile"). retitle: a clearer first line ("scrap", "title", at most 40 characters). conflict: a scrap that goes against an entry of the common ground ("scrap", "entry" = its id). done: a scrap every quest of which has been accepted ("scrap", "quest" = one of them; all_quests_accepted tells you which scraps qualify).`,
      ...(kinds.includes('tag') ? ['tag: a short tag (at most 12 characters) that groups a scrap with others, its scrap in "scrap" and the tag in "title". Use the tags in the input where one fits; at most two for a scrap, none when nothing fits.'] : []),
      'Every item has "why": one short sentence for the user, in the language of the scraps.',
      '[[LUDYN side seat: tidy]]',
      '<<<INPUT',
      JSON.stringify(input),
      'INPUT>>>',
    ].join('\n\n');
    const run = await this.#o.sideSeat.run({ cli, folder, prompt, schema: TIDY_SCHEMA, timeoutMs: 5 * 60_000 }).catch((error): SideSeatRun => ({ ok: false, output: null, prompts: [prompt], attempts: 1, error: error instanceof Error ? error.message : String(error), touchedProject: false, engine: cli, ms: 0 }));
    if (!run.ok) {
      this.#db.prepare("UPDATE tidy_proposals SET state = 'failed', error = ?, touched = ? WHERE id = ?").run(run.error ?? 'failed', run.touchedProject ? 1 : 0, proposalId);
      this.#announce(row);
      return;
    }
    const raw = (run.output as { items: RawItem[] }).items;
    // Suggested tags go on the scraps as suggestions, at most two each; the user keeps them or not there.
    const suggested = new Map<string, number>();
    let tagsDropped = 0;
    if (kinds.includes('tag')) {
      for (const item of raw.filter((one) => one.kind === 'tag')) {
        const scrapId = String(item.scrap ?? '');
        const so = suggested.get(scrapId) ?? 0;
        if (so < TAGS_PER_SCRAP && scraps.some((scrap) => scrap.id === scrapId) && this.#o.bench.suggestTag(scrapId, item.title)) suggested.set(scrapId, so + 1);
        else tagsDropped++;
      }
      if (suggested.size > 0) this.#o.events.publish('bench.changed', row.project_id, { projectId: row.project_id });
    }
    const { items, dropped } = this.#check(raw.filter((one) => one.kind !== 'tag' || !kinds.includes('tag')), kinds, scraps, commonGround, board.piles.map((pile) => pile.name));
    this.#db.prepare("UPDATE tidy_proposals SET state = 'ready', items = ?, dropped = ?, touched = ? WHERE id = ?").run(JSON.stringify(items), dropped + tagsDropped, run.touchedProject ? 1 : 0, proposalId);
    this.#announce(row);
    this.#o.events.publish('desk.changed', proposalId, {});
  }

  /** Keeps what was asked for and names things that exist; a scrap is in at most one merge. */
  #check(raw: RawItem[], kinds: TidyKind[], scraps: Array<{ id: string; title: string; quests: Array<{ id: string; title: string; done: boolean }>; all_quests_accepted: boolean }>, entries: Array<{ id: string; title: string }>, piles: string[]): { items: TidyItem[]; dropped: number } {
    const known = new Map(scraps.map((scrap) => [scrap.id, scrap]));
    const merged = new Set<string>();
    // First the merges: a scrap merged away (not the first of its merge) takes no other item, since
    // after the merge it is not on the board any more.
    const mergedAway = new Set<string>();
    for (const item of raw) {
      if (item.kind !== 'merge' || !kinds.includes('merge')) continue;
      const ids = [...new Set((item.scraps ?? []).map(String))];
      if (ids.length >= 2 && ids.every((scrapId) => known.has(scrapId) && !merged.has(scrapId))) {
        ids.forEach((scrapId) => merged.add(scrapId));
        ids.slice(1).forEach((scrapId) => mergedAway.add(scrapId));
      }
    }
    merged.clear();
    // A scrap is set aside once for its quests, not once per quest.
    const doneOnce = new Set<string>();
    const items: TidyItem[] = [];
    let dropped = 0;
    for (const item of raw) {
      const why = String(item.why ?? '').trim().slice(0, 300);
      let kept: TidyItem | null = null;
      if (!kinds.includes(item.kind)) kept = null;
      else if (item.kind === 'merge') {
        const ids = [...new Set((item.scraps ?? []).map(String))];
        if (ids.length >= 2 && ids.every((scrapId) => known.has(scrapId) && !merged.has(scrapId))) {
          ids.forEach((scrapId) => merged.add(scrapId));
          kept = { index: 0, kind: 'merge', why, scrapIds: ids, titles: ids.map((scrapId) => known.get(scrapId)!.title) };
        }
      } else if (item.scrap && known.has(item.scrap) && !mergedAway.has(item.scrap)) {
        const scrap = known.get(item.scrap)!;
        const base = { index: 0, why, scrapIds: [scrap.id], titles: [scrap.title] };
        if (item.kind === 'move') {
          const name = String(item.to_pile ?? '').trim().slice(0, 40);
          if (name) kept = { ...base, kind: 'move', toPile: name, newPile: !piles.includes(name) };
        } else if (item.kind === 'retitle') {
          const title = String(item.title ?? '').trim().split('\n')[0]!.slice(0, 80);
          if (title && title !== scrap.title) kept = { ...base, kind: 'retitle', title };
        } else if (item.kind === 'conflict') {
          const entry = entries.find((candidate) => candidate.id === item.entry);
          if (entry) kept = { ...base, kind: 'conflict', entry: { id: entry.id, title: entry.title } };
        } else if (item.kind === 'done') {
          // Only when every quest the scrap was started for has been accepted: one finished out of two is not "done".
          const quest = scrap.all_quests_accepted && !doneOnce.has(scrap.id) ? scrap.quests.find((candidate) => candidate.id === item.quest && candidate.done) : undefined;
          if (quest) doneOnce.add(scrap.id);
          if (quest) kept = { ...base, kind: 'done', quest: { id: quest.id, title: quest.title } };
        }
      }
      if (kept) items.push({ ...kept, index: items.length });
      else dropped++;
    }
    return { items, dropped };
  }

  // ---- applying and undoing ---------------------------------------------------------------------

  /** Applies the chosen items, once; records what puts each one back. */
  apply(proposalId: string, input: Record<string, unknown>): TidyProposal {
    const row = this.#row(proposalId);
    if (row.state !== 'ready') throw conflict('tidy_not_ready', row.state === 'running' ? 'The proposal is not ready yet.' : 'This proposal was already applied.');
    const items = JSON.parse(row.items) as TidyItem[];
    const chosen = Array.isArray(input['items']) ? [...new Set((input['items'] as unknown[]).map(Number))].filter((index) => items[index] !== undefined).sort((a, b) => a - b) : items.map((item) => item.index);
    if (chosen.length === 0) throw unprocessable('no_items', 'Choose at least one item.');
    const bench = this.#o.bench;
    const author = AUTHOR(proposalId);
    const undo: Undo[] = [];
    const applied: number[] = [];
    const notes: string[] = [];
    for (const index of chosen) {
      const item = items[index]!;
      try {
        if (item.scrapIds.some((scrapId) => bench.placeOf(scrapId).merged)) throw new Error('merged');
        if (item.kind === 'merge') {
          const [keep, ...gone] = item.scrapIds as [string, ...string[]];
          const before = bench.placeOf(keep).version;
          const places = gone.map((scrapId) => ({ id: scrapId, ...bench.placeOf(scrapId) }));
          const { version } = bench.merge(keep, gone, author, '整理提案：合併 / Tidy: merged');
          undo.push({ kind: 'merge', keep, before, after: version, gone: places.map((place) => ({ id: place.id, pileId: place.pileId, position: place.position })) });
        } else if (item.kind === 'move') {
          const scrapId = item.scrapIds[0]!;
          const place = bench.placeOf(scrapId);
          let pile = bench.pileNamed(row.project_id, item.toPile!);
          if (!pile) {
            pile = bench.createPile(row.project_id, { name: item.toPile });
            undo.push({ kind: 'pile', pileId: pile.id });
          }
          bench.moveScrap(scrapId, { pileId: pile.id });
          undo.push({ kind: 'move', scrap: scrapId, pileId: place.pileId, position: place.position });
        } else if (item.kind === 'retitle') {
          const scrapId = item.scrapIds[0]!;
          const before = bench.placeOf(scrapId).version;
          const after = bench.retitle(scrapId, item.title!, author, '整理提案：改標題 / Tidy: new title');
          undo.push({ kind: 'retitle', scrap: scrapId, before, after });
        } else {
          const scrapId = item.scrapIds[0]!;
          if (bench.placeOf(scrapId).aside) throw new Error('aside');
          const reason = item.kind === 'conflict' ? `和共識簿衝突：${item.entry!.title}` : `開過的差事都收下了：${item.quest!.title}`;
          bench.setAside(scrapId, { reason });
          undo.push({ kind: 'aside', scrap: scrapId });
        }
        applied.push(index);
      } catch {
        notes.push(`not-applied:${index + 1}`);
      }
    }
    this.#db.prepare("UPDATE tidy_proposals SET state = 'applied', applied = ?, undo = ?, notes = ?, seen = 1 WHERE id = ?").run(JSON.stringify(applied), JSON.stringify(undo), JSON.stringify(notes), proposalId);
    this.#announce(row);
    this.#o.events.publish('desk.changed', proposalId, {});
    return this.proposal(proposalId);
  }

  /** Puts the board back as it was before the batch, newest first; a scrap edited since is left alone. */
  undo(proposalId: string): TidyProposal {
    const row = this.#row(proposalId);
    if (row.state !== 'applied') throw conflict('tidy_not_applied', 'Only an applied proposal can be undone.');
    const bench = this.#o.bench;
    const author = AUTHOR(proposalId);
    const notes = JSON.parse(row.notes) as string[];
    for (const step of (JSON.parse(row.undo) as Undo[]).reverse()) {
      try {
        if (step.kind === 'merge') {
          if (bench.placeOf(step.keep).version !== step.after) {
            notes.push('edited-merge');
            continue;
          }
          bench.restore(step.keep, step.before, author, '復原整理 / Tidy undone');
          for (const gone of step.gone) bench.unmerge(gone.id, gone.pileId, gone.position);
        } else if (step.kind === 'retitle') {
          if (bench.placeOf(step.scrap).version !== step.after) {
            notes.push('edited-retitle');
            continue;
          }
          bench.restore(step.scrap, step.before, author, '復原整理 / Tidy undone');
        } else if (step.kind === 'move') {
          bench.moveScrap(step.scrap, { pileId: step.pileId, position: step.position });
        } else if (step.kind === 'aside') {
          bench.takeBack(step.scrap);
        } else if (step.kind === 'pile') {
          if (!bench.removeIfEmpty(step.pileId)) notes.push('pile-kept');
        }
      } catch {
        notes.push(`undo-failed:${step.kind}`);
      }
    }
    this.#db.prepare("UPDATE tidy_proposals SET state = 'undone', notes = ? WHERE id = ?").run(JSON.stringify(notes), proposalId);
    this.#announce(row);
    return this.proposal(proposalId);
  }

  // ---- reading -----------------------------------------------------------------------------------

  proposal(proposalId: string): TidyProposal {
    const row = this.#row(proposalId);
    const scope = JSON.parse(row.scope) as { pileIds: string[]; wants: string[] };
    return {
      id: row.id,
      projectId: row.project_id,
      state: row.state,
      cli: row.cli as CliId,
      pileIds: scope.pileIds,
      wants: scope.wants.map(newName) as TidyWant[],
      items: JSON.parse(row.items) as TidyItem[],
      applied: JSON.parse(row.applied) as number[],
      dropped: row.dropped,
      notes: JSON.parse(row.notes) as string[],
      error: row.error,
      touchedProject: row.touched === 1,
      createdAt: row.created_at,
    };
  }

  /** The newest proposal of a project, or null. */
  latest(projectId: string): TidyProposal | null {
    const row = this.#db.prepare('SELECT id FROM tidy_proposals WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(projectId) as { id: string } | undefined;
    return row ? this.proposal(row.id) : null;
  }

  seen(proposalId: string): void {
    this.#row(proposalId);
    this.#db.prepare('UPDATE tidy_proposals SET seen = 1 WHERE id = ?').run(proposalId);
    this.#o.events.publish('desk.changed', proposalId, {});
  }

  /** My Desk: "a tidy proposal is ready" until it is opened or applied. */
  deskLines(): Array<{ kind: 'tidy'; projectId: string; count: number; proposalId: string }> {
    return (this.#db.prepare("SELECT project_id, COUNT(*) AS n, MAX(id) AS id FROM tidy_proposals WHERE state = 'ready' AND seen = 0 GROUP BY project_id").all() as Array<{ project_id: string; n: number; id: string }>).map((row) => ({ kind: 'tidy' as const, projectId: row.project_id, count: row.n, proposalId: row.id }));
  }
}

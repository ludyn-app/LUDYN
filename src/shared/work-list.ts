// The work board 工作看板: five columns, what holds up what, and who has each part. Core keeps records, waits, the user's
// order and where the user put what has not started; every state and the last three columns are worked out from them
// each time, here, for the window and for core. So is what moving a card would do.
import type { QuestStanding } from './progress.ts';

export const WORK_COLUMNS = ['wanted', 'linedUp', 'underWay', 'toCheck', 'done'] as const;
export type WorkColumn = (typeof WORK_COLUMNS)[number];
/** The two columns the user fills themselves. */
export type WorkPlace = 'wanted' | 'linedUp';
export type WorkState = 'ready' | 'heldUp' | 'inLine' | 'inHand' | 'sentBack' | 'reply' | 'letThrough' | 'testing' | 'waitsFix' | 'mine' | 'yours' | 'done';
/** The user, where a member's id would stand. */
export const BOSS = 'boss';

export interface WorkQuest {
  questId: string;
  standing: QuestStanding;
  waitsFor: 'accept' | 'let_through' | 'reply' | null;
  /** In the member's line, not started yet. */
  upNext: boolean;
  /** Which place it has in that line, from 1; absent while it is not in one. */
  nth?: number;
  holder: { memberId: string | null; name: string } | null;
  /** Who has it, handed it in, or did it: also once it is with the user or taken in. */
  by: { memberId: string | null; name: string } | null;
  /** A part a member gave out, or one that prepares something: it cannot be taken back by itself. */
  bound: boolean;
  deskItemId: string | null;
  since: string;
  sentBackNote: string | null;
}

/** One card: an item the user wrote, a quest, or a quest's part. */
export interface WorkRecord {
  id: string;
  title: string;
  about: string;
  parentId: string | null;
  /** Null: not handed out yet. */
  quest: WorkQuest | null;
  /** Whom the user means to give it to; BOSS: the user. */
  memberId: string | null;
  /** Where the user put it, while nobody has started. */
  place: WorkPlace;
  /** The user is doing it themselves. */
  mineSince: string | null;
  /** The user did it themselves. */
  doneAt: string | null;
  chapter: { chapterId: string; title: string } | null;
  createdAt: string;
  /** In a plan LUDYN hands out: handed in and being tested, or a test that waits until the work is mended. Nobody has it in hand. */
  between?: 'testing' | 'waitsFix';
}

export interface WorkWait {
  /** This one ... */
  id: string;
  /** ... waits for that one. */
  on: string;
}

export interface ProposalPart {
  key: string;
  title: string;
  memberId: string | null;
  /** The specialty nobody here has, when memberId is null. */
  missing: string | null;
  /** Keys of other parts of the same proposal. */
  waits: string[];
  /** Only in a plan that LUDYN hands out by role: then nobody is named, and memberId and missing are null. */
  plan?: PartPlan;
}

// ---- handing out by role 自動派工 -----------------------------------------------------------------------------------------
/** Who sees whether a part does what was asked. */
export type TestedBy = 'none' | 'tester' | 'user';
export interface PartPlan {
  /** A preset's id, or a custom role's. */
  role: string;
  accept: string;
  /** Folders of the project it changes; '' is the whole project. None: it changes no files, or nobody said. */
  folders: string[];
  testedBy: TestedBy;
}
export type RunMode = 'plan' | 'auto';
export type RunState = 'planning' | 'plan' | 'running' | 'wrapUp' | 'toCheck' | 'done' | 'stopped';
export type RunPause = 'hold' | 'usage' | 'restart' | 'user';
export type RunItemState = 'waiting' | 'noRole' | 'handed' | 'testing' | 'parked' | 'stuck' | 'done';
/** Why one that could go has not gone yet. */
export type RunHeld = 'limit' | 'folder' | 'busy';
export type RunStuck = 'failed' | 'takenBack' | 'gone' | 'notReached';
export interface WorkRunItem {
  workId: string;
  kind: 'work' | 'test' | 'summary';
  role: string;
  accept: string;
  folders: string[];
  testedBy: TestedBy;
  /** A test: the card it tests. */
  tests: string | null;
  state: RunItemState;
  held: RunHeld | null;
  stuck: RunStuck | null;
  takenHow: 'tested' | 'handedIn' | 'user' | null;
  /** The member asked the user something: it stands still, the others go on. */
  asking: boolean;
  returns: number;
  memberId: string | null;
}
export type RunDid = 'planned' | 'started' | 'handed' | 'handedIn' | 'tested' | 'failed' | 'returned' | 'taken' | 'noRole' | 'stuck' | 'again' | 'leftOut' | 'near' | 'paused' | 'resumed' | 'stopped' | 'done';
export interface WorkRunNote {
  at: string;
  workId: string | null;
  title: string;
  what: RunDid;
  memberName: string;
  why: { role?: string; only?: boolean; hands?: number; after?: string[]; round?: number; by?: 'tested' | 'handedIn' | 'user'; pause?: RunPause; stuck?: RunStuck; said?: string; minutes?: number; limit?: number };
}
export interface WorkRun {
  id: string;
  /** The big card. */
  workId: string;
  mode: RunMode;
  state: RunState;
  paused: RunPause | null;
  producerId: string | null;
  /** While the plan is being made: the producer waits for the user, or its turn ended without a plan; else null. */
  producerHalt: 'asking' | 'stopped' | null;
  fromTalk: boolean;
  limitMinutes: number | null;
  usedMinutes: number;
  /** How many may be at work at once. */
  atOnce: number;
  /** Minutes each part adds to the limit, unless the user says otherwise at the yes. */
  minutesEach: number;
  /** The user's yes covers file changes in the folders the plan names. */
  editsAllowed: boolean;
  /** Roles somebody here has, a custom role under the one it was adjusted from. */
  rolesHere: string[];
  items: WorkRunItem[];
  log: WorkRunNote[];
}
/** Never handed parts by role: the resident assistant, the blank role, and the one who makes the plan. */
export const NOT_FOR_PARTS: readonly string[] = ['assistant', 'custom', 'producer'];
/** Roles whose work changes what is in the game: tested unless somebody says otherwise. */
export const TESTED_ROLES: readonly string[] = ['engineer', 'tech-artist', 'artist'];
/** Whether a run waits for the user, and for what. */
export function runNeeds(run: WorkRun): 'plan' | 'paused' | 'items' | 'check' | null {
  if (run.state === 'plan') return 'plan';
  if (run.state === 'done' || run.state === 'stopped') return null;
  if (run.paused !== null) return 'paused';
  if (run.items.some((one) => one.state === 'stuck' || one.state === 'noRole' || one.asking)) return 'items';
  return run.state === 'toCheck' ? 'check' : null;
}
export interface WorkProposal {
  id: string;
  workId: string;
  memberId: string;
  state: 'working' | 'ready';
  parts: ProposalPart[];
}

export interface WorkList {
  /** In the user's own order. */
  records: WorkRecord[];
  waits: WorkWait[];
  proposals: WorkProposal[];
  /** What LUDYN hands out by role: the open ones, and the last one of a card that is over. */
  runs: WorkRun[];
  /** Somebody here can split big work. */
  producer: boolean;
  thisComputerOnly: boolean;
}

export interface WorkRow extends WorkRecord {
  state: WorkState;
  column: WorkColumn;
  children: WorkRow[];
  childrenDone: number;
  /** What it waits for, done or not. */
  waitsOn: WorkRow[];
  /** Only what is not done yet. */
  waitsOpen: WorkRow[];
  /** Everything that cannot go on because of it, also through others. None once it is done. */
  holdsUp: WorkRow[];
}

const idle = (state: WorkState) => state === 'ready' || state === 'heldUp';

export function workRows(list: Pick<WorkList, 'records' | 'waits'>): WorkRow[] {
  const rows = new Map(list.records.map((one): [string, WorkRow] => [one.id, { ...one, state: 'ready', column: one.place, children: [], childrenDone: 0, waitsOn: [], waitsOpen: [], holdsUp: [] }]));
  for (const row of rows.values()) {
    const parent = row.parentId ? rows.get(row.parentId) : undefined;
    if (parent) parent.children.push(row);
    else row.parentId = null;
  }
  const waiting = new Map<string, WorkRow[]>();
  for (const { id, on } of list.waits) {
    const row = rows.get(id), other = rows.get(on);
    if (!row || !other) continue;
    row.waitsOn.push(other);
    waiting.set(on, [...(waiting.get(on) ?? []), row]);
  }
  // Done first: whether something is held up depends only on what is done.
  const done = (row: WorkRow): boolean => {
    const own = row.quest ? row.quest.standing === 'accepted' : row.doneAt !== null;
    return row.children.length === 0 ? own : row.children.every(done) && (row.quest === null || own);
  };
  for (const row of rows.values()) {
    row.waitsOpen = row.waitsOn.filter((one) => !done(one));
    row.childrenDone = row.children.filter(done).length;
  }
  const alone = (row: WorkRow): WorkState => {
    const { quest } = row;
    if (quest?.standing === 'accepted' || row.doneAt) return 'done';
    if (row.between) return row.between;
    if (quest?.standing === 'waits_for_you') return quest.waitsFor === 'reply' ? 'reply' : quest.waitsFor === 'let_through' ? 'letThrough' : 'yours';
    if (quest?.standing === 'sent_back') return 'sentBack';
    if (quest?.standing === 'in_progress') return quest.upNext ? 'inLine' : 'inHand';
    return row.mineSince ? 'mine' : row.waitsOpen.length > 0 ? 'heldUp' : 'ready';
  };
  const columnOf = (state: WorkState, row: WorkRow): WorkColumn => (state === 'done' ? 'done' : state === 'yours' ? 'toCheck' : idle(state) ? row.place : 'underWay');
  for (const row of rows.values()) {
    const own = alone(row);
    row.state = own;
    row.column = columnOf(own, row);
    if (row.children.length === 0) continue;
    if (done(row)) {
      row.state = row.column = 'done';
      continue;
    }
    // All parts done and it is a quest itself: its own column. Anything begun: under way. Nothing begun: where the user put it.
    if (row.childrenDone === row.children.length && row.quest) continue;
    const begun = !idle(own) || row.children.some((one) => !idle(alone(one)));
    row.column = begun ? 'underWay' : row.place;
    // Taken in while a part is still out: the part is what is under way.
    if (begun && (idle(own) || own === 'done')) row.state = 'inHand';
  }
  for (const row of rows.values()) {
    if (row.state === 'done') continue;
    // Through a parent: what waits for the whole waits for each of its parts. The parent itself is not counted.
    const seen = new Set<string>([row.id]);
    const found: WorkRow[] = [];
    const from = [row];
    while (from.length) {
      const one = from.pop()!;
      for (const next of waiting.get(one.id) ?? []) {
        if (seen.has(next.id)) continue;
        seen.add(next.id);
        if (next.state !== 'done') found.push(next);
        from.push(next);
      }
      const parent = one.parentId ? rows.get(one.parentId) : undefined;
      if (parent && !seen.has(parent.id)) {
        seen.add(parent.id);
        from.push(parent);
      }
    }
    row.holdsUp = found;
  }
  return [...rows.values()];
}

/** Nobody works on it yet, or only the user does: it can be handed out. */
export const canHandOut = (row: WorkRow): boolean => row.children.length === 0 && (idle(row.state) || row.state === 'mine');
/** Nothing has begun. */
export const isIdle = (row: WorkRow): boolean => idle(row.state);

// ---- moving a card --------------------------------------------------------------------------------------
/** What letting go there does. Only 'order', 'put', 'finish' of an item and 'mean' happen at once; the rest opens a window first. */
export type MoveHow = 'order' | 'put' | 'again' | 'finish' | 'finishQuest' | 'start' | 'startMany' | 'takeBack' | 'accept' | 'sendBack' | 'mean' | 'reassign';
/** Why it cannot go there. */
export type MoveNo = 'notStarted' | 'notHandedIn' | 'ownNoCheck' | 'partsBegun' | 'partsOpen' | 'partsDone' | 'checkFirst' | 'questDone' | 'bound' | 'noChange' | 'takeBackFirst' | 'service';
export type Move = { how: MoveHow } | { no: MoveNo };

export function moveTo(row: WorkRow, to: WorkColumn): Move {
  const from = row.column;
  if (from === to) return { how: 'order' };
  const early = to === 'wanted' || to === 'linedUp';
  const whole = row.children.length > 0;
  if (from === 'wanted' || from === 'linedUp') {
    if (early) return { how: 'put' };
    if (to === 'underWay') return { how: whole ? 'startMany' : 'start' };
    if (to === 'toCheck') return { no: 'notStarted' };
    return whole ? { no: 'partsOpen' } : { how: row.quest ? 'finishQuest' : 'finish' };
  }
  if (from === 'toCheck') return to === 'done' ? { how: 'accept' } : to === 'underWay' ? { how: 'sendBack' } : { no: 'checkFirst' };
  if (from === 'done') {
    if (row.quest) return { no: 'questDone' };
    if (whole) return { no: 'partsDone' };
    return to === 'toCheck' ? { no: 'ownNoCheck' } : { how: to === 'underWay' ? 'again' : 'put' };
  }
  if (whole) return early ? { no: 'partsBegun' } : { no: 'partsOpen' };
  if (row.state === 'mine') return early ? { how: 'put' } : to === 'toCheck' ? { no: 'ownNoCheck' } : { how: row.quest ? 'finishQuest' : 'finish' };
  if (!early) return { no: 'notHandedIn' };
  return row.quest?.bound ? { no: 'bound' } : { how: 'takeBack' };
}

/** Whose column a card stands in, in the view by person. A service member is 'service:<name>'. */
export function personOf(row: WorkRow): string | null {
  if (row.state === 'mine') return BOSS;
  if (idle(row.state)) return row.memberId;
  const by = row.quest?.holder ?? row.quest?.by;
  return by ? (by.memberId ?? `service:${by.name}`) : BOSS;
}
export function giveTo(row: WorkRow, to: string | null): Move {
  if (personOf(row) === to) return { how: 'order' };
  if (to?.startsWith('service:')) return { no: 'service' };
  if (row.state === 'done' || row.state === 'yours') return { no: 'noChange' };
  if (idle(row.state)) return { how: 'mean' };
  if (row.state === 'mine') return { how: to === null ? 'mean' : 'start' };
  return to === null || to === BOSS ? { no: 'takeBackFirst' } : { how: 'reassign' };
}

// ---- what holds up what, on the board ---------------------------------------------------------------------------------
export interface Links {
  /** Cards it waits for, and cards that cannot go on because of it. */
  waits: string[];
  holds: string[];
  /** From the one that holds up to the one held up. */
  edges: Array<[from: string, to: string]>;
}
/** Around one card. `cardOf` says on which card a record is drawn: in the view by progress a part stands on its whole. */
export function linksOf(rows: ReadonlyMap<string, WorkRow>, id: string, cardOf: (row: WorkRow) => string): Links {
  const me = rows.get(id);
  if (!me) return { waits: [], holds: [], edges: [] };
  const within = (one: WorkRow): WorkRow[] => [one, ...one.children.filter((each) => cardOf(each) === id).flatMap(within)];
  const group = within(me);
  const waits = new Set<string>(), holds = new Set<string>();
  for (const one of group) {
    for (const on of one.waitsOpen) if (cardOf(on) !== id) waits.add(cardOf(on));
    for (const held of one.holdsUp) if (cardOf(held) !== id) holds.add(cardOf(held));
  }
  const edges = new Map<string, [string, string]>();
  for (const row of rows.values()) {
    const to = cardOf(row);
    for (const on of row.waitsOpen) {
      const from = cardOf(on);
      if (from === to) continue;
      if ((to === id && waits.has(from)) || (holds.has(to) && (from === id || holds.has(from)))) edges.set(`${from}>${to}`, [from, to]);
    }
  }
  return { waits: [...waits], holds: [...holds].filter((one) => !waits.has(one)), edges: [...edges.values()] };
}

/**
 * The lines that would wait for each other in a circle if `id` also waited for `on`: from `on` round to `id`. Null: fine.
 * A whole waits for all of its parts, so that counts as one line too.
 */
export function circleOf(list: Pick<WorkList, 'records' | 'waits'>, id: string, on: string): string[] | null {
  const next = (from: string) => [...list.waits.filter((one) => one.id === from).map((one) => one.on), ...list.records.filter((one) => one.parentId === from).map((one) => one.id)];
  const came = new Map<string, string | null>([[on, null]]);
  const line = [on];
  while (line.length) {
    const one = line.shift()!;
    if (one === id) {
      const path: string[] = [];
      for (let at: string | null = one; at !== null; at = came.get(at) ?? null) path.unshift(at);
      return path;
    }
    for (const each of next(one)) {
      if (came.has(each)) continue;
      came.set(each, one);
      line.push(each);
    }
  }
  return null;
}

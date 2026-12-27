// Shapes that travel over the local API. Shared by core (producer) and renderer (consumer).
// Field documentation lives in docs/api/.

import type { CrewView } from './crew-view.ts';

export type Language = 'zh-TW' | 'en';
export const LANGUAGES: readonly Language[] = ['zh-TW', 'en'];

export interface Project {
  id: string;
  name: string;
  folderPath: string;
  /** True when the folder is gone (moved or deleted). */
  folderMissing: boolean;
  memberCount: number;
  /** Has a tab in the window. */
  isOpen: boolean;
  lastOpenedAt: string | null;
  /** The member whose pane has the keyboard. */
  focusedMemberId: string | null;
  /** Which members are on screen together and how the space is divided. Null: only the focused one. */
  view: CrewView | null;
  /** The engine and major version, as read in the folder or chosen by the user: unity-6, godot-4 …; '' not recognised. */
  engine: string;
  /** The user chose the engine; the folder is no longer read for it. */
  engineChosen: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A removed project's archive: what it learned, kept apart until brought back or deleted. */
export interface ArchivedProject {
  id: string;
  name: string;
  folderPath: string;
  removedAt: string;
  lessons: number;
  wikiPages: number;
  maps: number;
  /** In GET /archived-projects only: the project of the same folder it can be brought back into now, or why not. */
  restoreInto?: string | null;
  restoreBlocked?: 'no_project' | 'project_not_empty' | null;
}

export type CliId = 'claude-code' | 'codex' | 'antigravity';
export const CLI_IDS: readonly CliId[] = ['claude-code', 'codex', 'antigravity'];

export interface CliInfo {
  id: CliId;
  displayName: string;
  /** Whether the executable was found on this computer. */
  available: boolean;
  executablePath: string | null;
  /** The vendor's own installation instructions. */
  installUrl: string;
  /** Whether its members are reminded of the Shelf's pitfalls before a command runs. */
  warnsBeforeActing: boolean;
}

/** Whether somebody is signed in, as the CLI's own status command says. "unknown": not asked yet, or it did not say. */
export type SignInState = 'in' | 'out' | 'unknown';
/** An account a CLI is signed in to (docs/api/sessions.md). LUDYN knows its name and nothing about the account. */
export interface SignIn {
  id: string;
  cli: CliId;
  /** Null: Antigravity CLI's one sign-in, the same as in the user's own terminal. */
  name: string | null;
  state: SignInState;
  checkedAt: string | null;
  /** How many project members use it. */
  members: number;
  /** Its sign-in terminal is running. */
  open: boolean;
}
export interface SignInList {
  items: SignIn[];
  /** The CLIs that can be signed in to more than one account at once. */
  canAdd: CliId[];
}
/** The sign-in LUDYN uses for one CLI, and what waits for it. Claude Code and Codex run on LUDYN's own sign-ins only. */
export interface OwnSignIn {
  cli: 'claude-code' | 'codex';
  /** Its ID; '' while there is none. */
  chosen: string;
  /** Something was not started: there is no sign-in yet, or somebody signed out there. `names`: the members that wait. */
  needed: { why: 'none' | 'out'; signIn: string | null; names: string[] } | null;
}
export interface OwnSignIns {
  items: OwnSignIn[];
  /** Members that used the user's own sign-in in an earlier LUDYN; null once the user has read it. */
  moved: string[] | null;
}
/** Messages on the /sign-ins/{id}/terminal WebSocket. */
export type SignInTerminalServerMessage = { type: 'ready' | 'exit'; command: { state: 'running' | 'exited' } } | { type: 'output'; data: string };

export interface Role {
  id: string;
  kind: 'builtin' | 'custom';
  /** The job, e.g. "助理". For a custom role: the name the user gave it. */
  title: string;
  /** The character who holds the job, when one is defined. */
  memberName: string | null;
  specialty: string;
  /** The job's part of the instructions handed to the CLI. */
  instructions: string;
  /** A built-in portrait key (file name in assets/roles without extension) or a data: URL. */
  avatar: string;
  createdAt: string | null;
  updatedAt: string | null;
  // The cast fields.
  /** Shapes only the tone of speech; '' when none. */
  personality: string;
  /** What the job takes care of, what it leaves alone, and to whom what is outside goes. */
  scope: string;
  /** What this job always hands in with its work. */
  delivery: string;
  /** `delivery` as members are told it: the picture rule in it is the one in force. Only in answers. */
  deliveryTold?: string;
  /** How this job uses LUDYN's tools. */
  ludynUse: string;
  /** First version: name and purpose only; nothing is mounted into a CLI yet. */
  skills: RoleSkill[];
  /** Kept, empty, and not shown. */
  catchphrase: string;
  /** The look as data (props, main color, or the whole of it in the user's words); portraits are not changed for it. */
  look: { props: string | null; color: string | null; text?: string } | null;
  suggested: { cli: CliId; model: string; effort: string };
  /** Fields still waiting for the user's confirmation; `avatar`: the portrait is still to be drawn. */
  pending: string[];
  /** Fields the implementer wrote that the user has not seen yet. */
  drafted: string[];
  /** A custom role made by "adjust" without "save as my preset" is not listed in the cast. */
  listed: boolean;
  /** The preset a custom role was adjusted from, or null. */
  basedOn: string | null;
}

export interface RoleSkill {
  name: string;
  purpose: string;
}

/**
 * How things stand with a member right now (docs/api/members.md). There is no state field:
 * these are independent facts, each a point in time LUDYN really knows, and one value derived
 * from them.
 */
export interface MemberNow {
  /** A CLI process exists for the member. */
  running: boolean;
  /** The CLI ended by itself with an error, at this time, and the seat has not been cleared. */
  crashedAt: string | null;
  /** The running CLI has not had a turn yet. */
  fresh: boolean;
  /** A turn is in progress. `guessed`: worked out from the terminal, not reported by the CLI. */
  turn: { startedAt: string; guessed: boolean } | null;
  /**
   * That turn has stopped on a question. The turn's own clock keeps running. `atStart`: no turn yet, the CLI asks
   * something before its first one (whether to trust the folder, whether to update), answered in the terminal only
   * ('asks'); or words wait for a CLI that has begun nothing and that LUDYN does not type into ('words').
   */
  question: { since: string; atStart?: 'asks' | 'words' } | null;
  /** The last turn ended and no new one has begun. */
  finished: { at: string; tookMs: number | null; guessed: boolean } | null;
  /** Sent on a break: its finished turn no longer counts as waiting for the user. */
  onBreak: boolean;
  /**
   * Since when the member has been standing still because of the user: the earliest of
   * "stopped on a question", "turn finished" (unless on a break) and "ended badly" that still
   * holds. Null when none does.
   */
  stoppedSince: string | null;
}

export type SessionState = 'running' | 'exited' | 'interrupted';

export interface Session {
  id: string;
  memberId: string;
  state: SessionState;
  launchMode: 'fresh' | 'resume';
  /** True when the CLI's conversation can be continued. */
  resumable: boolean;
  /** While it runs: ended and started again now, the same conversation would go on. */
  continues: boolean;
  columns: number;
  rows: number;
  exitCode: number | null;
  startedAt: string;
  endedAt: string | null;
  /**
   * The opening brief LUDYN would give now (team data, Shelf lessons) differs from the one this
   * conversation holds; a new conversation brings it in.
   */
  briefStale: boolean;
  /** A LUDYN tool the member's own CLI settings blocked, or ''. */
  toolsBlocked: string;
  /** The member's model and effort as this session started ('' = the default). Null: not known (a session from before). */
  startedWith: { model: string; effort: string; fastMode: boolean } | null;
  /** A new conversation, because the CLI did not have the one it was to go on with. */
  conversationLost: boolean;
  /** LUDYN started the CLI again, before it had begun anything, to give it its first words. */
  begunAgain: boolean;
  /** Only in the answer to a start: the first message went to the CLI as its opening prompt. */
  firstMessageTaken?: boolean;
}

export interface Member {
  id: string;
  projectId: string;
  roleId: string;
  cli: CliId;
  name: string;
  /** Empty string: let the CLI use its default. */
  model: string;
  /** Reasoning effort as the CLI spells it (low, medium, high, xhigh, max, ultra). Empty: the CLI's default. */
  effort: string;
  /** Claude Code's fast mode, wanted for its next start; always false for another CLI. */
  fastMode: boolean;
  extraInstructions: string;
  /** Which sign-in its CLI starts with: '' is the one the CLI already uses. */
  signIn: string;
  /** The sign-in's name, only while its CLI has more than one ('' is the one the CLI already uses). */
  signInName?: string;
  position: number;
  now: MemberNow;
  /** What the running CLI reported. Null when nothing has been reported in this session. */
  usage: SessionUsage | null;
  /** Its CLI was started on its own list of conversations and has reported no turn yet: nothing is sent to it from here. */
  onList?: true;
  /** A temporary helper: it leaves by itself when done. Absent for everyone else. */
  temporary?: true;
  /**
   * A copy of what the member sends to the model is kept (priority 8): "on" in the running session, "next" from the next
   * start. "restart": no longer kept, but the running CLI was started keeping one and writes until it restarts.
   */
  keepingCopy?: 'next' | 'on' | 'restart';
  /**
   * Only while the member cannot use LUDYN's tools (agy only). "unasked": the user has not said yet whether LUDYN's
   * files may go into the project. "next": the files are there, and the CLI has not connected (not running, or
   * starting). "restart": they were put there after its CLI started. "off": they are not there.
   */
  toolsMissing?: 'unasked' | 'next' | 'restart' | 'off';
  /** The newest session, running or not. Null when the member has never been started. */
  session: Session | null;
  createdAt: string;
  updatedAt: string;
}

/** Where the window was last, so that LUDYN opens it there again. */
export interface LastWindowSpot {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

/** Where the desk pet was last (#48): its open size and place, and whether it was a light. */
export interface DeskPetSpot {
  x: number;
  y: number;
  width: number;
  height: number;
  light: boolean;
}

export interface Workspace {
  /** The project tab that was in front. Null: the project list. */
  activeProjectId: string | null;
  window: LastWindowSpot | null;
  deskPet: DeskPetSpot | null;
}

/** An image attached to a message. The file is in the project's message-pictures folder. */
export interface MessageImage {
  path: string;
  /** The name to show (the original file name, or a generated one). */
  name: string;
}

/** What is in a member's message box and has not been sent. */
export interface Draft {
  text: string;
  images: MessageImage[];
  /** True: it goes out by itself when the member's current turn ends. Never true after LUDYN restarts. */
  sendAfterTurn: boolean;
}

export interface ThirdPartyPackage {
  name: string;
  version: string;
  license: string;
  repository: string;
}

export interface About {
  appVersion: string;
  /** The commit it was built from, short; with a "+" when more than that commit was built in; empty when not known. */
  commit: string;
  /** Empty when the list has not been generated (run `npm run licenses`). */
  packages: ThirdPartyPackage[];
  fontLicenses: string[];
  /** The full third-party notices text, or null when not generated. */
  notices: string | null;
  /** PROVENANCE.md as shipped, or null when not available. */
  provenance: string | null;
}

/** Every list is answered this way. No paging: see docs/api/README.md. */
export interface ListResponse<T> {
  items: T[];
}

/** The whole body of every answer that is not 2xx. */
export interface ErrorResponse {
  /** Fixed string for programs; also the key of the text shown to the user. */
  code: string;
  /** For developers, in English. Never shown to the user. */
  message: string;
  /** Values for the text shown to the user (a name, a number), when the code needs them. */
  details?: Record<string, string | number>;
}

/**
 * How the API says which shape it has (docs/api/README.md, "版本"). Paths carry no version:
 * LUDYN never serves two shapes side by side. A client that is installed separately (the
 * phone app) sends the revision it was built for and is told when the two do not fit.
 */
export const API_REVISION = 1;
export const OLDEST_CLIENT_REVISION = 1;
export const REVISION_HEADER = 'ludyn-api-revision';

export interface CoreStatus {
  service: 'ludyn-core';
  /** Counts up with every change a client could trip over. */
  apiRevision: number;
  /** Clients built for a revision older than this are refused. */
  oldestClientRevision: number;
  appVersion: string;
  schemaVersion: number;
}

export interface EventMessage<TData = unknown> {
  topic: string;
  id: string;
  data: TData;
  at: string;
}

/** A saved run sheet entry of a project. Kept on this computer only. */
export interface RunSheetEntry {
  id: string;
  projectId: string;
  name: string;
  /** Exactly as the user typed it; run as `cmd.exe /d /s /c "<command>"`. */
  command: string;
  /** Relative to the project folder; '' is the project folder itself. */
  folder: string;
  position: number;
  /** idle: not run since LUDYN started; exited: ended with code 0; failed: another code; stopped: the user stopped it. */
  state: 'idle' | 'running' | 'exited' | 'failed' | 'stopped';
  exitCode: number | null;
  startedAt: string | null;
  endedAt: string | null;
  /** The user's own mark: this command builds the game. */
  isBuild: boolean;
  /** How the command last ended by itself, also before LUDYN was last started; null when it never did. */
  lastEnd: { at: string; exitCode: number } | null;
}

export interface RunSheetEntryList {
  items: RunSheetEntry[];
  /** Names of commands that were still running when LUDYN last ended without closing properly. */
  leftRunning: string[];
}

/** What would be handed to a member, shown before it is sent. */
export interface RunSheetHandOverPreview {
  /** The whole message as the member would receive it. */
  message: string;
  /** Lines of output included, and lines left out at the front because of the limit. */
  lines: number;
  leftOut: number;
  /** Lines (1-based, in the part that is sent) that look like a secret, with the kind. */
  secrets: Array<{ line: number; kind: string }>;
}

/** Messages on the /run-sheet/{id}/terminal WebSocket: like a member's terminal, with the command in place of the session. */
export type RunSheetTerminalServerMessage =
  | { type: 'ready'; command: RunSheetEntry; /** Output at the front was cut off because of the limits. */ outputCut?: boolean }
  | { type: 'output'; data: string }
  | { type: 'exit'; command: RunSheetEntry };

/** Messages on the /sessions/{id}/terminal WebSocket. */
export type TerminalServerMessage =
  | { type: 'ready'; session: Session }
  /** `sizes`: only with what was printed before this connection: the sizes it was printed at (terminal-sizes.ts). */
  | { type: 'output'; data: string; sizes?: import('./terminal-sizes.ts').SizeFrom[] }
  | { type: 'exit'; session: Session };

export type TerminalClientMessage =
  | { type: 'input'; data: string; /** Where it came from, for the input log: key, paste, focus-report… */ source?: string }
  | { type: 'resize'; columns: number; rows: number };

/** Subprotocol names used on the WebSockets (see docs/api/README.md). */
export const EVENTS_SUBPROTOCOL = 'ludyn.events';
export const TERMINAL_SUBPROTOCOL = 'ludyn.terminal';
export const BEARER_SUBPROTOCOL_PREFIX = 'ludyn.bearer.';

// ---- teamwork (field notes in docs/api/teamwork.md) --------------------

/** Where something was done. "phone" appears once the phone app exists. */
export type Via = 'desktop' | 'phone' | 'terminal' | 'tool' | 'system';

export type HandKind = 'pass' | 'return' | 'ask' | 'done';

/** Why a hand-over stopped on the user's desk instead of going through. */
export type GateReason = 'hold-all' | 'no-line' | 'via-me' | 'stamina' | 'cross-project' | 'member-gone';

/**
 * Who has a quest now: the user, a member with a terminal, or a service member (someone who makes assets and has no
 * terminal). `id` is null only for the user.
 */
export type QuestHolder = { kind: 'boss'; id: null; name: 'boss' } | { kind: 'member' | 'service'; id: string; name: string };

/** How a cost is known: entered by the user, reported by the service, not spent yet, or not known. */
export type CostSource = 'typed' | 'reported' | 'estimated' | 'unknown';

/**
 * What a quest has cost so far: one entry per unit and source. Units are never converted or added together. `amount` is
 * null only for 'unknown', which is not zero; `count` is how many pieces of work the entry adds up.
 */
export interface QuestCost {
  source: CostSource;
  /** As written by the service or the user: "credits", "USD"…; '' for 'unknown'. */
  unit: string;
  amount: number | null;
  count: number;
}

export interface Quest {
  id: string;
  projectId: string;
  title: string;
  about: string;
  origin: 'assigned' | 'opened' | 'handover' | 'drawer' | 'part';
  /** Who has it now. Read this, not `holderMemberId`, to tell whether it is with the user. */
  holder: QuestHolder;
  /** The member who holds it; null: the user or a service member has it (see `holder`). */
  holderMemberId: string | null;
  /** What was spent on it outside LUDYN's own CLIs (asset makers); absent when nothing was recorded. */
  costs?: QuestCost[];
  /** True while it stands in line: its text has not been put into the holder's terminal yet. In the order of `position`. */
  upNext: boolean;
  /** Why it was sent back; there while a member has it and has not turned it in again. */
  returned?: string;
  heldSince: string;
  /** The main quest this is a part of. */
  parentId: string | null;
  /** Shared by a main quest and its parts. `limitMs` null: no limit. */
  stamina: { limitMs: number | null; usedMs: number };
  /** How many parts were split off and how many came back. */
  parts: { out: number; back: number };
  createdAt: string;
  /** When it was over: taken in, or decided not to be done (then `droppedAt` has the same time). */
  acceptedAt: string | null;
  /** The user decided not to do it; null: not so. */
  droppedAt: string | null;
  /** True for one LUDYN made to prepare something (questions on the doc, a style book, shop words): it cannot be dropped. Absent otherwise. */
  preparing?: true;
  /** Where it stands in its project's quest order: smaller first. Only the user changes it. */
  position: number;
  /** The branch of its own it is worked on; absent when it has none. */
  ownBranch?: { branch: string; folder: string };
}

export interface Stamp {
  /** Position on the trail: stamps are never changed or removed, so this never changes. */
  number: number;
  questId: string;
  at: string;
  kind:
    | 'opened'
    | 'assigned'
    | 'handed'
    | 'returned'
    | 'asked'
    | 'turned-in'
    | 'let-through'
    | 'kept'
    | 'replied'
    | 'refilled'
    | 'accepted'
    | 'sent-back'
    | 'moved'
    | 'split'
    | 'part-back'
    | 'came-back'
    /** The user decided not to do it; note is the reason, or empty. */
    | 'dropped'
    | 'refused'
    /** Turned in without a picture; note is the reason. By the user or by LUDYN (actor "system"): the whole quest. By a member: the one turn-in it stands beside. */
    | 'picture-waived'
    /** The user kept a note from their own play as a lesson on this quest; note is "lesson:<id>". */
    | 'lesson-noted'
    /** The user pressed "start" for work a service member does by hand. */
    | 'started';
  /** A member's or a service member's ID, "boss" or "system". `from` and `to` are the same, without "system". */
  actor: string;
  actorName: string;
  from: string | null;
  fromName: string | null;
  to: string | null;
  toName: string | null;
  note: string;
  files: string[];
  /** "direct": went along an open line by itself. "desk": the user let it through. */
  route: 'direct' | 'desk' | null;
  reason: string | null;
  via: Via;
}

export interface Line {
  fromMemberId: string;
  toMemberId: string;
  mode: 'direct' | 'via-me';
  openedAt: string;
  lastUsedAt: string | null;
}

export interface DeskItem {
  id: string;
  kind: 'reply' | 'stopped' | 'gate' | 'turned-in';
  projectId: string | null;
  questId: string | null;
  questTitle: string | null;
  memberId: string | null;
  /** The service member it came from (then `memberId` is null); kept after that service member is removed. */
  serviceId: string | null;
  /** The name of the member or the service member it came from, as it was then. */
  memberName: string;
  snapshot: string;
  files: string[];
  targetMemberId: string | null;
  /** The service member a held hand-over was going to (then `targetMemberId` is null). */
  targetServiceId: string | null;
  handKind: HandKind | null;
  reason: string | null;
  restated: boolean;
  createdAt: string;
}

/** What a member's `hand_over` call comes back with. */
export interface HandResult {
  result: 'delivered' | 'queued' | 'on_boss_desk' | 'refused';
  reason: string;
  quest_id?: string;
}

/**
 * Whether a project's game engine can be used. The first five come from files on this computer; not_connected and
 * not_checked from LUDYN; the rest is what the editor, or the line to it, said.
 */
export type EngineState =
  | 'unsupported'
  | 'no_cli'
  | 'no_package'
  | 'package_old'
  | 'not_connected'
  | 'not_checked'
  | 'ready'
  | 'not_open'
  | 'busy'
  | 'safe_mode'
  | 'dialog'
  | 'other_project'
  | 'disconnected';

export interface EngineScene {
  name: string;
  path: string;
  isDirty: boolean;
  isActive: boolean;
}

/** Settings › Game engine, for one project. */
export interface EngineView {
  projectId: string;
  /** detectEngine's code: unity-6, cocos-3, … */
  engine: string;
  /** The editor version in full (Unity only); '' when not known. */
  version: string;
  packageName: string;
  /** The package as the project asks for it; null when it does not. */
  packageVersion: string | null;
  /** What the user runs to add the package. LUDYN does not run it. */
  installCommand: string;
  connected: boolean;
  serverId: string | null;
  /** What LUDYN would start, in full; null without the CLI. Sent back by its hash when connecting. */
  command: string | null;
  commandHash: string | null;
  /** What would be started now is no longer what the user agreed to. */
  outdated: boolean;
  state: EngineState;
  /** The editor's or the CLI's own words about the state. */
  detail: string;
  playing: boolean;
  scenes: EngineScene[] | null;
  checkedAt: string | null;
  /** The member who may change things in the editor now. */
  holder: EngineHolder | null;
  /** A member who wanted the editor and could not have it. */
  wait: EngineWait | null;
  /** The roles whose members have the engine's tools. */
  roles: string[];
  /** Tools whose input changed since the user agreed: not offered until looked at. `definition` goes back with the look. */
  changedTools: Array<{ name: string; definition: string }>;
}

export interface EngineHolder {
  memberId: string;
  name: string;
  questId: string;
  takenAt: string;
}

export interface EngineWait {
  memberId: string;
  name: string;
  /** What is in the way. */
  why: EngineState | 'playing' | 'unsaved' | 'unknown_scenes';
  at: string;
}

/** GET /engines/now: every project's wait for the user and its holder. */
export interface EngineNow {
  waits: Array<EngineWait & { projectId: string }>;
  holders: Array<{ projectId: string; memberId: string }>;
}

/** What LUDYN knows about a picture turned in with a quest that used the engine. */
export type EnginePicture =
  | { by: 'member' }
  | {
      by: 'ludyn';
      /** The game's frame count before and after. */
      frames: [number, number];
      scene: string;
      unsaved: boolean;
      /** Errors in the console; null when not known. */
      errors: number | null;
      /** Something was changed through LUDYN in the same quest after it was taken. */
      changedAfter: boolean;
    };

/** A copy LUDYN kept of a picture a quest was turned in with. */
export interface HandoverPicture {
  id: string;
  questId: string;
  /** The stamp of the turn-in it came with. */
  stampNumber: number;
  /** 1, 2, ... per quest, across its turn-ins. */
  number: number;
  /** The path as the member listed it. */
  source: string;
  format: 'png' | 'jpeg' | 'gif' | 'webp';
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  /** Where the copy is, relative to the profile folder. */
  stored: string;
  /** Only for a quest that used the project's game engine. */
  engine?: EnginePicture;
}

export interface QuestWithTrail extends Quest {
  trail: Stamp[];
  pictures: HandoverPicture[];
  /** The picture rule, as facts kept by LUDYN: refused for a missing picture at least once; waived for the whole quest, by the user or by LUDYN. */
  picture: { refusedForPicture: boolean; waived: boolean };
}

export interface DrawerNote {
  id: string;
  text: string;
  projectId: string | null;
  /** The member it was noted for, if any. */
  targetMemberId: string | null;
  /** "boss", or the ID of the member who dropped it. */
  source: string;
  sourceName: string;
  remindAt: string | null;
  createdAt: string;
  /** When it was written or last kept "for later": the two-week reminder counts from here. */
  keptAt: string;
  /** The quest it became; such a note stays as a record. */
  questId: string | null;
  /** A member's note from a turn that read external sites in the play window: those sites. */
  taint?: string[];
  /** In the drawer for more than two weeks without being touched. */
  stale: boolean;
}

export type JournalStamp = Stamp & { questTitle: string; projectId: string };

export interface Journal {
  items: JournalStamp[];
  stats: {
    /** Hand-overs that went along an open line by themselves. */
    direct: number;
    /** Hand-overs the user let through from the desk. */
    letThrough: number;
    worked: Array<{ memberId: string; memberName: string; projectId: string; ms: number }>;
  };
}

// ---- Usage ------------------------------------------

/** One part of the context, from numbers the CLI reports. The parts add up to `usedTokens`. */
export interface ContextPart {
  kind: 'cache-read' | 'cache-write' | 'fresh-input' | 'new-input';
  tokens: number;
}

export interface ContextUsage {
  /** 0 to 100. */
  usedPercent: number;
  usedTokens: number | null;
  windowTokens: number | null;
  /** Null: this CLI does not report a split. */
  parts: ContextPart[] | null;
}

/** What a running CLI reported about itself, newest first. */
export interface SessionUsage {
  /** `name`: a short name for the badge; `full`: the CLI's own id, for the tooltip. */
  model: { name: string; full: string } | null;
  /** The CLI's own value (low, medium, high, xhigh, max, ultra, …). */
  effort: string | null;
  /** Claude Code: whether fast mode is on in this session. */
  fast?: boolean;
  context: ContextUsage | null;
  /** The last finished turn: an estimated amount (Claude Code) or tokens (Codex). */
  lastTurn: { costUsd: number | null; tokens: number | null } | null;
  /** Why nothing can be reported: Claude Code's statusLine is fixed by managed settings (c note). */
  note: 'managed-status-line' | null;
  at: string;
}

export interface QuotaWindow {
  /** Used, 0 to 100 (Codex's own screen shows what is left). */
  usedPercent: number;
  resetsAt: string | null;
}

/** A CLI's subscription limits as last reported by any of its sessions. */
export interface CliQuota {
  cli: CliId;
  /** The sign-in it was reported for ('': the one the CLI already uses) and its name. */
  signIn: string;
  signInName: string | null;
  fiveHour: QuotaWindow | null;
  sevenDay: QuotaWindow | null;
  /** The CLI answered and had no limits to report (for example an API key): "這個帳號沒有額度資訊". */
  noQuota: boolean;
  at: string;
}

/** Whether a member can be called from My Desk: not with this CLI, or not before anything was said to it. */
export type CallCheck = { can: true; /** Up to when a copy knows the member's work; null: not known. */ knowsUntil: string | null } | { can: false; why: 'cli' | 'nothing' };
/** A call to a copy of a member's conversation. */
export interface MemberCall {
  id: string;
  memberId: string;
  knowsUntil: string | null;
}

/** LUDYN's own turn records added up per project. `turns` are the member's own; `calls` are what the user asked on the telephone, already in the sums. */
export interface ProjectUsage {
  projectId: string;
  cli: CliId;
  today: { costUsd: number; tokens: number; turns: number };
  week: { costUsd: number; tokens: number; turns: number };
  calls: { today: { costUsd: number; tokens: number; asked: number }; week: { costUsd: number; tokens: number; asked: number } };
}

/** A limit reached 95%: one line on 我的桌面, once per reset. */
export interface QuotaNotice {
  cli: CliId;
  signIn: string;
  signInName: string | null;
  window: 'fiveHour' | 'sevenDay';
  usedPercent: number;
  resetsAt: string | null;
}

export interface UsageOverview {
  quotas: CliQuota[];
  projects: ProjectUsage[];
  /** Lines for 我的桌面 that the user has not put away. */
  notices: QuotaNotice[];
}

// ---- Worksheet ------------------------------------

/** One question of a question card, from Claude Code's AskUserQuestion. */
export interface SheetQuestion {
  question: string;
  header: string;
  options: Array<{ label: string; description: string }>;
  multiSelect: boolean;
}

/**
 * One thing in a turn. `source`: "hook" when LUDYN got it from the CLI's own report; "terminal" when it can only be
 * seen and answered in the terminal (the source stamp).
 */
export interface SheetItem {
  id: string;
  turnId: string;
  /** step: any other tool call (reading, searching…), listed only when the step strip is opened. */
  kind: 'command' | 'change' | 'step' | 'question' | 'permission';
  source: 'hook' | 'terminal' | /** Read from what the CLI wrote down itself. */ 'record';
  createdAt: string;
  /** command: the command line. change: the file. permission: the tool and what it would do. */
  tool?: string;
  command?: string;
  path?: string;
  summary?: string;
  questions?: SheetQuestion[];
  /** command / step: the CLI reported it as failed (Claude Code: PostToolUseFailure). */
  failed?: boolean;
  /** How long the tool took, as the CLI reported it (Claude Code: duration_ms). */
  durationMs?: number;
  /** A failed command: the last 10 lines of what it said (shown without opening anything). */
  tail?: string;
  /** change: lines added and removed (from Claude Code's structuredPatch; a new file counts all its lines). */
  added?: number;
  removed?: number;
  /**
   * waiting: the CLI waits for the user's answer here. answered: the user answered in LUDYN and it was handed to the
   * CLI. terminal: it went to the terminal (the CLI stopped waiting, or it cannot be answered here). moved-on: the turn
   * ended with no answer (另辦). done: nothing to answer (commands, changes).
   */
  state: 'done' | 'waiting' | 'stamped' | 'answered' | 'terminal' | 'moved-on';
  /** stamped: until when the ink is wet (the answer can still be taken back; it goes to the CLI then). */
  inkUntil?: string | null;
  /** permission: allowed by LUDYN from the always-allow list, with the rule and when. */
  alwaysAllowed?: { ruleId: string; kind: 'edit-folder' | 'command'; rule: string; at: string } | null;
  /** permission: allowed by LUDYN because the user agreed to a plan that names the folder; the plan's big card and when. */
  allowedByPlan?: { title: string; at: string } | null;
  /** permission: "allow this kind" may be offered (the list is on and a rule can be made from it). */
  allowRuleOffer?: boolean;
  /** permission: a heavy item, and why; null or absent when not. */
  heavy?: { reasons: Array<'delete' | 'outside' | 'rules' | 'force-push' | 'outward' | 'unknown' | 'own-tool' | 'play-sensitive' | 'engine'> } | null;
  /**
   * A play window action waiting for its heavy slip: which action, where, and on what (the card says "{name} 想在 {url}
   * 點「{text}」。").
   */
  playAction?: { action: string; url: string; target: string };
  /**
   * A heavy card: the external sites the member read in the play window earlier in this turn, in the order first read
   * (the window shows the first three and "等 N 個"). Absent when none.
   */
  taint?: string[];
  /** What the user chose in LUDYN, with the one click. */
  answer?: { behavior?: 'allow' | 'deny'; answers?: Record<string, string>; note?: string; at: string } | null;
  /** What the CLI actually got, from its own later report: shown over what LUDYN thinks it sent. */
  result?: { ran?: boolean; answers?: Record<string, string>; voided?: SlipVoid; at: string } | null;
  /**
   * YOLO and this card: it came in while YOLO was on. picked: YOLO took every question's crew pick (in wet ink for 10
   * s, then sent); taken-back: the user took that back, so it waits and YOLO never picks it again; left: outside YOLO,
   * it waits as usual (why); paused: it came while the user was away. since: when YOLO was turned on.
   */
  /**
   * YOLO's mark: picked (in wet ink, then sent), taken back by the user, taken back by LUDYN (`system-back`, with why:
   * the user went away, YOLO ended, or the conversation ended before the ink was dry so it was never sent), left (why),
   * or came while paused.
   */
  yolo?: { runId: string; since: string; state: 'picked' | 'taken-back' | 'system-back' | 'left' | 'paused'; reason?: YoloSkip; back?: YoloBack } | null;
}

/**
 * Why a slip the user allowed was not used: the registration changed, the tool became another one, the user marked it
 * differently, or took it back; for an engine also: the open scenes became other ones.
 */
export type SlipVoid = 'changed' | 'tool' | 'marked' | 'recalled' | 'scene';
/** Why YOLO left a card for the user: a clearance, no crew pick, a question without one, a multiple-choice question. */
export type YoloSkip = 'clearance' | 'no-pick' | 'half-pick' | 'several';
/** Why LUDYN took a YOLO pick back: away, YOLO ended (or LUDYN closed), or never sent. */
export type YoloBack = 'paused' | 'ended' | 'not-sent';

/** How long YOLO stays on: 30 minutes, 1 hour (the default), 2 hours, or until 23:59 today. */
export type YoloLength = '30m' | '1h' | '2h' | 'today';

/** One time YOLO was on. endedBy: turned off, the time ran out, stop all, or LUDYN was closed. */
export interface YoloRun {
  id: string;
  startedAt: string;
  untilAt: string;
  length: YoloLength;
  endedAt: string | null;
  endedBy: 'off' | 'time' | 'stop-all' | 'closed' | null;
  /** The times the user was marked away meanwhile (YOLO paused); to is null while still away. */
  pauses: Array<{ from: string; to: string | null }>;
  /** Picks still in wet ink when it ended, taken back. */
  wetAtEnd: number;
  /** The summary was closed once; it stays under Other on My desk until the next YOLO. */
  summarySeen: boolean;
}

/** A line of the YOLO summary: the slip it goes back to. gone: the member is no longer there. */
export interface YoloLine {
  itemId: string;
  memberId: string;
  memberName: string;
  projectId: string;
  projectName: string;
  question: string;
  /** picked: what was chosen, shown without the crew pick ending. */
  chosen?: string;
  reason?: YoloSkip;
  back?: YoloBack;
  gone: boolean;
  at: string;
}

/** The last YOLO's summary, read from the cards it marked. */
export interface YoloSummary {
  run: YoloRun;
  /** Only picks that reached the CLI. */
  picked: YoloLine[];
  /** Only what the user took back. */
  takenBack: YoloLine[];
  /** What LUDYN took back, each once, with why. */
  systemBack: YoloLine[];
  left: YoloLine[];
}

/** GET /yolo. paused: on, but the user is marked away. autoAccept: members whose permission mode is auto-accept. */
export interface YoloState {
  now: YoloRun | null;
  paused: boolean;
  last: YoloSummary | null;
  autoAccept: Array<{ memberId: string; name: string; projectName: string }>;
}

/** A card in the waiting tray (候批匣): whose it is, the card, and up to three lines of what its turn did before it. */
export interface WaitingCard {
  memberId: string;
  item: SheetItem;
  soFar: string[];
  /** The quest the member is working on (quest order): the tray is ordered by it. null: none. */
  questId: string | null;
  /**
   * A window pass waiting for an answer: then `item` is a "permission" with tool "window_pass" whose id is the pass
   * id, and it is answered on /window-passes/:id, always as a heavy item.
   */
  windowPass?: WindowPassView;
  /** What the user decided at a round table and has not stamped: `memberId` is then empty; answered on
   * /round-table-slips/:id. */
  tableSlip?: { id: string; projectId: string; topic: string; text: string };
  /** An overturn the user asked for from the decision wall: answered on /overturn-slips/:id. */
  overturnSlip?: { id: string; projectId: string; entryId: string; decidedAt: string; question: DecisionWords; old: DecisionEntry; text: string; why: string };
  /** A quest accepted after being sent back (priority 10): shall its member write a skill card? Answered on /write-ups/:id. */
  writeUp?: { id: string; quest: string; times: number };
  /** A member asking for a temporary helper: answered on /helpers/:id. */
  helper?: { id: string; task: string; note: string; cli: CliId };
  /** The resident assistant's letter or round-table suggestion: answered on /triage/:id; memberId is hers. */
  triage?: TriageMatter;
}

/** A "請你登入" line on the desk (GET /play/sign-ins): one per member and tab. */
export interface PlaySignInView {
  id: string;
  projectId: string;
  memberId: string;
  tabId: string;
  /** The tab's address without the query string or fragment. */
  url: string;
  why: 'password_field' | 'http_auth';
  createdAt: string;
  /** The last time it was asked again. */
  askedAt: string;
}

/** A window pass of the play window, as GET /projects/:projectId/window-passes lists it. */
export interface WindowPassView {
  id: string;
  projectId: string;
  memberId: string;
  questId: string | null;
  sites: string[];
  levelAsked: 'view' | 'operate';
  levelGranted: 'view' | 'operate' | null;
  expires: 'quest_end' | '30m' | '2h' | null;
  expiresAt: string | null;
  state: 'waiting' | 'granted' | 'refused' | 'expired' | 'revoked';
  endedWhy: string | null;
  askedAt: string;
  answeredAt: string | null;
  /** The "read this round" sites when it was asked for. */
  taint: string[];
  /**
   * What each site's robots.txt said for the member's CLI, and when; empty when not checked. Anything but all clear
   * cannot be granted.
   */
  robots: Array<
    | { site: string; state: 'checking' }
    | { site: string; state: 'clear'; at: string; none?: true }
    | { site: string; state: 'named'; at: string; agent: string; cli: 'claude-code' | 'codex' | 'antigravity' }
    | { site: string; state: 'everyone'; at: string }
    | { site: string; state: 'unknown'; at: string; why: string }
  >;
  /** The user's answer in wet ink, not yet counted; absent when none. */
  ink?: { answer: 'grant' | 'refuse'; until: string };
}

/** One turn of a member's CLI: its ticket (票根) once it ends. */
export interface SheetTurn {
  id: string;
  sessionId: string;
  memberId: string;
  cli: CliId;
  startedAt: string;
  endedAt: string | null;
  prompt: string;
  /** The member's last words in the turn (Claude Code: Stop.last_assistant_message; Codex: notify). */
  report: string;
  items: SheetItem[];
  /** Which round of the member it is, counted from 1: the same number on every page. */
  number?: number;
  /** Nothing could tell what was done in it (no hook, and the CLI's record cannot be read): never "nothing changed". */
  unread?: boolean;
  /** It only carried LUDYN's opening brief (agy gets it as its first message). */
  brief?: boolean;
  /** The step under way in an open round (Claude Code: PreToolUse, before the tool runs). */
  current?: { tool: string; summary: string; since: string } | null;
  /** The window passes the member asked for in this turn, whatever became of them. */
  windowPasses?: WindowPassView[];
  /** The play window sites the member opened or was blocked from in this turn. */
  sitesTouched?: Array<{ origin: string; result: 'opened' | 'blocked' }>;
}

/** What a custom role can carry beyond title, specialty, instructions and avatar (cast presets). */
export type RoleCastFields = Pick<Role, 'memberName' | 'personality' | 'scope' | 'delivery' | 'ludynUse' | 'skills' | 'suggested' | 'listed'> & { basedOn: string };

// ---- #29 Git ----------------------------------------------------------

export interface GitFile {
  path: string;
  /** git's one-letter code for the staged side (M, A, D, R…), or null when nothing is staged. */
  staged: string | null;
  /** git's one-letter code for the working-tree side, or null. */
  unstaged: string | null;
  untracked: boolean;
  /** Both sides changed in a merge and git could not join them. */
  conflicted: boolean;
  /** For a rename: the old path. */
  from: string | null;
}

export type GitStatus =
  | { repository: false }
  | {
      repository: true;
      /** null when HEAD is detached. */
      branch: string | null;
      detached: boolean;
      /** No commit yet. */
      initial: boolean;
      upstream: string | null;
      ahead: number;
      behind: number;
      /** A merge is under way (MERGE_HEAD exists). */
      merging: boolean;
      remotes: string[];
      files: GitFile[];
    };

export interface GitDiff {
  path: string;
  staged: boolean;
  binary: boolean;
  /** Over the size limit: only `size` is given. */
  tooLarge: boolean;
  size: number;
  text: string;
}

export interface GitBranches {
  branches: string[];
}

/** A commit on the branch tree (priority 2-1): `member` only when its LUDYN-Member trailer names someone on the roster. */
export interface TreeCommit {
  sha: string;
  subject: string;
  author: string;
  /** Committer date, ISO. */
  at: string;
  member: string | null;
}

/** A branch on the branch tree, against the main branch. */
export interface TreeBranch {
  name: string;
  head: string;
  /** Where it branched off (merge-base). */
  base: string;
  merged: boolean;
  /** The main branch's commit that took it in (its own head for a fast-forward); null while not merged. */
  mergedInto: string | null;
  mergedAt: string | null;
  /** Commits not merged yet. */
  ahead: number;
  /** Commits the main branch has that it does not. */
  behind: number;
  /** The member most named in the trailers of its commits not merged yet; null: not known. */
  member: string | null;
  /** The merge simulated: 'unknown' for any exit code but 0 and 1, with git's message. */
  conflict: { state: 'clean' | 'conflict' | 'unknown'; files: string[]; detail: string };
  /** Uncommitted files in its working folder; null when it has none of its own. */
  uncommitted: number | null;
  current: boolean;
  /** Its commits not merged yet, newest first (at most 30); for a merged branch, the commits it had. */
  commits: TreeCommit[];
}

/** The changed files in groups (priority 2-2). */
export interface FileGroups {
  /** Worked on by more than one: two or more members, or the user's own change from before recording and a member. */
  several: Array<{ path: string; names: string[]; you: boolean }>;
  /** Each member who alone touched them, in lineup order. */
  members: Array<{ memberId: string; name: string; paths: string[] }>;
  /** No member's record at all: the user's own, or changed before LUDYN was recording. */
  unrecorded: string[];
}

/**
 * A line's origin (自研點子 2.6): one side of a commit, the member or the quest, with what it rests on. Nothing is
 * guessed: what cannot be told is `known: false` with the reason.
 */
export type OriginSide =
  | {
      known: true;
      /** null for a member who has left (the name stays), or for the user's answer "not part of a quest". */
      id: string | null;
      name: string;
      basis: 'trailer' | 'round' | 'group' | 'quest-branch' | 'group-quests' | 'user';
      /** The user's answer "not part of a quest". */
      none: boolean;
      /** The branch for quest-branch; the trailer's name for trailer. */
      detail: string[];
      at: string | null;
    }
  | {
      known: false;
      /**
       * before-record: nothing recorded for this commit (made before LUDYN kept records, or outside it);
       * maybe: made during a turn but not from a member's terminal as far as LUDYN can tell; names: the members
       * running then ("maybe {name}"); page: made from the Git page with no member chosen;
       * two-quests: the committed files came from turns of two or more quests (names); no-quest-record: the member
       * is recorded but no quest is; no-member-record: the quest is recorded but no member is; replayed: from a member's
       * terminal in its turn, but a merge, rebase, cherry-pick, revert or amend, so maybe someone else's work (names: that
       * member).
       */
      reason: 'before-record' | 'maybe' | 'page' | 'two-quests' | 'no-quest-record' | 'no-member-record' | 'replayed';
      names: string[];
    };

export interface OriginCommit {
  sha: string;
  subject: string;
  /** git's author, from the user's git settings: not necessarily a member. */
  author: string;
  at: string;
  /** The change before this one to the same lines (git blame's "previous"); null for the first. */
  previous: { sha: string; path: string } | null;
  member: OriginSide;
  quest: OriginSide;
}

export interface FileOrigin {
  path: string;
  /** The commit read at (an earlier change), or null for the working copy. */
  rev: string | null;
  binary: boolean;
  tooLarge: boolean;
  size: number;
  /** sha null: not committed yet. from: the line's number in its commit. */
  lines: Array<{ n: number; text: string; sha: string | null; from: number | null }>;
  commits: Record<string, OriginCommit>;
  /** For the lines not committed yet: who changed the file in LUDYN's record (files, not lines). */
  uncommitted: { members: Array<{ id: string; name: string }>; at: string | null; byUser: boolean } | null;
}

export interface RecentOrigins {
  files: Array<{ path: string; members: Array<{ id: string | null; name: string }>; unsure: boolean }>;
}

export interface BranchTree {
  main: { name: string; head: string; current: boolean } | null;
  /** The main branch's newest commits (first parents), newest first. */
  commits: TreeCommit[];
  branches: TreeBranch[];
  /** Branches with no history in common with the main branch (gh-pages, say): not drawn. */
  unrelated: string[];
  /** Branches over the limit, not drawn. */
  more: number;
  /** Whether the project folder has uncommitted files; null when git could not tell. */
  mainDirty: boolean | null;
}

/** What a step did: whether git succeeded, and what it wrote (hooks' output too), shown as it is. */
export interface GitOutcome {
  ok: boolean;
  output: string;
  /** git has ended, but a program it started (a hook's) still held the output: what came later was not collected. */
  outputHeld?: true;
}

/** A quest on a branch of its own. */
export interface OwnBranch {
  questId: string;
  title: string;
  branch: string;
  /** The branch it began from and is merged back into. */
  base: string;
  folder: string;
  /** The folder or the branch is no longer there. */
  missing: boolean;
  /** What differs from where it began, committed or not. */
  files: string[];
  /** Those of them in the design doc's folder. */
  designFiles: string[];
  /** Commits not merged yet. */
  ahead: number;
  uncommitted: number;
  /** The user decided not to do its quest; the branch is still theirs to merge or remove. */
  dropped?: true;
}

export interface OwnBranchList {
  items: OwnBranch[];
}

// ---- #30 a member writes the commit message ---------------------------

/** What would be sent and to whom, shown before the button is pressed. */
export interface CommitMessagePreview {
  memberId: string;
  memberName: string;
  cli: CliId;
  /** '' when the CLI decides. */
  model: string;
  language: Language;
  files: Array<{
    path: string;
    added: number;
    removed: number;
    /** Why only the name is sent, or null when the contents are sent too. */
    withheld: null | 'too-large' | 'binary' | 'secret-name' | 'secret-content';
  }>;
  /** Bytes of changes that are sent. */
  sentBytes: number;
  /** Over the limit: names and line counts only. */
  tooLarge: boolean;
  /** What the CLI itself can read besides what LUDYN hands it. */
  reach: 'nothing-else' | 'this-computer';
  /** A message is being written for this project right now. */
  running: boolean;
  /** The one folder the CLI runs in: where to answer a CLI's question by hand once. */
  roomFolder: string;
}

export interface CommitMessageResult {
  ok: boolean;
  /** The CLI's own words when it failed. */
  error: string | null;
  subject: string;
  body: string;
  ms: number;
  /** The project's files or HEAD were different afterwards (it should never happen). */
  touchedProject: boolean;
  cli: CliId;
  /** The subject is longer than 72 characters: pointed out, not cut. */
  longSubject: boolean;
  /** Asked for Traditional Chinese and no Chinese came back. */
  languageUnsure: boolean;
  roomFolder: string;
  /** Files found in that folder besides .git afterwards: reported, never removed. */
  roomLeftovers: string[];
  /** What this request really carried (it can differ from the preview if the staged files changed meanwhile). */
  sent: CommitMessageSent;
}

export type CommitMessageSent = Pick<CommitMessagePreview, 'files' | 'sentBytes' | 'tooLarge'>;

/** The always-allow list: one member's rules, as LUDYN's window shows them. */
export interface AllowRuleView {
  id: string;
  memberId: string;
  projectId: string;
  kind: 'edit-folder' | 'command';
  folder: string | null;
  command: string | null;
  cwd: string | null;
  projectPath: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** The project moved: the rule does nothing. */
  inactive: boolean;
}

export interface AllowUseView {
  id: string;
  ruleId: string;
  ruleText: string;
  memberId: string;
  projectId: string;
  itemId: string;
  summary: string;
  at: string;
  /** The project was removed since; the record stays. */
  projectGone: boolean;
}

export interface AllowBoard {
  /** The list is switched on (setting worksheet.alwaysAllow). */
  on: boolean;
  pausedAll: boolean;
  paused: boolean;
  bothKinds: boolean;
  rules: AllowRuleView[];
  today: AllowUseView[];
}

/** "Allow this kind" on a slip: the rule that would be added. */
export interface AllowOffer {
  proposal: { kind: 'edit-folder'; folder: string; file: string } | { kind: 'command'; command: string; cwd: string };
  /** For a folder rule: the folders it may be widened to, from the file's own up to the project's. */
  folders: string[];
  /** After adding, the member would have both kinds of rule: the warning is repeated. */
  bothKinds: boolean;
}

// ---- priority 8: what a member was sent ----------------------------

/** Why LUDYN does not keep a copy for this member now. */
export type SentCopyBlock =
  /** Codex, Antigravity CLI: no switch of their own for it. */
  | 'cli_offers_none'
  /** Claude Code's telemetry already goes somewhere the user set (environment, user or managed settings). */
  | 'sends_elsewhere'
  /** The project's .claude settings name OTEL_ settings. */
  | 'project_otel'
  /** Managed settings (or the user's own) turn Claude Code's telemetry off. */
  | 'telemetry_off';

/** Where the setting behind a block was found. */
export type SentCopyWhere = 'environment' | 'user-settings' | 'managed-settings' | 'project-settings';

/** One request the member's CLI sent, as listed (time order, nothing ranked or added up). */
export interface SentRequest {
  id: string;
  /** ISO time the request was written. */
  at: string;
  model: string;
  messages: number;
  tools: number;
  /** Input tokens from the matching response (input + cache read + cache write); null without a response. */
  inputTokens: number | null;
}

export interface SentCopiesState {
  cli: CliId;
  /** "off": not kept. "next": kept from the member's next start. "on": the running session keeps a copy. */
  keeping: 'off' | 'next' | 'on';
  blocked: { code: SentCopyBlock; where: SentCopyWhere | null } | null;
  /** Keeping stopped by itself: a credential was found in a copy (that copy was deleted). */
  stopped: { code: 'credential_found'; kind: 'header' | 'key'; field: string; at: string } | null;
  /** No copy is kept any more, but the member's running CLI was started keeping one and writes until it restarts. */
  stillWriting: boolean;
  /** Another member's copy is being kept (one member at a time). */
  other: { memberId: string; name: string } | null;
  requests: SentRequest[];
  /** Bytes this member's copies take. */
  bytes: number;
  limits: { requests: number; days: number; totalBytes: number };
}

export interface SentBlockView {
  type: string;
  /** Text as it was sent (a text block's text; any other block as its JSON). */
  text: string;
}

export interface SentRequestDetail {
  request: SentRequest;
  instructions: SentBlockView[];
  tools: Array<{ name: string; text: string }>;
  messages: Array<{ role: string; blocks: SentBlockView[] }>;
  usage: { input: number; cacheRead: number; cacheWrite: number; output: number } | null;
}

/** A place a searched word was found. */
export interface SentCopyHit {
  requestId: string;
  tab: 'instructions' | 'tools' | 'messages';
  /** Which block, tool or message in that tab. */
  index: number;
}

/**
 * Words on the decision wall: what someone wrote (text), or LUDYN's own words by their key, said in the user's language
 * when shown. A param may be words too; a param named date is an ISO time.
 */
export type DecisionWords = { text: string } | { key: string; params?: Record<string, string | number | DecisionWords> };

/** One decision on the wall (GET /projects/:projectId/decisions), as it was when stamped. */
/** A carry-over note's four parts. */
export interface CarryOverParts {
  doing: string;
  progress: string;
  next: string;
  watch: string;
}

/** A carry-over note (own ideas 2.4). */
export interface CarryOverNote {
  id: string;
  memberId: string;
  memberName: string;
  sessionId: string;
  questId: string | null;
  questTitle: string | null;
  /** asking: being written (sent false: goes in when the round ends); ready: in, waiting for the user; handed: a new conversation began with it; cancelled: the user stopped waiting; kept: handed in after that. */
  state: 'asking' | 'ready' | 'handed' | 'cancelled' | 'kept';
  auto: boolean;
  askedAt: string;
  sent: boolean;
  /** The member's own words. */
  written: CarryOverParts;
  /** The user's changes, by part. */
  edited: Partial<CarryOverParts>;
  writtenAt: string | null;
  settledAt: string | null;
}

/** Where a member's carry-over stands, for the reminder strip and the note column. */
export interface CarryOverStatus {
  /** The running conversation's context, used (0-100); null: not running or not known. */
  percent: number | null;
  /** The CLI can hand a note in with LUDYN's tools (otherwise). */
  canHandIn: boolean;
  /** The 75% reminder was put away for this conversation. */
  declined: boolean;
  /** A note was asked for in this conversation already. */
  askedHere: boolean;
  /** When the CLI compacted its context by itself before a note was written (this conversation). */
  compactedAt: string | null;
  /** This conversation's note being written or waiting for the user. */
  note: CarryOverNote | null;
  earlier: CarryOverNote[];
}

/** The four points the assistant weighs a matter on; she writes each, LUDYN only checks the paths. */
/** One time away ("I'm away for a while"). */
export interface AwaySpell {
  id: string;
  startedAt: string;
  untilAt: string;
  endedAt: string | null;
  /** back: the user came back; time: the time ran out first. */
  endedBy: 'back' | 'time' | null;
  /** "Don't tell me", by kind. */
  quietKinds: Array<'slip' | 'release' | 'handover' | 'tables' | 'drafts' | 'letters'>;
  quietMembers: string[];
  tableLimit: number;
  tablesOpened: number;
  reportSeen: boolean;
}

/** Away now; or else the last time away, whose report is kept until the next one. */
export interface AwayState {
  now: AwaySpell | null;
  last: AwaySpell | null;
}

/** Where a line of the report goes back to. */
export interface AwayPlace {
  to: 'member' | 'tray' | 'quest' | 'table' | 'drawer';
  projectId: string | null;
  memberId?: string | null;
  questId?: string;
  tableId?: string;
  itemId?: string;
}

/** One line of the report. urgency: 3 urgent, 2 normal, 1 can wait; null for what was done. */
export interface AwayLine {
  kind: 'crash' | 'stopped' | 'slip' | 'release' | 'letter' | 'handover' | 'tableSlip' | 'table' | 'tableRefused' | 'draft' | 'rounds';
  urgency: 1 | 2 | 3 | null;
  projectId: string | null;
  memberId: string | null;
  memberName: string;
  title: string;
  at: string;
  /** rounds: the last one. */
  until?: string;
  /** crash: the exit code; rounds: how many. */
  count?: number;
  costUsd?: number | null;
  /** table: running, closed…; draft: waiting, made, dropped; letter: taken, left… */
  state?: string;
  /** tableRefused: why it was not opened, and the total the user set. */
  why?: 'limit' | 'running' | 'quota' | 'held';
  limit?: number;
  /** It is no longer where it was (answered, withdrawn, handled). */
  gone: boolean;
  place: AwayPlace;
}

export interface AwayReport {
  spell: AwaySpell;
  from: string;
  to: string;
  waiting: AwayLine[];
  done: AwayLine[];
  held: AwayLine[];
  costUsd: number | null;
}

export interface TriagePoints {
  /** Paths relative to the project folder; missing: those LUDYN could not find inside it. */
  files: { paths: string[]; note: string; missing: string[] };
  members: { names: string[]; note: string };
  /** easy: it can be undone; false: not easily (shown in the warning colour). */
  undo: { easy: boolean; note: string };
  cost: { note: string };
}

/** One thing handed to the project's resident assistant. */
export interface TriageMatter {
  id: string;
  projectId: string;
  assistantId: string;
  assistantName: string;
  source: 'slip' | 'scrap';
  /** The worksheet card's ID, or the scrap's. */
  sourceRef: string;
  /** The member who asked the slip, or '' for a scrap. */
  raisedBy: string;
  raisedName: string;
  questId: string | null;
  questTitle: string | null;
  /** What was handed to her, as it was then. */
  matter: { questions?: Array<{ question: string; options: string[] }>; title?: string; body?: string };
  state: 'asking' | 'letter' | 'table' | 'taken' | 'left' | 'answered' | 'opened' | 'withdrawn';
  impact: 'small' | 'big' | null;
  title: string;
  body: string;
  points: TriagePoints | null;
  rule: string;
  scope: string;
  /** The options she would pick on the slip, by question. */
  answers: Record<string, string>;
  /** The rule as the user changed it before taking it. */
  ruleEdited: string | null;
  tableTopic: string;
  tableSeats: Array<{ memberId: string; name: string; roleId: string; cli: CliId }>;
  /** The user weighed it the other way. */
  rejudged: boolean;
  why: string;
  lessonId: string | null;
  lessonTitle: string | null;
  tableId: string | null;
  askedAt: string;
  writtenAt: string | null;
  settledAt: string | null;
}

/** Whether the assistant can be asked first in a project, and why not. */
export interface TriageReady {
  projectId: string;
  assistant: { id: string; name: string } | null;
  /** null: she can be asked. */
  why: 'no_assistant' | 'not_running' | 'no_tools' | null;
  slipsFirst: boolean;
  /** The matters still open (asking, or waiting for the user), by what they came from. */
  open: Array<{ id: string; source: 'slip' | 'scrap'; sourceRef: string; state: TriageMatter['state'] }>;
}

export interface DecisionEntry {
  id: string;
  projectId: string;
  /** Where it was decided; rule: a working rule the user took or left. */
  source: 'slip' | 'table' | 'rule';
  /**
   * question: a member's request slip; terminal: one answered in the terminal (LUDYN does not know the choice); table:
   * a round table's decision; overturn: an overturn slip; helper, write-up: a member asking for a temporary helper or
   * the user asked about a skill card.
   */
  kind: 'question' | 'terminal' | 'table' | 'overturn' | 'helper' | 'write-up' | 'rule';
  /** What it came from: a worksheet card and its question (itm_…#0), a round table's slip, a helper request… */
  ref: string;
  question: DecisionWords;
  /** The options of the time; by: who proposed it, or null. */
  options: Array<DecisionWords & { by: string | null }>;
  /** The option taken; -1: none (不算); null: not known (terminal) or the user's own words (chosenText). */
  chosen: number | null;
  chosenText: string;
  /** A member's ID, or '' for the user. */
  raisedBy: string;
  raisedName: string;
  questId: string | null;
  questTitle: string | null;
  tableId: string | null;
  tableTopic: string | null;
  /** This decision overturns that one. */
  overturns: string | null;
  /** The newer decision that overturned this one. */
  overturnedBy: string | null;
  /** yolo: LUDYN stamped it under YOLO (the user's YOLO from yoloSince); '': the user did. */
  stampedBy: '' | 'yolo';
  yoloSince: string | null;
  /** A slip to overturn it waits on My Desk. */
  overturnWaiting: boolean;
  decidedAt: string;
}

/** A service member: one of the user's own tools that takes one call at a time. */
export interface ServiceMember {
  id: string;
  projectId: string;
  name: string;
  role: string;
  /**
   * own_tool: LUDYN calls one of the user's own tools, one press at a time. by_hand: the user makes it in an outside
   * program and puts the files in a folder; then everything from serverId to termsAgreedAt is empty. api: LUDYN asks a
   * service's official API (Tripo), one press at a time, with the key the user typed; of those only the terms are
   * there. Both work from asset orders.
   */
  way: 'own_tool' | 'by_hand' | 'api';
  /** by_hand and api: the program or service, and the plan of the user's account there. */
  tool: string;
  plan: 'free' | 'paid' | 'unknown';
  serverId: string;
  /** The own tool's name ('' when it is gone). */
  serverName: string;
  /** The last four of its key, as the secrets list shows them. */
  lastFour: string | null;
  callTool: string;
  estimateTool: string | null;
  balanceTool: string | null;
  costMode: 'service' | 'own';
  /** The user's own figure for one call ('' when none). */
  costEach: string;
  termsUrl: string;
  termsAgreedAt: string;
  /** Where accepted files go, relative to the project folder. */
  outFolder: string;
  /** Why it cannot be called now: the own tool's state, or 'missing' when the own tool is gone. */
  fault: string | null;
  /** Waiting to be sent, working, handed in; null when none. By hand: waits for "start", for files, for a picture. api:
   * something went wrong, and the user decides. */
  status: 'ready' | 'working' | 'handedIn' | 'toStart' | 'putFiles' | 'needPicture' | 'needsLook' | null;
}

/** Balance and spent this month, only as the service gives them. */
export interface ServiceMoney {
  given: boolean;
  balance?: string;
  spent?: string;
}

/** A picture to send; problem says why it cannot go. */
export interface ServicePicture {
  path: string;
  size: number | null;
  problem: 'outside' | 'secret' | 'missing' | 'not_picture' | 'too_big' | null;
}

/** Who a quest looks like work for (docs/api/teamwork.md 交給誰的建議). */
export interface AssignAdvice {
  target: { kind: 'role' | 'service'; id: string; title: string };
  /** At most two of the quest's own words: the reason. */
  words: string[];
  chosen: { name: string; role: string; fits: boolean };
  /** Who on the team could take it instead, at most two. */
  people: Array<{ id: string; name: string; role: string }>;
  /** Stop once before it is given to the chosen member. */
  remind: boolean;
}

/** A send card, from the draft to what came back. */
export interface ServiceCall {
  id: string;
  serviceId: string;
  projectId: string;
  questId: string | null;
  title: string;
  /** null: the user; a member's id; the service member's own id when it asked for a next step. */
  writtenBy: string | null;
  writtenByName: string | null;
  text: string;
  pictures: ServicePicture[];
  state: 'draft' | 'running' | 'handed_in' | 'accepted' | 'returned' | 'failed' | 'dropped';
  estimate: string | null;
  estimateFrom: 'service' | 'own' | null;
  /** What the call cost, as the service said; null when it did not say. */
  cost: string | null;
  report: string;
  /** What came back, in LUDYN's holding folder until accepted. */
  files: Array<{ name: string; size: number }>;
  picture: string | null;
  /** Why it failed, in the words it came with; null when LUDYN did not send it (`notSent` then says why). */
  error: string | null;
  /** Not sent: the registration changed or was recalled meanwhile, or the tool became another one. */
  notSent: 'changed' | 'tool' | null;
  follows: string | null;
  movedTo: string | null;
  createdAt: string;
  sentAt: string | null;
  doneAt: string | null;
  settledAt: string | null;
  /** Why a draft cannot be sent now. */
  problem: 'fault' | 'empty' | 'picture' | 'no_estimate' | null;
}

import type { MovedPlaces, PlaceKind, PlacesView } from '../shared/places.ts';
import type {
 ExportPreview, ExportResult, ImportChoice, ImportPlan, ImportRead, TextDetail, TextExport, TextList, TextOverview, TextQuestReport, WriteOutcome } from '../shared/game-text.ts';
import {
  BEARER_SUBPROTOCOL_PREFIX,
  EVENTS_SUBPROTOCOL,
  TERMINAL_SUBPROTOCOL,
  type About,
  type CliId,
  type CliInfo,
  type DeskItem,
  type Draft,
  type DrawerNote,
  type EngineNow,
  type EngineView,
  type Journal,
  type Line,
  type Quest,
  type QuestWithTrail,
  type ErrorResponse,
  type EventMessage,
  type Language,
  type ListResponse,
  type Member,
  type MessageImage,
  type Project,
  type ArchivedProject,
  type Role,
  type RoleCastFields,
  type GitStatus,
  type GitDiff,
  type GitBranches,
  type GitOutcome,
  type CommitMessagePreview,
  type CommitMessageResult,
  type RunSheetEntry,
  type RunSheetEntryList,
  type RunSheetHandOverPreview,
  type Session,
  type OwnSignIn,
  type OwnSignIns,
  type SignIn,
  type SignInList,
  type Workspace,
  type CallCheck,
  type MemberCall,
} from '../shared/api-types.ts';
import type { CrewView } from '../shared/crew-view.ts';
import { packFixNote, type FixNote, type FixNoteDraft, type FixSendingSetup, type ReceivedNote, type ReceivedNotes } from '../shared/fix-notes.ts';
import type { ProposalPart, WorkList, WorkPlace } from '../shared/work-list.ts';
import type { GddPageShape, GddViewShape } from '../shared/gdd-view.ts';
import type { SettingEntry, SettingKey, SettingValue } from '../shared/settings.ts';
import type { ApiAccess } from '../shared/shell-api.ts';
import type { TeamBoard } from '../shared/team-board.ts';
import type { LessonDetail, LessonUse, LessonView, ShelfActivity, ShelfDeskLine } from '../shared/shelf.ts';
import type { LessonMapData } from '../shared/lesson-map-layout.ts';
import type { MapNodeTalk, SystemMap, SystemMapChange, SystemMapSummary } from '../shared/system-map.ts';
import type { Napkin, NapkinGrow } from '../shared/napkin.ts';
import type { RoundTable, RoundTableSummary } from '../shared/round-table.ts';
import type { TidyProposal } from '../shared/tidy.ts';
import type { FoldProposal } from '../shared/fold.ts';
import type * as Sim from '../shared/simulation.ts';
import type { IntakeRun } from '../shared/intake.ts';
import type { KnowledgeGraph } from '../shared/graph.ts';
import type { UpdateState } from '../shared/updates.ts';
import type { WikiBlockVersion, WikiDeskLine, WikiPage, WikiPageAt, WikiPageSummary, WikiProposal, WikiVersionEntry } from '../shared/wiki.ts';
import type { BenchBoard, BenchScrap, IntakeRecord, IntakeSplit, QuestOrigin, ScrapContentShape, ScrapDetail, WokeScrap } from '../shared/bench.ts';
import { withUserName } from './user-name.ts';

/** Why the core could not start a member it was asked to start when inviting it, until the user starts it again. */
const startProblems = new Map<string, ApiCallError>();
export const startProblemOf = (memberId: string): ApiCallError | undefined => startProblems.get(memberId);
export const forgetStartProblem = (memberId: string): void => void startProblems.delete(memberId);

/** The user closed a question that comes before what they pressed: nothing happened, and nothing is said. */
export class PutOff extends Error {}
/** Whose CLI is about to be started: enough to know which sign-in it needs. */
export type Starting = Pick<Member, 'name' | 'cli' | 'signIn'>;

export class ApiCallError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, string | number>;

  constructor(status: number, code: string, message: string, details: Record<string, string | number> = {}) {
    super(message);
    this.name = 'ApiCallError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type ConnectionState = 'connecting' | 'live' | 'lost';

const RETRY_DELAY_MS = 1500;
const part = encodeURIComponent;

/** The renderer's only way to data: the local API over HTTP, plus its WebSockets. */
/** What the window may change on a project. */
export type ProjectChanges = Partial<Pick<Project, 'name' | 'folderPath' | 'isOpen' | 'focusedMemberId'>> & { view?: CrewView | null; engine?: string | null };

/** A change whose only field is who has the keyboard. */
const onlyKeyboard = (changes: ProjectChanges) => Object.keys(changes).every((key) => key === 'focusedMemberId');

interface LineCaller {
  resolve(project: Project): void;
  reject(error: unknown): void;
}

/** A play window tab as the window reads it. */
export interface PlayTabView {
  id: string;
  projectId: string;
  url: string;
  title: string;
  viewport: string | null;
  operator: string | null;
  operatorName: string | null;
  takenOver: boolean;
  waitingToLoad: boolean;
  /** The page asked for HTTP sign-in in the background on a tab no member acted on ("這個網站要登入"). */
  siteSignIn?: boolean;
}

/** One row of a play tab's activity. */
export interface PlayActivityRow {
  id: string;
  memberId: string | null;
  memberName: string | null;
  at: string;
  action: string;
  target: string;
  url: string;
  result: string;
  reason: string | null;
  amount: number | null;
}

export class ApiClient {
  #access: ApiAccess;
  /** The interface language right now; sent wherever core needs one. */
  #language: () => Language;

  /** Told about every project change this window sends, before it is sent (the screen remembers its own choices). */
  #onProjectChange: (id: string, changes: ProjectChanges) => void;

  constructor(access: ApiAccess, language: () => Language, onProjectChange: (id: string, changes: ProjectChanges) => void = () => {}) {
    this.#access = access;
    this.#language = language;
    this.#onProjectChange = onProjectChange;
  }

  async #request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(this.#access.baseUrl + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.#access.token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 204) return undefined as T;

    const payload: unknown = JSON.parse(withUserName(await response.text()));
    if (!response.ok) {
      const { code, message, details } = payload as ErrorResponse;
      // What a Codex member is to read is outside the project: the user is asked once, and after a yes it is done.
      const projectId = details?.['projectId'];
      if (code === 'codex_files_needed' && typeof projectId === 'string' && (await this.askCodex?.())) {
        await this.answerCodexPlace(projectId, true);
        return this.#request<T>(method, path, body);
      }
      throw new ApiCallError(response.status, code, message, details);
    }
    return payload as T;
  }

  async #all<T>(path: string): Promise<T[]> {
    return (await this.#request<ListResponse<T>>('GET', path)).items;
  }

  #socket(path: string, subprotocol: string): WebSocket {
    return new WebSocket(this.#access.baseUrl.replace(/^http/, 'ws') + path, [
      subprotocol,
      BEARER_SUBPROTOCOL_PREFIX + this.#access.token,
    ]);
  }

  /** Shows the question about copies for Codex members and waits for the answer; set by the window (Places.tsx). */
  askCodex: (() => Promise<boolean>) | null = null;
  // ---- where LUDYN keeps what it makes for a project (docs/api/places.md) ----
  places = (projectId: string) => this.#request<PlacesView>('GET', `/projects/${part(projectId)}/places`);
  movePlaces = (projectId: string, kinds: PlaceKind[], to: 'ludyn' | 'project') => this.#request<MovedPlaces>('POST', `/projects/${part(projectId)}/places/move`, { kinds, to });
  keepPlaces = (projectId: string, kinds: PlaceKind[]) => this.#request<PlacesView>('POST', `/projects/${part(projectId)}/places/keep`, { kinds });
  answerCodexPlace = (projectId: string, yes: boolean) => this.#request<PlacesView>('PUT', `/projects/${part(projectId)}/places/codex`, { yes });

  // ---- workspace, CLIs, roles, about --------------------------------------------------------
  getWorkspace = () => this.#request<Workspace>('GET', '/workspace');
  setActiveProject = (activeProjectId: string | null) => this.#request<Workspace>('PATCH', '/workspace', { activeProjectId });
  listClis = () => this.#all<CliInfo>('/clis');
  // ---- the accounts the CLIs are signed in to (docs/api/sessions.md) ----
  /** What Claude Code's model names stand for, as members reported. */
  modelNames = () => this.#request<ListResponse<import('../shared/model-catalog.ts').ModelName>>('GET', '/model-names');
  modelNamesSeen = () => this.#request<void>('POST', '/model-names/seen');
  signIns = () => this.#request<SignInList>('GET', '/sign-ins');
  checkSignIns = (which: { cli?: CliId; id?: string; again?: boolean }) => this.#request<SignInList>('POST', '/sign-ins/check', which);
  ownSignIn = () => this.#request<OwnSignIns>('GET', '/sign-ins/own');
  makeOwnSignIn = (cli: OwnSignIn['cli']) => this.#request<SignIn>('POST', '/sign-ins/own', { cli });
  useOwnSignIn = (cli: OwnSignIn['cli']) => this.#request<{ members: number }>('POST', '/sign-ins/own/use', { cli });
  seenMovedSignIns = () => this.#request<void>('POST', '/sign-ins/own/moved-seen', {});
  chooseSignIn = (signIn: string) => this.#request<OwnSignIns>('PUT', '/sign-ins/own/chosen', { signIn });
  cliExtras = () => this.#request<import('../shared/cli-extras.ts').CliExtrasView>('GET', '/cli-extras');
  /** Reads the user's own Claude Code and Codex settings, now. */
  lookAtMyClis = (projectId: string | null) => this.#request<import('../shared/cli-extras.ts').LookedAt>('POST', '/cli-extras/look', { projectId });
  bringCliExtras = (kind: 'servers' | 'skills', what: { items: string[]; to: string[]; replace: string[]; projectId?: string | null }) => this.#request<import('../shared/cli-extras.ts').Brought>('POST', `/cli-extras/${kind}`, what);
  writeCliServer = (server: { name: string; type: 'stdio' | 'http'; to: string[]; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string> }) =>
    this.#request<import('../shared/cli-extras.ts').Brought>('POST', '/cli-extras/servers/written', server);
  againCliExtra = (kind: 'servers' | 'skills', cli: string, name: string) => this.#request<void>('POST', `/cli-extras/${kind}/${part(cli)}/${part(name)}/again`, {});
  removeCliExtra = (kind: 'servers' | 'skills', cli: string, name: string) => this.#request<void>('DELETE', `/cli-extras/${kind}/${part(cli)}/${part(name)}`);
  followInstructions = (on: boolean) => this.#request<void>('PUT', '/cli-extras/instructions', { on });
  addSignIn = (cli: CliId, name: string) => this.#request<SignIn>('POST', '/sign-ins', { cli, name });
  renameSignIn = (id: string, name: string) => this.#request<SignIn>('PATCH', `/sign-ins/${part(id)}`, { name });
  removeSignIn = (id: string) => this.#request<void>('DELETE', `/sign-ins/${part(id)}`);
  openSignIn = (id: string) => this.#request<SignIn>('POST', `/sign-ins/${part(id)}/open`);
  stopSignIn = (id: string) => this.#request<void>('POST', `/sign-ins/${part(id)}/stop`);
  openSignInTerminal = (id: string) => this.#socket(`/sign-ins/${part(id)}/terminal`, TERMINAL_SUBPROTOCOL);
  getAbout = () => this.#request<About>('GET', '/about');
  /** LUDYN's files in a project: the state, the user's answer on the card, and removing them. */
  projectFiles = (projectId: string, cli: CliId) => this.#request<import('./ProjectFiles.tsx').ProjectFilesState>('GET', `/projects/${part(projectId)}/project-files?cli=${cli}`);
  answerProjectFiles = (projectId: string, cli: CliId, answer: 'yes' | 'no' | 'keep') => this.#request<import('./ProjectFiles.tsx').ProjectFilesState>('POST', `/projects/${part(projectId)}/project-files`, { cli, answer });
  removeProjectFiles = (projectId: string, cli: CliId) => this.#request<{ removed: string[]; left: string[] }>('DELETE', `/projects/${part(projectId)}/project-files?cli=${cli}`);
  /** The worksheet of a member, and the user's own answer to one of its cards. */
  /** The waiting tray: every member's slips waiting for the user, oldest first, each with its quest (the screen orders
   * them by quest). */
  listWaitingCards = () => this.#all<import('../shared/api-types.ts').WaitingCard>('/sheet/waiting');
  /** `from`: from that round on, for one older than the newest twenty. */
  listSheet = (memberId: string, from?: string) => this.#all<import('../shared/api-types.ts').SheetTurn>(`/members/${part(memberId)}/sheet${from ? `?from=${part(from)}` : ''}`);
  /** What was said, the newest rounds first asked for; `before`: the rounds before that one. */
  conversation = (memberId: string, before?: string) => this.#request<import('../shared/conversation.ts').Conversation>('GET', `/members/${part(memberId)}/conversation${before ? `?before=${part(before)}` : ''}`);
  /** What the member has on hand, and the text of one thing; null: the CLI no longer has it. */
  onHand = (memberId: string) => this.#request<import('../shared/conversation.ts').HandView>('GET', `/members/${part(memberId)}/on-hand`);
  onHandText = (memberId: string, itemId: string) => this.#request<{ text: string | null }>('GET', `/members/${part(memberId)}/on-hand/${part(itemId)}`);
  /** The things on hand whose text has these words. */
  onHandSearch = (memberId: string, words: string) => this.#request<{ ids: string[] }>('GET', `/members/${part(memberId)}/on-hand-search?words=${part(words)}`);
  answerSheetItem = (itemId: string, body: Record<string, unknown>) => this.#request<import('../shared/api-types.ts').SheetItem>('POST', `/sheet-items/${part(itemId)}/answer`, body);
  /** The always-allow list: the rule a slip offers, adding it (this slip is allowed too), a member's list. */
  allowRuleOffer = (itemId: string) => this.#request<import('../shared/api-types.ts').AllowOffer>('GET', `/sheet-items/${part(itemId)}/allow-rule`);
  addAllowRule = (itemId: string, folder?: string) => this.#request<unknown>('POST', `/sheet-items/${part(itemId)}/allow-rule`, folder ? { folder } : {});
  allowBoard = (memberId: string) => this.#request<import('../shared/api-types.ts').AllowBoard>('GET', `/members/${part(memberId)}/allow-rules`);
  removeAllowRule = (ruleId: string) => this.#request<void>('DELETE', `/allow-rules/${part(ruleId)}`);
  setAllowPaused = (memberId: string, paused: boolean) => this.#request<unknown>('PUT', `/members/${part(memberId)}/allow-pause`, { paused });
  /** Wet ink: take a stamped answer back, or send it before the ink is dry. */
  withdrawSheetItem = (itemId: string) => this.#request<import('../shared/api-types.ts').SheetItem>('POST', `/sheet-items/${part(itemId)}/withdraw`);
  sendSheetItemNow = (itemId: string) => this.#request<import('../shared/api-types.ts').SheetItem>('POST', `/sheet-items/${part(itemId)}/send-now`);
  /** Limits per CLI, turn records per project, the 95% lines. */
  getUsage = () => this.#request<import('../shared/api-types.ts').UsageOverview>('GET', '/usage');
  dismissUsageNotice = (cli: CliId, window: 'fiveHour' | 'sevenDay', signIn = '') => this.#request<void>('POST', '/usage/notices/dismiss', { cli, window, signIn });
  /** The 40-question search test. */
  runSearchProbe = () => this.#request<import('./SearchProbe.tsx').ProbeResult>('POST', '/knowledge/probe');
  listRoles = () => this.#all<Role>(`/roles?language=${this.#language()}`);
  createRole = (role: Pick<Role, 'title' | 'specialty' | 'instructions' | 'avatar'> & Partial<RoleCastFields>) => this.#request<Role>('POST', '/roles', role);
  updateRole = (id: string, role: Partial<Pick<Role, 'title' | 'specialty' | 'instructions' | 'avatar'> & RoleCastFields>) =>
    this.#request<Role>('PATCH', `/roles/${part(id)}`, role);
  removeRole = (id: string) => this.#request<void>('DELETE', `/roles/${part(id)}`);

  // ---- the user's own version control -----------------------------------------------------------------------------
  // ---- how far a project is, and what to do next (docs/api/progress.md) -------------------------------------------
  // ---- the work board 工作看板 (docs/api/work-board.md) ---------------------------------------------------------------
  workList = (projectId: string) => this.#request<WorkList>('GET', `/projects/${part(projectId)}/work-list`);
  addWork = (projectId: string, input: { titles: string[]; parentId?: string | null; memberId?: string | null; about?: string; noteId?: string; place?: WorkPlace }) => this.#request<{ ids: string[] }>('POST', `/projects/${part(projectId)}/work-items`, input);
  changeWork = (id: string, input: { title?: string; about?: string; memberId?: string | null; parentId?: string | null; done?: boolean; place?: WorkPlace; mine?: boolean; before?: string; after?: string }) => this.#request<void>('PATCH', `/work-items/${part(id)}`, input);
  removeWork = (id: string) => this.#request<void>('DELETE', `/work-items/${part(id)}`);
  /** Back from a member's hands: the quest ends, the card stays. */
  takeBackWork = (id: string, input: { place: WorkPlace; reason: string }) => this.#request<{ id: string }>('POST', `/work-items/${part(id)}/take-back`, input);
  setWorkWaits = (id: string, on: string[]) => this.#request<void>('PUT', `/work-items/${part(id)}/waits`, { on });
  handOutWork = (projectId: string, items: Array<{ id: string; memberId: string; title?: string; text?: string; artRelated?: boolean; scopeConfirmed?: boolean; first?: boolean }>) => this.#request<void>('POST', `/projects/${part(projectId)}/work-items/hand-out`, { items });
  askWorkProposal = (id: string, memberId: string) => this.#request<void>('POST', `/work-items/${part(id)}/proposals`, { memberId });
  changeWorkProposal = (id: string, parts: ProposalPart[]) => this.#request<void>('PATCH', `/work-proposals/${part(id)}`, { parts });
  putInWorkProposal = (id: string) => this.#request<void>('POST', `/work-proposals/${part(id)}/put-in`, {});
  dropWorkProposal = (id: string) => this.#request<void>('DELETE', `/work-proposals/${part(id)}`);
  /** 自動派工: the producer splits this card, and LUDYN hands its parts out by role. */
  runWork = (id: string) => this.#request<{ runId: string }>('POST', `/work-items/${part(id)}/run`, {});
  yesToRun = (runId: string, limitMinutes: number, edits: boolean) => this.#request<void>('POST', `/work-runs/${part(runId)}/yes`, { limitMinutes, edits });
  pauseRun = (runId: string) => this.#request<void>('POST', `/work-runs/${part(runId)}/pause`, {});
  goOnRun = (runId: string, limitMinutes: number | null) => this.#request<void>('POST', `/work-runs/${part(runId)}/go-on`, limitMinutes === null ? {} : { limitMinutes });
  stopRun = (runId: string) => this.#request<void>('POST', `/work-runs/${part(runId)}/stop`, {});
  againWork = (id: string, memberId: string | null) => this.#request<void>('POST', `/work-items/${part(id)}/again`, memberId === null ? {} : { memberId });
  leaveOutWork = (id: string) => this.#request<void>('POST', `/work-items/${part(id)}/leave-out`, {});
  testWorkMyself = (id: string) => this.#request<void>('POST', `/work-items/${part(id)}/test-myself`, {});
  projectProgress = (projectId: string) => this.#request<import('../shared/progress.ts').ProjectProgress>('GET', `/projects/${part(projectId)}/progress`);
  nextSteps = (projectId: string) => this.#request<import('../shared/progress.ts').NextSteps>('GET', `/projects/${part(projectId)}/next-steps`);
  skipStep = (projectId: string, rule: string) => this.#request<void>('PUT', `/projects/${part(projectId)}/skipped-steps/${part(rule)}`, {});
  addMilestone = (projectId: string, input: { name: string; chapterIds: string[]; questIds: string[] }) => this.#request<{ id: string }>('POST', `/projects/${part(projectId)}/milestones`, input);
  changeMilestone = (id: string, input: { name?: string; chapterIds?: string[]; questIds?: string[]; position?: number }) => this.#request<void>('PATCH', `/milestones/${part(id)}`, input);
  removeMilestone = (id: string) => this.#request<void>('DELETE', `/milestones/${part(id)}`);
  chapterWithoutWork = (projectId: string, chapterId: string, without: boolean) => this.#request<void>(without ? 'PUT' : 'DELETE', `/projects/${part(projectId)}/chapters-without-work/${part(chapterId)}`, without ? {} : undefined);
  bringBackStep = (projectId: string, rule: string) => this.#request<void>('DELETE', `/projects/${part(projectId)}/skipped-steps/${part(rule)}`);

  gitStatus = (projectId: string) => this.#request<GitStatus>('GET', `/projects/${part(projectId)}/git`);
  gitDiff = (projectId: string, path: string, staged: boolean) =>
    this.#request<GitDiff>('GET', `/projects/${part(projectId)}/git/diff?path=${encodeURIComponent(path)}&staged=${staged}`);
  gitGroups = (projectId: string) => this.#request<import('../shared/api-types.ts').FileGroups>('GET', `/projects/${part(projectId)}/git/groups`);
  gitAssign = (projectId: string, body: { path: string; memberId: string }) => this.#request<void>('POST', `/projects/${part(projectId)}/git/assign`, body);
  // A line's origin (自研點子 2.6).
  gitOrigin = (projectId: string, path: string, rev?: string) =>
    this.#request<import('../shared/api-types.ts').FileOrigin>('GET', `/projects/${part(projectId)}/git/origin?path=${encodeURIComponent(path)}${rev ? `&rev=${encodeURIComponent(rev)}` : ''}`);
  gitOriginRecent = (projectId: string) => this.#request<import('../shared/api-types.ts').RecentOrigins>('GET', `/projects/${part(projectId)}/git/origin/recent`);
  setGitOrigin = (projectId: string, body: { sha: string; memberId?: string; questId?: string | null }) => this.#request<void>('POST', `/projects/${part(projectId)}/git/origin`, body);
  gitCommitGroup = (projectId: string, body: { memberId: string | null; paths: string[]; message: string }) =>
    this.#request<GitOutcome>('POST', `/projects/${part(projectId)}/git/commit-group`, body);
  gitTree = (projectId: string) => this.#request<import('../shared/api-types.ts').BranchTree>('GET', `/projects/${part(projectId)}/git/tree`);
  gitBranches = (projectId: string) => this.#request<GitBranches>('GET', `/projects/${part(projectId)}/git/branches`);
  gitStep = (projectId: string, step: 'stage' | 'unstage' | 'commit' | 'push' | 'pull' | 'fetch' | 'branch', body: Record<string, unknown> = {}) =>
    this.#request<GitOutcome>('POST', `/projects/${part(projectId)}/git/${step}`, body);
  commitMessagePreview = (projectId: string, memberId: string) =>
    this.#request<CommitMessagePreview>('GET', `/projects/${part(projectId)}/git/commit-message?member=${encodeURIComponent(memberId)}&language=${this.#language()}`);
  writeCommitMessage = (projectId: string, memberId: string) =>
    this.#request<CommitMessageResult>('POST', `/projects/${part(projectId)}/git/commit-message?language=${this.#language()}`, { memberId });
  cancelCommitMessage = (projectId: string) => this.#request<{ cancelled: boolean }>('DELETE', `/projects/${part(projectId)}/git/commit-message`);

  // ---- projects ----------------------------------------------------------------------------
  listProjects = () => this.#all<Project>('/projects');
  /** Adding a folder that already is a project returns that project. */
  createProject = (folderPath: string) => this.#request<Project & { archived?: ArchivedProject }>('POST', `/projects?language=${this.#language()}`, { folderPath });
  /**
   * Changes that choose who has the keyboard go to core one at a time per project, in the order they were made, so they
   * cannot reach core out of order and what core keeps is the last choice. While one is on its way, a waiting change
   * that only moves the keyboard is replaced by a newer one that only moves the keyboard (only the latest choice
   * matters); a change that also rearranges the screen keeps its place, as each was worked out from the arrangement
   * before it. Each caller gets the answer to the request that carried its change.
   */
  #focusLines = new Map<string, Array<{ changes: ProjectChanges; callers: LineCaller[] }>>();

  updateProject = (id: string, changes: ProjectChanges): Promise<Project> => {
    this.#onProjectChange(id, changes);
    if (!('focusedMemberId' in changes)) return this.#request<Project>('PATCH', `/projects/${part(id)}`, changes);
    return new Promise<Project>((resolve, reject) => {
      const caller = { resolve, reject };
      const waiting = this.#focusLines.get(id);
      if (!waiting) {
        this.#focusLines.set(id, []);
        this.#sendInLine(id, changes, [caller]);
        return;
      }
      const last = waiting[waiting.length - 1];
      if (last && onlyKeyboard(last.changes) && onlyKeyboard(changes)) {
        last.changes = changes;
        last.callers.push(caller);
      } else {
        waiting.push({ changes, callers: [caller] });
      }
    });
  };

  #sendInLine(id: string, changes: ProjectChanges, callers: LineCaller[]): void {
    this.#request<Project>('PATCH', `/projects/${part(id)}`, changes)
      .then(
        (project) => callers.forEach((caller) => caller.resolve(project)),
        (error: unknown) => callers.forEach((caller) => caller.reject(error)),
      )
      .finally(() => {
        const waiting = this.#focusLines.get(id);
        const next = waiting?.shift();
        if (!next) {
          this.#focusLines.delete(id);
          return;
        }
        this.#sendInLine(id, next.changes, next.callers);
      });
  }
  /** Archives what the project learned first; deleteKnowledge only when the user ticked it. */
  removeProject = (id: string, deleteKnowledge = false) => this.#request<{ archived?: ArchivedProject; setAside?: string } | undefined>('DELETE', `/projects/${part(id)}${deleteKnowledge ? '?knowledge=delete' : ''}`);
  listArchivedProjects = () => this.#all<ArchivedProject>('/archived-projects');
  removeArchivedProject = (id: string) => this.#request<void>('DELETE', `/archived-projects/${part(id)}`);
  restoreArchive = (projectId: string, archiveId: string) => this.#request<{ restored: ArchivedProject }>('POST', `/projects/${part(projectId)}/archive-restore`, { archiveId });
  /** The project's stamps as stored, for the export before deleting it. */
  projectStamps = (id: string) => this.#request<{ items: Array<Record<string, unknown>> }>('GET', `/projects/${part(id)}/stamps`);

  // ---- members -----------------------------------------------------------------------------
  listMembers = (projectId: string) => this.#all<Member>(`/projects/${part(projectId)}/members`);
  /**
   * Invites a member. Since the first run without setup (2026-12-05) the CLI does not start here: it starts when the
   * user first presses send (MemberPane; the first message as its opening prompt). `start: true` is the old way: the
   * core starts it in the same request; a start that fails leaves the member created and the reason kept for its
   * panel to show (startProblemOf).
   */
  createMember = async (projectId: string, member: Pick<Member, 'roleId' | 'cli' | 'name' | 'model' | 'extraInstructions'> & { effort?: string; fastMode?: boolean; signIn?: string }, start = false) => {
    const created = await this.#request<Member & { startProblem?: { code: string; message: string; details?: Record<string, string | number> } }>('POST', `/projects/${part(projectId)}/members?language=${this.#language()}`, { ...member, start, language: this.#language() });
    if (created.startProblem) startProblems.set(created.id, new ApiCallError(409, created.startProblem.code, created.startProblem.message, created.startProblem.details ?? {}));
    return created as Member;
  };
  updateMember = (id: string, changes: Partial<Pick<Member, 'name' | 'model' | 'effort' | 'fastMode' | 'extraInstructions' | 'signIn'>>) =>
    this.#request<Member>('PATCH', `/members/${part(id)}`, changes);
  removeMember = (id: string) => this.#request<void>('DELETE', `/members/${part(id)}`);
  reorderMembers = (projectId: string, memberIds: string[]) =>
    this.#request<ListResponse<Member>>('PUT', `/projects/${part(projectId)}/members/order`, { memberIds });
  /** Sends a member whose turn has finished on a break: it no longer counts as standing still. */
  takeBreak = (memberId: string) => this.#request<Member>('POST', `/members/${part(memberId)}/break`);
  /** Clears the seat of a member whose CLI crashed: it is simply away after that. */
  clearSeat = (memberId: string) => this.#request<Member>('POST', `/members/${part(memberId)}/clear-seat`);

  // Priority 8, "see what they were sent".
  sentCopies = (memberId: string) => this.#request<import('../shared/api-types.ts').SentCopiesState>('GET', `/members/${part(memberId)}/sent-copies`);
  keepSentCopies = (memberId: string, on: boolean) => this.#request<import('../shared/api-types.ts').SentCopiesState>('PUT', `/members/${part(memberId)}/sent-copies/keeping`, { on });
  deleteSentCopies = (memberId: string) => this.#request<import('../shared/api-types.ts').SentCopiesState>('DELETE', `/members/${part(memberId)}/sent-copies`);
  sentRequest = (memberId: string, requestId: string) => this.#request<import('../shared/api-types.ts').SentRequestDetail>('GET', `/members/${part(memberId)}/sent-copies/requests/${part(requestId)}`);
  searchSentCopies = (memberId: string, words: string) => this.#request<{ hits: import('../shared/api-types.ts').SentCopyHit[]; more: boolean }>('GET', `/members/${part(memberId)}/sent-copies/search?words=${encodeURIComponent(words)}`);

  // ---- sessions ----------------------------------------------------------------------------
  /** `firstMessage`: the user's first message for the CLI's opening prompt; the answer says whether it was taken. */
  /** The CLI's own list of conversations, in the member's terminal, for the user to choose from. */
  /** Set by the window: asked before the user's own start of a member; false when they put it off. */
  askBeforeStart: ((who: string | Starting) => Promise<boolean>) | null = null;
  /** Throws PutOff when the user closed the question that comes first. */
  mayStart = async (who: string | Starting): Promise<void> => {
    if (this.askBeforeStart && !(await this.askBeforeStart(who))) throw new PutOff();
  };
  pickConversation = async (memberId: string) => {
    await this.mayStart(memberId);
    return this.#request<Session>('POST', `/members/${part(memberId)}/sessions`, { mode: 'resume', pick: true, language: this.#language() });
  };
  startSession = async (memberId: string, mode: 'fresh' | 'resume', firstMessage?: string) => {
    await this.mayStart(memberId);
    return this.startSessionNow(memberId, mode, firstMessage);
  };
  /** Starts a CLI that has begun nothing again, with everything that waits for it. */
  beginWithWords = (memberId: string) => this.#request<void>('POST', `/members/${part(memberId)}/begin`);
  /** Without the question: what LUDYN starts by itself. */
  startSessionNow = (memberId: string, mode: 'fresh' | 'resume', firstMessage?: string) =>
    this.#request<Session>('POST', `/members/${part(memberId)}/sessions`, { mode, language: this.#language(), ...(firstMessage ? { firstMessage } : {}) });
  endSession = (sessionId: string) => this.#request<Session>('DELETE', `/sessions/${part(sessionId)}`);
  openTerminal = (sessionId: string) => this.#socket(`/sessions/${part(sessionId)}/terminal`, TERMINAL_SUBPROTOCOL);

  // ---- run sheet entries -----------------------------
  listRunSheet = (projectId: string) => this.#request<RunSheetEntryList>('GET', `/projects/${part(projectId)}/run-sheet`);
  createRunSheetEntry = (projectId: string, fields: { name: string; command: string; folder: string; isBuild: boolean }) =>
    this.#request<RunSheetEntry>('POST', `/projects/${part(projectId)}/run-sheet`, fields);
  updateRunSheetEntry = (id: string, fields: { name: string; command: string; folder: string; isBuild: boolean }) => this.#request<RunSheetEntry>('PATCH', `/run-sheet/${part(id)}`, fields);
  removeRunSheetEntry = (id: string) => this.#request<void>('DELETE', `/run-sheet/${part(id)}`);
  runRunSheetEntry = (id: string) => this.#request<RunSheetEntry>('POST', `/run-sheet/${part(id)}/run`);
  stopRunSheetEntry = (id: string) => this.#request<RunSheetEntry>('POST', `/run-sheet/${part(id)}/stop`);
  dismissLeftRunning = (projectId: string) => this.#request<void>('POST', `/projects/${part(projectId)}/run-sheet/left-running/dismiss`);
  /** `text`: what the user selected; without it, the last `lines` lines. */
  previewRunSheetHandOver = (id: string, body: { text?: string; lines?: number }) =>
    this.#request<RunSheetHandOverPreview>('POST', `/run-sheet/${part(id)}/hand-over/preview?language=${this.#language()}`, body);
  handOverRunSheetEntry = (id: string, body: { text?: string; lines?: number; memberId: string; acknowledgeSecrets?: boolean }) =>
    this.#request<{ preview: RunSheetHandOverPreview; delivery: 'sent' | 'after-turn' | 'in-box' }>('POST', `/run-sheet/${part(id)}/hand-over?language=${this.#language()}`, body);
  openRunSheetTerminal = (id: string) => this.#socket(`/run-sheet/${part(id)}/terminal`, TERMINAL_SUBPROTOCOL);

  // ---- teamwork: quests, lines, the desk, the drawer ------------------------------------------
  listQuests = () => this.#all<Quest>('/quests');
  getQuest = (questId: string) => this.#request<QuestWithTrail>('GET', `/quests/${part(questId)}`);
  /** Let one quest that was refused for having no picture be turned in without one (only from this window). */
  waivePicture = (questId: string, reason: string) => this.#request<QuestWithTrail>('POST', `/quests/${part(questId)}/picture-waiver`, { reason });

  // ---- the game design doc (docs/api/design-doc.md) ------------------------------------
  getDesignDoc = (projectId: string) => this.#request<import('./design/types.ts').DesignOverview>('GET', `/projects/${part(projectId)}/design-doc`);
  // Market data in a chapter (docs/api/market.md).
  market = () => this.#request<import('../shared/market.ts').MarketState>('GET', '/market');
  marketSearch = (input: { title: string; outside?: boolean; retry?: boolean }) => this.#request<import('../shared/market.ts').MarketSearchResult>('POST', '/market/search', input);
  marketGames = (input: { games: string[]; title?: string; again?: boolean; retry?: boolean }) => this.#request<{ games: import('../shared/market.ts').MarketGame[] }>('POST', '/market/games', input);
  marketMatch = (game: string, steamAppId: string | null) => this.#request<void>('POST', '/market/match', { game, steamAppId });
  marketCite = (projectId: string, cite: string) => this.#request<import('../shared/market.ts').MarketCite>('GET', `/projects/${part(projectId)}/market/cites/${part(cite)}`);
  seenMarketNote = (projectId: string, cite: string) => this.#request<void>('POST', `/projects/${part(projectId)}/market/cites/${part(cite)}/seen`);
  addMarketNote = (projectId: string, input: { game: string; field: string; value: string; url: string; place: string }) => this.#request<import('../shared/market.ts').MarketNote>('POST', `/projects/${part(projectId)}/market/notes`, input);
  putMarketInChapter = (projectId: string, chapterId: string, input: { text: string; under: string[] | null }) => this.#request<{ written: boolean }>('POST', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/market`, input);
  createDesignDoc = (projectId: string, input: { title: string; folder?: string; targetPlayTime?: string | null; chapters: Array<{ title: string; numbers: boolean; market?: boolean }> }) =>
    this.#request<import('./design/types.ts').DesignOverview>('POST', `/projects/${part(projectId)}/design-doc`, input);
  designFirstLook = (projectId: string, folder: string | null) =>
    this.#request<{ folder: string; title: string; chapters: Array<{ file: string; title: string; characters: number; text: string; hasHead: boolean }> }>('GET', `/projects/${part(projectId)}/design-doc/first-look${folder ? `?folder=${encodeURIComponent(folder)}` : ''}`);
  confirmDesignDoc = (projectId: string, folder?: string) => this.#request<{ confirmed: true }>('POST', `/projects/${part(projectId)}/design-doc/confirm`, folder === undefined ? {} : { folder });
  designFolderState = (projectId: string, folder: string) => this.#request<import('./design/types.ts').FolderState>('GET', `/projects/${part(projectId)}/design-doc/folder-state?folder=${encodeURIComponent(folder)}`);
  getDesignChapter = (projectId: string, chapterId: string) =>
    this.#request<{ chapterId: string; file: string; revision: number; title: string; text: string; frontMatter: string; disk: 'same' | 'changed' | 'missing'; cards: import('./design/QuestionCard.tsx').Card[]; redraft: { redraftId: string; memberId: string; memberName: string } | null; outsideDiff?: Array<{ op: 'same' | 'add' | 'del'; line: string }>; diskHash?: string; conflict: boolean; history: import('./design/ChapterHistory.tsx').HistoryRow[]; builtDifferently: import('./design/BuiltDifferently.tsx').BuiltDifferentlyItem[] }>('GET', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}`);
  // Page 10: one version of the chapter, how it differs from the one in use, and bringing it back.
  designChapterVersion = (projectId: string, chapterId: string, revision: number) =>
    this.#request<{ revision: number; text: string; diff: Array<{ op: 'same' | 'add' | 'del'; line: string }> }>('GET', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/history/${revision}`);
  bringBackDesignVersion = (projectId: string, chapterId: string, revision: number) =>
    this.#request<{ written: boolean; revision?: number }>('POST', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/history/${revision}/bring-back`);
  // Page 10: the chapters newer on the remote, compared only after Fetch on the Git page.
  designRemote = (projectId: string) =>
    this.#request<{ fetched: boolean; chapters: import('./design/RemoteView.tsx').RemoteChapter[] }>('GET', `/projects/${part(projectId)}/design-doc/remote`);
  // Page 9: the whole doc as one Markdown or HTML text, from the accepted versions.
  exportDesignDoc = (projectId: string, body: { format: 'markdown' | 'html'; showState: boolean; includeOpenQuestions: boolean; labels: { targetPlayTime: string; notSet: string; openQuestions: string; goals?: string; sources: string; states: Record<'not_written' | 'draft' | 'questions_open' | 'ready', string> } }) =>
    this.#request<{ text: string; unaccepted: Array<{ chapterId: string; title: string }> }>('POST', `/projects/${part(projectId)}/design-doc/export`, body);
  // Page 8: a chapter's links with their work, a link made from a passage, the work attached to it.
  designLinks = (projectId: string, chapterId: string) =>
    this.#request<{ links: import('./design/PassageLinks.tsx').LinkStamp[] }>('GET', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/links`);
  makeDesignLink = (projectId: string, chapterId: string, passage: string) =>
    this.#request<{ linkId: string; headingPath: string[]; questNote: string }>('POST', `/projects/${part(projectId)}/design-links`, { chapterId, passage });
  addDesignQuestion = (projectId: string, chapterId: string, input: { question: string; quote?: string }) => this.#request<{ questionId: string }>('POST', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/questions`, input);
  designScrapPrefill = (projectId: string, scrapId: string) => this.#request<{ text: string; scrapVersion: number; openQuestions: number }>('GET', `/projects/${part(projectId)}/design-doc/scraps/${part(scrapId)}/prefill`);
  sendScrapToDoc = (projectId: string, chapterId: string, input: { scrapId: string; text: string; under: string[] | null; bringOpenQuestions: boolean }) =>
    this.#request<{ written: boolean }>('POST', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/scraps`, input);
  designScrapSources = (projectId: string) => this.#request<{ sources: import('./design/SendToDoc.tsx').ScrapSource[] }>('GET', `/projects/${part(projectId)}/design-doc/scrap-sources`);
  chapterScrapSources = (projectId: string, chapterId: string) => this.#request<{ sources: import('./design/SendToDoc.tsx').ScrapSource[] }>('GET', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/scrap-sources`);
  changedDesignLinks = (projectId: string) => this.#request<{ links: Array<{ linkId: string; questId: string | null; state: 'unchanged' | 'changed' | 'not_found' | 'chapter_deleted' }> }>('GET', `/projects/${part(projectId)}/design-links/changed`);
  questDesignLinks = (questId: string) => this.#request<{ links: Array<import('./design/PassageLinks.tsx').LinkStamp & { chapterTitle: string; report: { outcome: 'as_written' | 'differs' | 'not_used'; note: string } | null; noted: string | null }> }>('GET', `/quests/${part(questId)}/design-links`);
  // "做法不同": the user's own note from the hand-in slip, and closing an item in two of its three ways.
  noteBuiltDifferently = (linkId: string, note: string) => this.#request<{ questionId: string }>('POST', `/design-links/${part(linkId)}/built-differently`, { note });
  closeBuiltDifferently = (questionId: string, outcome: 'doc_fixed' | 'doc_is_right', reason?: string) => this.#request<void>('POST', `/design-questions/${part(questionId)}/close`, { outcome, ...(reason ? { reason } : {}) });
  tellDesignLinkMember = (linkId: string) => this.#request<void>('POST', `/design-links/${part(linkId)}/tell-member`);
  attachDesignLink = (linkId: string, to: { questId: string } | { drawerNoteId: string }) => this.#request<void>('POST', `/design-links/${part(linkId)}/attach`, to);
  saveDesignChapterText = (projectId: string, chapterId: string, text: string, redraftId?: string) =>
    this.#request<{ written: true; revision: number } | { written: false; disk: string }>('PUT', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/text`, redraftId === undefined ? { text } : { text, redraftId });
  listPlayTabs = (projectId: string) => this.#request<{ tabs: PlayTabView[] }>('GET', `/projects/${part(projectId)}/play/tabs`);
  openPlayTab = (projectId: string) => this.#request<PlayTabView>('POST', `/projects/${part(projectId)}/play/tabs`, {});
  closePlayTab = (projectId: string, tabId: string) => this.#request<void>('DELETE', `/projects/${part(projectId)}/play/tabs/${part(tabId)}`);
  openPlayAddress = (projectId: string, tabId: string, url: string) => this.#request<PlayTabView>('POST', `/projects/${part(projectId)}/play/tabs/${part(tabId)}/open`, { url });
  takeOverPlay = (projectId: string, tabId: string) => this.#request<PlayTabView>('POST', `/projects/${part(projectId)}/play/tabs/${part(tabId)}/take-over`, {});
  handBackPlay = (projectId: string, tabId: string) => this.#request<PlayTabView>('POST', `/projects/${part(projectId)}/play/tabs/${part(tabId)}/hand-back`, {});
  stopPlay = (projectId: string, tabId: string) => this.#request<{ passesEnded: number }>('POST', `/projects/${part(projectId)}/play/tabs/${part(tabId)}/stop`, {});
  playActivity = (projectId: string, tabId: string) => this.#request<{ items: PlayActivityRow[] }>('GET', `/projects/${part(projectId)}/play/tabs/${part(tabId)}/activity`);
  playConsole = (projectId: string, tabId: string) => this.#request<{ items: Array<{ at: string; level: string; text: string; source: string; line: number }> }>('GET', `/projects/${part(projectId)}/play/tabs/${part(tabId)}/console`);
  playNetwork = (projectId: string, tabId: string) => this.#request<{ items: Array<{ at: string; method: string; url: string; type: string; status: number | null; fromCache: boolean; error: string | null; blocked: boolean }> }>('GET', `/projects/${part(projectId)}/play/tabs/${part(tabId)}/network`);
  listPlaySignIns = (projectId: string) => this.#request<{ items: Array<{ id: string; projectId: string; memberId: string; tabId: string; url: string; why: string }> }>('GET', `/play/sign-ins?projectId=${encodeURIComponent(projectId)}`);
  listAllPlaySignIns = () => this.#request<{ items: Array<{ id: string; projectId: string; memberId: string; tabId: string; url: string; why: string }> }>('GET', '/play/sign-ins');
  listPlayWaiting = () => this.#request<{ items: Array<{ projectId: string; memberId: string; memberName: string; tabId: string; at: string }> }>('GET', '/play/waiting');
  playSignedIn = (signInId: string) => this.#request<unknown>('POST', `/play/sign-ins/${part(signInId)}/done`, {});
  listWindowPasses = (projectId: string) => this.#request<{ items: import('../shared/api-types.ts').WindowPassView[] }>('GET', `/projects/${part(projectId)}/window-passes`);
  grantWindowPass = (passId: string, body: { heldMs: number; level?: 'view' | 'operate'; expires?: 'quest_end' | '30m' | '2h' }) => this.#request<import('../shared/api-types.ts').WindowPassView>('POST', `/window-passes/${part(passId)}/grant`, body);
  refuseWindowPass = (passId: string) => this.#request<unknown>('POST', `/window-passes/${part(passId)}/refuse`);
  withdrawWindowPass = (passId: string) => this.#request<unknown>('POST', `/window-passes/${part(passId)}/withdraw`);
  sendWindowPassNow = (passId: string) => this.#request<unknown>('POST', `/window-passes/${part(passId)}/send-now`);
  revokeWindowPass = (passId: string) => this.#request<unknown>('POST', `/window-passes/${part(passId)}/revoke`);
  getDesignConflict = (projectId: string, chapterId: string) =>
    this.#request<{ ours: string; theirs: string; both: string; count: number; cannotUse: { ours: string | null; theirs: string | null; both: string | null }; diskHash: string }>('GET', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/conflict`);
  settleDesignConflict = (projectId: string, chapterId: string, diskHash: string, text: string) => this.#request<{ revision: number }>('POST', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/settle-conflict`, { diskHash, text });
  getDesignChangeSource = (projectId: string, chapterId: string) =>
    this.#request<{ source: { kind: 'git'; commit: string; author: string; at: string } | { kind: 'unknown' } }>('GET', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/change-source`);
  adoptDesignOutside = (projectId: string, chapterId: string) => this.#request<{ revision: number }>('POST', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/adopt-outside`);
  revertDesignOutside = (projectId: string, chapterId: string) => this.#request<{ kept: number }>('POST', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/revert-outside`);
  getDesignRedraft = (redraftId: string) => this.#request<import('./design/types.ts').RedraftRead>('GET', `/design-redrafts/${part(redraftId)}`);
  acceptDesignRedraft = (redraftId: string) => this.#request<{ revision: number } | { outside: true }>('POST', `/design-redrafts/${part(redraftId)}/accept`);
  notTakeDesignRedraft = (redraftId: string, reason?: string) => this.#request<void>('POST', `/design-redrafts/${part(redraftId)}/not-taken`, reason === undefined ? {} : { reason });
  reopenDesignRedraft = (redraftId: string) => this.#request<void>('POST', `/design-redrafts/${part(redraftId)}/reopen`);
  redoDesignRedraftOnNew = (redraftId: string) => this.#request<void>('POST', `/design-redrafts/${part(redraftId)}/redo-on-new`);
  setDesignChapterFlags = (projectId: string, chapterId: string, flags: { ready?: boolean; numbers?: boolean; market?: boolean }) => this.#request<{ written: boolean }>('PATCH', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/flags`, flags);
  deleteDesignChapter = (projectId: string, chapterId: string) => this.#request<void>('DELETE', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}`);
  restoreDesignChapter = (projectId: string, chapterId: string) => this.#request<{ file: string }>('POST', `/projects/${part(projectId)}/design-doc/chapters/${part(chapterId)}/restore`);
  addDesignChapter = (projectId: string, title: string, numbers = false) => this.#request<{ chapterId: string; file: string }>('POST', `/projects/${part(projectId)}/design-doc/chapters`, { title, numbers });
  designRoundDialog = (projectId: string, chapters: string[]) =>
    this.#request<{ members: Array<{ memberId: string; name: string; roleId: string; cli: string; usable: boolean; reason?: 'no_ludyn_tools' }>; defaultMemberId: string | null; noDesignerRole: boolean; chapters: Array<{ chapterId: string; pickable: boolean; reason?: 'changed_outside' | 'git_conflict' | 'chapter_in_round'; by?: string }>; targetMissingForNumbers: boolean }>('GET', `/projects/${part(projectId)}/design-rounds/dialog${chapters.length > 0 ? `?chapters=${chapters.map(encodeURIComponent).join(',')}` : ''}`);
  startDesignRound = (projectId: string, input: { memberId: string; chapters: string[]; whole: boolean }) => this.#request<{ roundId: string; questId: string }>('POST', `/projects/${part(projectId)}/design-rounds`, input);
  answerDesignQuestion = (questionId: string, body: Record<string, unknown>) => this.#request<{ offerTarget?: string } | undefined>('POST', `/design-questions/${part(questionId)}/answer`, body);
  sendDesignAnswers = (roundId: string) => this.#request<{ answered: number }>('POST', `/design-rounds/${part(roundId)}/send-answers`);
  setDesignTarget = (projectId: string, targetPlayTime: string | null) => this.#request<unknown>('PATCH', `/projects/${part(projectId)}/design-doc`, { targetPlayTime });
  listDesignTemplates = () => this.#request<import('./design/types.ts').DesignTemplates>('GET', '/design-templates');
  renameDesignTemplate = (templateId: string, name: string) => this.#request<import('./design/types.ts').DesignTemplate>('PATCH', `/design-templates/${part(templateId)}`, { name });
  deleteDesignTemplate = (templateId: string) => this.#request<void>('DELETE', `/design-templates/${part(templateId)}`);
  saveDesignTemplate = (projectId: string, body: { name: string; withHints: boolean; replace: boolean }) => this.#request<import('./design/types.ts').DesignTemplate>('POST', `/projects/${part(projectId)}/design-templates`, body);
  // 刪掉的章節 in the title bar's "⋯".
  deletedDesignChapters = (projectId: string) => this.#request<{ chapters: Array<{ chapterId: string; title: string; deletedAt: string; quests: number }> }>('GET', `/projects/${part(projectId)}/design-doc/deleted`);
  restoreDesignTemplate = (templateId: string) => this.#request<import('./design/types.ts').DesignTemplate>('POST', `/design-templates/${part(templateId)}/restore`);
  /** The user assigns something to a member: a quest in their hands, the text in their terminal. */
  assignQuest = (memberId: string, quest: { title: string; text: string; artRelated?: boolean; scopeConfirmed?: boolean; /** Before what already waits for this member. */ first?: boolean }) => this.#request<Quest>('POST', `/members/${part(memberId)}/quests`, quest);
  /** Who the quest in a dialog looks like work for; null when that is not clear (AssignAdvice.tsx). */
  assignAdvice = (projectId: string, quest: { memberId: string; title: string; text: string }) =>
    this.#request<{ advice: import('../shared/api-types.ts').AssignAdvice | null }>('POST', `/projects/${part(projectId)}/assign-advice?language=${this.#language()}`, quest);
  /** Puts a quest just before or after another one of the same project (quest order). */
  answerHelper = (id: string, allow: boolean) => this.#request<{ helperId: string | null }>('POST', `/helpers/${part(id)}`, { allow });
  renameQuest = (questId: string, title: string) => this.#request<Quest>('PATCH', `/quests/${part(questId)}`, { title });
  beginOwnBranch = (questId: string) => this.#request<{ branch: string; folder: string; leftBehind: number }>('POST', `/quests/${part(questId)}/branch`);
  mergeOwnBranch = (questId: string) => this.#request<GitOutcome>('POST', `/quests/${part(questId)}/branch/merge`);
  removeOwnBranch = (questId: string) => this.#request<GitOutcome>('POST', `/quests/${part(questId)}/branch/remove`);
  forgetOwnBranch = (questId: string) => this.#request<void>('POST', `/quests/${part(questId)}/branch/forget`);
  ownBranches = (projectId: string) => this.#request<import('../shared/api-types.ts').OwnBranchList>('GET', `/projects/${part(projectId)}/git/quest-branches`);
  placeQuest = (questId: string, where: { before: string } | { after: string }) => this.#request<Quest>('POST', `/quests/${part(questId)}/place`, where);
  moveQuest = (questId: string, memberId: string) => this.#request<Quest>('POST', `/quests/${part(questId)}/move`, { memberId });
  /** The same, into a service member's hands; and a new quest given to one (nothing is sent or started by either). */
  moveQuestToService = (questId: string, serviceId: string) => this.#request<Quest>('POST', `/quests/${part(questId)}/move`, { serviceId });
  assignQuestToService = (serviceId: string, quest: { title: string; text: string }) => this.#request<Quest>('POST', `/services/${part(serviceId)}/quests`, quest);
  setStamina = (questId: string, change: { limitMs?: number | null; refill?: boolean }) => this.#request<Quest>('PATCH', `/quests/${part(questId)}/stamina`, change);
  /** Every stamp between two times, with the day's counts. */
  getJournal = (from: string, until: string) => this.#request<Journal>('GET', `/journal?from=${part(from)}&until=${part(until)}`);
  listLines = (projectId: string) => this.#all<Line>(`/projects/${part(projectId)}/lines`);
  /** `mode` null closes the line. */
  setLine = (fromMemberId: string, toMemberId: string, mode: Line['mode'] | null) => this.#request<ListResponse<Line>>('PUT', '/lines', { fromMemberId, toMemberId, mode });
  getHoldAll = () => this.#request<{ on: boolean }>('GET', '/hold-all');
  setHoldAll = (on: boolean) => this.#request<{ on: boolean }>('PUT', '/hold-all', { on });
  listDesk = () => this.#all<DeskItem>('/desk');

  // The human team (docs/api/people.md). Every action answers with the board as it is afterwards.
  teamBoard = (projectId: string) => this.#request<TeamBoard>('GET', `/projects/${part(projectId)}/team`);
  teamAction = (projectId: string, route: string, body: Record<string, unknown> = {}) =>
    this.#request<TeamBoard>('POST', `/projects/${part(projectId)}/team/${route}`, body);
  // The Bench and brain dumps (docs/api/knowledge.md).
  bench = (projectId: string) => this.#request<BenchBoard>('GET', `/projects/${part(projectId)}/bench`);
  searchBench = (projectId: string, query: string) => this.#all<BenchScrap & { pileName: string }>(`/projects/${part(projectId)}/bench/search?q=${part(query)}`);
  createPile = (projectId: string, name: string) => this.#request<{ id: string }>('POST', `/projects/${part(projectId)}/piles`, { name });
  updatePile = (pileId: string, change: { name?: string; position?: number }) => this.#request<void>('PATCH', `/piles/${part(pileId)}`, change);
  removePile = (pileId: string) => this.#request<void>('DELETE', `/piles/${part(pileId)}`);
  createScrap = (projectId: string, input: { pileId: string; body: string; checklist?: Array<{ text: string; done: boolean }> }) => this.#request<ScrapDetail>('POST', `/projects/${part(projectId)}/scraps`, input);
  tagScrap = (scrapId: string, name: string, on: boolean) => this.#request<void>('POST', `/scraps/${part(scrapId)}/tags`, { name, on });
  settleTags = (projectId: string, keep: boolean) => this.#request<void>('POST', `/projects/${part(projectId)}/suggested-tags`, { keep });
  pasteScrap = (projectId: string, input: { pileId: string; body: string; data: string }) => this.#request<ScrapDetail>('POST', `/projects/${part(projectId)}/scraps/paste`, input);
  undoPaste = (scrapId: string) => this.#request<void>('POST', `/scraps/${part(scrapId)}/undo-paste`);
  addScrapPicture = (scrapId: string, data: string) => this.#request<unknown>('POST', `/scraps/${part(scrapId)}/pictures`, { data });
  coverScrapPicture = (pictureId: string) => this.#request<void>('POST', `/scrap-pictures/${part(pictureId)}/cover`);
  removeScrapPicture = (pictureId: string) => this.#request<void>('DELETE', `/scrap-pictures/${part(pictureId)}`);
  scrap = (scrapId: string) => this.#request<ScrapDetail>('GET', `/scraps/${part(scrapId)}`);
  scrapVersion = (scrapId: string, version: number) => this.#request<ScrapContentShape>('GET', `/scraps/${part(scrapId)}/versions/${version}`);
  editScrap = (scrapId: string, change: Record<string, unknown>) => this.#request<ScrapDetail>('PATCH', `/scraps/${part(scrapId)}`, change);
  moveScrap = (scrapId: string, place: { pileId?: string; position?: number }) => this.#request<void>('POST', `/scraps/${part(scrapId)}/move`, place);
  setAsideScrap = (scrapId: string, input: { reason?: string; wakeAt?: string }) => this.#request<ScrapDetail>('POST', `/scraps/${part(scrapId)}/set-aside`, input);
  takeBackScrap = (scrapId: string) => this.#request<ScrapDetail>('POST', `/scraps/${part(scrapId)}/take-back`, {});
  wakeSeen = (scrapId: string) => this.#request<ScrapDetail>('POST', `/scraps/${part(scrapId)}/wake-seen`, {});
  listWoke = () => this.#all<WokeScrap>('/bench/woke');
  launch = (projectId: string, input: { scrapIds: string[]; memberId: string; serviceId?: string; title: string; text: string; toDrawer: boolean; artRelated?: boolean; scopeConfirmed?: boolean }) =>
    this.#request<{ launchId: string; questId: string | null; drawerNoteId: string | null }>('POST', `/projects/${part(projectId)}/launches`, input);
  questOrigins = (questId: string) => this.#all<QuestOrigin>(`/quests/${part(questId)}/origins`);
  splitIntake = (projectId: string, text: string) => this.#request<IntakeSplit>('POST', `/projects/${part(projectId)}/intakes/split`, { text });
  putAwayIntake = (projectId: string, input: Record<string, unknown>) => this.#request<{ intakeId: string; results: Array<{ item: number; kind: string; id: string; mergedInto?: string }> }>('POST', `/projects/${part(projectId)}/intakes`, input);
  intake = (intakeId: string) => this.#request<IntakeRecord>('GET', `/intakes/${part(intakeId)}`);
  /** A split by a side seat: started, followed by its id, stopped. */
  startIntakeSeat = (projectId: string, text: string, cli: CliId) => this.#request<IntakeRun>('POST', `/projects/${part(projectId)}/intakes/seat`, { text, cli });
  intakeRun = (runId: string) => this.#request<IntakeRun>('GET', `/intake-runs/${part(runId)}`);
  stopIntakeRun = (runId: string) => this.#request<IntakeRun>('POST', `/intake-runs/${part(runId)}/stop`, {});
  synonyms = (projectId: string) => this.#all<{ id: string; words: string[] }>(`/projects/${part(projectId)}/synonyms`);
  saveSynonyms = (projectId: string, words: string[]) => this.#request<{ id: string; words: string[] }>('POST', `/projects/${part(projectId)}/synonyms`, { words });
  removeSynonyms = (id: string) => this.#request<void>('DELETE', `/synonyms/${part(id)}`);
  // The Shelf (docs/api/knowledge.md).
  shelf = (projectId: string, query = '') => this.#all<LessonView>(`/projects/${part(projectId)}/shelf?q=${part(query)}`);
  lesson = (lessonId: string) => this.#request<LessonDetail>('GET', `/lessons/${part(lessonId)}`);
  /** 「試試看」: would this command meet the match, and would it be held once? Nothing is kept. */
  tryLessonMatch = (projectId: string, match: { commands: string[]; paths: string[] }, line: string) => this.#request<{ met: boolean; loses: string | null; reads: boolean }>('POST', `/projects/${part(projectId)}/lesson-match-test`, { match, line });
  lessonUses = (lessonId: string) => this.#request<{ items: LessonUse[] }>('GET', `/lessons/${part(lessonId)}/uses`);
  lessonVersion = (lessonId: string, version: number) => this.#request<{ claim: string; detail: string }>('GET', `/lessons/${part(lessonId)}/versions/${version}`);
  addLesson = (projectId: string, input: Record<string, unknown>) => this.#request<unknown>('POST', `/projects/${part(projectId)}/lessons`, input);
  editLesson = (lessonId: string, change: Record<string, unknown>) => this.#request<LessonDetail>('PATCH', `/lessons/${part(lessonId)}`, change);
  restoreLesson = (lessonId: string, version: number) => this.#request<LessonDetail>('POST', `/lessons/${part(lessonId)}/restore`, { version });
  heardSeen = (lessonId: string) => this.#request<void>('POST', `/lessons/${part(lessonId)}/heard-seen`, {});
  setLessonTrust = (lessonId: string, trust: string) => this.#request<LessonDetail>('POST', `/lessons/${part(lessonId)}/trust`, { trust });
  promoteLesson = (lessonId: string) => this.#request<void>('POST', `/lessons/${part(lessonId)}/promote`, {});
  removeLesson = (lessonId: string) => this.#request<void>('DELETE', `/lessons/${part(lessonId)}`);
  shelfActivity = (projectId: string, memberId = '') => this.#all<ShelfActivity>(`/projects/${part(projectId)}/shelf/activity?member=${part(memberId)}`);
  topics = (projectId: string) => this.#request<{ items: Array<{ id: string; nameZh: string; nameEn: string; aliases: string[]; paths: string[]; color: string }>; suggestions: Array<{ name: string; uses: number }> }>('GET', `/projects/${part(projectId)}/topics`);
  saveTopic = (projectId: string, input: Record<string, unknown>) => this.#request<unknown>('POST', `/projects/${part(projectId)}/topics`, input);
  removeTopic = (topicId: string) => this.#request<void>('DELETE', `/topics/${part(topicId)}`);
  writtenSince = (memberId: string, since: string) => this.#request<{ lessons: number; scraps: number; wikiBlocks: number }>('GET', `/members/${part(memberId)}/written?since=${part(since)}`);
  shelfDesk = () => this.#all<ShelfDeskLine>('/shelf/desk');
  // The studio shelf.
  studioSnapshot = (lessonId: string) => this.#request<import('../shared/shelf.ts').StudioSnapshot>('GET', `/lessons/${part(lessonId)}/studio-snapshot`);
  placeInStudio = (lessonId: string, reach: 'engine' | 'all') => this.#request<import('../shared/shelf.ts').StudioLessonView>('POST', `/lessons/${part(lessonId)}/studio`, { reach });
  studioLine = (projectId: string) => this.#request<{ count: number; seen: boolean }>('GET', `/projects/${part(projectId)}/studio-line`);
  studioLineSeen = (projectId: string) => this.#request<void>('POST', `/projects/${part(projectId)}/studio-line/seen`, {});
  studioProposals = (projectId: string) => this.#all<import('../shared/shelf.ts').StudioProposal>(`/projects/${part(projectId)}/studio-proposals`);
  studioLessons = (filter: { forProject?: string; originProjectId?: string; kind?: string } = {}) => {
    const query = new URLSearchParams(Object.entries(filter).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')).toString();
    return this.#all<import('../shared/shelf.ts').StudioLessonView>(`/studio-lessons${query ? `?${query}` : ''}`);
  };
  changeStudioLesson = (id: string, change: { reach?: 'engine' | 'all'; state?: 'active' | 'retired'; originChange?: 'follow' | 'keep' }) => this.#request<import('../shared/shelf.ts').StudioLessonView>('PATCH', `/studio-lessons/${part(id)}`, change);
  // The wiki on the Shelf (docs/api/knowledge.md).
  wikiPages = (projectId: string) => this.#all<WikiPageSummary>(`/projects/${part(projectId)}/wiki`);
  createWikiPage = (projectId: string, input: { titleZh: string; titleEn?: string; topicId?: string | null }) => this.#request<WikiPage>('POST', `/projects/${part(projectId)}/wiki`, input);
  wikiPage = (pageId: string) => this.#request<WikiPage>('GET', `/wiki/${part(pageId)}`);
  renameWikiPage = (pageId: string, input: { titleZh?: string; titleEn?: string; topicId?: string | null }) => this.#request<WikiPage>('PATCH', `/wiki/${part(pageId)}`, input);
  removeWikiPage = (pageId: string) => this.#request<void>('DELETE', `/wiki/${part(pageId)}`);
  wikiTimeline = (pageId: string) => this.#all<WikiVersionEntry>(`/wiki/${part(pageId)}/timeline`);
  wikiPageAt = (pageId: string, version: number) => this.#request<WikiPageAt>('GET', `/wiki/${part(pageId)}/versions/${version}`);
  restoreWikiPage = (pageId: string, version: number) => this.#request<WikiPage>('POST', `/wiki/${part(pageId)}/restore`, { version });
  addWikiBlock = (pageId: string, input: { kind: string; content: string; after?: string; sources?: unknown[] }) => this.#request<{ id: string; page: WikiPage }>('POST', `/wiki/${part(pageId)}/blocks`, input);
  askToRecheck = (pageId: string, input: { memberId: string; to: 'quest' | 'drawer' }) => this.#request<{ questId?: string; noteId?: string }>('POST', `/wiki/${part(pageId)}/recheck-request`, input);
  editWikiBlock = (blockId: string, input: { content?: string; kind?: string; sources?: unknown[]; baseVersion: number }) => this.#request<void>('PATCH', `/wiki-blocks/${part(blockId)}`, input);
  moveWikiBlock = (blockId: string, direction: 'up' | 'down') => this.#request<void>('POST', `/wiki-blocks/${part(blockId)}/move`, { direction });
  removeWikiBlock = (blockId: string) => this.#request<void>('DELETE', `/wiki-blocks/${part(blockId)}`);
  wikiBlockHistory = (blockId: string) => this.#all<WikiBlockVersion>(`/wiki-blocks/${part(blockId)}/history`);
  restoreWikiBlock = (blockId: string, version: number) => this.#request<void>('POST', `/wiki-blocks/${part(blockId)}/restore`, { version });
  editingWikiBlock = (blockId: string, still: boolean) => this.#request<void>(still ? 'POST' : 'DELETE', `/wiki-blocks/${part(blockId)}/editing`);
  proposal = (proposalId: string) => this.#request<WikiProposal>('GET', `/proposals/${part(proposalId)}`);
  settleProposal = (proposalId: string, input: { choice: 'keep' | 'theirs' | 'merge'; content?: string }) => this.#request<WikiProposal>('POST', `/proposals/${part(proposalId)}/settle`, input);
  wikiDesk = () => this.#all<WikiDeskLine>('/wiki/desk');
  exportWiki = (projectId: string, folder: string, format: 'markdown' | 'html') => this.#request<{ files: number }>('POST', `/projects/${part(projectId)}/wiki/export`, { folder, format });
  // The lesson map.
  lessonMap = (projectId: string) => this.#request<LessonMapData>('GET', `/projects/${part(projectId)}/lesson-map`);
  meaningMap = (projectId: string) => this.#request<import('../shared/lesson-map-layout.ts').MeaningMapData>('GET', `/projects/${part(projectId)}/lesson-map/meaning`);
  nearestLessons = (projectId: string, lessonId: string) => this.#all<{ id: string; score: number }>(`/projects/${part(projectId)}/lessons/${part(lessonId)}/nearest`);
  keepLessonMapPlaces = (projectId: string, places: LessonMapData['places']) => this.#request<{ kept: number }>('POST', `/projects/${part(projectId)}/lesson-map/places`, places);
  testTools = () => this.#request<{ enabled: boolean }>('GET', '/test-tools');
  // System maps.
  systemMaps = (projectId: string) => this.#all<SystemMapSummary>(`/projects/${part(projectId)}/system-maps`);
  createSystemMap = (projectId: string, name: string) => this.#request<SystemMap>('POST', `/projects/${part(projectId)}/system-maps`, { name });
  systemMap = (mapId: string) => this.#request<SystemMap>('GET', `/system-maps/${part(mapId)}`);
  removeSystemMap = (mapId: string) => this.#request<void>('DELETE', `/system-maps/${part(mapId)}`);
  changeSystemMap = (mapId: string, input: { ops: Array<Record<string, unknown>>; why?: string }) => this.#request<{ version: number; created: Record<string, string>; changeId: string; map: SystemMap }>('POST', `/system-maps/${part(mapId)}/changes`, input);
  systemMapChanges = (mapId: string) => this.#all<SystemMapChange>(`/system-maps/${part(mapId)}/changes`);
  // The whiteboard page: a napkin made there (a scrap in 點子 too, and a card here); where a file dropped on it goes;
  // how many whiteboards hold a card of a reference (the delete question says so).
  newWhiteboardNapkin = (mapId: string, input: { title: string; x: number; y: number }) => this.#request<{ version: number; changeId: string; napkinId: string; map: SystemMap }>('POST', `/system-maps/${part(mapId)}/napkins`, input);
  newOwnWhiteboardNapkin = (projectId: string, title: string) => this.#request<Napkin>('POST', `/projects/${part(projectId)}/whiteboard-napkins`, { title });
  artLanding = (projectId: string) => this.#request<{ board: { id: string; name: string } | null }>('GET', `/projects/${part(projectId)}/art-landing`);
  whiteboardsWithRef = (refId: string) => this.#request<{ count: number }>('GET', `/art-refs/${part(refId)}/whiteboards`);
  revertMapChange = (changeId: string) => this.#request<{ version: number; changeId: string }>('POST', `/map-changes/${part(changeId)}/revert`, {});
  openMapChild = (nodeId: string) => this.#request<{ mapId: string }>('POST', `/map-nodes/${part(nodeId)}/child`, {});
  mapNodeTalk = (nodeId: string) => this.#request<MapNodeTalk>('GET', `/map-nodes/${part(nodeId)}/talk`);
  addMapNodeTalk = (nodeId: string, text: string) => this.#request<MapNodeTalk>('POST', `/map-nodes/${part(nodeId)}/talk`, { text });
  voteMapNode = (nodeId: string, vote: 'for' | 'against' | 'none') => this.#request<MapNodeTalk>('PUT', `/map-nodes/${part(nodeId)}/vote`, { vote });
  removeMapTalk = (talkId: string) => this.#request<void>('DELETE', `/map-talk/${part(talkId)}`);
  makeTopicFromNode = (nodeId: string) => this.#request<{ topicId: string }>('POST', `/map-nodes/${part(nodeId)}/make-topic`, {});
  settleMapProposal = (proposalId: string, choice: 'keep' | 'theirs') => this.#request<void>('POST', `/map-proposals/${part(proposalId)}/settle`, { choice });
  // The napkin.
  createNapkin = (projectId: string, input: { title: string; pileId?: string }) => this.#request<Napkin>('POST', `/projects/${part(projectId)}/napkins`, input);
  napkins = (projectId: string) => this.#all<import('../shared/napkin.ts').NapkinSummary>(`/projects/${part(projectId)}/napkins`);
  napkin = (napkinId: string) => this.#request<Napkin>('GET', `/napkins/${part(napkinId)}`);
  saveNapkin = (napkinId: string, input: { base_revision: number; scene: Napkin['scene']; title?: string }) => this.#request<Napkin>('PUT', `/napkins/${part(napkinId)}`, input);
  putNapkinPicture = (napkinId: string, data: string) => this.#request<void>('PUT', `/napkins/${part(napkinId)}/picture`, { data });
  // A system map grown from a napkin, kept in memory until it is made or dropped.
  growFromNapkin = (napkinId: string, cli: 'claude-code' | 'codex') => this.#request<NapkinGrow>('POST', `/napkins/${part(napkinId)}/grow`, { cli });
  napkinGrow = (growId: string) => this.#request<NapkinGrow>('GET', `/napkin-grows/${part(growId)}`);
  stopNapkinGrow = (growId: string) => this.#request<NapkinGrow>('POST', `/napkin-grows/${part(growId)}/stop`, {});
  buildNapkinGrow = (growId: string) => this.#request<{ mapId: string }>('POST', `/napkin-grows/${part(growId)}/build`, {});
  dropNapkinGrow = (growId: string) => this.#request<void>('DELETE', `/napkin-grows/${part(growId)}`);
  settleNapkinNote = (noteId: string, choice: 'adopted' | 'removed') => this.#request<void>('POST', `/napkin-notes/${part(noteId)}/settle`, { choice });
  openSource = (projectId: string, ref: string) => this.#request<{ file: string; line: number | null }>('POST', `/projects/${part(projectId)}/open-source`, { ref });
  // Round tables.
  roundTables = (projectId: string) => this.#all<RoundTableSummary>(`/projects/${part(projectId)}/round-tables`);
  startRoundTable = (projectId: string, input: Record<string, unknown>) => this.#request<RoundTable>('POST', `/projects/${part(projectId)}/round-tables`, input);
  roundTable = (tableId: string) => this.#request<RoundTable>('GET', `/round-tables/${part(tableId)}`);
  chimeIn = (tableId: string, input: { text: string; seatId?: string }) => this.#request<void>('POST', `/round-tables/${part(tableId)}/chime`, input);
  wrapUpRoundTable = (tableId: string) => this.#request<unknown>('POST', `/round-tables/${part(tableId)}/wrap-up`, {});
  takeFromRoundTable = (tableId: string, input: Record<string, unknown>) => this.#request<{ to: string; id: string }>('POST', `/round-tables/${part(tableId)}/take`, input);
  roundTableNext = (tableId: string, all: boolean) => this.#request<unknown>('POST', `/round-tables/${part(tableId)}/next`, { all });
  markRoundTablePoint = (tableId: string, pointId: string, change: { pin?: string; vote?: string }) => this.#request<void>('POST', `/round-tables/${part(tableId)}/points/${part(pointId)}`, change);
  closeRoundTable = (tableId: string, input: Record<string, unknown>) => this.#request<{ slips: number; quests: number; wikiPageId: string | null }>('POST', `/round-tables/${part(tableId)}/close`, input);
  answerTableSlip = (id: string, take: boolean) => this.#request<void>('POST', `/round-table-slips/${part(id)}`, { take });
  answerWriteUp = (id: string, write: boolean) => this.#request<void>('POST', `/write-ups/${part(id)}`, { write });
  // The decision wall.
  decisions = (projectId: string) => this.#all<import('../shared/api-types.ts').DecisionEntry>(`/projects/${part(projectId)}/decisions`);
  overturnDecision = (entryId: string, text: string, why: string) => this.#request<{ slipId: string }>('POST', `/decisions/${part(entryId)}/overturn`, { text, why });
  answerOverturnSlip = (id: string, take: boolean) => this.#request<void>('POST', `/overturn-slips/${part(id)}`, { take });
  // The assistant's triage (own ideas 2.2). "I'm away for a while".
  awayState = () => this.#request<import('../shared/api-types.ts').AwayState>('GET', '/away');
  startAway = (input: { until: string; quietKinds: string[]; quietMembers: string[]; tableLimit: number }) => this.#request<import('../shared/api-types.ts').AwayState>('POST', '/away', input);
  changeAway = (input: { until?: string; quietKinds?: string[]; quietMembers?: string[]; tableLimit?: number }) => this.#request<import('../shared/api-types.ts').AwayState>('PATCH', '/away', input);
  awayBack = () => this.#request<import('../shared/api-types.ts').AwayState>('POST', '/away/back');
  awayReport = (spellId: string) => this.#request<import('../shared/api-types.ts').AwayReport>('GET', `/away/${part(spellId)}/report`);
  awaySeen = (spellId: string) => this.#request<import('../shared/api-types.ts').AwayState>('POST', `/away/${part(spellId)}/seen`);
  // YOLO.
  yoloState = () => this.#request<import('../shared/api-types.ts').YoloState>('GET', '/yolo');
  startYolo = (length: import('../shared/api-types.ts').YoloLength) => this.#request<import('../shared/api-types.ts').YoloState>('POST', '/yolo', { length });
  stopYolo = () => this.#request<import('../shared/api-types.ts').YoloState>('DELETE', '/yolo');
  yoloSeen = () => this.#request<import('../shared/api-types.ts').YoloState>('POST', '/yolo/seen');
  // Service members.
  listServices = (projectId: string) => this.#all<import('../shared/api-types.ts').ServiceMember>(`/projects/${part(projectId)}/services`);
  addService = (projectId: string, input: Record<string, unknown>) => this.#request<import('../shared/api-types.ts').ServiceMember>('POST', `/projects/${part(projectId)}/services`, input);
  changeService = (serviceId: string, input: Record<string, unknown>) => this.#request<import('../shared/api-types.ts').ServiceMember>('PATCH', `/services/${part(serviceId)}`, input);
  removeService = (serviceId: string) => this.#request<void>('DELETE', `/services/${part(serviceId)}`);
  serviceMoney = (serviceId: string) => this.#request<import('../shared/api-types.ts').ServiceMoney>('GET', `/services/${part(serviceId)}/money`);
  serviceCalls = (serviceId: string) => this.#all<import('../shared/api-types.ts').ServiceCall>(`/services/${part(serviceId)}/calls`);
  serviceWaiting = () => this.#all<import('../shared/api-types.ts').ServiceCall>('/services/waiting');
  draftServiceCall = (serviceId: string, input: { title?: string; text: string; pictures: string[]; questId?: string }) => this.#request<import('../shared/api-types.ts').ServiceCall>('POST', `/services/${part(serviceId)}/calls`, input);
  changeServiceCall = (callId: string, input: { title?: string; text: string; pictures: string[] }) => this.#request<import('../shared/api-types.ts').ServiceCall>('PATCH', `/service-calls/${part(callId)}`, input);
  dropServiceCall = (callId: string) => this.#request<void>('POST', `/service-calls/${part(callId)}/drop`);
  sendServiceCall = (callId: string) => this.#request<import('../shared/api-types.ts').ServiceCall>('POST', `/service-calls/${part(callId)}/send`);
  acceptServiceCall = (callId: string, input: { folder?: string; replace?: boolean }) => this.#request<import('../shared/api-types.ts').ServiceCall>('POST', `/service-calls/${part(callId)}/accept`, input);
  sendBackServiceCall = (callId: string) => this.#request<import('../shared/api-types.ts').ServiceCall>('POST', `/service-calls/${part(callId)}/send-back`);
  againServiceCall = (callId: string) => this.#request<import('../shared/api-types.ts').ServiceCall>('POST', `/service-calls/${part(callId)}/again`);
  // Asset orders: work a service member does by hand.
  assetOrders = (serviceId: string) => this.#all<import('../shared/asset-orders.ts').AssetOrder>(`/services/${part(serviceId)}/asset-orders`);
  assetDefaults = (serviceId: string) => this.#request<import('../shared/asset-orders.ts').AssetDefaults>('GET', `/services/${part(serviceId)}/asset-defaults`);
  assetWaiting = () => this.#all<import('../shared/asset-orders.ts').AssetOrder>('/asset-orders/waiting');
  writeAssetOrder = (serviceId: string, input: Record<string, unknown>) => this.#request<import('../shared/asset-orders.ts').AssetOrder>('POST', `/services/${part(serviceId)}/asset-orders`, input);
  changeAssetOrder = (orderId: string, input: Record<string, unknown>) => this.#request<import('../shared/asset-orders.ts').AssetOrder>('PATCH', `/asset-orders/${part(orderId)}`, input);
  dropAssetOrder = (orderId: string) => this.#request<void>('POST', `/asset-orders/${part(orderId)}/drop`);
  // Through a service's official API: its key (in only), limits and balance; sending, and an order nobody knows arrived.
  serviceAccount = (serviceId: string) => this.#request<import('../shared/asset-orders.ts').ServiceAccount>('GET', `/services/${part(serviceId)}/account`);
  setServiceKey = (serviceId: string, key: string) => this.#request<import('../shared/asset-orders.ts').ServiceAccount>('PUT', `/services/${part(serviceId)}/key`, { key });
  removeServiceKey = (serviceId: string) => this.#request<import('../shared/asset-orders.ts').ServiceAccount>('DELETE', `/services/${part(serviceId)}/key`);
  setServiceLimits = (serviceId: string, limits: { each: number | null; month: number | null }) => this.#request<import('../shared/asset-orders.ts').ServiceAccount>('PUT', `/services/${part(serviceId)}/limits`, limits);
  serviceBalance = (serviceId: string) => this.#request<{ amount: number | null; unit: string }>('POST', `/services/${part(serviceId)}/balance`);
  sendAssetOrder = (orderId: string, seen: number) => this.#request<import('../shared/asset-orders.ts').AssetOrder>('POST', `/asset-orders/${part(orderId)}/send`, { seen });
  assetCharges = async (orderId: string) => (await this.#request<{ items: import('../shared/asset-orders.ts').AssetCharge[] }>('POST', `/asset-orders/${part(orderId)}/charges`)).items;
  assetArrived = (orderId: string, taskId: string) => this.#request<import('../shared/asset-orders.ts').AssetOrder>('POST', `/asset-orders/${part(orderId)}/arrived`, { taskId });
  assetOrderAct = (orderId: string, action: 'start' | 'that-is-all' | 'not-yet' | 'allow-more' | 'ask-again' | 'again' | 'not-arrived') => this.#request<import('../shared/asset-orders.ts').AssetOrder>('POST', `/asset-orders/${part(orderId)}/${action}`);
  acceptAssetOrder = (orderId: string, input: Record<string, unknown>) => this.#request<import('../shared/asset-orders.ts').AssetOrder & Pick<import('../shared/lessons-from-work.ts').TakenIn, 'keptLessons' | 'notKept'>>('POST', `/asset-orders/${part(orderId)}/accept`, input);
  sendBackAssetOrder = (orderId: string, input: Record<string, unknown>) => this.#request<import('../shared/asset-orders.ts').AssetOrder & Pick<import('../shared/lessons-from-work.ts').SentBack, 'keptLesson' | 'lessonRefused'>>('POST', `/asset-orders/${part(orderId)}/send-back`, input);
  setAssetCost = (orderId: string, cost: import('../shared/asset-orders.ts').TypedCost) => this.#request<import('../shared/asset-orders.ts').AssetOrder>('PATCH', `/asset-orders/${part(orderId)}/cost`, { cost });
  questAssetOrder = (questId: string) => this.#request<{ order: import('../shared/asset-orders.ts').AssetOrder | null }>('GET', `/quests/${part(questId)}/asset-order`);
  questAssetOrigins = (questId: string) => this.#all<import('../shared/asset-orders.ts').AssetOrigin>(`/quests/${part(questId)}/asset-origins`);
  projectAssetOrigins = (projectId: string) => this.#all<import('../shared/asset-orders.ts').AssetOrigin>(`/projects/${part(projectId)}/asset-origins`);
  changeAssetOrigin = (originId: string, facts: Record<string, unknown>) => this.#request<import('../shared/asset-orders.ts').AssetOrigin>('PATCH', `/asset-origins/${part(originId)}`, facts);
  assetStrays = (projectId: string) => this.#all<import('../shared/asset-orders.ts').InboxStray>(`/projects/${part(projectId)}/asset-strays`);
  giveAssetStray = (projectId: string, key: string, orderId: string) => this.#request<void>('POST', `/projects/${part(projectId)}/asset-strays/give`, { key, orderId });
  /** The missing picture, as it was pasted or chosen. */
  async addAssetPicture(orderId: string, picture: Blob): Promise<void> {
    const response = await fetch(`${this.#access.baseUrl}/asset-orders/${part(orderId)}/picture`, { method: 'POST', headers: { Authorization: `Bearer ${this.#access.token}`, 'Content-Type': 'application/octet-stream' }, body: picture });
    if (response.ok) return;
    const { code, message, details } = (await response.json()) as ErrorResponse;
    throw new ApiCallError(response.status, code, message, details);
  }
  /** A picture of an order as an object URL: one that came in (by its file ID), or a reference (by its place). The caller revokes it. */
  async assetPictureUrl(orderId: string, which: { file: string } | { reference: number }): Promise<string> {
    const tail = 'file' in which ? `files/${part(which.file)}` : `references/${which.reference}`;
    const response = await fetch(`${this.#access.baseUrl}/asset-orders/${part(orderId)}/${tail}`, { headers: { Authorization: `Bearer ${this.#access.token}` } });
    if (!response.ok) throw new ApiCallError(response.status, 'picture_not_found', 'No such picture.');
    return URL.createObjectURL(await response.blob());
  }
  /** A model that came in, to be drawn (ModelPreview.tsx). */
  async assetModel(orderId: string, fileId: string): Promise<ArrayBuffer> {
    const response = await fetch(`${this.#access.baseUrl}/asset-orders/${part(orderId)}/models/${part(fileId)}`, { headers: { Authorization: `Bearer ${this.#access.token}` } });
    if (!response.ok) throw new ApiCallError(response.status, 'asset_file_not_found', 'No such model.');
    return response.arrayBuffer();
  }
  triageReady = (projectId: string) => this.#request<import('../shared/api-types.ts').TriageReady>('GET', `/projects/${part(projectId)}/triage`);
  setTriageSlipsFirst = (projectId: string, slipsFirst: boolean) => this.#request<import('../shared/api-types.ts').TriageReady>('PUT', `/projects/${part(projectId)}/triage`, { slipsFirst });
  askTriage = (source: 'slip' | 'scrap', ref: string) => this.#request<import('../shared/api-types.ts').TriageMatter>('POST', '/triage', { source, ref });
  takeTriage = (matterId: string, rule?: string) => this.#request<import('../shared/api-types.ts').TriageMatter>('POST', `/triage/${part(matterId)}/take`, rule === undefined ? {} : { rule });
  leaveTriage = (matterId: string) => this.#request<import('../shared/api-types.ts').TriageMatter>('POST', `/triage/${part(matterId)}/leave`);
  getTriage = (matterId: string) => this.#request<import('../shared/api-types.ts').TriageMatter>('GET', `/triage/${part(matterId)}`);
  withdrawTriage = (matterId: string) => this.#request<import('../shared/api-types.ts').TriageMatter>('POST', `/triage/${part(matterId)}/withdraw`);
  rejudgeTriage = (matterId: string, why: string) => this.#request<import('../shared/api-types.ts').TriageMatter>('POST', `/triage/${part(matterId)}/rejudge`, { why });
  triageOpened = (matterId: string, tableId: string) => this.#request<import('../shared/api-types.ts').TriageMatter>('POST', `/triage/${part(matterId)}/opened`, { tableId });
  // Carry-over notes (own ideas 2.4).
  carryOver = (memberId: string) => this.#request<import('../shared/api-types.ts').CarryOverStatus>('GET', `/members/${part(memberId)}/carry-over`);
  askCarryOver = (memberId: string) => this.#request<import('../shared/api-types.ts').CarryOverNote>('POST', `/members/${part(memberId)}/carry-over/ask`);
  declineCarryOver = (memberId: string) => this.#request<void>('POST', `/members/${part(memberId)}/carry-over/decline`);
  editCarryOver = (noteId: string, parts: Partial<import('../shared/api-types.ts').CarryOverParts>) => this.#request<import('../shared/api-types.ts').CarryOverNote>('PATCH', `/carry-over/${part(noteId)}`, parts);
  askCarryOverAgain = (noteId: string, why: string) => this.#request<import('../shared/api-types.ts').CarryOverNote>('POST', `/carry-over/${part(noteId)}/ask-again`, { why });
  stopWaitingForCarryOver = (noteId: string) => this.#request<void>('POST', `/carry-over/${part(noteId)}/stop-waiting`);
  carryOverFirstMessage = (noteId: string) => this.#request<{ text: string }>('GET', `/carry-over/${part(noteId)}/first-message`);
  carryOverHanded = (noteId: string, sessionId: string, taken: boolean) => this.#request<import('../shared/api-types.ts').CarryOverNote>('POST', `/carry-over/${part(noteId)}/handed`, { sessionId, taken });
  questCarryOver = (questId: string) => this.#all<import('../shared/api-types.ts').CarryOverNote>(`/quests/${part(questId)}/carry-over`);
  dropQuest = (questId: string, reason: string) => this.#request<Quest>('POST', `/quests/${part(questId)}/drop`, { reason });
  finishOwnQuest = (questId: string) => this.#request<Quest>('POST', `/quests/${part(questId)}/finish`, {});
  roundTableSeen = (tableId: string) => this.#request<void>('POST', `/round-tables/${part(tableId)}/seen`, {});
  toolsBlockedSeen = (sessionId: string) => this.#request<void>('POST', `/sessions/${part(sessionId)}/tools-blocked/seen`, {});
  latestTidy = (projectId: string) => this.#request<{ latest: TidyProposal | null }>('GET', `/projects/${part(projectId)}/tidy`).then((answer) => answer.latest);
  startTidy = (projectId: string, input: Record<string, unknown>) => this.#request<TidyProposal>('POST', `/projects/${part(projectId)}/tidy`, input);
  applyTidy = (proposalId: string, items: number[]) => this.#request<TidyProposal>('POST', `/tidy/${part(proposalId)}/apply`, { items });
  undoTidy = (proposalId: string) => this.#request<TidyProposal>('POST', `/tidy/${part(proposalId)}/undo`, {});
  tidySeen = (proposalId: string) => this.#request<void>('POST', `/tidy/${part(proposalId)}/seen`, {});
  updateState = () => this.#request<UpdateState>('GET', '/update');
  /** Goes on by itself; "update.changed" says how it went. */
  checkUpdate = () => this.#request<UpdateState>('POST', '/update/check');
  updateTold = (version: string) => this.#request<{ first: boolean }>('POST', '/update/told', { version });
  downloadUpdate = (version: string) => this.#request<UpdateState>('POST', '/update/download', { version });
  updateLater = (version: string) => this.#request<UpdateState>('POST', '/update/later', { version });
  dismissUpdate = () => this.#request<unknown>('POST', '/update/dismiss');

  // ---- own tools -----------------------------------------------------------------------
  getEngine = (projectId: string) => this.#request<EngineView>('GET', `/projects/${part(projectId)}/engine`);
  checkEngine = (projectId: string) => this.#request<EngineView>('POST', `/projects/${part(projectId)}/engine/check`, {});
  connectEngine = (projectId: string, seen: string) => this.#request<EngineView>('POST', `/projects/${part(projectId)}/engine/connect`, { seen });
  reconnectEngine = (projectId: string) => this.#request<EngineView>('POST', `/projects/${part(projectId)}/engine/reconnect`, {});
  disconnectEngine = (projectId: string) => this.#request<unknown>('DELETE', `/projects/${part(projectId)}/engine`);
  setEngineRoles = (projectId: string, roles: string[]) => this.#request<EngineView>('PUT', `/projects/${part(projectId)}/engine/roles`, { roles });
  lookedAtEngineTools = (projectId: string, tools: EngineView['changedTools']) => this.#request<EngineView>('POST', `/projects/${part(projectId)}/engine/tools/looked`, { tools });
  takeEngineBack = (projectId: string) => this.#request<EngineView>('POST', `/projects/${part(projectId)}/engine/take-back`, {});
  enginesNow = () => this.#request<EngineNow>('GET', '/engines/now');
  listOwnTools = (projectId?: string) => this.#all<OwnServerView>(projectId ? `/own-tools?projectId=${encodeURIComponent(projectId)}` : '/own-tools');
  /** Registrations in the project's files that were not taken in, and why. */
  refusedOwnTools = (projectId: string) => this.#all<{ projectId: string; file: string; name: string; reason: string }>(`/own-tools/refused?projectId=${encodeURIComponent(projectId)}`);
  listOwnToolSecrets =() => this.#all<{ name: string; last4: string; updatedAt: string }>('/own-tools/secrets');
  setOwnToolSecret = (name: string, value: string) => this.#request<{ name: string; last4: string }>('PUT', `/own-tools/secrets/${encodeURIComponent(name)}`, { value });
  registerOwnTool = (input: Record<string, unknown>) => this.#request<OwnServerView>('POST', '/own-tools', input);
  removeOwnTool = (id: string) => this.#request<unknown>('DELETE', `/own-tools/${id}`);
  tryOwnTool = (id: string) => this.#request<OwnServerView>('POST', `/own-tools/${id}/try`);
  reconnectOwnTool = (id: string) => this.#request<OwnServerView>('POST', `/own-tools/${id}/reconnect`);
  recallOwnTool = (id: string) => this.#request<OwnServerView>('POST', `/own-tools/${id}/recall`);
  confirmOwnTool = (id: string, seen: string) => this.#request<OwnServerView>('POST', `/own-tools/${id}/confirm`, { seen });
  /** `seen`: the definition the page showed when the mark was given. */
  markOwnTool = (id: string, tool: string, mark: string, seen: string) => this.#request<OwnServerView>('PUT', `/own-tools/${id}/tools/${encodeURIComponent(tool)}`, { mark, seen });
  ownToolFaults = (projectId?: string) => this.#all<{ server: OwnServerView; members: Array<{ id: string; name: string }> }>(projectId ? `/own-tools/faults?projectId=${encodeURIComponent(projectId)}` : '/own-tools/faults');
  listOwnToolGrants = (projectId: string) => this.#all<OwnGrantView>(`/projects/${projectId}/own-tool-grants`);
  issueOwnTool = (projectId: string, input: Record<string, unknown>) => this.#request<unknown>('POST', `/projects/${projectId}/own-tool-grants`, input);
  recallOwnToolGrant = (projectId: string, grant: OwnGrantView) =>
    this.#request<unknown>('DELETE', `/projects/${projectId}/own-tool-grants?serverId=${grant.serverId}&target=${grant.target}${grant.targetId ? `&targetId=${grant.targetId}` : ''}`);
  listSkillCards = (projectId?: string) => this.#all<SkillCardView>(projectId ? `/skill-cards?projectId=${encodeURIComponent(projectId)}` : '/skill-cards');
  getSkillCard = (id: string) => this.#request<SkillCardDetail>('GET', `/skill-cards/${part(id)}`);
  saveSkillCard = (input: { layer: 'project' | 'personal'; projectId?: string; inProject?: boolean; text: string }) => this.#request<SkillCardView>('POST', '/skill-cards', input);
  draftSkillCard = (input: { projectId: string; lessonIds: string[]; name: string }) => this.#request<SkillCardView>('POST', '/skill-cards/draft', input);
  readSkillEnclosure = (id: string, name: string) => this.#request<{ name: string; encoding: 'utf8' | 'base64'; data: string; length: number }>('GET', `/skill-cards/${part(id)}/enclosure?name=${encodeURIComponent(name)}`);
  confirmSkillCard = (id: string, seen: string) => this.#request<SkillCardView>('POST', `/skill-cards/${part(id)}/confirm`, { seen });
  setSkillCardStatus = (id: string, status: 'draft' | 'published' | 'retired') => this.#request<SkillCardView>('PUT', `/skill-cards/${part(id)}/status`, { status });
  copySkillCard = (id: string, projectId: string) => this.#request<SkillCardView>('POST', `/skill-cards/${part(id)}/copy`, { projectId });
  listSkillMounts = (projectId: string) => this.#all<SkillMountView>(`/projects/${part(projectId)}/skill-mounts`);
  mountSkillCard = (projectId: string, input: { code: string; target: 'role' | 'member'; targetId: string; take: boolean }) => this.#request<unknown>('POST', `/projects/${part(projectId)}/skill-mounts`, input);
  unmountSkillCard = (id: string) => this.#request<unknown>('DELETE', `/skill-mounts/${part(id)}`);
  listSkillOpens = (memberId: string) => this.#all<SkillOpenView>(`/members/${part(memberId)}/skill-opens`);
  listSkillProposals = (projectId: string) => this.#all<SkillProposalView>(`/projects/${part(projectId)}/skill-proposals`);
  stampSkillProposal = (id: string) => this.#request<SkillCardView>('POST', `/skill-proposals/${part(id)}/stamp`);
  declineSkillProposal = (id: string) => this.#request<unknown>('POST', `/skill-proposals/${part(id)}/decline`);
  listCheckRecipes = (projectId: string) => this.#all<CheckRecipeView>(`/projects/${part(projectId)}/check-recipes`);
  registerCheckRecipe = (projectId: string, input: CheckRecipeInput) => this.#request<CheckRecipeView>('POST', `/projects/${part(projectId)}/check-recipes`, input);
  updateCheckRecipe = (id: string, input: CheckRecipeInput) => this.#request<CheckRecipeView>('PUT', `/check-recipes/${part(id)}`, input);
  approveCheckRecipe = (id: string, seen: string) => this.#request<CheckRecipeView>('POST', `/check-recipes/${part(id)}/approve`, { seen });
  removeCheckRecipe = (id: string) => this.#request<unknown>('DELETE', `/check-recipes/${part(id)}`);
  listProofs = (projectId: string) => this.#all<ProofSlipView>(`/projects/${part(projectId)}/proofs`);
  proofDesk = () => this.#all<ProofSlipView>('/proofs/desk');
  proofExhibit = (id: string) => this.#request<{ text: string }>('GET', `/proof-exhibits/${part(id)}`);
  sendForProof = (memberId: string, items: Array<{ description: string; kind: ProofItemKind; expected: string; recipe?: string }>) => this.#request<ProofSlipView>('POST', `/members/${part(memberId)}/proofs`, { items });
  ruleProofItem = (slipId: string, n: number, ruling: 'passed' | 'failed' | 'waived', reason?: string) => this.#request<ProofSlipView>('POST', `/proofs/${part(slipId)}/items/${n}/rule`, { ruling, ...(reason ? { reason } : {}) });
  seatPlan = (slipId: string) => this.#request<{ cli: CliId | null; sameVendor: boolean; seats: number }>('GET', `/proofs/${part(slipId)}/seat-plan`);
  openJudgingSeat = (slipId: string) => this.#request<ProofSlipView>('POST', `/proofs/${part(slipId)}/seat`);
  applyUpdate = (confirmed: boolean) => this.#request<{ needsConfirm: true; running: number } | { applying: true }>('POST', '/update/apply', { confirmed });
  latestFold = (projectId: string) => this.#request<{ latest: FoldProposal | null }>('GET', `/projects/${part(projectId)}/folds`).then((answer) => answer.latest);
  fold = (proposalId: string) => this.#request<FoldProposal>('GET', `/folds/${part(proposalId)}`);
  startFold = (projectId: string, input: { lessonIds: string[]; cli: string }) => this.#request<FoldProposal>('POST', `/projects/${part(projectId)}/folds`, input);
  applyFold = (proposalId: string, groups: Array<{ index: number; claim: string; detail: string }>) => this.#request<FoldProposal>('POST', `/folds/${part(proposalId)}/apply`, { groups });
  dismissFold = (proposalId: string) => this.#request<FoldProposal>('POST', `/folds/${part(proposalId)}/dismiss`, {});
  undoFold = (proposalId: string) => this.#request<FoldProposal>('POST', `/folds/${part(proposalId)}/undo`, {});
  foldSeen = (proposalId: string) => this.#request<void>('POST', `/folds/${part(proposalId)}/seen`, {});
  systemMapDesk = () => this.#all<{ projectId: string; count: number; mapId: string }>('/system-maps/desk');
  graph = (projectId: string, relayout = false, code: string[] | null = null) => {
    const query = new URLSearchParams();
    if (relayout) query.set('relayout', '1');
    if (code) query.set('code', '1');
    for (const folder of code ?? []) query.append('open', folder);
    return this.#request<KnowledgeGraph>('GET', `/projects/${part(projectId)}/graph?${query}`);
  };
  codeMap = (projectId: string) => this.#request<{ state: 'reading' | 'ready' | 'failed'; left: number; files: number }>('GET', `/projects/${part(projectId)}/code-map`);
  stopCodeMap = (projectId: string) => this.#request<void>('DELETE', `/projects/${part(projectId)}/code-map`);
  seedTestLessons = (projectId: string, count: number) => this.#request<{ added: number }>('POST', `/projects/${part(projectId)}/lesson-map/test-lessons`, { count });
  digestSeen = (projectId: string) => this.#request<void>('POST', `/projects/${part(projectId)}/shelf/digest-seen`, {});
  confirmNewLessons = (projectId: string) => this.#request<{ confirmed: number }>('POST', `/projects/${part(projectId)}/shelf/confirm-new`, {});
  teamNoteStart = (projectId: string) =>
    this.#request<{ draft: { done: string; stuck: string; back: string; items: Array<{ status: string; branch: string; commit: string; mark: string }>; memberName?: string }; fromMember: boolean }>('GET', `/projects/${part(projectId)}/team/notes/start`);
  teamBrief = (projectId: string) => this.#request<{ text: string }>('GET', `/projects/${part(projectId)}/team/brief`);
  deskAction = (itemId: string, action: 'let-through' | 'keep' | 'reply' | 'accept' | 'send-back' | 'restate' | 'dismiss', body: Record<string, unknown> = {}) =>
    this.#request<unknown>('POST', `/desk/${part(itemId)}/${action}`, body);
  // Lessons kept from the work (docs/api/knowledge.md).
  usedLessons = (questId: string) => this.#all<import('../shared/lessons-from-work.ts').UsedLesson>(`/quests/${part(questId)}/used-lessons`);
  questFindings = (questId: string) => this.#all<import('../shared/lessons-from-work.ts').QuestFinding>(`/quests/${part(questId)}/findings`);
  questEstimates = (questId: string) => this.#all<import('../shared/lessons-from-work.ts').QuestEstimate>(`/quests/${part(questId)}/estimates`);
  addEstimateActual = (estimateId: string, value: number, how = '') => this.#request<import('../shared/lessons-from-work.ts').QuestEstimate>('POST', `/estimates/${part(estimateId)}/actuals`, { value, how });
  estimateGaps = () => this.#all<import('../shared/lessons-from-work.ts').EstimateGap>('/estimate-gaps');
  keepEstimateGap = (estimateId: string) => this.#request<{ lessonId: string; claim: string }>('POST', `/estimate-gaps/${part(estimateId)}/keep`, {});
  dismissEstimateGap = (estimateId: string) => this.#request<void>('POST', `/estimate-gaps/${part(estimateId)}/dismiss`, {});
  // Goals and simulations.
  numbers = (projectId: string) => this.#request<Sim.NumbersPage>('GET', `/projects/${part(projectId)}/numbers`);
  addGoal = (projectId: string, goal: Sim.GoalInput) => this.#request<Sim.NumberGoal>('POST', `/projects/${part(projectId)}/number-goals`, goal);
  changeGoal = (goalId: string, goal: Sim.GoalInput) => this.#request<Sim.NumberGoal>('PATCH', `/number-goals/${part(goalId)}`, goal);
  removeGoal = (goalId: string) => this.#request<void>('DELETE', `/number-goals/${part(goalId)}`);
  restoreGoal = (goalId: string) => this.#request<Sim.NumberGoal>('POST', `/number-goals/${part(goalId)}/restore`, {});
  addGoalActual = (goalId: string, value: number, how: string) => this.#request<unknown>('POST', `/number-goals/${part(goalId)}/actuals`, { value, how });
  runSimulation = (projectId: string, input: { script?: string; example?: boolean; base?: string; change?: Record<string, number>; goals?: Record<string, string | null>; forGoal?: string }) =>
    this.#request<{ run: Sim.SimRun; compare: Sim.SimCompare | null; goalsRefused: Array<{ output: string; reason: string }> }>('POST', `/projects/${part(projectId)}/simulation-runs`, input);
  compareRuns = (from: string, to: string) => this.#request<Sim.SimCompare>('GET', `/simulation-runs/${part(to)}/compare?from=${part(from)}`);
  runSourceDiff = (from: string, to: string) => this.#all<{ op: 'same' | 'add' | 'del'; line: string }>(`/simulation-runs/${part(to)}/source-diff?from=${part(from)}`);
  recheckRun = (runId: string) => this.#request<Sim.Recheck>('POST', `/simulation-runs/${part(runId)}/recheck`, {});
  questSimulations = (questId: string) => this.#request<Sim.QuestSimulations>('GET', `/quests/${part(questId)}/simulations`);
  playNote = (projectId: string, text: string, questId: string | null) => this.#request<{ lessonId: string; questId: string | null }>('POST', `/projects/${part(projectId)}/play-notes`, questId ? { text, questId } : { text });
  listNotes = () => this.#all<DrawerNote>('/drawer');
  addNote = (note: { text: string; memberId?: string; projectId?: string; remindAt?: string; parse?: boolean }) => this.#request<DrawerNote>('POST', '/drawer', note);
  noteAction = (noteId: string, action: 'keep' | 'toss' | 'give', body: Record<string, unknown> = {}) => this.#request<unknown>('POST', `/drawer/${part(noteId)}/${action}`, body);
  /** Development: the member tools, and calling one by hand as a member. */
  listTools = () => this.#all<string>('/tools');
  callTool = (memberId: string, name: string, args: Record<string, unknown>) => this.#request<{ ok: boolean; result: unknown }>('POST', `/members/${part(memberId)}/tools/${part(name)}`, args);

  // ---- settings ----------------------------------------------------------------------------
  /** `scope`: "global", "project:<id>" or "member:<id>". */
  listSettings = (scope: string) => this.#all<SettingEntry>(`/settings?scope=${part(scope)}`);
  /** Settings that were in the file but are no longer allowed, so not used (said once on the settings page). */
  listSetAsideSettings = () => this.#all<{ key: SettingKey; value: string }>('/settings/set-aside');
  /** A null value removes the scope's own value, so it inherits again. */
  updateSettings = (scope: string, values: Partial<Record<SettingKey, SettingValue | null>>) =>
    this.#request<ListResponse<SettingEntry>>('PATCH', `/settings?scope=${part(scope)}`, { values });
  resetSettings = () => this.#request<ListResponse<SettingEntry>>('DELETE', '/settings');
  exportSettings = () => this.#request<{ text: string }>('GET', '/settings/export');
  importSettings = (text: string) => this.#request<ListResponse<SettingEntry>>('POST', '/settings/import', { text });

  // ---- the message box ---------------------------------------------------------------------
  getDraft = (memberId: string) => this.#request<Draft>('GET', `/members/${part(memberId)}/draft`);
  saveDraft = (memberId: string, draft: Draft) => this.#request<Draft>('PUT', `/members/${part(memberId)}/draft`, draft);
  /** Sends now. Refused with "member_working" while the member is in the middle of a turn. */
  sendMessage = (memberId: string, message: Pick<Draft, 'text' | 'images'>) =>
    this.#request<void>('POST', `/members/${part(memberId)}/messages`, message);
  /** `dataUrl` is a data: URL of a PNG, JPEG, WebP or GIF. */
  uploadImage = (memberId: string, name: string, dataUrl: string) => {
    const [header = '', data = ''] = dataUrl.split(',');
    const mediaType = /^data:([^;]+)/.exec(header)?.[1] ?? '';
    return this.#request<MessageImage>('POST', `/members/${part(memberId)}/images`, { name, mediaType, data });
  };
  // Art references, first version.
  artBoards = (projectId: string) => this.#request<{ boards: import('./art/types.ts').ArtBoard[] }>('GET', `/projects/${part(projectId)}/art-boards`);
  createArtBoard = (projectId: string, name: string, inProject?: boolean) => this.#request<import('./art/types.ts').ArtBoard>('POST', `/projects/${part(projectId)}/art-boards`, { name, ...(inProject === undefined ? {} : { inProject }) });
  artBoard = (boardId: string, opened = false) => this.#request<import('./art/types.ts').ArtBoardView>('GET', `/art-boards/${part(boardId)}${opened ? '?opened=1' : ''}`);
  // Fourth version, part two: the whiteboard.
  artBoardScene = (boardId: string) => this.#request<import('./art/types.ts').BoardScene>('GET', `/art-boards/${part(boardId)}/scene`);
  saveArtBoardScene = (boardId: string, body: { base_revision: number; elements: unknown[]; appState: Record<string, unknown> }) => this.#request<{ revision: number; dropped: number; moved: Array<{ refId: string; directionId: string | null }> }>('PUT', `/art-boards/${part(boardId)}/scene`, body);
  setArtBoardView = (boardId: string, body: { view?: 'cards' | 'board'; boardIntroSeen?: boolean }) => this.#request<import('./art/types.ts').ArtBoard>('PUT', `/art-boards/${part(boardId)}/view`, body);
  removeArtDirection = (directionId: string) => this.#request<{ directionId: string; letter: string; refIds: string[]; wasChosen: boolean }>('POST', `/art-directions/${part(directionId)}/remove`);
  restoreArtDirection = (directionId: string, body: { refIds: string[]; wasChosen: boolean }) => this.#request<{ id: string; letter: string }>('POST', `/art-directions/${part(directionId)}/restore`, body);
  settleArtBoardNote = (noteId: string, boardId: string, choice: 'taken' | 'refused') => this.#request<void>('POST', `/art-board-notes/${part(noteId)}/settle`, { boardId, choice });
  addArtDirection = (boardId: string) => this.#request<{ id: string; letter: string }>('POST', `/art-boards/${part(boardId)}/directions`);
  addArtFile = (boardId: string, path: string, paste = false) => this.#request<import('./art/types.ts').ArtRef>('POST', `/art-boards/${part(boardId)}/refs`, paste ? { path, paste } : { path });
  /** Fourth version (2.1): one pasted picture as it is, what the clipboard said about it in the LUDYN-Paste header. */
  async pasteArtPicture(boardId: string, picture: Blob, facts: { typeName: string; page: string | null; picture: string | null; title: string | null; index: number; count: number }): Promise<import('./art/types.ts').ArtRef> {
    const header = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(facts)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const response = await fetch(`${this.#access.baseUrl}/art-boards/${part(boardId)}/paste`, { method: 'POST', headers: { Authorization: `Bearer ${this.#access.token}`, 'Content-Type': 'application/octet-stream', 'LUDYN-Paste': header }, body: picture });
    const payload: unknown = await response.json();
    if (!response.ok) {
      const { code, message, details } = payload as ErrorResponse;
      throw new ApiCallError(response.status, code, message, details);
    }
    return payload as import('./art/types.ts').ArtRef;
  }
  addArtSource = (refId: string, url: string) => this.#request<import('./art/types.ts').ArtRef>('POST', `/art-refs/${part(refId)}/source`, { url });
  setArtMarks = (refId: string, marks: import('../shared/art-marks.ts').ArtMark[], baseRevision: number) => this.#request<import('./art/types.ts').ArtRef>('PUT', `/art-refs/${part(refId)}/marks`, { marks, base_revision: baseRevision });
  addArtLink = (boardId: string, url: string) => this.#request<import('./art/types.ts').ArtRef>('POST', `/art-boards/${part(boardId)}/refs`, { url });
  /** Second version: members' suggestions beside a board; taking or not is the user's act (window only). */
  /** The style book (third version): read by the window; asking, taking and sending back are the user's acts. */
  /** Which mark a do or don't's reference is cited at; null for the whole picture. */
  citeStyleMark = (versionId: string, item: string, mark: number | null) => this.#request<import('./art/types.ts').StyleVersion>('PUT', `/style-book-versions/${part(versionId)}/cite-mark`, { item, mark });
  styleBook = (boardId: string) => this.#request<import('./art/types.ts').StyleBookView>('GET', `/art-boards/${part(boardId)}/style-book`);
  styleBookAsk = (boardId: string) => this.#request<import('./art/types.ts').StyleBookAsk>('GET', `/art-boards/${part(boardId)}/style-book/ask`);
  askStyleBook = (boardId: string, input: { memberId: string; colours: string[] }) => this.#request<import('./art/types.ts').StyleVersion>('POST', `/art-boards/${part(boardId)}/style-book/ask`, input);
  takeStyleBook = (versionId: string) => this.#request<import('./art/types.ts').StyleBookView>('POST', `/style-book-versions/${part(versionId)}/take`);
  sendBackStyleBook = (versionId: string, text: string) => this.#request<import('./art/types.ts').StyleBookView>('POST', `/style-book-versions/${part(versionId)}/send-back`, { text });
  /** Store preparation (batch 1): the checklist and its states; only LUDYN's own window marks an item. */
  store = (projectId: string) => this.#request<import('./StorePage.tsx').StoreViewShape>('GET', `/projects/${part(projectId)}/store`);
  setStoreState = (projectId: string, itemId: string, state: 'done' | 'draft') => this.#request<import('./StorePage.tsx').StoreViewShape>('POST', `/projects/${part(projectId)}/store/${part(itemId)}/state`, { state });
  /** Store preparation, batch 2: screenshots picked from the play window or handed-in pictures (never cropped). */
  storeCandidates = (projectId: string, from: 'play' | 'turnin') => this.#request<{ items: Array<{ source: 'play' | 'turnin'; sourceId: string; width: number; height: number; at: string; picked: boolean }> }>('GET', `/projects/${part(projectId)}/store/candidates?from=${from}`);
  pickStoreShot = (projectId: string, source: 'play' | 'turnin', sourceId: string) => this.#request<import('./StorePage.tsx').StoreViewShape>('POST', `/projects/${part(projectId)}/store/shots`, { source, sourceId });
  setStoreShotAllAges = (projectId: string, shotId: string, allAges: boolean) => this.#request<import('./StorePage.tsx').StoreViewShape>('PATCH', `/projects/${part(projectId)}/store/shots/${part(shotId)}`, { allAges });
  removeStoreShot = (projectId: string, shotId: string) => this.#request<import('./StorePage.tsx').StoreViewShape>('DELETE', `/projects/${part(projectId)}/store/shots/${part(shotId)}`);
  async storePictureUrl(projectId: string, source: 'play' | 'turnin', sourceId: string): Promise<string> {
    const response = await fetch(`${this.#access.baseUrl}/projects/${part(projectId)}/store/pictures/${source}/${part(sourceId)}`, { headers: { Authorization: `Bearer ${this.#access.token}` } });
    if (!response.ok) throw new ApiCallError(response.status, 'picture_not_found', 'The picture is gone.');
    return URL.createObjectURL(await response.blob());
  }
  /** Batch 3: 交給隊員 and the member's text drafts (seen on the store page, used there only). */
  storeDraft = (projectId: string, itemId: string) => this.#request<import('./StorePage.tsx').StoreDraftShape>('GET', `/projects/${part(projectId)}/store/drafts/${part(itemId)}`);
  // The game's own text (docs/api/game-text.md): every change but writeGameText answers with the new overview.
  #text = <T>(method: string, projectId: string, path: string, body?: unknown) => this.#request<T>(method, `/projects/${part(projectId)}/game-text${path}`, body);
  gameText = (projectId: string) => this.#text<TextOverview>('GET', projectId, '');
  gameTextLines = (projectId: string, ask: { language: string; filter: string; group: string; search: string }, from: number) =>
    this.#text<TextList>('GET', projectId, `/lines?${new URLSearchParams({ language: ask.language, from: String(from), group: ask.group, search: ask.search, ...(ask.filter === 'all' ? {} : ask.filter === 'broken' ? { broken: '1' } : { status: ask.filter }) })}`);
  gameTextLine = (projectId: string, key: string) => this.#text<TextDetail>('GET', projectId, `/line?${new URLSearchParams({ key })}`);
  createGameText = (projectId: string, input: { source: string; languages: string[]; inProject: boolean }) => this.#text<TextOverview>('POST', projectId, '', input);
  /** A file to import, as its bytes: core finds its encoding. */
  async readGameTextFile(projectId: string, file: File, encoding?: string): Promise<ImportRead> {
    const response = await fetch(`${this.#access.baseUrl}/projects/${part(projectId)}/game-text/import?${new URLSearchParams({ name: file.name, ...(encoding ? { encoding } : {}) })}`, { method: 'POST', headers: { Authorization: `Bearer ${this.#access.token}`, 'Content-Type': 'application/octet-stream' }, body: file });
    const payload: unknown = await response.json();
    if (!response.ok) {
      const { code, message, details } = payload as ErrorResponse;
      throw new ApiCallError(response.status, code, message, details);
    }
    return payload as ImportRead;
  }
  planGameTextImport = (projectId: string, choice: ImportChoice) => this.#text<ImportPlan>('POST', projectId, '/import/plan', choice);
  takeGameTextImport = (projectId: string, choice: ImportChoice, keep: Record<string, string[]>) => this.#text<TextOverview>('POST', projectId, '/import/take', { ...choice, keep });
  /** Without `exports`: the saved ones. */
  previewGameTextExport = (projectId: string, exports?: TextExport[]) => this.#text<ExportPreview>('POST', projectId, '/export/preview', exports ? { exports } : {});
  giveGameText = (projectId: string, input: { memberId: string; language: string; statuses: string[]; broken: boolean; group: string; search: string }) => this.#text<{ questId: string; lines: number }>('POST', projectId, '/give', input);
  questGameText = (questId: string) => this.#request<{ report: TextQuestReport | null }>('GET', `/quests/${part(questId)}/game-text`);
  exportGameText = (projectId: string, overwrite: string[]) => this.#text<ExportResult>('POST', projectId, '/export', { overwrite });
  setGameTextSettings = (projectId: string, input: { languages?: string[]; variables?: string[]; exports?: TextExport[] }) => this.#text<TextOverview>('PUT', projectId, '/settings', input);
  writeGameText = (projectId: string, items: Array<{ key: string; language: string; text: string; rev?: string }>) => this.#text<{ outcomes: WriteOutcome[] }>('POST', projectId, '/lines', { items });
  confirmGameText = (projectId: string, input: { language: string; statuses: string[]; keys?: string[] }) => this.#text<TextOverview>('POST', projectId, '/confirm', input);
  markGameTextMeant = (projectId: string, language: string, key: string) => this.#text<TextOverview>('POST', projectId, '/meant', { language, key });
  setGameTextNote = (projectId: string, input: { key: string; note: string; max: number | null }) => this.#text<TextOverview>('PUT', projectId, '/note', input);
  renameGameText = (projectId: string, from: string, to: string) => this.#text<TextOverview>('POST', projectId, '/rename', { from, to });
  deleteGameText = (projectId: string, keys: string[]) => this.#text<TextOverview>('POST', projectId, '/delete', { keys });
  tidyGameText = (projectId: string, language: string) => this.#text<TextOverview>('POST', projectId, '/tidy-records', { language });
  undoGameText = (projectId: string) => this.#text<TextOverview>('POST', projectId, '/undo', {});
  // The GDD tab: read the folder, make it, confirm or put back a page.
  gdd = (projectId: string) => this.#request<GddViewShape>('GET', `/projects/${part(projectId)}/gdd`);
  gddPage = (projectId: string, pageId: string) => this.#request<GddPageShape>('GET', `/projects/${part(projectId)}/gdd/pages/${part(pageId)}`);
  createGdd = (projectId: string, input: { inProject: boolean }) => this.#request<GddViewShape>('POST', `/projects/${part(projectId)}/gdd`, input);
  rewriteGdd = (projectId: string) => this.#request<GddViewShape>('POST', `/projects/${part(projectId)}/gdd/rewrite`);
  confirmGddPage = (projectId: string, pageId: string) => this.#request<GddViewShape>('POST', `/projects/${part(projectId)}/gdd/pages/${part(pageId)}/confirm`);
  mergeGddPage = (projectId: string, pageId: string, body: string) => this.#request<GddViewShape>('POST', `/projects/${part(projectId)}/gdd/pages/${part(pageId)}/merge`, { body });
  revertGddPage = (projectId: string, pageId: string) => this.#request<GddViewShape>('POST', `/projects/${part(projectId)}/gdd/pages/${part(pageId)}/revert`);
  gddPutBack = (projectId: string, pageId: string) => this.#request<{ text: string; at: string }>('GET', `/projects/${part(projectId)}/gdd/pages/${part(pageId)}/put-back`);
  addGddCopy = (projectId: string, copyId: string) => this.#request<GddViewShape>('POST', `/projects/${part(projectId)}/gdd/copies/${part(copyId)}/add`);
  dropGddCopy = (projectId: string, copyId: string) => this.#request<GddViewShape>('POST', `/projects/${part(projectId)}/gdd/copies/${part(copyId)}/drop`);
  storeDraftsWaiting = (projectId: string) => this.#request<{ waiting: Array<{ itemId: string; memberName: string }> }>('GET', `/projects/${part(projectId)}/store/drafts`);
  giveStoreItem = (projectId: string, itemId: string, memberId: string) => this.#request<{ questId: string }>('POST', `/projects/${part(projectId)}/store/give`, { item: itemId, memberId });
  useStoreDraft = (projectId: string, draftId: string) => this.#request<import('./StorePage.tsx').StoreViewShape>('POST', `/projects/${part(projectId)}/store/drafts/${part(draftId)}/use`);
  questStoreDraft = (questId: string) => this.#request<{ draft: { projectId: string; itemId: string } | null }>('GET', `/quests/${part(questId)}/store-draft`);
  /** Store preparation, batch 3: the project's asset files and their recorded sources (listed, never judged). */
  storeAssets = (projectId: string) => this.#request<import('./StorePage.tsx').StoreAssetsShape>('GET', `/projects/${part(projectId)}/store/assets`);
  setStoreAssetSource = (projectId: string, input: { path: string; url: string; site: string; author: string; license: string }) => this.#request<import('./StorePage.tsx').StoreAssetsShape>('POST', `/projects/${part(projectId)}/store/assets/source`, input);
  styleComparison = (questId: string) => this.#request<{ books: Array<{ boardId: string; boardName: string; version: number; colours: Array<{ hex: string; label: string }>; refs: Array<{ id: string; name: string }>; ticks: Array<{ text: string; dont: boolean; has: boolean }>; by: string | null }> }>('GET', `/quests/${part(questId)}/style-comparison`);
  styleBookCitations = (projectId: string) => this.#request<{ quests: import('./art/types.ts').StyleCitation[] }>('GET', `/projects/${part(projectId)}/style-book-citations`);
  giveJob = (memberId: string, input: { roleId: string; name: string; text: string }) => this.#request<{ member: Member; delivery: string }>('POST', `/members/${part(memberId)}/job`, input);
  copiesConversation = (memberId: string) => this.#request<{ carries: boolean }>('GET', `/members/${part(memberId)}/duplicate`);
  /** Whether a member can be called from My Desk, and up to when a copy would know its work. */
  canCall(memberId: string): Promise<CallCheck> {
    return this.#request('GET', `/members/${part(memberId)}/call`);
  }
  startCall(memberId: string, about: string, language: Language): Promise<MemberCall> {
    return this.#request('POST', `/members/${part(memberId)}/calls`, { about, language });
  }
  askCall(callId: string, text: string): Promise<{ text: string; usedPercent: number | null }> {
    return this.#request('POST', `/calls/${part(callId)}/ask`, { text });
  }
  endCall(callId: string): Promise<void> {
    return this.#request('DELETE', `/calls/${part(callId)}`);
  }
  /** As the window goes away: sent without waiting for an answer. */
  hangUpNow(callId: string): void {
    void fetch(`${this.#access.baseUrl}/calls/${part(callId)}`, { method: 'DELETE', keepalive: true, headers: { Authorization: `Bearer ${this.#access.token}` } }).catch(() => undefined);
  }

  async duplicateMember(memberId: string, input: { name: string; language: Language }): Promise<Member> {
    const made = await this.#request<Member & { startProblem?: { code: string; message: string; details?: Record<string, string | number> } }>('POST', `/members/${part(memberId)}/duplicate`, input);
    if (made.startProblem) startProblems.set(made.id, new ApiCallError(409, made.startProblem.code, made.startProblem.message, made.startProblem.details ?? {}));
    return made;
  }
  schedules = (projectId: string) => this.#all<import('../shared/schedule.ts').Schedule>(`/projects/${part(projectId)}/schedules`);
  addSchedule = (projectId: string, input: Record<string, unknown>) => this.#request<import('../shared/schedule.ts').Schedule>('POST', `/projects/${part(projectId)}/schedules`, input);
  updateSchedule = (id: string, input: Record<string, unknown>) => this.#request<import('../shared/schedule.ts').Schedule>('PATCH', `/schedules/${part(id)}`, input);
  removeSchedule = (id: string) => this.#request<void>('DELETE', `/schedules/${part(id)}`);
  missedSchedules = () => this.#all<import('../shared/schedule.ts').Schedule>('/schedules/missed');
  startMissedSchedule = (id: string) => this.#request<import('../shared/schedule.ts').Schedule>('POST', `/schedules/${part(id)}/start`);
  seenMissedSchedules = () => this.#request<void>('POST', '/schedules/missed/seen');
  outside = (language: Language) => this.#request<import('../shared/outside.ts').OutsideView>('GET', `/outside?language=${language}`);
  sayOutside = (text: string, language: Language) => this.#request<{ taken: boolean }>('POST', '/outside/messages', { text, language });
  updateOutside = (change: { roleId?: string; folder?: string; language: Language }) => this.#request<import('../shared/outside.ts').OutsideView>('PATCH', '/outside', change);
  clearOutside = () => this.#request<void>('POST', '/outside/clear');
  takeBackOutsideJot = (cardId: string) => this.#request<void>('POST', `/outside/cards/${part(cardId)}/take-back`);
  answerOutsideRead = (cardId: string, allow: boolean) => this.#request<void>('POST', `/outside/cards/${part(cardId)}/answer`, { allow });
  questDrafts = (projectId: string) => this.#all<import('../shared/outside.ts').QuestDraft>(`/projects/${part(projectId)}/quest-drafts`);
  makeQuestDraft = (draftId: string, memberId: string, scopeConfirmed?: boolean) => this.#request<{ questId: string }>('POST', `/quest-drafts/${part(draftId)}/make`, { memberId, scopeConfirmed });
  dropQuestDraft = (draftId: string) => this.#request<void>('POST', `/quest-drafts/${part(draftId)}/drop`);
  styleBooksInEffect = (projectId: string) => this.#request<{ books: Array<{ boardName: string; version: number }>; members: Array<{ id: string; art: boolean; role: { zh: string; en: string } }> }>('GET', `/projects/${part(projectId)}/style-books`);
  questStyleBook = (questId: string) => this.#request<{ boardId: string | null }>('GET', `/quests/${part(questId)}/style-book`);
  artSuggestions = (boardId: string) => this.#request<{ suggestions: import('./art/types.ts').ArtSuggestion[] }>('GET', `/art-boards/${part(boardId)}/suggestions`);
  takeArtSuggestion = (id: string) => this.#request<import('./art/types.ts').ArtRef>('POST', `/art-suggestions/${part(id)}/take`);
  refuseArtSuggestion = (id: string) => this.#request<import('./art/types.ts').ArtSuggestion>('POST', `/art-suggestions/${part(id)}/refuse`);
  /** A suggestion's picture (the member's play window screenshot) as an object URL (the caller revokes it). */
  async artSuggestionPictureUrl(id: string): Promise<string> {
    const response = await fetch(`${this.#access.baseUrl}/art-suggestions/${part(id)}/picture`, { headers: { Authorization: `Bearer ${this.#access.token}` } });
    if (!response.ok) throw new ApiCallError(response.status, 'picture_gone', 'The picture of this suggestion is gone.');
    return URL.createObjectURL(await response.blob());
  }
  /** A picture the user pinned from the play window (second version), base64, with its source as the pane left it. */
  pinArt = (boardId: string, body: { picture: string; fileName: string; url: string; site: string; author: string; license: string; licenseNote: string; take: string; directionId: string | null; noAiPage: boolean }) =>
    this.#request<import('./art/types.ts').ArtRef>('POST', `/art-boards/${part(boardId)}/pins`, body);
  chooseArtDirection = (boardId: string, directionId: string | null) => this.#request<import('./art/types.ts').ArtBoard>('POST', `/art-boards/${part(boardId)}/choose`, { directionId });
  updateArtRef = (refId: string, change: Partial<{ take: string; license: string; licenseNote: string; usable: boolean; author: string; directionId: string | null }>) => this.#request<import('./art/types.ts').ArtRef>('PATCH', `/art-refs/${part(refId)}`, change);
  removeArtRef = (refId: string) => this.#request<void>('POST', `/art-refs/${part(refId)}/remove`);
  /** Pictures from the browser extension the window has not decoded yet; then checked, or refused. */
  uncheckedArtPictures = (projectId: string) => this.#request<{ items: Array<{ id: string; boardId: string; file: string }> }>('GET', `/projects/${part(projectId)}/art-unchecked`);
  checkedArtPicture = (refId: string) => this.#request<void>('POST', `/art-refs/${part(refId)}/checked`);
  refuseArtPicture = (refId: string) => this.#request<void>('POST', `/art-refs/${part(refId)}/refuse`);
  /** 改放到…: to another board of the same project. */
  moveArtRef = (refId: string, boardId: string) => this.#request<import('./art/types.ts').ArtRef>('POST', `/art-refs/${part(refId)}/move`, { boardId });
  /** Settings › 瀏覽器插件: the paired browsers, whether the entrance is open, the extension folder. */
  browserExtension = () => this.#request<{ pairings: Array<{ id: string; browser: 'Chrome' | 'Edge'; pairedAt: string; lastSentAt: string | null }>; gate: 'on' | 'port_taken' | 'off'; port: number | null; folder: string | null; folderInstalled: boolean }>('GET', '/browser-extension');
  openPairingCode = () => this.#request<{ code: string; expiresAt: string }>('POST', '/browser-extension/code');
  closePairingCode = () => this.#request<void>('DELETE', '/browser-extension/code');
  unpairBrowser = (pairingId: string) => this.#request<void>('POST', `/browser-extension/pairings/${part(pairingId)}/unpair`);
  /** Settings › 手機 (docs/api/phone.md): the mailbox, the code, the phones. Window only. */
  phone = () => this.#request<import('../shared/phone.ts').PhoneState>('GET', '/phone');
  checkPhoneLink = () => this.#request<import('../shared/phone.ts').PhoneState>('POST', '/phone/link/check');
  /** reset: only after the dialog that says what a reset removes; without it, 409 phone_reset_needed while one is due. */
  openPhoneOffer = (reset = false) => this.#request<import('../shared/phone.ts').PhoneOffer>('POST', '/phone/offers', reset ? { reset: true } : undefined);
  endPhoneOffer = (offerId: string) => this.#request<void>('DELETE', `/phone/offers/${part(offerId)}`);
  approvePhone = (deviceId: string, by: 'person' | 'session' = 'person') =>
    this.#request<import('../shared/phone.ts').PhoneDevice>('POST', `/phone/devices/${part(deviceId)}/${by === 'session' ? 'yes-by-session' : 'yes'}`);
  declinePhone = (deviceId: string) => this.#request<void>('POST', `/phone/devices/${part(deviceId)}/no`);
  removePhone = (deviceId: string) => this.#request<void>('DELETE', `/phone/devices/${part(deviceId)}`);
  /** My Desk's 「『…』取消了配對。」 put away (docs/api/phone.md §3 leave). */
  phoneLeftSeen = (leftId: string) => this.#request<void>('POST', `/phone/left/${part(leftId)}/seen`);
  /** The phone side of the drawer's phone notes: when each was written, its revisions. */
  phoneInbox = () => this.#request<{ notes: import('../shared/phone.ts').PhoneInboxNote[] }>('GET', '/phone/inbox');
  /** 改: each changed field with the revision it was read at. */
  editPhoneNote = (noteId: string, edit: Partial<Record<'text' | 'projectId' | 'memberId' | 'remindAt', { value: unknown; base: number }>>) =>
    this.#request<import('../shared/phone.ts').PhoneInboxNote>('PATCH', `/phone/inbox/${part(noteId)}`, edit);
  /** 放到點子頁…: the note becomes a scrap in that pile and leaves the drawer. */
  phoneNoteToBench = (noteId: string, projectId: string, pileId: string, textRev: number) =>
    this.#request<{ scrapId: string; projectId: string }>('POST', `/phone/inbox/${part(noteId)}/to-bench`, { projectId, pileId, textRev });
  restoreArtRef = (refId: string) => this.#request<import('./art/types.ts').ArtRef>('POST', `/art-refs/${part(refId)}/restore`);
  copyArtRef = (refId: string, boardId: string) => this.#request<import('./art/types.ts').ArtRef>('POST', `/art-refs/${part(refId)}/copy`, { boardId });
  /** A 3D reference's file as text, read from core (the window's CSP does not let it fetch blob: addresses). */
  async artFileText(refId: string): Promise<string> {
    const response = await fetch(`${this.#access.baseUrl}/art-refs/${part(refId)}/file`, { headers: { Authorization: `Bearer ${this.#access.token}` } });
    if (!response.ok) throw new ApiCallError(response.status, 'file_gone', 'The file is no longer in the art-reference folder.');
    return response.text();
  }
  // Part 3: rename, delete (undone with restore), export with sources, the ignore hint.
  renameArtBoard = (boardId: string, name: string) => this.#request<import('./art/types.ts').ArtBoard>('PATCH', `/art-boards/${part(boardId)}`, { name });
  deleteArtBoard = (boardId: string) => this.#request<void>('POST', `/art-boards/${part(boardId)}/delete`);
  restoreArtBoard = (boardId: string) => this.#request<import('./art/types.ts').ArtBoard>('POST', `/art-boards/${part(boardId)}/restore`);
  exportArtBoard = (boardId: string, body: { format: 'html' | 'folder'; onlyChosen: boolean; folder?: string; marked?: boolean }) => this.#request<{ html?: string; folder?: string; count: number; exportId?: string; markedFor?: Array<{ refId: string; name: string }> }>('POST', `/art-boards/${part(boardId)}/export`, body);
  /** A marked copy drawn here, for the folder export just made. */
  async saveArtMarkedCopy(exportId: string, refId: string, png: Blob): Promise<void> {
    const response = await fetch(`${this.#access.baseUrl}/art-exports/${part(exportId)}/marked/${part(refId)}`, { method: 'PUT', headers: { Authorization: `Bearer ${this.#access.token}`, 'Content-Type': 'application/octet-stream' }, body: png });
    if (!response.ok) {
      const { code, message, details } = (await response.json()) as ErrorResponse;
      throw new ApiCallError(response.status, code, message, details);
    }
  }
  artIgnoreHint = (projectId: string) => this.#request<{ show: boolean; engine: 'godot' | 'other' }>('GET', `/projects/${part(projectId)}/art-ignore-hint`);
  settleArtIgnoreHint = (projectId: string, action: 'add' | 'decline') => this.#request<{ gdignore: boolean }>('POST', `/projects/${part(projectId)}/art-ignore-hint`, { action });
  saveArtAngle = (refId: string, dataUrl: string) => this.#request<import('./art/types.ts').ArtRef>('POST', `/art-refs/${part(refId)}/angle`, { dataUrl });
  /** A reference's picture or 3D file (or a 3D reference's saved angle) as an object URL (the caller revokes it). */
  async artFileUrl(refId: string, which: 'file' | 'angle' = 'file'): Promise<string> {
    return URL.createObjectURL(await this.artFileBlob(refId, which));
  }
  /** A reference's picture itself (the board feeds it to the drawing package; never kept with the drawing). */
  async artFileBlob(refId: string, which: 'file' | 'angle' = 'file'): Promise<Blob> {
    const response = await fetch(`${this.#access.baseUrl}/art-refs/${part(refId)}/${which}`, { headers: { Authorization: `Bearer ${this.#access.token}` } });
    if (!response.ok) throw new ApiCallError(response.status, 'file_gone', 'The file is no longer in the art-reference folder.');
    return response.blob();
  }
  /** A picture on a scrap, as an object URL for an <img>. The caller revokes it. */
  async scrapPictureUrl(pictureId: string): Promise<string> {
    const response = await fetch(`${this.#access.baseUrl}/scrap-pictures/${part(pictureId)}`, { headers: { Authorization: `Bearer ${this.#access.token}` } });
    if (!response.ok) throw new ApiCallError(response.status, 'picture_not_found', 'No such picture.');
    return URL.createObjectURL(await response.blob());
  }
  /** A napkin's picture, as an object URL for an <img>. The caller revokes it. */
  async napkinPictureUrl(napkinId: string): Promise<string> {
    const response = await fetch(`${this.#access.baseUrl}/napkins/${part(napkinId)}/picture`, { headers: { Authorization: `Bearer ${this.#access.token}` } });
    if (!response.ok) throw new ApiCallError(response.status, 'picture_not_found', 'No such picture.');
    return URL.createObjectURL(await response.blob());
  }
  /** A service send card's picture (to send, by index) or what came back, as an object URL for an <img>. The caller revokes it. */
  async servicePictureUrl(callId: string, which: number | 'hand-in'): Promise<string> {
    const tail = which === 'hand-in' ? 'hand-in-picture' : `pictures/${which}`;
    const response = await fetch(`${this.#access.baseUrl}/service-calls/${part(callId)}/${tail}`, { headers: { Authorization: `Bearer ${this.#access.token}` } });
    if (!response.ok) throw new ApiCallError(response.status, 'picture_not_found', 'No such picture.');
    return URL.createObjectURL(await response.blob());
  }
  // ---- fix notes 回報 (docs/api/fix-notes.md) ----
  fixNoteBuild = () => this.#request<{ version: string; commit: string }>('GET', '/fix-notes/build');
  listFixNotes = () => this.#request<{ items: FixNote[]; folder: string }>('GET', '/fix-notes');
  setFixNoteState = (n: number, state: FixNote['state']) => this.#request<FixNote>('PATCH', `/fix-notes/${n}`, { state });
  deleteFixNote = (n: number) => this.#request<void>('DELETE', `/fix-notes/${n}`);
  /** Sending them to the developer, and on the developer's computer what others sent. */
  fixNoteSetup = () => this.#request<FixSendingSetup>('GET', '/fix-notes/sending');
  fixNoteTold = () => this.#request<FixSendingSetup>('POST', '/fix-notes/sending/told');
  sendFixNote = (n: number) => this.#request<FixNote>('POST', `/fix-notes/${n}/send`);
  withdrawFixNote = (n: number) => this.#request<FixNote>('POST', `/fix-notes/${n}/withdraw`);
  receivedFixNotes = () => this.#request<ReceivedNotes>('GET', '/fix-notes/received');
  fetchReceivedFixNotes = () => this.#request<ReceivedNotes>('POST', '/fix-notes/received/fetch');
  markReceivedFixNote = (n: number, fixedIn: string | null) => this.#request<ReceivedNote>('PATCH', `/fix-notes/received/${n}`, { fixedIn });
  deleteReceivedFixNote = (n: number) => this.#request<void>('DELETE', `/fix-notes/received/${n}`);
  async receivedFixNotePicture(n: number): Promise<string> {
    const response = await fetch(`${this.#access.baseUrl}/fix-notes/received/${n}/picture`, { headers: { Authorization: `Bearer ${this.#access.token}` } });
    if (!response.ok) throw new ApiCallError(response.status, 'fix_note_not_found', 'No such picture.');
    return URL.createObjectURL(await response.blob());
  }
  /** A new one (null), or one written again as a whole. `goes`: a smaller copy of the marked picture, when that is too large to send. */
  async keepFixNote(n: number | null, draft: FixNoteDraft, clean: Uint8Array, picture: Uint8Array, goes: Uint8Array): Promise<FixNote> {
    const response = await fetch(`${this.#access.baseUrl}/fix-notes${n === null ? '' : `/${n}`}`, { method: n === null ? 'POST' : 'PUT', headers: { Authorization: `Bearer ${this.#access.token}`, 'Content-Type': 'application/octet-stream' }, body: packFixNote(draft, clean, picture, goes) });
    const payload: unknown = await response.json();
    if (!response.ok) {
      const { code, message, details } = payload as ErrorResponse;
      throw new ApiCallError(response.status, code, message, details);
    }
    return payload as FixNote;
  }
  async fixNotePicture(n: number, which: 'clean' | 'picture'): Promise<string> {
    const response = await fetch(`${this.#access.baseUrl}/fix-notes/${n}/${which}`, { headers: { Authorization: `Bearer ${this.#access.token}` } });
    if (!response.ok) throw new ApiCallError(response.status, 'fix_note_not_found', 'No such picture.');
    return URL.createObjectURL(await response.blob());
  }

  /** The copy LUDYN kept of a picture a quest was turned in with, as an object URL for an <img>. The caller revokes it. */
  async pictureUrl(pictureId: string): Promise<string> {
    const response = await fetch(`${this.#access.baseUrl}/handover-pictures/${part(pictureId)}`, { headers: { Authorization: `Bearer ${this.#access.token}` } });
    if (!response.ok) throw new ApiCallError(response.status, 'picture_not_found', 'No such picture.');
    return URL.createObjectURL(await response.blob());
  }
  /** Fetches a saved picture and returns an object URL for an <img>. The caller revokes it. */
  async imageUrl(memberId: string, image: MessageImage): Promise<string> {
    const fileName = image.path.slice(Math.max(image.path.lastIndexOf('\\'), image.path.lastIndexOf('/')) + 1);
    const response = await fetch(`${this.#access.baseUrl}/members/${part(memberId)}/images/${part(fileName)}`, {
      headers: { Authorization: `Bearer ${this.#access.token}` },
    });
    if (!response.ok) throw new ApiCallError(response.status, 'image_not_found', 'No such picture.');
    return URL.createObjectURL(await response.blob());
  }

  /**
   * Keeps one events connection open, reconnecting when it drops.
   * `onState('live')` fires on every (re)connect: the caller should reload its data then,
   * because events sent while the connection was down are gone.
   * Returns a function that stops listening.
   */
  watchEvents(onEvent: (event: EventMessage) => void, onState: (state: ConnectionState) => void): () => void {
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const connect = () => {
      socket = this.#socket('/events', EVENTS_SUBPROTOCOL);
      socket.onopen = () => onState('live');
      socket.onmessage = (message) => onEvent(JSON.parse(withUserName(String(message.data))) as EventMessage);
      socket.onclose = () => {
        if (stopped) return;
        onState('lost');
        retry = setTimeout(connect, RETRY_DELAY_MS);
      };
    };
    connect();

    return () => {
      stopped = true;
      clearTimeout(retry);
      socket?.close();
    };
  }
}

/** An own tool registration as the window sees it. */
export interface OwnServerView {
  id: string;
  code: string;
  name: string;
  description: string;
  scope: 'personal' | 'project';
  projectId: string | null;
  kind: 'command' | 'url';
  connection: { command?: string; args?: string[]; cwd?: string; env?: Record<string, string>; url?: string; headers?: Record<string, string> };
  secretFields: Record<string, string>;
  /** Which secret went into which field when the user last agreed; null: never on this computer. */
  agreedFields: Record<string, string> | null;
  origin: 'registered' | 'project-file';
  confirmed: boolean;
  commandHash: string;
  state: string;
  checkedAt: string | null;
  lastError: string | null;
  tools: Array<{ name: string; description: string; mark: 'read_only' | 'changes' | 'heavy' | null; suggested: 'read_only' | 'changes' | 'heavy'; isNew: boolean; firstSeenAt: string; definition: string }>;
  /** The service members that use it, by name (then no member gets it relayed). */
  forService: string[];
  /** The members it is issued to, by name, as if no service member used it. */
  issuedTo: string[];
}

export interface OwnGrantView {
  id: string;
  serverId: string;
  target: 'team' | 'role' | 'member';
  targetId: string | null;
  tools: string[] | null;
  take: boolean;
}

/** A skill card as the window sees it. */
export interface SkillCardView {
  id: string;
  code: string;
  layer: 'builtin' | 'project' | 'personal';
  projectId: string | null;
  name: string;
  whenToUse: string;
  version: string;
  roles: string[];
  status: 'draft' | 'published' | 'retired';
  confirmed: boolean;
  overrides: 'builtin' | 'project' | 'personal' | null;
  sourceChanged: boolean;
  dusty: boolean;
  opens: number;
  lastOpenedAt: string | null;
}

export type SkillCardDetail = SkillCardView & { text: string; enclosures: Array<{ name: string; length: number }> };

export interface SkillMountView {
  id: string;
  code: string;
  target: 'role' | 'member';
  targetId: string;
  take: boolean;
}

/** One opening of a skill card by a member, with the self-report it got when the work was turned in. */
export interface SkillOpenView {
  code: string;
  name: string;
  version: string;
  at: string;
  outcome: 'followed' | 'deviated' | 'unused' | null;
  note: string | null;
}

export interface SkillProposalView {
  id: string;
  memberId: string;
  cardCode: string | null;
  name: string;
  whenToUse: string;
  cardText: string;
  status: string;
  createdAt: string;
}

/** A check recipe as the window sees it. */
export interface CheckRecipeView {
  id: string;
  projectId: string;
  name: string;
  command: string;
  folder: string;
  timeoutSeconds: number;
  success: { kind: 'exit0' | 'exit0_and_text'; text: string };
  hash: string;
  approved: boolean;
  approvedAt: string | null;
}

export interface CheckRecipeInput {
  name: string;
  command: string;
  folder: string;
  timeoutSeconds: number;
  success: { kind: 'exit0' | 'exit0_and_text'; text?: string };
}

export type ProofItemKind = 'machine' | 'read' | 'hands_on';
export type ProofRuling = 'passed' | 'failed' | 'blocked' | 'waived' | 'awaiting_hands_on';

/** A proof slip as the window sees it. */
export interface ProofSlipView {
  id: string;
  projectId: string;
  memberId: string | null;
  sentBy: 'member' | 'user';
  round: number;
  state: 'waiting' | 'running' | 'judging' | 'done';
  result: ProofRuling | 'unverified' | 'stale' | 'disturbed' | null;
  judgeMember: string | null;
  judgeSeat: string | null;
  sameVendor: boolean;
  escalated: 'rounds' | 'blocked_twice' | 'seat_touched' | null;
  createdAt: string;
  finishedAt: string | null;
  items: Array<{ n: number; description: string; kind: ProofItemKind; expected: string; recipe: string | null; ruling: ProofRuling | null; reason: string | null; judgedBy: string | null }>;
  exhibits: Array<{ id: string; item: number; sha256: string; bytes: number; truncated: boolean; command: string; exitCode: number | null; timedOut: boolean; outputHeld: boolean; ms: number }>;
  waived: number;
}

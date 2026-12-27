import { registerScheduleRoutes } from './schedule/routes.ts';
import { Schedules } from './schedule/schedules.ts';
import { registerOutsideRoutes } from './outside/routes.ts';
import { mayUseTool, outsideTools } from './outside/tools.ts';
import { wireOutside, type OutsideWiring } from './outside/wiring.ts';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { API_REVISION, OLDEST_CLIENT_REVISION, type CliId, type CoreStatus, type MemberNow } from '../shared/api-types.ts';
import { shownAnswer, shownLabel } from '../shared/crew-pick.ts';
import { readAbout } from './about.ts';
import { parseChapter, parseToc, serializeChapter } from './design/format.ts';
import { README_LINE } from './design/say.ts';
import { DesignLinks } from './design/links.ts';
import { DesignWatch } from './design/watch.ts';
import { DesignScraps } from './design/scraps.ts';
import { DesignTemplates } from './design/templates.ts';
import { DesignRedrafts } from './design/redrafts.ts';
import { DesignRounds } from './design/rounds.ts';
import { DesignStore } from './design/store.ts';
import { designTools } from './design/tools.ts';
import { DesignDocs } from './design/docs.ts';
import { registerDesignRoutes } from './design/routes.ts';
import { runChart } from './simulation/chart.ts';
import { Numbers } from './simulation/numbers.ts';
import { goalLine } from '../shared/simulation.ts';
import type { RoomAnswer, RoomJob } from './simulation/room-code.ts';
import { registerNumberRoutes } from './simulation/routes.ts';
import { simulationTools } from './simulation/tools.ts';
import { Market, type MarketOptions } from './market/market.ts';
import { sourceProblem } from './market/check.ts';
import { registerMarketRoutes } from './market/routes.ts';
import { marketTools } from './market/tools.ts';
import { CHEAPSHARK_ON } from './market/sources.ts';
import { readStandIn, standInFetch } from './market/stand-in.ts';
import { LessonGuard } from './knowledge/lesson-guard.ts';
import { registerLessonGuardRoutes } from './knowledge/lesson-guard-routes.ts';
import { ART_FOLDER, ArtReferences } from './art/art.ts';
import { registerArtRoutes } from './art/routes.ts';
import { BUILD_COMMIT, BUILD_NAME, DEV_BUILD, MEANING_SEARCH, testToolsOn } from './dev-build.ts';
import { FixNotes } from './fix-notes/fix-notes.ts';
import { ReceivedFixNotes } from './fix-notes/received.ts';
import { registerFixNoteRoutes } from './fix-notes/routes.ts';
import { FixNoteSending } from './fix-notes/sending.ts';
import { blockText, collectSources } from './gdd/collect.ts';
import { styleFieldsFrom } from './gdd/read-back.ts';
import { Gdd } from './gdd/gdd.ts';
import { registerGddRoutes } from './gdd/routes.ts';
import { GameTextExports } from './game-text/export.ts';
import { GameTextImports } from './game-text/import.ts';
import { GameTextQuests } from './game-text/quests.ts';
import { registerGameTextRoutes } from './game-text/routes.ts';
import { gameTextTools } from './game-text/tools.ts';
import { GameTextStore } from './game-text/store.ts';
import { GameTextWatch } from './game-text/watch.ts';
import { artTools } from './art/tools.ts';
import { ArtWhiteboards, whiteboardTools } from './art/whiteboard.ts';
import { StyleBooks } from './art/style-book.ts';
import { StorePrep } from './store/store.ts';
import { StoreAssets } from './store/assets.ts';
import { StoreDrafts, TEXT_ITEMS } from './store/drafts.ts';
import { docNow } from './progress/doc-now.ts';
import { Milestones } from './progress/milestones.ts';
import { NextStepList } from './progress/next-steps.ts';
import { Progress } from './progress/progress.ts';
import { registerProgressRoutes } from './progress/routes.ts';
import { PRODUCER_ROLE, PRODUCER_TOOLS, producerTools } from './progress/tools.ts';
import { WorkBoard } from './progress/work-board.ts';
import { askWords, TEST_RESULT_TOOL, workTools } from './progress/work-tools.ts';
import { Dispatch, TESTER_ROLE } from './dispatch/dispatch.ts';
import type { CliAdapter } from './adapters/adapter.ts';
import { claudeCodeAdapter } from './adapters/claude-code.ts';
import { codexAdapter } from './adapters/codex.ts';
import { antigravityAdapter } from './adapters/antigravity.ts';
import { picturesDir, placesIn, removeOldPictures } from './config.ts';
import { ProjectPlaces } from './places/places.ts';
import type { PlaceKind } from '../shared/places.ts';
import { registerPlacesRoutes } from './places/routes.ts';
import { Conversations } from './conversation/conversations.ts';
import { ProjectArchive, type Standing } from './projects/archive.ts';
import { detectEngine, firstCommit } from './projects/engine.ts';
import { closingLog } from './closing-log.ts';
import { openDatabase } from './db/database.ts';
import { currentSchemaVersion, type Migration } from './db/migrate.ts';
import { EventHub } from './events.ts';
import { Router } from './http/router.ts';
import { createApiServer } from './http/server.ts';
import { MemberStore } from './members/member-store.ts';
import { Drafts } from './messages/drafts.ts';
import { ApiError, conflict, notFound } from './errors.ts';
import { RunSheet } from './run-sheet/run-sheet.ts';
import { ModelNames } from './models/model-names.ts';
import { CLIS_WITH_OWN_SIGN_INS, SignIns } from './sign-ins/sign-ins.ts';
import { CliExtras } from './cli-import/cli-extras.ts';
import { nameUser, nameUserInJson } from '../shared/user-name.ts';
import { ProjectStore } from './projects/project-store.ts';
import { PRODUCER } from './roles/instructions.ts';
import { RoleStore } from './roles/role-store.ts';
import { registerRoutes } from './routes.ts';
import { UsageBoard } from './usage/usage-board.ts';
import { Worksheet } from './worksheet/worksheet.ts';
import { AllowList } from './worksheet/always-allow.ts';
import { seatsToName } from './adapters/agy-tools-relay.ts';
import { ProjectFiles } from './project-files/project-files.ts';
import { CLI_MODEL_SETTING, SessionManager } from './sessions/session-manager.ts';
import { SessionStore } from './sessions/session-store.ts';
import { Drawer } from './teamwork/drawer.ts';
import { endedTurn, Stops, turnStart } from './teamwork/stops.ts';
import { AssignAdvisor } from './teamwork/assign-advisor.ts';
import { Teamwork } from './teamwork/teamwork.ts';
import { sweepPictures } from './teamwork/pictures.ts';
import { benchTools, peopleTools, shelfTools, teamTools, ToolServer } from './teamwork/tools.ts';
import { SettingsStore } from './settings/settings-store.ts';
import { StatusTracker } from './status/status-tracker.ts';
import { noTerminalHost, type TerminalHost } from './terminal/host.ts';
import { WorkspaceStore } from './workspace/workspace-store.ts';
import { readDeviceKeys } from './people/crypto.ts';
import { unprotectedKeys } from './people/device-key.ts';
import { People } from './people/people.ts';
import { askWhetherPublic, fetchPlainly, type PlainGet, type Publicity } from './people/public-repo.ts';
import { Bench } from './knowledge/bench.ts';
import { Intake } from './knowledge/intake.ts';
import { KnowledgeSearch, noEmbedder, type Embedder } from './knowledge/search.ts';
import { Shelf, overlap } from './knowledge/shelf.ts';
import { LessonsFromWork } from './knowledge/lessons-from-work.ts';
import { StudioShelf } from './knowledge/studio.ts';
import { BossWords, type BossWordsSource } from './knowledge/boss-words.ts';
import { Wiki } from './knowledge/wiki.ts';
import { LessonMap } from './knowledge/lesson-map.ts';
import { Helpers } from './helpers/helpers.ts';
import { asksLike } from './members/like.ts';
import { HELPER_TOOL, helperTools } from './helpers/tools.ts';
import { CarryOver } from './carry-over/carry-over.ts';
import { carryOverTools } from './carry-over/tools.ts';
import { Triage } from './triage/triage.ts';
import { triageTools } from './triage/tools.ts';
import { Away } from './away/away.ts';
import { Yolo } from './yolo/yolo.ts';
import { awayTools } from './away/tools.ts';
import { servicesToSuggest } from './service/assign-words.ts';
import { Costs } from './service/costs.ts';
import { AssetOrders } from './service/orders.ts';
import { AssetOrigins } from './service/origins.ts';
import { Services as ServiceMembers } from './service/service.ts';
import { serviceTools } from './service/tools.ts';
import { QuestBranches } from './version-control/quest-branches.ts';
import { Origins } from './version-control/origins.ts';
import { DecisionWall } from './decisions/decision-wall.ts';
import { ScrapPictures } from './knowledge/scrap-pictures.ts';
import { CodeMap } from './knowledge/code-map.ts';
import { MeaningMap } from './knowledge/meaning-map.ts';
import { VersionControl } from './version-control/version-control.ts';
import { FileMarks } from './version-control/file-marks.ts';
import { CommitMessages } from './version-control/commit-message.ts';
import { mapTools, SystemMaps } from './knowledge/system-maps.ts';
import { Napkins, napkinTools } from './knowledge/napkins.ts';
import { NapkinGrows } from './knowledge/napkin-grow.ts';
import { Calls } from './calls/calls.ts';
import { SideSeat } from './knowledge/side-seat.ts';
import { HAND_OUT, ROLE_CARDS } from './skills/defaults.ts';
import { WriteUps } from './skills/write-ups.ts';
import { RoundTableClose } from './knowledge/round-table-close.ts';
import { RoundTableSources } from './knowledge/round-table-sources.ts';
import { RoundTables } from './knowledge/round-table.ts';
import { Tidy } from './knowledge/tidy.ts';
import { Fold } from './knowledge/fold.ts';
import { removeOldSignIn } from './update/memory.ts';
import { Updater, type UpdateConfig } from './update/update.ts';
import { OwnTools, type Clearance, type SecretVault } from './own-tools/own-tools.ts';
import { Engines, type UnityCli } from './engine/engines.ts';
import { goesAroundEngine } from './engine/guard.ts';
import { registerEngineRoutes } from './engine/routes.ts';
import { say as engineSays } from './engine/say.ts';
import { EngineShots } from './engine/shots.ts';
import { ENGINE_TOOLS, engineTools } from './engine/tools.ts';
import { withEngineTurnIn } from './engine/turn-in.ts';
import { EngineTurns } from './engine/turns.ts';
import { gradeOf } from './engine/unity-grades.ts';
import { SkillCards, skillTools } from './skills/skill-cards.ts';
import { CheckRecipes } from './proofs/check-recipes.ts';
import { judgeWithSeat } from './proofs/judging-seat.ts';
import { Proofs } from './proofs/proofs.ts';
import { proofTools } from './proofs/tools.ts';
import { Embeddings, loadVectorIndex } from './knowledge/embeddings.ts';
import { findModel, workerEmbedder } from './knowledge/embedder.ts';
import { Graph } from './knowledge/graph.ts';
import { resolveCli } from './adapters/locate.ts';
import { runGit } from './people/git.ts';
import { gitMark } from './people/git-mark.ts';
import { WindowPasses } from './play/passes.ts';
import { PlayLog } from './play/log.ts';
import { OwnPorts } from './play/own-ports.ts';
import { PlaySignIns } from './play/sign-ins.ts';
import type { HeavyReason } from './worksheet/heavy.ts';
import { registerPlayRoutes } from './play/routes.ts';
import { SentCopies, SWEEP_EVERY_MS } from './sent-copies/sent-copies.ts';
import { registerSentCopyRoutes } from './sent-copies/routes.ts';
import { playWindowCore } from './play/window-core.ts';
import { checkRobots, type CliId as RobotsCli } from './play/robots.ts';
import { BrowserPairings } from './browser-ext/pairings.ts';
import { openBrowserGate, registerBrowserExtRoutes, type GateState } from './browser-ext/routes.ts';
import type { BrowserGate } from './browser-ext/gate.ts';
import { PhoneBridge, type BridgeWaits } from './phone/bridge.ts';
import { mailboxAt } from './phone/mailbox.ts';
import { PhoneNotes } from './phone/notes.ts';
import { PhonePairing } from './phone/pairing.ts';
import { registerPhoneRoutes } from './phone/routes.ts';

/**
 * The robots.txt reader for window passes. Smokes never reach the network for it: a JSON file of
 * { origin: robots text | HTTP status | "timeout" }, which only a development build hands over, answers instead (a
 * smoke's sites are local servers that only Chromium's host mapping reaches); with the test tools on (dev-build.ts) and none, the
 * check is off. That variable never reaches a member (members' environments drop every LUDYN_ variable).
 */
function robotsFetcher(options: CoreOptions): typeof fetch | null {
  if (options.robotsFetch !== undefined) return options.robotsFetch;
  const fixture = options.robotsStandIn;
  if (!fixture) return testToolsOn(options.env ?? process.env) ? null : fetch;
  return (async (input: string | URL | Request) => {
    const origin = new URL(String(input)).origin;
    const answers = JSON.parse(readFileSync(fixture, 'utf8')) as Record<string, string | number>;
    const answer = answers[origin];
    if (answer === 'timeout') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    if (typeof answer === 'number') return new Response('', { status: answer });
    if (typeof answer === 'string') return new Response(answer, { status: 200 });
    return new Response('', { status: 404 });
  }) as typeof fetch;
}

/**
 * How released games are looked up. Nothing goes outside until the user has filled in a contact (the setting
 * market.contact), and CheapShark is off in the shipped LUDYN (src/core/market/sources.ts). A stand-in file, which only a
 * development build hands over, answers instead of the network, with its own say on CheapShark.
 */
function marketSources(options: CoreOptions): Pick<MarketOptions, 'fetch' | 'cheapshark'> {
  const fixture = options.marketStandIn;
  if (fixture) return { fetch: standInFetch(() => readStandIn(fixture)), cheapshark: readStandIn(fixture).cheapshark };
  return { fetch, cheapshark: CHEAPSHARK_ON };
}

/**
 * What stands in for the Unity CLI: a test's own option, or what main hands over for a smoke of a development build. Under
 * the test tools (dev-build.ts) without one, the installed CLI is still never started.
 */
function unityCliOf(options: CoreOptions): { unityCli: UnityCli } | undefined {
  if (options.unityCli) return { unityCli: options.unityCli };
  return testToolsOn(options.env ?? process.env) ? { unityCli: { command: '' } } : undefined;
}

/** Whether anyone can see a team's repository (people/public-repo.ts). A stand-in file of a development build answers first. */
function publicAsker(options: CoreOptions): (remote: string) => Promise<Publicity> {
  if (options.askPublic) return options.askPublic;
  const fixture = options.publicRepoStandIn;
  if (fixture) return async () => readFileSync(fixture, 'utf8').trim() as Publicity;
  return (remote) => askWhetherPublic(remote, options.publicGet ?? fetchPlainly);
}

export interface CoreOptions {
  /** Turns text into vectors; none means full-text search only. */
  embedder?: Embedder;
  /** LUDYN's home folder (see config.ts). Created when missing. */
  home: string;
  /** The user's Documents folder; without it, Documents in their own folder. */
  documents?: string;
  /** The bearer token every request must carry. Generated by whoever starts core. */
  token: string;
  /** Web origins allowed to call the API (the renderer's). */
  allowedOrigins: readonly string[];
  appVersion?: string;
  /**
   * The browser extension's local entrance: its fixed port and the extension folder shipped with LUDYN (shown in
   * Settings). Absent in tests and a bare core: no entrance is opened.
   */
  browserGate?: { port: number; extensionFolder: string; extensionFolderInstalled: boolean };
  /**
   * The phone: the mailbox's address. Absent while there is none (no cloud mailbox exists yet): Settings › Phone then
   * says so and nothing is called. Tests point it at their fake mailbox.
   */
  /** sweepMs, tidyMs, waits: the bridge's timers (tests make them short; src/core/phone/bridge.ts). */
  phone?: { mailbox: string; fetch?: typeof fetch; clock?: () => number; sweepMs?: number; tidyMs?: number; waits?: Partial<BridgeWaits>; deskTimeoutMs?: number };
  /** Folder with the build-time files the About page shows (see about.ts). */
  resourcesDir?: string;
  /** Runs the members' CLIs. Without one, sessions cannot be started. */
  terminalHost?: TerminalHost;
  /**
   * The play window's pages live in main: how core reaches them. Absent when core runs without LUDYN's shell (tests, a
   * bare core); then the play tools are not offered.
   */
  playChannel?: { send(message: import('./process-protocol.ts').MessageFromCore): void; listen(handler: (message: import('./process-protocol.ts').MessageToCore) => void): void };
  /** Where CLIs are looked for and what they inherit. Defaults to this process's environment. */
  env?: NodeJS.ProcessEnv;
  /**
   * How a window pass's robots.txt is read: null turns the check off (tests). Left out: the network, except under
   * the test tools (dev-build.ts), where it is off unless there is a stand-in file (see robotsFetcher).
   */
  robotsFetch?: typeof fetch | null;
  /** Smokes: a file that answers for robots.txt; main hands one over only in a development build. */
  robotsStandIn?: string;
  /** Looking up released games: tests hand in a stand-in for the network, a clock and no waiting. */
  market?: Pick<MarketOptions, 'fetch' | 'cheapshark' | 'now' | 'wait'>;
  /** Tests may substitute their own lists. */
  migrations?: readonly Migration[];
  adapters?: Record<CliId, CliAdapter>;
  /** Serialized device keys for teams; left out, core keeps unprotected ones in the profile; null: not readable in this run. */
  deviceKeys?: string | null;
  keysProtected?: boolean;
  /** A team was told of those keys: closing is to wait until they are on disk. */
  keepDeviceKeys?: () => void;
  /** Whether anyone can see a repository: how it is asked (people/public-repo.ts), or a test's own answer. */
  publicGet?: PlainGet;
  askPublic?: (remote: string) => Promise<Publicity>;
  /** Smokes: a file with the answer; main hands one over only in a development build. */
  publicRepoStandIn?: string;
  /** How often teams synchronise and look at the user's changes (tests make these short). */
  teamSyncMs?: number;
  teamScanMs?: number;
  /** How often running conversations are checked for an out-of-date opening brief. */
  briefCheckMs?: number;
  /** How often projects whose wiki quotes files are checked for a new HEAD. */
  headCheckMs?: number;
  /** How long closing waits for the automatic shift notes to be written (15 s). Tests make it short. */
  closingWriteLimitMs?: number;
  /**
   * Updating LUDYN itself. Main gives this; `apply` hands the ready file to main, which swaps the files once LUDYN
   * has closed. Without it, as in most tests, nothing is checked.
   */
  update?: UpdateConfig & { apply?(info: { version: string; zip: string }): void };
  /** Fix notes 回報: the receiving service's address and the developer's key. Absent, as in most tests: nothing is sent. */
  feedback?: { url: string; key: string; devEveryMs?: number };
  /**
   * Where the secrets of own tools are kept: Electron's safeStorage in main. Without it no secret can be stored
   * (never in clear).
   */
  ownToolsVault?: SecretVault;
  /** Tests: started in place of the installed Unity CLI; an empty command means there is none. */
  unityCli?: UnityCli;
  /** Tests: how long LUDYN's own question to the editor may take. */
  engineAskMs?: number;
  /** Tests: other times for an idle turn, for watching the editor, and between the two pictures. */
  engineIdleMs?: number;
  engineWatchMs?: number;
  engineShotApartMs?: number;
  /** A PNG thumbnail made by main (nativeImage) for the GDD's art pages; without it, art pages have no pictures. */
  makeThumb?(source: string, target: string, size: number): Promise<boolean>;
  /** Makes a PNG at target of an SVG core wrote; without it, simulations have no picture. */
  drawSvg?(svg: string, target: string, width: number, height: number): Promise<boolean>;
  /** Plays a simulation file in main's sealed room (src/main/sim-room.ts); without it no simulation runs. */
  runInRoom?(job: RoomJob): Promise<RoomAnswer>;
  /** LUDYN's own built-in skill cards (read-only). None until they are written and reviewed. */
  skillsBuiltinDir?: string;
  /** For the tests: the roles' own cards handed out, whatever skills/defaults.ts says. */
  handOutRoleCards?: boolean;
  /** Tests: how often started own tool servers are checked. */
  ownToolsCheckMs?: number;
  /** How often the asset orders' folders are looked at; null: tests look by hand. */
  assetLookMs?: number | null;
  /** Tests: a stand-in for Tripo on 127.0.0.1 (anything else is refused), and how often it is asked. */
  tripoTestBase?: string;
  tripoLookMs?: number;
  /** Smokes: a file that answers for the market's sources (src/core/market/stand-in.ts); main hands one over only in a development build. */
  marketStandIn?: string;
  /** Tests: how long a heavy own tool's clearance slip waits (10 minutes otherwise). */
  ownToolsClearanceMs?: number;
  /** Tests only: awaited in the middle of reading a team's data. */
  whileReadingTeam?(projectId: string): Promise<void>;
  /** Tests only: awaited when a team sync begins. */
  whenSyncBegins?(projectId: string, closing: boolean): Promise<void>;
  /** How long a commit-message side seat may take (60 s). Tests make it short. */
  commitMessageTimeoutMs?: number;
}

export interface RunningCore {
  port: number;
  baseUrl: string;
  close(): Promise<void>;
  /** LUDYN's window crashed or is loading again: the pairing code its dialog showed ends at once. */
  windowReset(): void;
}

// Guesses must show within 2 seconds, so the tracker is checked often.
const STATUS_TICK_MS = 250;
/** How often scheduled things are looked at. */
const SCHEDULE_TICK_MS = 5000;
/** How often running conversations are checked for an out-of-date opening brief. */
const BRIEF_CHECK_MS = 30_000;
/** A new HEAD is noticed within this, so "source changed" shows within 10 seconds. */
/** How long a heavy own tool's clearance slip waits for the user; then it is a no. */
const OWN_TOOL_CLEARANCE_MS = 10 * 60_000;
const HEAD_CHECK_MS = 5_000;

const splitList = (text: string, separator: RegExp) => text.split(separator).map((item) => item.trim()).filter((item) => item !== '');

/** Saved screens were "<session>.log" before the 2026-11 redesign; they are "<session>.txt" now. */
function renameEarlierScreens(screensDir: string): void {
  if (!existsSync(screensDir)) return;
  for (const name of readdirSync(screensDir)) {
    if (name.endsWith('.log')) renameSync(path.join(screensDir, name), path.join(screensDir, `${name.slice(0, -4)}.txt`));
  }
}

/** Opens the database, wires the resources and starts listening on 127.0.0.1. */
export async function startCore(options: CoreOptions): Promise<RunningCore> {
  if (options.token.length < 32) {
    throw new Error('The API token must be at least 32 characters.');
  }

  const places = placesIn(options.home);
  const db = openDatabase(places.database, options.migrations);
  renameEarlierScreens(places.screensDir);
  const events = new EventHub();
  const router = new Router();

  const sessionStore = new SessionStore(db);
  // Whatever was running when LUDYN last stopped did not end properly.
  sessionStore.markInterrupted();

  // Assigned below; the tracker only calls back after everything exists.
  let onNowChange: (memberId: string, now: MemberNow, before: MemberNow) => void = () => {};
  const tracker = new StatusTracker({
    onChange: (memberId, now, before) => onNowChange(memberId, now, before),
  });

  const projects = new ProjectStore(db, events, tracker);
  // Archived projects: state/archive; the shelf gives how each use's quest stood.
  let standing: (projectId: string) => Standing = () => new Map();
  const archive = new ProjectArchive({ db, folder: path.join(options.home, 'state', 'archive'), standing: (projectId) => standing(projectId) });
  archive.removeUnfinished();
  // The folder's engine and first commit; git only where the folder is the top of its own.
  const readFolder = async (projectId: string) => {
    const { folderPath, engineChosen } = projects.fingerprint(projectId);
    const engine = engineChosen ? undefined : detectEngine(folderPath);
    const first = existsSync(path.join(folderPath, '.git')) ? await firstCommit(folderPath) : '';
    projects.noteFolder(projectId, { engine, firstCommit: first });
  };
  const roles = new RoleStore(db, events);
  const members = new MemberStore(db, events, roles, sessionStore, tracker);
  // What the running CLIs report: model, effort, context, limits.
  const usage = new UsageBoard(db, events);
  // The accounts the CLIs are signed in to; every CLI LUDYN starts gets its environment from here.
  const modelNames = new ModelNames(db, () => events.publish('models.changed', 'claude-code', {}));
  // What members have besides LUDYN's tools, in the folders of those sign-ins.
  const cliExtras: CliExtras = new CliExtras({ db, events, env: options.env ?? process.env, folders: (cli) => signIns.folders(cli), projectFolder: (projectId) => projects.folderOf(projectId) });
  const signIns: SignIns = new SignIns({
    db,
    events,
    home: options.home,
    env: options.env ?? process.env,
    host: options.terminalHost ?? noTerminalHost,
    adapters: options.adapters ?? { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: antigravityAdapter },
    cliPath: (cli) => settings.value<string>(cli === 'claude-code' ? 'cli.claudeCodePath' : cli === 'codex' ? 'cli.codexPath' : 'cli.antigravityPath'),
    // The name is on the members' cards.
    onNames: (cli) => {
      for (const project of projects.list()) for (const member of members.rowsOf(project.id)) if (member.cli === cli) members.announce(member.id);
    },
    onRemoved: (id) => usage.forgetSignIn(id),
    onMade: (cli, folder, from) => cliExtras.carryOver(cli, folder, from),
    chosen: (cli) => settings.value<string>(cli === 'codex' ? 'signIns.codex' : 'signIns.claudeCode'),
    choose: (cli, id) => void settings.update({ scope: 'global' }, { [cli === 'codex' ? 'signIns.codex' : 'signIns.claudeCode']: id === '' ? null : id }),
    ownName: () => (settings.value<string>('language.interface') === 'en' ? 'For LUDYN' : 'LUDYN 專用'),
    onMoved: (ids) => ids.forEach((id) => members.find(id) && members.announce(id)),
    // Whoever was given something meanwhile is started now, on its own sign-in.
    onOpened: (ids) => {
      for (const id of ids) {
        if (!members.find(id) || tracker.get(id).running || teamwork.waitingWords(id) === null) continue;
        try {
          sessions.start(id, { mode: 'fresh' });
        } catch (error) {
          console.error('[core] a member could not be started after signing in', error);
        }
      }
    },
  });
  members.onSignInUse = () => events.publish('signIns.changed', 'sign-ins', null);
  members.signInChoice = (cli, value) => signIns.choice(cli, value);
  members.signInNameOf = (cli, signIn) => signIns.shownName(cli, signIn);
  // Said only where a CLI has more than one.
  usage.signInName = (signIn) => (signIns.named('claude-code').includes(signIn) ? signIns.shownName('claude-code', signIn) : signIns.shownName('codex', signIn));
  // The worksheet: turns, commands, changes, and the cards the user answers.
  const worksheet = new Worksheet(db, events, (memberId) => {
    const member = members.find(memberId);
    return member ? projects.folderOf(member.project_id) : undefined;
  });
  // The play window's log: read for the turns' tickets and the "read this round" lines; written once the window
  // exists. A heavy card carries the sites read before it in its turn.
  const playLog = new PlayLog(db, path.join(options.home, 'play-shots'));
  // The play window's window passes: answered only from the window; those granted "until the quest ends" end when it
  // is accepted.
  const windowPasses = new WindowPasses(db);
  // Passes are cards of the waiting tray: the window reads them again on sheet.changed, as for the worksheet's.
  windowPasses.onChanged = (memberId) => events.publish('sheet.changed', memberId, { memberId });
  // robots.txt on a window pass, read for the member's own CLI.
  const robotsFetch = robotsFetcher(options);
  if (robotsFetch) {
    windowPasses.checkRobots = (memberId, site, sitePath) => {
      const cli = members.find(memberId)?.cli as RobotsCli | undefined;
      return checkRobots(site, cli ?? 'claude-code', sitePath, () => new Date().toISOString(), robotsFetch);
    };
  }
  worksheet.readSites = (memberId, turnId, before) => playLog.taintsBefore(memberId, turnId, before);
  // "This round": the member's open worksheet turn, else (no worksheet record, e.g. no hook) the running conversation.
  // What the member makes now (a proposal, a note, a lesson) keeps the sites read in it so far.
  const readSitesNow = (memberId: string): string[] => {
    const turnId = worksheet.openTurnOf(memberId) ?? sessions.runningFor(memberId)?.row.id;
    return turnId ? playLog.taints(memberId, turnId) : [];
  };
  // LUDYN's files in a project, only with the user's consent.
  const projectFiles = new ProjectFiles(db, events, (projectId) => projects.folderOf(projectId), seatsToName(options.home, process.env));
  let placesMovedRef: (projectId: string, kinds: readonly PlaceKind[]) => void = () => {};
  // Where LUDYN keeps what it makes for a project: the profile, or the project's folder where the user chose that.
  const projectPlaces = new ProjectPlaces({ db, home: options.home, folderOf: (projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined) });
  projectPlaces.exclude = { add: (projectId, line) => projectFiles.keepOut(projectId, line), remove: (projectId, line) => projectFiles.letIn(projectId, line), share: (projectId, folders) => projectFiles.shareLudyn(projectId, folders) };
  projectPlaces.onMoved = (projectId, kinds) => placesMovedRef(projectId, kinds);
  projectPlaces.onCodex = (projectId) => {
    people?.writeTeamFiles(projectId);
    events.publish('places.changed', projectId, { projectId });
  };
  const pictureFolders = (memberId: string) => {
    const member = members.find(memberId);
    const project = member ? projects.folderOf(member.project_id) : undefined;
    if (!member || project === undefined) return undefined;
    const codex = projectPlaces.codexFolder(member.project_id);
    return {
      // The last one: where an earlier LUDYN put them.
      known: [projectPlaces.shared(member.project_id), ...(codex === null ? [] : [codex]), project].map(picturesDir),
      to: () => picturesDir(projectPlaces.sharedWith(member.project_id, member.cli)),
    };
  };
  members.usageOf = (memberId) => usage.ofMember(memberId);
  usage.onMemberChanged = (memberId) => {
    if (members.find(memberId)) members.announce(memberId);
  };
  members.onProjectChanged = (projectId) => {
    if (projects.exists(projectId)) projects.announce(projectId);
  };
  const workspace = new WorkspaceStore(db);
  /** The user's name where LUDYN's words have its mark: for a member in that member's language, else in the window's. */
  const userName = () => settings.value<string>('general.userName');
  const asLanguage = (language: string | null | undefined) => (language === 'en' ? 'en' : 'zh-TW');
  const namedJson = (json: string) => nameUserInJson(json, userName(), asLanguage(settings.value<string>('language.interface')));
  const settings: SettingsStore = new SettingsStore({
    home: options.home,
    events,
    projectFolder: (projectId) => projects.folderOf(projectId),
    projectOfMember: (memberId) => members.find(memberId)?.project_id,
  });

  // Priority 8, "see what they were sent": one member's copy at a time, in LUDYN's own folder.
  const sentCopies = new SentCopies({
    home: options.home,
    env: options.env ?? process.env,
    envOf: (memberId) => ((member) => signIns.env(member?.cli ?? 'claude-code', member?.sign_in ?? ''))(members.find(memberId)),
    cliOf: (memberId) => members.find(memberId)?.cli,
    nameOf: (memberId) => members.find(memberId)?.name,
    runningSessionOf: (memberId) => sessions.runningFor(memberId)?.row.id,
  });
  members.keepingCopyOf = (memberId) => sentCopies.headOf(memberId);
  sentCopies.onMemberChanged = (memberId) => {
    if (members.find(memberId)) members.announce(memberId);
  };

  // Assigned below; sessions ask them what to tell a member about the human team and the Shelf.
  let people: People | undefined;
  let shelfRef: Shelf | undefined;
  let outsideRef: OutsideWiring | undefined;
  // The GDD is made after the file marks, which ask it whether a file is one of its own pages.
  let gddRef: Gdd | undefined;
  let questBranchesRef: QuestBranches | undefined;
  // What the boss said to each member, 7 days: a member's rule is the boss's only when its quote is part of it.
  const bossWords = new BossWords(db);
  // Purged at start and every hour, besides on every read and write.
  bossWords.start();
  standing = (projectId) => shelf.record.standing(projectId);
  const bossSaid = (memberId: string, source: BossWordsSource, text: string) => {
    const member = members.find(memberId);
    if (member) bossWords.record(member.project_id, memberId, source, text);
  };
  // What a member who was given the engine is told at the start; set where the engine is built.
  let engineBriefOf: (memberId: string) => string = () => '';
  const sessions = new SessionManager({
    home: options.home,
    host: options.terminalHost ?? noTerminalHost,
    adapters: options.adapters ?? { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: antigravityAdapter },
    env: options.env ?? process.env,
    signInEnv: (cli, signIn) => signIns.env(cli, signIn),
    enter: ({ id, name, cli, signIn }) => signIns.enter(cli, signIn, { id, name }),
    store: sessionStore,
    members,
    roles,
    settings,
    status: tracker,
    events,
    projectFolder: (projectId) => projects.folderOf(projectId),
    toolsFile: (projectId) => projectFiles.toolsFile(projectId),
    teamBrief: (projectId, memberId) => people?.brief(projectId, members.find(memberId)?.cli) ?? '',
    engineBrief: (memberId) => engineBriefOf(memberId),
    knowledgeBrief: (memberId, count) => shelfRef?.brief(memberId, count) ?? '',
    fitKnowledgeBrief: (memberId, fits) => shelfRef?.fitBrief(memberId, fits) ?? false,
    usage,
    worksheet,
    extraFolders: (memberId) => questBranchesRef?.foldersOf(memberId) ?? [],
    readFolders: (projectId) => {
      // There before the CLI starts: it takes only a folder that exists.
      const shared = projectPlaces.shared(projectId);
      mkdirSync(shared, { recursive: true });
      return [shared];
    },
    outsideStart: (cli, executable, env) => outsideRef!.start(cli, executable, env),
    onReport: (memberId, kind) => outsideRef?.reported(memberId, kind),
    onBegun: (memberId) => drafts.turnFinished(memberId),
    named: (text, language) => nameUser(text, userName(), asLanguage(language)),
    waitingWords: (memberId) => teamwork.waitingWords(memberId),
    queuedWords: (memberId) => teamwork.waitingWords(memberId, true),
    inTeam: (projectId) => people?.inTeam(projectId) ?? false,
    modelNames: () => modelNames.list(),
    modelReported: (model, name) => modelNames.reported(model, name),
    bossSaid,
    sentCopies,
    recordNamed: (conversationId, file) => conversations.named(conversationId, file),
  });
  // What was said and what is on hand, read from the CLIs' own records.
  const conversations: Conversations = new Conversations({
    env: options.env ?? process.env,
    signIns: { env: (cli, signIn) => signIns.env(cli, signIn), claude: () => signIns.named('claude-code') },
    store: sessionStore,
    worksheet,
    events,
    member: (memberId) => {
      const member = members.find(memberId);
      return member ? { cli: member.cli, folder: projects.folderOf(member.project_id) } : undefined;
    },
    handoffDir: (memberId) => places.handoffDir(memberId),
    pictureFolders: (memberId) => pictureFolders(memberId)?.known ?? [],
    usage: (memberId) => usage.ofMember(memberId),
    running: () => sessions.runningMembers(),
  });
  conversations.start();
  const sentCopiesTimer = setInterval(() => sentCopies.sweep(), SWEEP_EVERY_MS);
  sentCopiesTimer.unref();
  sentCopies.sweep();

  const drafts = new Drafts({
    db,
    events,
    pictureFolders,
    isRunning: (memberId) => tracker.get(memberId).running,
    canTake: (memberId) => tracker.canTake(memberId),
    begun: (memberId) => sessions.hasBegun(memberId) || (sessions.opensWithWords(memberId) && !sessions.holdsWords(memberId)),
    unbegun: (memberId) => tracker.get(memberId).running && !sessions.hasBegun(memberId),
    onList: (memberId) => sessions.startedOnList(memberId),
    canReceive: (memberId) => tracker.canReceive(memberId) && sessions.hasBegun(memberId) && !sessions.isDelivering(memberId) && !tracker.get(memberId).fresh && !sessions.startedOnList(memberId),
    deliver: (memberId, text, paths) => {
      if (!sessions.opensWithWords(memberId)) sessions.deliver(memberId, text, paths);
      else if (!sessions.beginWith(memberId, [text, ...paths].join('\n'))) throw conflict('member_working', 'The member cannot take a message before its first turn.');
    },
    bossSaid: (memberId, text) => bossSaid(memberId, 'box', text),
    held: (memberId) => carryOverRef?.holds(memberId) === true,
  });
  // Carry-over notes (own ideas 2.4), made further down: what is queued waits for a note being written.
  let carryOverRef: CarryOver | null = null;
  let dispatchRef: Dispatch | null = null;
  // Run sheet entries.
  const runSheet = new RunSheet({
    db,
    events,
    host: options.terminalHost ?? noTerminalHost,
    env: options.env ?? process.env,
    folderOfProject: (projectId) => projects.get(projectId).folderPath,
    handOver: (projectId, memberId, text) => {
      const member = members.find(memberId);
      if (!member || member.project_id !== projectId) throw notFound('member_not_found', 'No member of this project has this ID.');
      return drafts.handOver(memberId, text);
    },
  });
  // Pictures attached to messages long ago are cleared out.
  for (const project of projects.list()) {
    if (!project.folderMissing) removeOldPictures(project.folderPath);
    removeOldPictures(projectPlaces.shared(project.id));
    const codex = projectPlaces.codexFolder(project.id);
    if (codex !== null) removeOldPictures(codex);
  }

  // A quest accepted or sent back: what came of the lessons used in it is another (priority 10).
  const usesChanged = (questId: string) => {
    const used = db.prepare("SELECT u.project_id FROM knowledge_uses u JOIN quests q ON q.id = u.quest_id WHERE ? IN (q.id, q.parent_id) AND u.entity = 'lesson' LIMIT 1").get(questId) as { project_id: string } | undefined;
    if (used) events.publish('graph.changed', used.project_id, { projectId: used.project_id });
  };
  // What work outside LUDYN cost, and where its files came from.
  const costs = new Costs(db);
  const assetOrigins = new AssetOrigins(db, events);
  const teamwork = new Teamwork({
    db,
    events,
    costsOf: (questId) => costs.ofQuest(questId),
    // A quest accepted: its window passes granted "until the quest ends" are taken back.
    questEnded: (questId) => {
      windowPasses.endWithQuest(questId);
      usesChanged(questId);
    },
    ownBranch: (questId, parentId) => questBranchesRef?.of(questId, parentId),
    branchWords: (questId, parentId, memberId) => questBranchesRef?.words(questId, parentId, memberId) ?? '',
    member: (memberId) => members.find(memberId),
    membersOf: (projectId) => members.rowsOf(projectId),
    membersNamed: (name) => members.rowsNamed(name),
    roleTitle: (roleId) => (roles.exists(roleId) ? roles.get(roleId, 'zh-TW').title : ''),
    onlyReports: (roleId) => roles.presetOf(roleId) === PRODUCER,
    // On the CLI's own list of conversations nothing is put in until the CLI reports a turn: an Enter would choose one.
    // Nor before the CLI is past the questions of its start: the Enter would answer them for the user.
    canReceive: (memberId) => tracker.canReceive(memberId) && sessions.hasBegun(memberId) && !sessions.isDelivering(memberId) && !sessions.startedOnList(memberId),
    openWith: (memberId) => sessions.opensWithWords(memberId) && sessions.beginWith(memberId),
    deliver: (memberId, text) => sessions.deliver(memberId, text, []),
    defaultStaminaMs: () => {
      const minutes = settings.value<string>('quest.stamina');
      return minutes === 'unlimited' ? null : Number(minutes) * 60_000;
    },
    // A quest turned in must carry a picture: checked against the member's project folder, copied into the profile.
    pictures: {
      profileFolder: options.home,
      projectFolder: (projectId) => projects.folderOf(projectId),
      languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
      changedSince: (memberId, since) => worksheet.changedSince(memberId, since),
    },
  });
  // Copies of quests that no longer exist (their project was removed) are deleted at start.
  sweepPictures(options.home, (questId) => db.prepare('SELECT 1 FROM quests WHERE id = ?').get(questId) !== undefined);

  worksheet.questOf = (memberId) => teamwork.currentQuestOf(memberId)?.id ?? null;
  // The always-allow list: off until the user turns it on in the settings (worksheet.alwaysAllow, false).
  worksheet.alwaysAllow = {
    enabled: () => settings.value<boolean>('worksheet.alwaysAllow'),
    pausedAll: () => settings.value<boolean>('worksheet.alwaysAllowPaused'),
    list: new AllowList(db),
    projectOf: (memberId) => {
      const member = members.find(memberId);
      const folder = member ? projects.folderOf(member.project_id) : undefined;
      return member && folder ? { id: member.project_id, folder } : undefined;
    },
  };

  const drawer = new Drawer({ db, events, readSitesNow, member: (memberId) => members.find(memberId), projectExists: (projectId) => projects.exists(projectId),
    memberNamed: (name, projectId) => members.rowsNamed(name).find((member) => projectId === null || member.project_id === projectId),
    projectNamed: (name) => projects.list().find((project) => project.name.toLowerCase() === name.toLowerCase())?.id,
  });
  teamwork.closeOldStops();
  const stops = new Stops({
    teamwork,
    tail: (memberId, lines) => sessions.tailOf(memberId, lines),
    guessQuestions: () => settings.value<boolean>('desk.guessQuestions'),
    deliver: (memberId, text) => sessions.deliver(memberId, text, []),
    type: (memberId, keys) => sessions.typeInto(memberId, keys),
    running: (memberId) => tracker.get(memberId).running,
    now: (memberId) => tracker.get(memberId),
  });
  people = new People({
    home: options.home,
    named: namedJson,
    deviceKeys: options.deviceKeys === null ? null : options.deviceKeys ? readDeviceKeys(options.deviceKeys) : unprotectedKeys(options.home),
    keysProtected: options.keysProtected ?? false,
    ...(options.keepDeviceKeys ? { keepKeys: options.keepDeviceKeys } : {}),
    askPublic: publicAsker(options),
    events,
    projectIds: () => projects.list().filter((project) => !project.folderMissing).map((project) => project.id),
    projectFolder: (projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined),
    teamFolders: (projectId) => {
      const codex = projectPlaces.codexFolder(projectId);
      return [projectPlaces.shared(projectId), ...(codex === null ? [] : [codex])].map((folder) => path.join(folder, 'team'));
    },
    teamFilesFor: (projectId, cli) => {
      const folder = cli === 'codex' ? projectPlaces.codexFolder(projectId) : projectPlaces.shared(projectId);
      return folder === null ? null : path.join(folder, 'team');
    },
    busyMembers: (projectId) => members.rowsOf(projectId).filter((member) => tracker.get(member.id).turn !== null).map((member) => member.name),
    memberInProject: (memberId, projectId) => {
      const member = members.find(memberId);
      return member && member.project_id === projectId ? { name: member.name } : undefined;
    },
    handTo: (memberId, title, text) => void teamwork.assign(memberId, { title, text }),
    deliver: (memberId, text) => void sessions.deliver(memberId, text, []),
    exclusiveTypes: (projectId) => splitList(settings.valueForProject<string>('team.exclusiveTypes', projectId), /[\s,]+/),
    neverAnnounce: (projectId) => splitList(settings.valueForProject<string>('team.neverAnnounce', projectId), /,/),
    syncEveryMs: options.teamSyncMs,
    scanEveryMs: options.teamScanMs,
    whileReadingTeam: options.whileReadingTeam,
    whenSyncBegins: options.whenSyncBegins,
  });
  const team = people;
  // Knowledge and ideas, first version.
  const knowledgeSearch = new KnowledgeSearch(db, undefined, (projectId) => team.termGroups(projectId));
  // Vectors: queued from the start, worked through only when the model is there: a development build's
  // (LUDYN_EMBED_MODEL_DIR, or the one in LUDYN's own folder).
  const ownEmbedder = options.embedder || !MEANING_SEARCH ? null : workerEmbedder(findModel(options.home, (options.env ?? process.env)['LUDYN_EMBED_MODEL_DIR']));
  const embedder: Embedder = options.embedder ?? ownEmbedder ?? noEmbedder;
  const embeddings = new Embeddings({ db, embedder, off: !MEANING_SEARCH,vectorIndex: loadVectorIndex(db), onWritten: (projectIds) => projectIds.forEach((projectId) => events.publish('graph.changed', projectId, { projectId })) });
  knowledgeSearch.useEmbeddings(embeddings, embedder);
  const memberRow = (memberId: string) => members.find(memberId);
  const questState = (questId: string) => {
    try {
      const quest = teamwork.get(questId);
      return { holderName: quest.holder.kind === 'boss' ? '' : quest.holder.name, finished: quest.acceptedAt !== null, dropped: quest.droppedAt !== null };
    } catch {
      return undefined;
    }
  };
  const scrapPictures = new ScrapPictures(db, options.home);
  scrapPictures.sweep();
  const bench = new Bench({
    napkinTitle: (napkinId) => napkinsRef?.brief(napkinId)?.title,
    db,
    events,
    search: knowledgeSearch,
    pictures: scrapPictures,
    outsideName: (memberId) => {
      const row = members.findAny(memberId);
      return row?.project_id === null ? row.name : undefined;
    },
    projectExists: (projectId) => projects.exists(projectId),
    member: memberRow,
    assignQuest: (memberId, title, text, more) => teamwork.assign(memberId, { title, text, ...more }),
    service: (serviceId) => serviceMembers.list().find((one) => one.id === serviceId),
    assignToService: (serviceId, title, text) => teamwork.assignService(serviceId, { title, text }),
    dropInDrawer: (memberId, text) => drawer.dropByUser({ memberId, text }),
    quest: questState,
    drawerNote: (noteId) => {
      try {
        return { questId: drawer.get(noteId).questId };
      } catch {
        return undefined;
      }
    },
  });
  const shelf = new Shelf({
    readSitesNow,
    db,
    events,
    search: knowledgeSearch,
    projectExists: (projectId) => projects.exists(projectId),
    projectFolder: (projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined),
    member: memberRow,
    roleTitle: (roleId) => (roles.exists(roleId) ? roles.get(roleId, 'zh-TW').title : ''),
    commonGround: (projectId) => team.commonGroundFor(projectId),
    noticeFolders: (projectId) => team.myNoticeFolders(projectId),
    questsOf: (memberId) => teamwork.mine(memberId).map((quest) => `${quest.title}\n${quest.latest_note}`),
    questIdsOf: (memberId) => teamwork.mine(memberId).map((quest) => quest.quest_id),
    keptFile: (projectId, file) => projectPlaces.keptFile(projectId, file),
    // The one delivered to it; before any is (a start comes before the delivery), the one it gets first.
    questOf: (memberId) => teamwork.currentQuestOf(memberId)?.id ?? teamwork.mine(memberId)[0]?.quest_id ?? null,
    promote: (projectId, title, text) => void team.propose(projectId, 'Shelf / 書架', { kind: 'decision', title, text }),
    bossSaid: (memberId, claim) => bossWords.sentenceFor(memberId, claim),
    warnsBeforeActing: (cli) => adapterList[cli as CliId]?.warnsBeforeActing ?? true,
    // A new lesson's claim, as a passage, against the project's lesson vectors.
    nearestLessons: async (projectId, text) => {
      if (!embeddings.ready) return [];
      const [vector] = await embedder.embed([text]);
      return vector ? embeddings.nearestTo(projectId, vector, { entity: 'lesson', limit: 5 }).map((hit) => ({ lessonId: hit.entityId, score: hit.score })) : [];
    },
  });
  shelfRef = shelf;
  // The studio shelf: lessons the user carried beyond their project.
  const studio = new StudioShelf({
    db,
    events,
    search: knowledgeSearch,
    lesson: (lessonId) => shelf.original(lessonId),
    isStyleReference: (lessonId) => shelf.isStyleReference(lessonId),
    projectExists: (projectId) => projects.exists(projectId),
    projectName: (projectId) => (projects.exists(projectId) ? projects.get(projectId).name : ''),
    projectFolder: (projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined),
    projectEngine: (projectId) => (projects.exists(projectId) ? projects.get(projectId).engine : ''),
    member: memberRow,
  });
  shelf.studio = studio;
  // What the work teaches: send-backs, findings, play notes, estimates.
  const fromWork = new LessonsFromWork({ db, shelf, teamwork, events, memberExists: (memberId) => members.find(memberId) !== undefined });
  // A member's quests changed: work its catalog out with meaning too, before a start needs it.
  events.subscribe((event) => {
    if (event.topic !== 'quest.changed') return;
    const holder = (event.data as { holderMemberId?: string | null } | undefined)?.holderMemberId;
    if (typeof holder === 'string' && holder !== '') void shelf.prepareCatalog(holder).catch(() => {});
  });
  let roundTablesRef: RoundTables | undefined;
  let napkinsRef: Napkins | undefined;
  // The whiteboard page's reference cards read art references, made further down.
  let artRef: ArtReferences | undefined;
  const wiki = new Wiki({
    db,
    events,
    search: knowledgeSearch,
    projectExists: (projectId) => projects.exists(projectId),
    projectFolder: (projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined),
    member: memberRow,
    commonGround: (projectId) => team.commonGroundFor(projectId),
    assignQuest: (memberId, title, text) => teamwork.assign(memberId, { title, text }),
    dropInDrawer: (memberId, text) => drawer.dropByUser({ memberId, text }),
    keptFile: (projectId, file) => projectPlaces.keptFile(projectId, file),
    roundTableTurn: (ref) => (roundTablesRef ? roundTablesRef.turn(ref) !== null : false),
    napkin: (napkinId) => napkinsRef?.brief(napkinId),
  });
  const systemMaps = new SystemMaps({
    db,
    events,
    search: knowledgeSearch,
    projectExists: (projectId) => projects.exists(projectId),
    projectFolder: (projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined),
    member: memberRow,
    makeTopic: (projectId, name, paths) => shelf.saveTopic(projectId, { nameZh: name, paths }).id,
    reference: (refId) => artRef?.cardOf(refId),
    napkin: (napkinId) => napkinsRef?.brief(napkinId),
    scrap: (scrapId) => bench.brief(scrapId),
    napkinText: (napkinId) => {
      try {
        return napkinsRef?.text(napkinId);
      } catch {
        return undefined;
      }
    },
  });
  // The napkin (手繪紙).
  const napkins = new Napkins({ db, events, home: options.home, projectExists: (projectId) => projects.exists(projectId), member: memberRow });
  napkinsRef = napkins;
  // Side seats and round tables.
  const adapterList = options.adapters ?? { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: antigravityAdapter };
  const cliEnv = options.env ?? process.env;
  const cliPath = (cli: CliId) => settings.value<string>(cli === 'claude-code' ? 'cli.claudeCodePath' : cli === 'codex' ? 'cli.codexPath' : 'cli.antigravityPath');
  // The telephone on My Desk (calls/calls.ts).
  const calls = new Calls({
    db,
    adapters: adapterList,
    executablePath: cliPath,
    member: (id) => {
      const row = members.require(id);
      return { id: row.id, name: row.name, cli: row.cli, projectId: row.project_id, signIn: row.sign_in, model: row.model };
    },
    projectFolder: (id) => projects.folderOf(id),
    conversationOf: (id) => sessionStore.conversationWithTurns(id),
    signedIn: (cli, signIn) => signIns.forCall(cli, signIn),
    signInsFolder: signIns.root,
    folderOf: (cli, signIn) => signIns.folderOf(cli, signIn),
    spent: (use) => usage.callAnswered(use),
    named: (text, language) => nameUser(text, userName(), language),
  });
  const sideSeat = new SideSeat({ adapters: adapterList, signedIn: (cli) => signIns.signedInEnv(cli), executablePath: cliPath, maxAtOnce: () => settings.value<number>('sideSeat.max'), named: (text) => nameUser(text, userName(), asLanguage(settings.value<string>('language.interface'))) });
  // A system map grown from a napkin: the napkin as text, without its notes.
  const napkinGrows = new NapkinGrows({
    run: (input) => sideSeat.run(input),
    napkin: (napkinId) => napkins.text(napkinId),
    projectFolder: (projectId) => projects.folderOf(projectId),
    makeMap: (projectId, name, ops) => systemMaps.createMapWith(projectId, name, ops, 'grown from a napkin'),
  });
  // #30: a member writes the commit message, through a side seat with that member's CLI and model.
  const commitMessages = new CommitMessages({
    folderOf: (projectId) => projects.folderOf(projectId) ?? '',
    membersOf: (projectId) => members.rowsOf(projectId),
    modelOf: (member) => (member.model !== '' ? member.model : settings.value<string>(CLI_MODEL_SETTING[member.cli], member.id)),
    focusedMemberOf: (projectId) => projects.get(projectId).focusedMemberId,
    languageSetting: (projectId) => settings.valueForProject<string>('git.commitMessageLanguage', projectId),
    sideSeat,
    roomFolder: path.join(options.home, 'side-seat-room', 'commit-message'),
    ...(options.commitMessageTimeoutMs ? { timeoutMs: options.commitMessageTimeoutMs } : {}),
  });
  const roundTableMaterial = (projectId: string, ref: string): { title: string; text: string } | null => {
    try {
      if (ref.startsWith('scrap:')) {
        const scrap = bench.scrap(ref.slice(6));
        return { title: `Scrap: ${scrap.title}`, text: scrap.body };
      }
      if (ref.startsWith('wiki-page:')) {
        const page = wiki.page(ref.slice(10));
        return page.projectId === projectId ? { title: `Wiki page: ${page.titleZh || page.titleEn}`, text: page.blocks.map((block) => block.content).join('\n\n') } : null;
      }
      if (ref.startsWith('lesson:')) {
        const lesson = shelf.lesson(ref.slice(7));
        return { title: `Lesson: ${lesson.claim}`, text: lesson.detail };
      }
      if (ref.startsWith('system-map:')) {
        const map = systemMaps.map(ref.slice(11));
        if (map.projectId !== projectId) return null;
        const label = (nodeId: string) => map.nodes.find((node) => node.id === nodeId)?.label ?? '?';
        return { title: `System map: ${map.name}`, text: [...map.nodes.map((node) => `- ${node.label}${node.note ? `: ${node.note}` : ''}`), ...map.edges.map((edge) => `${label(edge.from)} → ${label(edge.to)}${edge.label ? ` (${edge.label})` : ''}`)].join('\n') };
      }
      if (ref.startsWith('file:')) return { title: `File: ${ref.slice(5)}`, text: projectPlaces.keptIn(projectId, ref.slice(5)) ? 'One of the documents kept outside the project folder, named below.' : `Read ${ref.slice(5)} in the project yourself (read-only).` };
    } catch {
      return null;
    }
    return null;
  };
  const roundTableSources = new RoundTableSources({
    db,
    folderOf: (projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined),
    keptIn: (projectId, file) => projectPlaces.keptIn(projectId, file),
    material: roundTableMaterial,
    wikiBlock: (projectId, ref) => {
      const found = wiki.pull(projectId, ref);
      return 'content' in found && found.content !== undefined ? { text: found.content } : null;
    },
    commonGround: (projectId) => team.commonGroundFor(projectId),
    ask: async (projectId, question) => [...(await shelf.ask(projectId, { question })).results.slice(0, 5).map((one) => one.ref), ...(await wiki.findBlocks(projectId, question, [], 3)).map((one) => one.ref)],
    scrapsLike: async (projectId, question) => (await knowledgeSearch.searchHybrid(projectId, question, { entity: 'scrap', limit: 4 })).map((hit) => `scrap:${hit.entityId}`),
  });
  const roundTables = new RoundTables({
    db,
    events,
    sideSeat,
    projectFolder: (projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined),
    defaultCli: () => settings.value<string>('sideSeat.cli') as CliId,
    cliAvailable: (cli) => resolveCli(adapterList[cli], cliEnv, cliPath(cli)) !== null,
    material: roundTableMaterial,
    kept: (projectId) => projectPlaces.keptDocuments(projectId),
    citable: (projectId, topic) => roundTableSources.citable(projectId, topic),
    source: (projectId, ref) => roundTableSources.find(projectId, ref),
    roleText: (roleId) => (roles.exists(roleId) ? roles.get(roleId, 'zh-TW').instructions : null),
    toScrap: (projectId, pileId, text, origin) => bench.createScrap(projectId, { pileId, body: text }, { kind: 'user', id: '' }, origin),
    toDrawer: (memberId, text) => drawer.dropByUser({ memberId, text }).id,
    toCommonGround: (projectId, title, text) => void team.propose(projectId, '圓桌 / Round table', { kind: 'decision', title, text }),
    toWiki: (pageId, text, source) => wiki.addBlock(pageId, { content: text, sources: [source] }),
    heldAll: () => teamwork.holdAll(),
  });
  roundTablesRef = roundTables;
  const roundTableClose = new RoundTableClose({
    db,
    events,
    table: (tableId) => roundTables.table(tableId),
    quest: (questId) => (db.prepare('SELECT 1 FROM quests WHERE id = ?').get(questId) ? teamwork.get(questId) : undefined),
    memberIn: (memberId, projectId) => members.find(memberId)?.project_id === projectId,
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
    keepForUser: (projectId, title, text) => teamwork.keepForUser(projectId, title, text).id,
    give: (questId, memberId) => void teamwork.move(questId, { memberId }),
    partsOf: (questId) => (db.prepare('SELECT id FROM quests WHERE parent_id = ?').all(questId) as Array<{ id: string }>).map(({ id }) => teamwork.get(id)),
    tell: (memberId, text) => teamwork.notice(memberId, text),
    questChanged: (questId) => teamwork.changedElsewhere(questId),
    wiki: {
      createPage: (projectId, title, language) => wiki.createPage(projectId, language === 'en' ? { titleEn: title } : { titleZh: title }),
      hasPage: (pageId) => db.prepare('SELECT 1 FROM wiki_pages WHERE id = ? AND removed_at IS NULL').get(pageId) !== undefined,
      removePage: (pageId) => wiki.removePage(pageId),
      addBlock: (pageId, content, kind, turnRef, after) => wiki.addBlock(pageId, { content, kind, ...(turnRef ? { sources: [{ kind: 'roundtable', ref: turnRef }] } : {}), ...(after ? { after } : {}) }),
      blockText: (blockId) => wiki.blockNow(blockId),
      editBlock: (blockId, content) => wiki.editBlock(blockId, { content }),
    },
  });
  const writeUps = new WriteUps({
    db,
    on: () => settings.value<boolean>('quest.askSkillCard'),
    member: (memberId) => members.find(memberId),
    quest: (questId) => db.prepare('SELECT title FROM quests WHERE id = ?').get(questId) as { title: string } | undefined,
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
    tell: (memberId, text) => teamwork.notice(memberId, text),
    changed: (memberId) => events.publish('sheet.changed', memberId, { memberId }),
  });
  // Turned on or off, the slips about it come or go at once.
  let asksAboutCards = settings.value<boolean>('quest.askSkillCard');
  events.subscribe((event) => {
    if (event.topic !== 'settings.changed') return;
    const now = settings.value<boolean>('quest.askSkillCard');
    if (now !== asksAboutCards) events.publish('sheet.changed', 'write-ups', {});
    asksAboutCards = now;
  });
  teamwork.onAccepted = (questId, memberId) => writeUps.accepted(questId, memberId);
  teamwork.slipHolds = (questId, parentId) => roundTableClose.holds(questId, parentId);
  teamwork.decidedFor = (questId, parentId) => roundTableClose.decidedFor(questId, parentId);
  const intake = new Intake({
    db,
    bench,
    member: memberRow,
    assignQuest: (memberId, title, text) => teamwork.assign(memberId, { title, text }),
    dropInDrawer: (memberId, text) => drawer.dropByUser({ memberId, text }),
    commonGroundDraft: (projectId, title, text) => void team.propose(projectId, '一口氣收件 / Brain dump', { kind: 'decision', title, text }),
    projectExists: (projectId) => projects.exists(projectId),
    // The second half.
    events,
    sideSeat,
    projectFolder: (projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined),
    defaultCli: () => settings.value<string>('sideSeat.cli') as CliId,
    cliAvailable: (cli) => resolveCli(adapterList[cli], cliEnv, cliPath(cli)) !== null,
    commonGround: (projectId) => team.commonGroundFor(projectId),
    // Scraps most like a text: by meaning when the model is there, else the full-text hits scored by words.
    scrapCandidates: async (projectId, text, limit) => {
      const live = (scrapId: string) => {
        try {
          const scrap = bench.scrap(scrapId);
          if (scrap.mergedInto || scrap.aside) return null;
          const pile = bench.board(projectId).piles.find((candidate) => candidate.id === scrap.pileId);
          return { scrapId, title: scrap.title, pile: pile?.name ?? '', body: scrap.body };
        } catch {
          return null;
        }
      };
      if (embedder.ready) {
        const hits = await embeddings.nearest(projectId, text, { entity: 'scrap', limit });
        return hits.flatMap((hit) => {
          const scrap = live(hit.entityId);
          return scrap ? [{ ...scrap, score: hit.score, by: 'meaning' as const }] : [];
        });
      }
      return knowledgeSearch
        .search(projectId, text, { entity: 'scrap', limit })
        .flatMap((hit) => {
          const scrap = live(hit.entityId);
          return scrap ? [{ ...scrap, score: overlap(text, scrap.body), by: 'words' as const }] : [];
        })
        .sort((a, b) => b.score - a.score);
    },
  });
  const tidy = new Tidy({
    db,
    events,
    sideSeat,
    bench,
    projectFolder: (projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined),
    defaultCli: () => settings.value<string>('sideSeat.cli') as CliId,
    cliAvailable: (cli) => resolveCli(adapterList[cli], cliEnv, cliPath(cli)) !== null,
    commonGround: (projectId) => team.commonGroundFor(projectId),
    questTitle: (questId) => {
      try {
        return teamwork.get(questId).title;
      } catch {
        return null;
      }
    },
  });
  const fold = new Fold({
    db,
    events,
    sideSeat,
    shelf,
    projectFolder: (projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined),
    defaultCli: () => settings.value<string>('sideSeat.cli') as CliId,
    cliAvailable: (cli) => resolveCli(adapterList[cli], cliEnv, cliPath(cli)) !== null,
    promoted: (projectId, lessonId) => team.lessonPromoted(projectId, lessonId),
  });
  removeOldSignIn(options.home);
  /** Without main there is nowhere to keep a secret: none is stored (never in clear). */
  const unavailableVault: SecretVault = { available: () => false, put: async () => {}, get: async () => undefined, remove: async () => {} };
  const updater = options.update
    ? new Updater({
        db,
        events,
        home: options.home,
        config: options.update,
        autoCheck: () => settings.value<boolean>('update.autoCheck'),
        fixed: () => fixNoteSending.list().flatMap(({ n, words, marks, fixedIn }) => (fixedIn ? [{ n, words: words.trim() || (marks.map((mark) => mark.note.trim()).find(Boolean) ?? ''), fixedIn }] : [])),
        runningCount: () => sessions.runningCount(),
        apply: (info) => options.update?.apply?.(info),
      })
    : null;
  const graph = new Graph({
    db,
    embeddings,
    sources: {
      lessons: (projectId) => shelf.mapItems(projectId).map((item) => ({ id: item.id, claim: item.claim, detail: item.detail, topicId: item.topicId, relatesTo: item.relatesTo, uses: item.uses })),
      wikiPages: (projectId) =>
        wiki.pages(projectId).map((summary) => {
          const page = wiki.page(summary.id);
          return { id: page.id, title: page.titleZh || page.titleEn, text: page.blocks.map((block) => block.content).join('\n\n'), topicId: page.topicId, blockIds: page.blocks.map((block) => block.id) };
        }),
      mapNodes: (projectId) => systemMaps.maps(projectId).flatMap((summary) => {
        const map = systemMaps.map(summary.id);
        return map.nodes.map((node) => ({ id: node.id, label: node.label, note: node.note, mapName: map.name, topicId: node.topicId }));
      }),
      mapEdges: (projectId) => systemMaps.maps(projectId).flatMap((summary) => systemMaps.map(summary.id).edges.map((edge) => ({ from: edge.from, to: edge.to }))),
      quests: (ids) => new Map(ids.flatMap((id) => {
        const row = db.prepare('SELECT title FROM quests WHERE id = ?').get(id) as { title: string } | undefined;
        return row ? [[id, row.title] as const] : [];
      })),
      topics: (projectId) => shelf.topics(projectId).map((topic) => ({ id: topic.id, name: topic.nameZh || topic.nameEn })),
      scraps: (projectId) => bench.board(projectId).piles.flatMap((pile) => pile.scraps.map((scrap) => ({ id: scrap.id, title: scrap.title, body: scrap.body, topics: scrap.topics }))),
      launches: (projectId) => {
        const rows = db.prepare('SELECT l.quest_id, s.scrap_id FROM launches l JOIN launch_scraps s ON s.launch_id = l.id WHERE l.project_id = ? AND l.quest_id IS NOT NULL').all(projectId) as Array<{ quest_id: string; scrap_id: string }>;
        const byQuest = new Map<string, string[]>();
        for (const row of rows) byQuest.set(row.quest_id, [...(byQuest.get(row.quest_id) ?? []), row.scrap_id]);
        return byQuest;
      },
    },
  });
  const codeMap = new CodeMap((projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined), (projectId) => events.publish('graph.changed', projectId, { projectId }));
  const meaningMap = new MeaningMap({ db, embeddings, lessons: (projectId) => shelf.mapItems(projectId) });
  const lessonMap = new LessonMap({ db, shelf: () => shelfRef, projectFolder: (projectId) => (projects.exists(projectId) ? projects.folderOf(projectId) : undefined) });
  // Test entries (the lesson map's "make 300 test lessons", the performance overlay): only when
  // a development build is started with the test tools (dev-build.ts).
  const testTools = testToolsOn(options.env ?? process.env);
  // "Source changed" within seconds of a new HEAD: only projects whose wiki quotes files.
  const heads = new Map<string, string>();
  const marks = new Map<string, string>();
  const headTimer = setInterval(() => {
    for (const projectId of wiki.projectsQuotingFiles()) {
      const folder = projects.exists(projectId) ? projects.folderOf(projectId) : undefined;
      if (!folder) continue;
      // Git is asked only once its files changed.
      const mark = gitMark(folder);
      if (marks.get(projectId) === mark) continue;
      marks.set(projectId, mark);
      void runGit(folder, ['rev-parse', 'HEAD']).then((result) => {
        const head = result.code === 0 ? result.stdout.toString().trim() : '';
        // In a repository and no answer: asked again.
        if (result.code !== 0 && mark !== '') marks.delete(projectId);
        if (heads.get(projectId) !== head) {
          heads.set(projectId, head);
          wiki.recheck(projectId);
          lessonMap.forgetFog(projectId);
        }
      });
    }
  }, options.headCheckMs ?? HEAD_CHECK_MS);
  headTimer.unref();
  // hand_over keeps what a member says about its skill cards; the cabinet is built after the tools.
  const skillReporter: { current: { report(memberId: string, code: string, outcome: 'followed' | 'deviated' | 'unused', note?: string): void } | null } = { current: null };
  // The game design doc: its folder lives in the project, this computer's side in the database; three member tools
  // and hand_over's design_doc_report. The screens and the API routes come later.
  const designLanguage = (memberId: string): 'zh-TW' | 'en' => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW');
  const designStore = new DesignStore(db, (projectId) => projects.get(projectId).folderPath, Date.now, {
    base: (projectId) => projectPlaces.base(projectId, 'design-doc') ?? projects.get(projectId).folderPath,
    chosen: (projectId, inProject) => projectPlaces.choose(projectId, 'design-doc', inProject),
  });
  // When "changed outside" is looked for, and whether a change came from git (read-only git).
  const designWatch = new DesignWatch({
    store: designStore,
    publish: (topic, id, data) => events.publish(topic, id, data),
    git: (cwd, args, gitOptions) => runGit(cwd, args, { timeoutMs: gitOptions.timeoutMs, profile: 'user' }),
    projectsWithDoc: () => (db.prepare('SELECT project_id FROM design_docs').all() as Array<{ project_id: string }>).map((row) => row.project_id).filter((projectId) => projects.exists(projectId)),
  });
  // Keeps the folder watchers up for every project with a doc: no git process here; HEAD is read from the reflog
  // when the git folder changes, and looked at on a timer only while the window has that page open.
  designWatch.watchAll();
  let lessonGuardTimer: ReturnType<typeof setInterval> | undefined;
  const designWatchTimer = setInterval(() => designWatch.watchAll(), options.headCheckMs ?? HEAD_CHECK_MS);
  designWatchTimer.unref();
  // The game's own text: files in the project's game-text/ folder, followed while LUDYN runs.
  const textChanged = (projectId: string) => events.publish('game_text.changed', projectId, { projectId });
  // A folder LUDYN just made is watched from then on, not from the timer's next look.
  const gameText = new GameTextStore({ db, backups: path.join(options.home, 'game-text-backups'), changed: (projectId) => (textChanged(projectId), gameTextWatch.look()) });
  const gameTextWatch = new GameTextWatch(() => projects.list().map((project) => ({ id: project.id, folder: projectPlaces.base(project.id, 'game-text') ?? project.folderPath })), textChanged);
  gameTextWatch.look();
  const gameTextTimer = setInterval(() => gameTextWatch.look(), options.headCheckMs ?? HEAD_CHECK_MS);
  gameTextTimer.unref();
  const designLinks = new DesignLinks(db, designStore, { questOf: (questId) => teamwork.get(questId), languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'), notice: (memberId, text) => teamwork.notice(memberId, text) });
  const designTargetOf = (projectId: string) => {
    const doc = designStore.doc(projectId);
    const readme = doc ? path.join(designStore.folderPath(projectId), 'README.md') : '';
    return readme && existsSync(readme) ? parseToc(readFileSync(readme, 'utf8')).targetPlayTime : null;
  };
  const designRounds = new DesignRounds(db, designStore, {
    builtDifferently: (linkId, note, memberId) => designLinks.builtDifferently(linkId, note, memberId),
    teamwork: { assign: (memberId, input) => teamwork.assign(memberId, input), get: (questId) => teamwork.get(questId), handOver: (callerId, input) => teamwork.handOver(callerId, input), desk: () => teamwork.desk(), reply: (itemId, input) => teamwork.reply(itemId, input) },
    languageOf: designLanguage,
    nameOf: (memberId) => members.find(memberId)?.name ?? memberId,
    memberProject: (memberId) => members.find(memberId)?.project_id,
    membersOf: (projectId) => members.rowsOf(projectId).map((row) => ({ id: row.id, name: row.name, roleId: row.role_id, rolePreset: roles.presetOf(row.role_id), cli: row.cli, hasTools: sessions.toolsMissing(row.id) === null })),
    targetOf: designTargetOf,
    simulationOf: (projectId, runId) => numbers.forMath(projectId, runId),
  });
  const designRedrafts = new DesignRedrafts(db, designStore, { languageOf: designLanguage, questOf: (questId) => teamwork.get(questId), notice: (memberId, text) => teamwork.notice(memberId, text), nameOf: (memberId) => members.find(memberId)?.name ?? memberId, publish: (topic, id, data) => events.publish(topic, id, data), simulationOf: (projectId, runId) => numbers.forMath(projectId, runId), sourceProblem: (projectId, before, after) => sourceProblem(before, after, (cite, language) => market.cite(cite, projectId, language)) });
  // Numbers: the user's goals, and simulations LUDYN runs itself in main's sealed room.
  const numbers = new Numbers({
    db,
    events,
    projectFolder: (projectId) => projects.get(projectId).folderPath,
    branchFolder: (questId) => questBranchesRef?.of(questId, teamwork.get(questId).parentId)?.folder,
    memberName: (memberId) => members.find(memberId)?.name ?? '',
    rolePreset: (memberId) => {
      const member = members.find(memberId);
      return member ? roles.presetOf(member.role_id) : null;
    },
    chaptersOf: (questId) => designLinks.ofQuest(questId).map((link) => link.chapterId),
    chapter: (projectId, chapterId) => {
      const accepted = designStore.accepted(projectId, chapterId);
      if (!accepted) return null;
      const chapter = parseChapter(accepted.text);
      return { title: chapter.title || accepted.file.replace(/\.md$/i, ''), numbers: chapter.numbers };
    },
    targetPlayTime: designTargetOf,
    ...(options.runInRoom ? { runInRoom: options.runInRoom } : {}),
    ...(options.drawSvg
      ? {
          draw: async (run, compare) => {
            const { svg, width, height } = runChart(run, compare, settings.value<string>('language.interface') === 'en' ? 'en' : 'zh-TW');
            const target = path.join(options.home, 'simulation-charts', `${run.id}.png`);
            return (await options.drawSvg!(svg, target, width * 2, height * 2)) ? target : null;
          },
        }
      : {}),
    engine: `LUDYN ${options.appVersion ?? '0.0.0'}, V8 ${process.versions.v8}`,
  });
  // Public data on released games: asked only when the user or a member looks one up.
  const market = new Market({
    db,
    version: options.appVersion ?? '0.0.0',
    ...marketSources(options),
    ...options.market,
    names: () => ({ projects: projects.list().map((project) => project.name), people: [...(people?.knownNames() ?? []), os.userInfo().username, os.hostname()] }),
    agreed: () => settings.value<boolean>('market.lookupsAgreed'),
    contact: () => settings.value<string>('market.contact'),
    used: (cite) => db.prepare("SELECT 1 FROM revisions WHERE entity = 'design_chapter' AND body LIKE ?1 UNION ALL SELECT 1 FROM design_redrafts WHERE text LIKE ?1 LIMIT 1").get(`%[^${cite}]%`) !== undefined,
    log: (line) => console.error(`[market] ${line}`),
  });
  // "請你登入" lines: one record for the routes and the play tools.
  const playSignIns = new PlaySignIns(db, events);
  const ownPorts = new OwnPorts();
  // Once per start: the tools' descriptions, which members read at their start, say the same all along.
  const playShown = settings.value<boolean>('playWindow.shown');
  // The play window: only under LUDYN's shell, where main holds the pages.
  const playCore = options.playChannel
    ? playWindowCore({
        db,
        events,
        passes: windowPasses,
        log: playLog,
        signIns: playSignIns,
        send: options.playChannel.send,
        memberProject: (memberId) => members.find(memberId)?.project_id,
        projectFolder: (projectId) => (projects.exists(projectId) ? projects.get(projectId).folderPath : undefined),
        branchFolders: (projectId) => questBranchesRef?.foldersIn(projectId) ?? [],
        branchOf: (memberId) => {
          const quest = teamwork.currentQuestOf(memberId);
          return quest ? (questBranchesRef?.questOf(quest.id) ?? null) : null;
        },
        ownPorts: () => ownPorts.list(),
        shown: () => playShown,
        questOf: (memberId) => teamwork.currentQuestOf(memberId)?.id ?? null,
        turnOf: (memberId) => worksheet.openTurnOf(memberId) ?? sessions.runningFor(memberId)?.row.id ?? null,
        languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
        nameOf: (memberId) => members.find(memberId)?.name ?? memberId,
        // Each operating action on a payment or account page is one heavy slip on the worksheet (reason
        // play-sensitive); the helper is defined further down and only called once members act.
        askClearance: async ({ memberId, tool, url, target }) => (await askHeavyClearance(memberId, tool, { url, target }, 'play-sensitive')).allowed,
      })
    : null;
  if (playCore) options.playChannel!.listen((message) => void playCore.handle(message));
  ownPorts.onChange = (ports) => options.playChannel?.send({ type: 'play.ports', ports });
  // Second version: members suggest from their own play window screenshots; the window is told.
  const art = new ArtReferences(db, {
    projectFolder: (projectId) => projectPlaces.base(projectId, 'art-reference'),
    ownFolder: (projectId) => projects.folderOf(projectId),
    inProject: (projectId) => projectPlaces.inProject(projectId, 'art-reference'),
    chosen: (projectId, inProject) => projectPlaces.choose(projectId, 'art-reference', inProject),
    member: (memberId) => {
      const member = members.find(memberId);
      return member ? { name: member.name, projectId: member.project_id } : undefined;
    },
    shot: (shotId) => playLog.shot(shotId),
    questOf: (memberId) => {
      const quest = teamwork.currentQuestOf(memberId);
      const row = quest ? (db.prepare('SELECT title FROM quests WHERE id = ?').get(quest.id) as { title: string } | undefined) : undefined;
      return quest && row ? { id: quest.id, title: row.title } : null;
    },
    readSitesNow,
    onSuggestions: (boardId) => events.publish('art.suggestions', boardId, { boardId }),
    referenceGone: (refId) => systemMaps.referenceGone(refId),
  });
  artRef = art;
  // Fourth version, part two: the board's whiteboard; members read it as text and only leave suggestions.
  const whiteboards = new ArtWhiteboards(db, art, {
    member: (memberId) => {
      const member = members.find(memberId);
      return member ? { name: member.name, projectId: member.project_id } : undefined;
    },
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
    changed: (boardId) => events.publish('art.board', boardId, { boardId }),
  });
  // The style book (art references, third version).
  const styleBooks = new StyleBooks(db, {
    art,
    projectFolder: (projectId) => projectPlaces.base(projectId, 'art-reference'),
    // A member who cannot read it there is told of the version only; the Shelf's lesson has what it says.
    bookFor: (projectId, memberId, file) => {
      const full = path.join(projectPlaces.base(projectId, 'art-reference')!, file);
      if (projectPlaces.inProject(projectId, 'art-reference')) return file;
      if (members.find(memberId)?.cli !== 'codex') return full;
      const to = projectPlaces.codexFolder(projectId);
      if (to === null || !existsSync(full)) return null;
      mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
      copyFileSync(full, path.join(to, file));
      return path.join(to, file);
    },
    picturesFor: (projectId, memberId, files) => {
      const from = path.join(projectPlaces.base(projectId, 'art-reference')!, 'art-reference');
      if (projectPlaces.inProject(projectId, 'art-reference') || members.find(memberId)?.cli !== 'codex') return from;
      const to = path.join(projectPlaces.sharedWith(projectId, 'codex'), 'art-reference');
      for (const file of files) {
        if (!existsSync(path.join(from, file))) continue;
        mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
        copyFileSync(path.join(from, file), path.join(to, file));
      }
      return to;
    },
    teamwork: {
      assign: (memberId, input) => teamwork.assign(memberId, input),
      waivePicture: (questId, input) => teamwork.waiveByLudyn(questId, input),
      handOver: (callerId, input) => teamwork.handOver(callerId, input),
      desk: () => teamwork.desk(),
      accept: (itemId, via, seen) => teamwork.accept(itemId, via, seen),
      sendBack: (itemId, input) => teamwork.sendBack(itemId, input),
    },
    shelf: { put: (projectId, input, author, options) => shelf.put(projectId, input, author, options), edit: (lessonId, input) => shelf.edit(lessonId, input) },
    membersOf: (projectId) => members.rowsOf(projectId).map((row) => ({ id: row.id, name: row.name, roleId: row.role_id, rolePreset: roles.presetOf(row.role_id), cli: row.cli, hasTools: sessions.toolsMissing(row.id) === null })),
    nameOf: (memberId) => members.find(memberId)?.name ?? memberId,
    roleOf: (memberId) => {
      const roleId = members.find(memberId)?.role_id;
      return roleId && roles.exists(roleId) ? { zh: roles.get(roleId, 'zh-TW').title, en: roles.get(roleId, 'en').title } : { zh: '', en: '' };
    },
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
    publish: (boardId) => events.publish('style-book.changed', boardId, { boardId }),
    questOpen: (questId) => {
      try {
        return teamwork.get(questId).acceptedAt === null;
      } catch {
        return false;
      }
    },
    questOf: (questId) => {
      try {
        const quest = teamwork.get(questId);
        return { projectId: quest.projectId, holderMemberId: quest.holderMemberId };
      } catch {
        return null;
      }
    },
    currentQuestOf: (memberId) => teamwork.currentQuestOf(memberId)?.id ?? null,
  });
  // Store preparation, batch 3: 交給隊員 and the member's text drafts, taken in only on the store page (like the style book).
  const storeDrafts = new StoreDrafts(db, {
    teamwork: {
      assign: (memberId, input) => teamwork.assign(memberId, input),
      waivePicture: (questId, input) => teamwork.waiveByLudyn(questId, input),
      handOver: (callerId, input) => teamwork.handOver(callerId, input),
      desk: () => teamwork.desk(),
      accept: (itemId, via, seen) => teamwork.accept(itemId, via, seen),
    },
    member: (memberId) => {
      const row = members.find(memberId);
      return row ? { name: row.name, projectId: row.project_id, cli: row.cli } : undefined;
    },
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
    publish: (projectId) => events.publish('store.drafts', projectId, { projectId }),
  });
  teamwork.acceptGuard = (questId) => {
    styleBooks.guardAccept(questId);
    storeDrafts.guardAccept(questId);
    assetOrders.guardAccept(questId);
  };
  teamwork.onBossWords = (_projectId, memberId, source, text) => bossSaid(memberId, source, text);
  teamwork.onSentBack = (questId) => {
    usesChanged(questId);
    styleBooks.sentBack(questId);
    storeDrafts.sentBack(questId);
  };
  const storeTools = [
    {
      // Store preparation, batch 3.
      name: 'store_draft',
      description: "Give back the text you were asked to write for the project's Steam store page (its name, short or long description, or tags). LUDYN turns your quest in with it; it takes effect only when the user has seen its difference from what is in use and used it.",
      inputSchema: {
        type: 'object',
        properties: {
          item: { type: 'string', enum: [...TEXT_ITEMS], description: 'The item you were asked to write, as the quest says.' },
          text: { type: 'string', description: 'The whole text, ready to be used as it is (plain text).' },
        },
        required: ['item', 'text'],
      },
      run: (memberId: string, args: Record<string, unknown>) => {
        const done = storeDrafts.draft(memberId, args);
        return { item: done.item, said: 'Turned in; it waits for the user to see the changes and use it.' };
      },
    },
  ];
  teamwork.onAssign = (quest) => styleBooks.citeOnAssign(quest);
  // Who a quest looks like work for.
  const assignAdvisor = new AssignAdvisor({
    db,
    membersOf: (projectId) => members.rowsOf(projectId),
    roles: (language) => roles.list(language),
    presetOf: (roleId) => roles.presetOf(roleId),
    usable: (member) => sessions.toolsMissing(member.id) === null,
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
    services: (projectId) => servicesToSuggest(db, projectId),
  });
  teamwork.scopeNote =(quest) => assignAdvisor.noteFor(quest);
  // The member outside every project.
  const outsideWiring = wireOutside({ db, home: options.home, documents: options.documents, env: options.env ?? process.env, events, members, roles, projects, settings, sessions, tracker, worksheet, bench, teamwork });
  outsideRef = outsideWiring;
  signIns.noteEarlier();
  signIns.settle();
  // Known before anything starts by itself: is somebody signed in to the ones LUDYN uses? Not asked for a CLI no member has.
  for (const cli of CLIS_WITH_OWN_SIGN_INS) if (signIns.hasMembers(cli)) void signIns.ask(cli, '');
  shelf.isStyleReference = (lessonId) => styleBooks.isStyleLesson(lessonId);
  // Built further down; members only call once core is up.
  const engineTurnsRef: { current: EngineTurns | null } = { current: null };
  const engineTurnIn = () => ({
    turns: engineTurnsRef.current!,
    languageOf: designLanguage,
    refuse: (memberId: string, questId: string, note: string, reason: string) => teamwork.refuseTurnIn(memberId, questId, note, reason),
    pictures: (questId: string) => teamwork.pictures(questId),
  });
  const tools: ToolServer = new ToolServer([...(playCore?.tools ?? []), ...withEngineTurnIn(teamTools(teamwork, drawer, { report: (memberId, code, outcome, note) => skillReporter.current?.report(memberId, code, outcome, note) }, (memberId, questId, reports) => designRounds.report(questId, reports, memberId), (memberId, questId, reports) => shelf.reportUses(memberId, questId, reports), fromWork, numbers), engineTurnIn), ...simulationTools(numbers, { projectOf: (memberId) => members.get(memberId).projectId, questOf: (memberId, questId) => teamwork.read(memberId, questId).id }), ...peopleTools(team, (memberId) => members.find(memberId)), ...benchTools(bench), ...shelfTools(shelf, (memberId) => members.find(memberId), wiki, systemMaps), ...artTools(art, styleBooks), ...whiteboardTools(whiteboards), ...storeTools], (memberId, name) => {
    if (name === 'hand_over' || name === 'split_up') stops.handedOver(memberId);
  }, (memberId, name, args) => {
    // "Used in work": what a member pulls while holding a quest.
    if (name !== 'pull_from_shelf') return;
    const member = members.find(memberId);
    const ref = String(args['ref'] ?? '');
    if (!member) return;
    let used: { entity: string; id: string } | null = null;
    if (ref.startsWith('lesson:')) used = { entity: 'lesson', id: ref.slice(7) };
    else if (ref.startsWith('wiki-page:')) used = { entity: 'wiki_page', id: ref.slice(10) };
    else if (ref.startsWith('wiki-block:')) {
      const row = db.prepare('SELECT page_id FROM wiki_blocks WHERE id = ?').get(ref.slice(11)) as { page_id: string } | undefined;
      if (row) used = { entity: 'wiki_page', id: row.page_id };
    }
    if (!used) return;
    // The one they are on, not everything in their hands: what came of it says something about this.
    const quest = teamwork.currentQuestOf(memberId);
    if (quest) graph.recordUse(quest.id, member.project_id, used.entity, used.id);
    // Pulled in full: used, in the lesson's record too.
    if (used.entity === 'lesson') shelf.recordSeen(memberId, 'pull', [used.id]);
  });

  // Who changed which file (priority 2-2; version-control/file-marks.ts).
  // A line's origin (自研點子 2.6): a member's one main quest in hand, or null when there is none or more than one;
  // and a quest's main quest in a project (a part reads its main quest's).
  const heldQuest = (memberId: string): string | null => {
    const rows = db
      .prepare("SELECT id, parent_id FROM quests WHERE holder_member_id = ? AND accepted_at IS NULL AND delivered_at IS NOT NULL AND origin <> 'drawer'")
      .all(memberId) as Array<{ id: string; parent_id: string | null }>;
    const mains = [...new Set(rows.map((row) => row.parent_id ?? row.id))];
    return mains.length === 1 ? mains[0]! : null;
  };
  const mainQuest = (projectId: string, questId: string): { id: string; title: string } | undefined => {
    const row = db.prepare('SELECT id, title, parent_id, project_id FROM quests WHERE id = ?').get(questId) as { id: string; title: string; parent_id: string | null; project_id: string } | undefined;
    if (!row || row.project_id !== projectId) return undefined;
    if (row.parent_id === null) return { id: row.id, title: row.title };
    const main = db.prepare('SELECT id, title FROM quests WHERE id = ?').get(row.parent_id) as { id: string; title: string } | undefined;
    return main ? { id: main.id, title: main.title } : undefined;
  };
  let originsRef: Origins | null = null;
  const fileMarks = new FileMarks({
    db,
    questOf: heldQuest,
    folderOf: (projectId) => projects.folderOf(projectId) ?? undefined,
    projectOf: (memberId) => members.find(memberId)?.project_id,
    rosterOf: (projectId) => members.listOf(projectId).map((member) => ({ id: member.id, name: member.name, position: member.position })),
    // The GDD's own pages as LUDYN wrote them are never a member's change.
    ludynsOwn: (projectId, file, absolute) => gddRef?.isOwnFile(projectId, file, absolute) ?? false,
  });
  onNowChange = (memberId, now, before) => {
    const member = members.find(memberId);
    if (!member) {
      outsideRef?.nowChanged(memberId);
      return;
    }
    // Who changed which file (priority 2-2): the changed files are listed when a turn begins and when it ends.
    if (before.turn === null && now.turn !== null) void fileMarks.turnBegan(memberId);
    if (before.turn !== null && now.turn === null) void fileMarks.turnEnded(memberId).catch(() => {});
    // A line's origin (自研點子 2.6): the commits made with `git commit` during the turn.
    if (before.turn === null && now.turn !== null) originsRef?.turnBegan(memberId);
    if (before.turn !== null && now.turn === null) void originsRef?.turnEnded(memberId).catch(() => {});
    events.publish('member.now', memberId, { memberId, projectId: member.project_id, now });
    dispatchRef?.memberMoved(memberId);
    // Thought to be signed out, and a turn went by: the user may have signed in in the member's own terminal.
    if (before.turn !== null && now.turn === null) signIns.maybeIn(member.cli, member.sign_in);
    // A finished turn: a carry-over note asked for goes in (or LUDYN asks for one at 90%), then a draft set to send goes
    // out, unless it waits for that note.
    if (before.turn !== null && now.turn === null && now.running) {
      try {
        carryOverRef?.turnFinished(memberId);
      } catch (error) {
        console.error('[carry-over] after a turn', error);
      }
      drafts.turnFinished(memberId);
    }
    stops.changed(memberId, now, before);
    // The time a turn took counts against the quest the member had in hand (its stamina).
    if (endedTurn(now, before)) teamwork.turnEnded(memberId, Date.now() - turnStart(now, before));
  };
  // Scheduled things. What came round before LUDYN opened was missed.
  const schedules = new Schedules({
    db,
    membersOf: (projectId) => members.rowsOf(projectId),
    command: (commandId) => {
      if (!runSheet.exists(commandId)) return undefined;
      const entry = runSheet.get(commandId);
      return { projectId: entry.projectId, name: entry.name };
    },
    assign: (memberId, input) => teamwork.assign(memberId, input),
    waiting: (questId) => db.prepare('SELECT 1 FROM quests WHERE id = ? AND accepted_at IS NULL AND delivered_at IS NULL AND holder_member_id IS NOT NULL').get(questId) !== undefined,
    held: () => teamwork.holdAll(),
    run: (commandId) => runSheet.run(commandId),
    changed: (projectId) => events.publish('schedules.changed', projectId, { projectId }),
  });
  schedules.tick(0);
  // Temporary helpers.
  const helpers = new Helpers({
    db,
    member: (memberId) => members.find(memberId),
    namesIn: (projectId) => members.rowsOf(projectId).map((member) => member.name),
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
    questOf: (memberId) => teamwork.currentQuestOf(memberId)?.id ?? null,
    create: (asker, name) => members.create(asker.project_id, { roleId: asker.role_id, cli: asker.cli, name, model: asker.model, effort: asker.effort, fastMode: asker.fast_mode === 1, extraInstructions: asker.extra_instructions, signIn: asker.sign_in }, sessions.languageOf(asker.id) === 'en' ? 'en' : 'zh-TW'),
    start: (memberId, askerId) => {
      asksLike(settings, askerId, memberId);
      sessions.start(memberId, { mode: 'fresh' });
    },
    givePart: (askerId, helperId, title, note) => teamwork.helperPart(askerId, helperId, title, note),
    part: (partId) => (db.prepare('SELECT 1 FROM quests WHERE id = ?').get(partId) ? teamwork.get(partId) : undefined),
    busy: (memberId) => tracker.get(memberId).turn !== null,
    leave: (memberId) => {
      const member = members.require(memberId);
      teamwork.memberLeaving(memberId);
      sessions.discardMember(memberId);
      settings.forgetMember(member.project_id, memberId);
      members.remove(memberId);
    },
    tell: (memberId, text) => teamwork.notice(memberId, text),
    changed: (memberId) => events.publish('sheet.changed', memberId, { memberId }),
  });
  tools.addTools(helperTools(helpers));
  const carryOver = new CarryOver({
    db,
    events,
    member: (memberId) => {
      const member = members.find(memberId);
      return member && member.project_id ? { id: member.id, name: member.name, projectId: member.project_id } : undefined;
    },
    running: (memberId) => sessions.runningFor(memberId)?.row.id ?? null,
    contextPercent: (memberId) => usage.ofMember(memberId)?.context?.usedPercent ?? null,
    inTurn: (memberId) => tracker.get(memberId).turn !== null,
    // Not a member without the tools (agy before it has connected), nor the member outside the projects.
    canHandIn: (memberId) => members.find(memberId) !== undefined && sessions.toolsMissing(memberId) === null,
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
    questOf: (memberId) => {
      const quest = teamwork.currentQuestOf(memberId);
      return quest ? { id: quest.id, title: teamwork.get(quest.id).title } : null;
    },
    tell: (memberId, text) => teamwork.notice(memberId, text),
    release: (memberId) => drafts.release(memberId),
    leaveInBox: (memberId, text) => drafts.leaveInBox(memberId, text),
  });
  carryOverRef = carryOver;
  tools.addTools(carryOverTools(carryOver));
  tools.addTools(napkinTools(napkins));
  tools.addTools(mapTools(systemMaps));
  members.onList = (memberId) => sessions.startedOnList(memberId);
  members.toolsMissingOf = (memberId) => sessions.toolsMissing(memberId);
  projectFiles.onChanged = (projectId, cli) => {
    for (const row of members.rowsOf(projectId)) if (row.cli === cli) members.announce(row.id);
  };
  members.isHelper = (memberId) => helpers.isHelper(memberId);
  let scheduleTicks = 0;
  let ticks = 0;
  const statusTimer = setInterval(() => {
    tracker.tick();
    if (++scheduleTicks % (SCHEDULE_TICK_MS / STATUS_TICK_MS) === 0) {
      schedules.tick();
      helpers.tick();
      dispatchRef?.tick();
    }
    // Whoever has become free gets what was waiting for them.
    teamwork.pumpAll();
    drafts.pumpStarts();
    // Drawer notes whose reminder time has come are announced once.
    for (const note of drawer.takeDueReminders()) events.publish('drawer.reminder', note.id, note);
    // Scraps set aside whose wake date came get a line on My Desk (appendix 2).
    bench.wakeDue();
    // Whether a running conversation's opening brief is out of date, every 30 seconds.
    if (++ticks % Math.max(1, Math.round((options.briefCheckMs ?? BRIEF_CHECK_MS) / STATUS_TICK_MS)) === 0) sessions.checkBriefs();
  }, STATUS_TICK_MS);
  statusTimer.unref();

  // Own tools: the user's own MCP servers, relayed to members through the one tool server. A heavy clearance slip on
  // the worksheet: only the user can allow it, and no answer within the time is a no. Without a running session there
  // is nobody to ask: no. Own tools use it (reason own-tool), and so does each operating action on a play window
  // payment or account page (reason play-sensitive). `voided`: the user allowed it, but it was not sent after all, and
  // the slip says why.
  const askHeavyClearance = async (memberId: string, toolName: string, input: Record<string, unknown>, reason: HeavyReason): Promise<Clearance> => {
    const live = sessions.runningFor(memberId);
    const member = members.find(memberId);
    if (!live || !member) return { allowed: false, voided: () => undefined };
    const giveUp = new AbortController();
    const timer = setTimeout(() => giveUp.abort(), options.ownToolsClearanceMs ?? OWN_TOOL_CLEARANCE_MS);
    timer.unref?.();
    const { itemId, output } = worksheet.ask(live.row.id, memberId, live.adapter.id, 'permission', { tool_name: toolName, tool_input: input, cwd: projects.folderOf(member.project_id) ?? '' }, giveUp.signal, [reason]);
    const answer = await Promise.race([output, new Promise<null>((resolve) => giveUp.signal.addEventListener('abort', () => resolve(null)))]);
    clearTimeout(timer);
    const decision = (answer as { hookSpecificOutput?: { decision?: { behavior?: string } } } | null)?.hookSpecificOutput?.decision;
    return { allowed: decision?.behavior === 'allow', voided: (why) => worksheet.voided(itemId, why) };
  };
  const ownTools = new OwnTools({
    db,
    events,
    vault: options.ownToolsVault ?? unavailableVault,
    folderOfProject: (projectId) => projectPlaces.base(projectId, 'own-tools'),
    member: (memberId) => members.find(memberId),
    languageOf: (memberId) => sessions.languageOf(memberId),
    // The user's environment, without anything LUDYN gives its own processes.
    baseEnv: Object.fromEntries(Object.entries(options.env ?? process.env).filter(([name]) => !name.startsWith('LUDYN_'))),
    ...(options.ownToolsCheckMs ? { checkEveryMs: options.ownToolsCheckMs } : {}),
    // A heavy own tool: the user's clearance slip, on the worksheet; only the user can allow it, and no answer within
    // the time is a no. Without a running session there is nobody to ask: no.
    askClearance: ({ memberId, server, tool, args }) => askHeavyClearance(memberId, `${server} / ${tool}`, args, 'own-tool'),
  });
  // What tools answer: the user's name for LUDYN's mark, in the language the member was told to reply in.
  tools.named = (memberId, text) => nameUserInJson(text, userName(), asLanguage(sessions.languageOf(memberId)));
  tools.perMember = {
    list: (memberId) => ownTools.toolsOf(memberId).map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
    call: (memberId, name, args) => ownTools.call(memberId, name, args),
  };
  // A project's game engine: a line of its own through the own tools.
  const engines = new Engines({
    db,
    events,
    ownTools,
    folderOf: (projectId) => projects.folderOf(projectId),
    env: options.env ?? process.env,
    ...(unityCliOf(options) ?? {}),
    ...(options.engineAskMs ? { askMs: options.engineAskMs } : {}),
  });
  const projectOfMember = (memberId: string) => members.find(memberId)?.project_id ?? undefined;
  const engineTurns = new EngineTurns({
    db,
    engines,
    projectOf: projectOfMember,
    currentQuestOf: (memberId) => teamwork.currentQuestOf(memberId),
    holdsQuest: (memberId, questId) => db.prepare('SELECT 1 FROM quests WHERE id = ? AND holder_member_id = ? AND accepted_at IS NULL').get(questId, memberId) !== undefined,
    onOwnBranch: (questId) => teamwork.get(questId).ownBranch != null,
    runningSessionOf: (memberId) => sessions.runningFor(memberId)?.row.id,
    nameOf: (memberId) => members.find(memberId)?.name ?? memberId,
    languageOf: designLanguage,
    askClearance: (memberId, tool, args) => askHeavyClearance(memberId, `Unity / ${tool}`, args, 'engine'),
    ...(options.engineIdleMs ? { idleMs: options.engineIdleMs } : {}),
    ...(options.engineWatchMs ? { watchMs: options.engineWatchMs } : {}),
  });
  const engineShots = new EngineShots({ db, home: options.home, engines, turns: engineTurns, projectOf: projectOfMember, languageOf: designLanguage, ...(options.engineShotApartMs ? { apartMs: options.engineShotApartMs } : {}) });
  engineTurnsRef.current = engineTurns;
  // Not for an Antigravity CLI member (it has no LUDYN tools), a temporary helper or an outside member, whatever the role.
  const letsEngine = (memberId: string) => members.find(memberId)?.cli !== 'antigravity' && !helpers.isHelper(memberId) && !outsideWiring.outside.isOutside(memberId);
  const hasEngine = (memberId: string) => letsEngine(memberId) && engines.givenTo(memberId, projectOfMember(memberId), members.find(memberId)?.role_id);
  engineBriefOf = (memberId) => (hasEngine(memberId) ? engineSays('brief', designLanguage(memberId)) : '');
  engines.turnsOf = (projectId) => engineTurns.view(projectId);
  teamwork.enginePicture = (questId, sha256) => engineShots.about(questId, sha256);
  tools.addTools(engineTools(engineTurns, engineShots));
  ownTools.engine = {
    projectOf: (serverId) => engines.linkOfServer(serverId)?.project_id ?? null,
    lets: letsEngine,
    grade: gradeOf,
    gate: (engineCall) => engineTurns.gate(engineCall),
    after: (engineCall, ok) => engineTurns.after(engineCall, ok),
  };
  registerEngineRoutes(router, { engines, turns: engineTurns, project: (id) => projects.get(id).id });
  void ownTools.start();

  // The skill cabinet: cards LUDYN writes itself or the user puts there; never a CLI's folders.
  const skills = new SkillCards({
    readSitesNow,
    db,
    events,
    home: options.home,
    ...(options.skillsBuiltinDir ? { builtinDir: options.skillsBuiltinDir, ...((options.handOutRoleCards ?? HAND_OUT) ? { defaults: ROLE_CARDS } : {}) } : {}),
    folderOfProject: (projectId) => projectPlaces.base(projectId, 'skills'),
    member: (memberId) => members.find(memberId),
  });
  sessions.skillCatalogOf = (memberId) => skills.catalogOf(memberId).map((card) => ({ code: card.code, name: card.name, whenToUse: card.whenToUse }));
  tools.addTools(skillTools(skills));
  skillReporter.current = skills;

  // Sending for proof (#19): check recipes the user registers and approves, run by LUDYN itself; exhibits kept in the
  // profile only. The two member tools are the reviewed ones.
  const checkRecipes = new CheckRecipes({ db, events, projectFolder: (projectId) => projects.folderOf(projectId) });
  const proofSlips = new Proofs({
    db,
    events,
    recipes: checkRecipes,
    env: cliEnv,
    proofsDir: path.join(options.home, 'proofs'),
    projectFolder: (projectId) => projects.folderOf(projectId),
    member: (memberId) => members.find(memberId),
    membersOf: (projectId) => members.listOf(projectId).map((member) => ({ id: member.id, project_id: member.projectId, role_id: member.roleId, name: member.name, cli: member.cli })),
    subjectOf: (memberId) => {
      const quest = teamwork.currentQuestOf(memberId);
      return quest ? `quest:${quest.id}` : `member:${memberId}:${sessions.runningFor(memberId)?.row.id ?? 'none'}`;
    },
    mask: (text) => ownTools.mask(text),
    leaveNote: ({ projectId, memberId, text }) => {
      drawer.dropFromLudyn({ text, projectId, memberId, source: 'proof', sourceName: settings.value<string>('language.interface') === 'en' ? 'Proof Slip' : '驗單' });
    },
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
    // The project setting on the Check Recipes tab (proofs.judgingSeat); on by default.
    seatAllowed: (projectId) => settings.valueForProject<boolean>('proofs.judgingSeat', projectId),
    installedClis: () => sessions.clis().filter((cli) => cli.executablePath !== null).map((cli) => cli.id),
    judge: (input) => judgeWithSeat(sideSeat, input),
  });
  tools.addTools(proofTools(proofSlips, (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW')));
  tools.addTools(designTools({ store: designStore, rounds: designRounds, redrafts: designRedrafts, projectOf: (memberId) => members.find(memberId)?.project_id, languageOf: designLanguage, goalsFor: (projectId, chapterIds) => numbers.goalsFor(projectId, chapterIds) }));
  tools.addTools(
    marketTools({
      market,
      languageOf: designLanguage,
      member: (memberId) => {
        const member = members.find(memberId);
        return member && { name: member.name, projectId: member.project_id ?? undefined, questId: teamwork.currentQuestOf(memberId)?.id ?? null };
      },
    }),
  );

  const status: CoreStatus = {
    service: 'ludyn-core',
    apiRevision: API_REVISION,
    oldestClientRevision: OLDEST_CLIENT_REVISION,
    appVersion: options.appVersion ?? '0.0.0',
    schemaVersion: currentSchemaVersion(db),
  };
  // Routes look the project up first, so its folder is known.
  const versionControl = new VersionControl(
    (projectId) => projects.folderOf(projectId) ?? '',
    (projectId) => members.listOf(projectId).map((member) => member.name),
    {
      marks: fileMarks,
      trailerOn: (projectId) => settings.valueForProject<boolean>('git.memberTrailer', projectId),
      memberName: (projectId, memberId) => members.listOf(projectId).find((member) => member.id === memberId)?.name,
    },
  );
  // A quest on a branch of its own.
  const questBranches = new QuestBranches({
    db,
    folderOf: (projectId) => projects.folderOf(projectId) ?? '',
    quest: (questId) => teamwork.get(questId),
    inTurn: (projectId, work) => versionControl.inTurn(projectId, work),
    designFolder: (projectId) => designStore.doc(projectId)?.folder ?? null,
    changed: (questId) => teamwork.changedElsewhere(questId),
    tell: (memberId, text) => teamwork.notice(memberId, text),
    busy: (questId) => (db.prepare('SELECT holder_member_id AS id FROM quests WHERE (id = ?1 OR parent_id = ?1) AND holder_member_id IS NOT NULL AND accepted_at IS NULL').all(questId) as Array<{ id: string }>).some(({ id }) => tracker.get(id).turn !== null),
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
  });
  questBranchesRef = questBranches;
  const origins = new Origins({
    db,
    folderOf: (projectId) => projects.folderOf(projectId) ?? undefined,
    projectOf: (memberId) => members.find(memberId)?.project_id,
    rosterOf: (projectId) => members.listOf(projectId).map((member) => ({ id: member.id, name: member.name })),
    memberName: (memberId) => members.find(memberId)?.name,
    mainQuest,
    foldersOf: (memberId) => questBranches.foldersOf(memberId),
    inTurn: (projectId, work) => versionControl.inTurn(projectId, work),
    marks: fileMarks,
  });
  versionControl.useOrigins(origins);
  questBranches.useOrigins(origins);
  originsRef = origins;
  // The decision wall: each request slip and round table decision, written at its stamp.
  const decisionWall = new DecisionWall(db, events);
  const questTitle = (questId: string | null): string | null => (questId ? ((db.prepare('SELECT title FROM quests WHERE id = ?').get(questId) as { title: string } | undefined)?.title ?? null) : null);
  worksheet.onDecided = ({ itemId, memberId, questions, answer, at, yoloSince }) => {
    const member = members.find(memberId);
    if (!member) return;
    const questId = worksheet.questOf(memberId);
    questions.forEach((question, index) => {
      const given = answer?.answers?.[question.question];
      const chosen = given === undefined ? -2 : question.options.findIndex((option) => option.label === given);
      decisionWall.record({
        projectId: member.project_id,
        source: 'slip',
        kind: answer ? 'question' : 'terminal',
        ref: `${itemId}#${index}`,
        question: { text: question.question },
        // The wall shows each option as the slip did: without a crew pick ending.
        options: question.options.map((option) => ({ text: shownLabel(option.label), by: member.name })),
        chosen: chosen >= 0 ? chosen : null,
        chosenText: given === undefined ? '' : shownAnswer(given),
        raisedBy: member.id,
        raisedName: member.name,
        questId,
        questTitle: questTitle(questId),
        at,
        yoloSince,
      });
    });
  };
  roundTableClose.onDecided = ({ slipId, tableId, projectId, text, questId, take }) => {
    const topic = (db.prepare('SELECT topic FROM round_tables WHERE id = ?').get(tableId) as { topic: string } | undefined)?.topic ?? '';
    decisionWall.record({ projectId, source: 'table', kind: 'table', ref: slipId, question: { text }, options: [{ text, by: null }], chosen: take ? 0 : -1, chosenText: take ? text : '', raisedBy: '', raisedName: '', questId, questTitle: questTitle(questId), tableId, tableTopic: topic });
  };
  helpers.onDecided = ({ id, member, task, allow }) => {
    const questId = teamwork.currentQuestOf(member.id)?.id ?? null;
    decisionWall.record({
      projectId: member.projectId,
      source: 'slip',
      kind: 'helper',
      ref: id,
      question: { key: 'say.helper.ask', params: { name: member.name, what: task } },
      options: [
        { key: 'do.play.allow', by: null },
        { key: 'do.sheet.deny', by: null },
      ],
      chosen: allow ? 0 : 1,
      raisedBy: member.id,
      raisedName: member.name,
      questId,
      questTitle: questTitle(questId),
    });
  };
  writeUps.onDecided = ({ id, projectId, memberId, questId, questTitle: title, times, write }) => {
    const name = members.find(memberId)?.name ?? '';
    decisionWall.record({
      projectId,
      source: 'slip',
      kind: 'write-up',
      ref: id,
      question: { key: 'say.writeUp.ask', params: { quest: title, n: times, name } },
      options: [
        { key: 'do.writeUp.write', by: null },
        { key: 'do.writeUp.not', by: null },
      ],
      chosen: write ? 0 : 1,
      raisedBy: memberId,
      raisedName: name,
      questId,
      questTitle: title,
    });
  };
  // The assistant's triage: a slip or a scrap the user hands to the project's resident assistant comes back as a
  // letter with a proposed working rule or a suggested round table.
  const person = (row: { id: string; name: string; project_id: string | null; role_id: string; cli: CliId }) => ({ id: row.id, name: row.name, projectId: row.project_id ?? '', roleId: row.role_id, cli: row.cli });
  const triage = new Triage({
    db,
    events,
    member: (memberId) => {
      const member = members.find(memberId);
      return member && member.project_id ? person(member) : undefined;
    },
    membersOf: (projectId) => members.rowsOf(projectId).map(person),
    projectFolder: (projectId) => projects.folderOf(projectId),
    running: (memberId) => sessions.runningFor(memberId) !== undefined,
    canHandIn: (memberId) => sessions.toolsMissing(memberId) === null,
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
    slip: (itemId) => worksheet.slipOf(itemId),
    answerSlip: (itemId, answers, note) => void worksheet.answer(itemId, { answers, note }),
    scrap: (scrapId) => {
      try {
        const scrap = bench.scrap(scrapId);
        return { projectId: bench.placeOf(scrapId).projectId, title: scrap.title, body: scrap.body };
      } catch {
        return null;
      }
    },
    questOf: (memberId) => {
      const quest = teamwork.currentQuestOf(memberId);
      return quest ? { id: quest.id, title: teamwork.get(quest.id).title } : null;
    },
    putLesson: async (projectId, claim, detail, matterId) => {
      // A lesson needs a source: the user's own stamp on the letter (user_said; its ref is the matter, as on the wall).
      const put = await shelf.put(projectId, { claim, detail, sources: [{ kind: 'user_said', ref: matterId }] }, { kind: 'rule', id: matterId });
      if (!('lessonId' in put)) throw new Error('the rule was not put on the shelf');
      return put.lessonId;
    },
    record: (input) => decisionWall.record(input),
    tell: (memberId, text) => teamwork.notice(memberId, text),
  });
  tools.addTools(triageTools(triage));
  const decidedBefore = worksheet.onDecided;
  worksheet.onDecided = (card) => {
    decidedBefore?.(card);
    triage.slipSettled(card.itemId);
  };
  // A slip YOLO has just stamped is not sent to the assistant first: it is already on its way.
  worksheet.onAsked = (itemId, memberId) => !worksheet.yoloInk(itemId) && triage.slipAsked(itemId, memberId);
  // "I'm away for a while": changes what the user is told and one sentence to the members; members may ask for a
  // round table only meanwhile; the report reads what happened.
  const away = new Away({
    db,
    events,
    runningMembers: () =>
      projects
        .list()
        .flatMap((project) => members.rowsOf(project.id))
        .filter((member) => sessions.runningFor(member.id) !== undefined)
        .map(person),
    member: (memberId) => {
      const member = members.find(memberId);
      return member && member.project_id ? person(member) : undefined;
    },
    membersOf: (projectId) => members.rowsOf(projectId).map(person),
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
    tell: (memberId, text) => teamwork.notice(memberId, text),
    startTable: (projectId, input) => roundTables.start(projectId, input),
    tableState: (tableId) => {
      try {
        const table = roundTables.table(tableId);
        return { topic: table.topic, state: table.state };
      } catch {
        return null;
      }
    },
    wrapUp: (tableId) => roundTables.wrapUp(tableId),
    quotaLow: () => usage.overview().notices.length > 0,
    heldAll: () => teamwork.holdAll(),
    questOf: (memberId) => teamwork.currentQuestOf(memberId)?.id ?? null,
  });
  tools.addTools(awayTools(away));
  events.subscribe((event) => {
    if (event.topic === 'session.started') away.sessionStarted((event.data as { memberId: string }).memberId);
    if (event.topic === 'session.ended') {
      const ended = event.data as { id: string; memberId: string };
      carryOver.sessionEnded(ended.id);
      triage.assistantEnded(ended.memberId);
    }
  });
  // YOLO: sees every card as it comes in; pauses while away; stop all ends it.
  const yolo = new Yolo({
    db,
    events,
    sheet: {
      stampAsYolo: (itemId, answers, mark, inkMs) => worksheet.stampAsYolo(itemId, answers, mark, inkMs),
      mark: (itemId, mark) => worksheet.markYolo(itemId, mark),
      takeBackYolo: (runId, by) => worksheet.takeBackYolo(runId, by),
      leftWet: (runId) => worksheet.yoloLeftWet(runId),
      marked: (runId) => worksheet.yoloMarked(runId),
    },
    away: () => away.state().now !== null,
    member: (memberId) => {
      const member = members.find(memberId);
      if (!member) return undefined;
      const projectId = member.project_id ?? '';
      return { name: member.name, projectId, projectName: projectId ? (projects.list().find((project) => project.id === projectId)?.name ?? '') : '' };
    },
    // Members whose permission mode is auto-accept send no clearances to LUDYN; the dialog lists them.
    autoAccept: () =>
      projects.list().flatMap((project) =>
        members
          .rowsOf(project.id)
          .filter((member) => settings.value<string>('cli.permissionMode', member.id) === 'auto')
          .map((member) => ({ memberId: member.id, name: member.name, projectName: project.name })),
      ),
  });
  worksheet.onArrived = (card) => yolo.arrived(card);
  worksheet.onAnswered = (memberId) => tracker.signal(memberId, 'activity');
  worksheet.onWaitsAgain = (memberId) => tracker.signal(memberId, 'needs-answer');
  events.subscribe((event) => {
    if (event.topic === 'away.changed') yolo.awayChanged();
  });
  const setHoldAllBefore = teamwork.setHoldAll.bind(teamwork);
  teamwork.setHoldAll = (on) => {
    const now = setHoldAllBefore(on);
    if (now) {
      away.holdAll();
      yolo.end('stop-all');
      dispatchRef?.holdAll();
    }
    return now;
  };
  // Service members: LUDYN calls the user's own tool itself, only when the user pressed Send; a server a service
  // member uses is never relayed to members.
  const serviceMembers = new ServiceMembers({
    db,
    events,
    ownTools,
    folderOfProject: (projectId) => projects.folderOf(projectId),
    home: options.home,
    member: (memberId) => members.find(memberId),
    languageOf: (memberId) => sessions.languageOf(memberId),
    questOf: (memberId) => {
      const current = teamwork.currentQuestOf(memberId);
      return current ? { id: current.id, title: teamwork.get(current.id).title } : null;
    },
    quest: (questId) => {
      if (!db.prepare('SELECT 1 FROM quests WHERE id = ?').get(questId)) return undefined;
      const quest = teamwork.get(questId);
      return { id: quest.id, projectId: quest.projectId, title: quest.title, holder: quest.holder.id, finished: quest.acceptedAt !== null };
    },
    keepForUser: (projectId, title, text) => teamwork.keepForUser(projectId, title, text).id,
    finishOwn: (questId) => void teamwork.finishOwn(questId),
    finishFor: (questId, serviceId, made) => void teamwork.finishForService(questId, serviceId, made),
    leaving: (serviceId) => teamwork.serviceLeaving(serviceId),
    notice: (memberId, text) => teamwork.notice(memberId, text),
    // Nobody was asked for its rights there, so the record says "not known" and stands first in the list.
    accepted: ({ service, callId, questId, title, files }) => void assetOrigins.add({ projectId: service.projectId, workId: callId, questId, questTitle: title, serviceName: service.name, received: 'service', files }, { tool: service.serverName, termsUrl: service.termsUrl }),
  });
  // One who works by hand: the folder its files come through, and accepting them.
  const assetOrders = new AssetOrders({
    db,
    events,
    home: options.home,
    services: serviceMembers,
    teamwork,
    fromWork,
    costs,
    origins: assetOrigins,
    folderOfProject: (projectId) => projects.folderOf(projectId),
    inboxBase: (projectId) => projectPlaces.base(projectId, 'inbox'),
    memberName: (memberId) => members.find(memberId)?.name,
    onBoard: (projectId, file) => {
      const ref = art.ofFile(projectId, file);
      return ref ? { name: file, license: ref.license, licenseNote: ref.licenseNote, author: ref.author, url: ref.origin === 'web' ? ref.url : '', usable: ref.usable } : null;
    },
    language: () => (settings.value<string>('language.interface') === 'en' ? 'en' : 'zh-TW'),
    lookEveryMs: options.assetLookMs,
    vault: options.ownToolsVault ?? unavailableVault,
    ...(options.tripoTestBase === undefined ? {} : { tripoTestBase: options.tripoTestBase }),
    ...(options.tripoLookMs === undefined ? {} : { tripoLookMs: options.tripoLookMs }),
  });
  ownTools.serviceServer = (serverId) => serviceMembers.usesServer(serverId);
  ownTools.serviceNames = (serverId) => serviceMembers.namesUsing(serverId);
  tools.addTools(serviceTools(serviceMembers));
  registerNumberRoutes(router, { numbers, fromWork, projectId: (id) => projects.get(id).id, questId: (id) => teamwork.get(id).id });
  registerRoutes(router, {
    assignAdvisor,
    fromWork,
    numbers,
    archive,
    studio,
    readFolder,
    away,
    yolo,
    service: serviceMembers,
    assetOrders,
    assetOrigins,
    triage,
    questBranches,
    origins,
    decisionWall,
    carryOver,
    meaningMap,
    codeMap,
    scrapPictures,
    helpers,
    usage,
    worksheet,
    conversations,
    windowPasses,
    playLog,
    projectFiles,
    places: projectPlaces,
    status,
    projects,
    roles,
    members,
    sessionStore,
    sessions,
    tracker,
    workspace,
    settings,
    drafts,
    teamwork,
    drawer,
    tools,
    ownTools,
    skills,
    checkRecipes,
    proofSlips,
    stops,
    people: team,
    bench,
    intake,
    knowledgeSearch,
    shelf,
    wiki,
    lessonMap,
    versionControl,
    commitMessages,
    runSheet,
    signIns,
    cliExtras,
    modelNames,
    systemMaps,
    napkins,
    napkinGrows,
    calls,
    roundTables,
    roundTableClose,
    writeUps,
    tidy,
    fold,
    updater,
    graph,
    embeddings,
    embedder,
    testTools,
    about: () => readAbout(status.appVersion, options.resourcesDir, BUILD_NAME),
  });
  // The game design doc's routes for the window (docs/api/design-doc.md).
  const designDocs = new DesignDocs(designStore, path.join(options.home, 'design-doc-trash'));
  registerDesignRoutes(router, {
    store: designStore,
    docs: designDocs,
    rounds: designRounds,
    redrafts: designRedrafts,
    links: designLinks,
    watch: designWatch,
    scraps: new DesignScraps(db, designStore, designRounds),
    templates: new DesignTemplates(db, designStore),
    projectId: (id) => projects.get(id).id,
    interfaceLanguage: () => (settings.value<string>('language.interface') === 'en' ? 'en' : 'zh-TW'),
    sessionMember: (sessionId) => {
      const row = sessionStore.find(sessionId);
      const member = row ? members.find(row.member_id) : undefined;
      return member ? { memberId: member.id, projectId: member.project_id } : undefined;
    },
    memberLanguage: designLanguage,
    fetched: (projectId) => versionControl.fetchedThisRun(projectId),
    goalLines: (projectId, chapterId) => numbers.goalsOfChapter(projectId, chapterId).map(goalLine),
  });
  registerMarketRoutes(router, { market, design: designStore, projectId: (id) => projects.get(id).id, interfaceLanguage: () => (settings.value<string>('language.interface') === 'en' ? 'en' : 'zh-TW') });
  // The check before acting: Claude Code's PreToolUse hook on commands and file writes.
  const lessonGuard = new LessonGuard({
    pitfalls: (projectId) => shelf.pitfallsWithMatch(projectId),
    warned: (memberId, lessonIds, held) => shelf.warned(memberId, lessonIds, held),
    warningThen: (rowIds, report) => shelf.record.warningThen(rowIds, report),
    goesAround: (who, action, cwd) => goesAroundEngine(engines, engineTurns, who, action, cwd),
  });
  lessonGuardTimer = setInterval(() => lessonGuard.sweep(), 60_000);
  registerLessonGuardRoutes(router, {
    guard: lessonGuard,
    who: (sessionId) => {
      const row = sessionStore.find(sessionId);
      const member = row ? members.find(row.member_id) : undefined;
      const folder = member?.project_id ? projects.folderOf(member.project_id) : undefined;
      return member && member.project_id && folder ? { sessionId, memberId: member.id, projectId: member.project_id, projectFolder: folder, language: designLanguage(member.id) } : undefined;
    },
    projectFolder: (projectId) => {
      projects.get(projectId);
      return projects.folderOf(projectId) ?? '';
    },
  });

  tools.addTools(outsideTools(outsideWiring.outside));
  tools.allows = (memberId, name) =>
    mayUseTool(outsideWiring.outside.isOutside(memberId), name) &&
    !(name === HELPER_TOOL && helpers.isHelper(memberId)) &&
    (!PRODUCER_TOOLS.includes(name) || roles.presetOf(members.find(memberId)?.role_id ?? '') === PRODUCER_ROLE) &&
    (name !== TEST_RESULT_TOOL || roles.presetOf(members.find(memberId)?.role_id ?? '') === TESTER_ROLE) &&
    (!ENGINE_TOOLS.includes(name) || hasEngine(memberId));
  registerOutsideRoutes(router, outsideWiring, () => ((her) => signIns.ask(her?.cli ?? 'claude-code', her?.sign_in ?? ''))(members.outside()));
  registerSentCopyRoutes(router, {
    copies: sentCopies,
    memberFolder: (memberId) => {
      const member = members.require(memberId);
      return member.project_id === null ? undefined : projects.folderOf(member.project_id);
    },
  });
  // Fix notes 回報: about LUDYN itself, kept in its own home folder only. Sending them, and on the developer's computer
  // fetching them: only where main gives an address.
  const fixNotesChanged = () => void events.publish('fixNotes.changed', 'fixNotes', null);
  const fixNotes = new FixNotes({ home: options.home, version: options.appVersion ?? '0.0.0', commit: BUILD_COMMIT, changed: fixNotesChanged });
  const { url: feedbackUrl = '', key: feedbackKey = '', devEveryMs } = options.feedback ?? {};
  const feedbackTimes = devEveryMs === undefined ? {} : { devEveryMs };
  const receivedFixNotes = new ReceivedFixNotes({ home: options.home, url: feedbackUrl, key: feedbackKey, version: options.appVersion ?? '0.0.0', language: () => (settings.value<string>('language.interface') === 'en' ? 'en' : 'zh-TW'), changed: fixNotesChanged, ...feedbackTimes });
  const fixNoteSending = new FixNoteSending({ home: options.home, notes: fixNotes, url: feedbackUrl, version: options.appVersion ?? '0.0.0', developer: receivedFixNotes.open, changed: fixNotesChanged, ...feedbackTimes });
  registerFixNoteRoutes(router, { notes: fixNotes, sending: fixNoteSending, received: receivedFixNotes });
  // Art references, first version.
  registerScheduleRoutes(router, schedules, (id) => projects.get(id).id);
  registerArtRoutes(router, { art, styleBooks, whiteboards, projectId: (id) => projects.get(id).id });
  // Fourth version, part three: the browser extension's pairings and its one local entrance (opened after the server).
  const browserPairings = new BrowserPairings(db, { changed: (what) => events.publish('browser.extension', 'pairings', what) });
  let browserGate: BrowserGate | null = null;
  let browserGateState: GateState = 'off';
  let browserGatePort: number | null = null;
  registerBrowserExtRoutes(router, { pairings: browserPairings, art, gateState: () => browserGateState, get port() { return browserGatePort; }, extensionFolder: options.browserGate?.extensionFolder ?? null, extensionFolderInstalled: options.browserGate?.extensionFolderInstalled ?? false });
  // The phone: pairing, the mailbox, notes written on the phone (they land in the drawer).
  const phoneMailbox = options.phone ? mailboxAt(options.phone.mailbox, options.phone.fetch) : null;
  const phonePairing = new PhonePairing(db, { named: namedJson, mailbox: phoneMailbox, mailboxUrl: options.phone?.mailbox ?? null, ...(options.phone?.clock ? { clock: options.phone.clock } : {}), ...(options.phone?.deskTimeoutMs ? { deskTimeoutMs: options.phone.deskTimeoutMs } : {}), computerName: () => settings.value<string>('phone.computerName'), changed: () => events.publish('phone', 'pairing', {}) });
  const phoneNotes = new PhoneNotes(db, { drawer, bench, deviceName: (deviceId) => phonePairing.deviceName(deviceId), ...(options.phone?.clock ? { clock: options.phone.clock } : {}), changed: (noteId) => events.publish('phone', 'notes', { noteId }) });
  const phoneBridge = new PhoneBridge({ pairing: phonePairing, router, mailbox: phoneMailbox, linkChanged: (link) => events.publish('phone', 'link', { link }), ...(options.phone?.clock ? { clock: options.phone.clock } : {}), ...(options.phone?.sweepMs ? { sweepMs: options.phone.sweepMs } : {}), ...(options.phone?.tidyMs ? { tidyMs: options.phone.tidyMs } : {}), ...(options.phone?.waits ? { waits: options.phone.waits } : {}) });
  registerPhoneRoutes(router, { pairing: phonePairing, notes: phoneNotes, bridge: phoneBridge });
  // The GDD area: the project's gdd/ folder, written from its content.
  const gddLanguage = (projectId: string): 'zh-TW' | 'en' => (db.prepare('SELECT language FROM gdd_folders WHERE project_id = ?').get(projectId) as { language: 'zh-TW' | 'en' } | undefined)?.language ?? 'zh-TW';
  // A paragraph read back from the GDD as a wiki block: a lone "## " line is a heading (as collect.ts writes one).
  const gddBlockShape = (text: string, was?: string) => (/^## \S/.test(text) && !text.includes('\n') ? { kind: 'heading', content: text.slice(3) } : { kind: was === 'heading' || was === undefined ? 'text' : was, content: text });
  const gdd = new Gdd({
    db,
    projectFolder: (projectId) => projectPlaces.base(projectId, 'gdd'),
    chosen: (projectId, inProject) => projectPlaces.choose(projectId, 'gdd', inProject),
    sources: (projectId) =>
      collectSources(
        {
          db,
          designFolder: (id) => (designStore.doc(id) ? designStore.folderPath(id) : null),
          chapters: (id) => (designStore.doc(id) ? designStore.chapters(id) : []),
          acceptedText: (id, chapterId) => designStore.accepted(id, chapterId)?.text ?? null,
          wikiPages: (id) => wiki.pages(id),
          wikiPage: (pageId) => wiki.page(pageId),
          boards: (id) => art.boards(id),
          boardRefs: (boardId) => {
            const folder = projectPlaces.base(art.view(boardId).board.projectId, 'art-reference');
            return art.view(boardId).refs.map((ref) => ({ take: ref.take, url: ref.url, site: ref.site, author: ref.author, license: ref.license, ...(ref.kind === 'image' && ref.file && folder ? { source: path.join(folder, ART_FOLDER, ref.file) } : {}) }));
          },
          styleText: (boardId) => {
            if (!styleBooks.view(boardId).live) return null;
            const row = db.prepare('SELECT file FROM style_books WHERE board_id = ?').get(boardId) as { file: string | null } | undefined;
            const folder = projectPlaces.base(art.view(boardId).board.projectId, 'art-reference');
            if (!row?.file || !folder) return null;
            try {
              return readFileSync(path.join(folder, row.file), 'utf8');
            } catch {
              return null;
            }
          },
          decisions: (id) => decisionWall.list(id),
        },
        projectId,
        (db.prepare('SELECT language FROM gdd_folders WHERE project_id = ?').get(projectId) as { language: 'zh-TW' | 'en' } | undefined)?.language ?? 'zh-TW',
      ),
    publish: (projectId) => events.publish('gdd.changed', projectId, { projectId }),
    ...(options.makeThumb ? { makeThumb: options.makeThumb } : {}),
    readBack: {
      putBackDir: path.join(options.home, 'gdd-put-back'),
      touchedNow: (projectId, file) => fileMarks.touchedNow(projectId, file),
      touchedSince: (projectId, file, since) => fileMarks.touchedSince(projectId, file, since),
      nameOf: (memberId) => members.find(memberId)?.name ?? memberId,
      // A redraft, or the encyclopedia's proposals (comma-separated), still waiting in the tray.
      draftWaiting: (draftId) => draftId.split(',').some((one) => (one.startsWith('prp_') ? wiki.proposalOpen(one) : designRedrafts.isWaiting(one))),
      chapter: {
        acceptedRaw: (projectId, chapterId) => designStore.accepted(projectId, chapterId)?.text ?? null,
        writeFromGdd: (projectId, chapterId, text, overHash) => designStore.writeFromGdd(projectId, chapterId, text, overHash).written,
        keep: (projectId, chapterId, text) => void designStore.keepFromGdd(projectId, chapterId, text),
        draft: (projectId, chapterId, memberId, text) => designRedrafts.fromGdd(projectId, chapterId, memberId, text),
        rename: (projectId, chapterId, title) => !('outside' in designDocs.rename(projectId, chapterId, title, README_LINE[gddLanguage(projectId)])),
        add: (projectId, title, body) => {
          const made = designDocs.addChapter(projectId, { title, numbers: false }, README_LINE[gddLanguage(projectId)]);
          designStore.write(projectId, made.chapterId, made.file, serializeChapter({ id: made.chapterId, ready: false, numbers: false, title, body }), 'gdd', { kind: 'user', id: '' });
          return made.chapterId;
        },
      },
      wiki: {
        blocks: (pageId) => wiki.page(pageId).blocks.map((block) => ({ id: block.id, text: blockText(block) })),
        // The boss's own edits (`sources: []`: a changed paragraph is "無出處", its old sources stay in its history).
        apply: async (pageId, edits) => {
          const kinds = new Map(wiki.page(pageId).blocks.map((block) => [block.id, block.kind]));
          for (const edit of edits) {
            if (edit.op === 'edit') await wiki.editBlock(edit.blockId, { ...gddBlockShape(edit.text, kinds.get(edit.blockId)), sources: [], reason: 'gdd' });
            else if (edit.op === 'add') await wiki.addBlock(pageId, { ...gddBlockShape(edit.text), after: edit.after ?? undefined });
            else wiki.removeBlock(edit.blockId);
          }
        },
        // A member's paragraphs: proposals on My Desk. New paragraphs have no block to propose on, so such a change
        // waits for the boss as it is.
        propose: (memberId, pageId, edits) => {
          if (edits.some((edit) => edit.op === 'add')) return null;
          const kinds = new Map(wiki.page(pageId).blocks.map((block) => [block.id, block.kind]));
          return wiki.proposeFromGdd(
            memberId,
            edits.map((edit) => (edit.op === 'remove' ? { blockId: edit.blockId, remove: true as const } : { blockId: edit.op === 'edit' ? edit.blockId : '', ...gddBlockShape(edit.text, edit.op === 'edit' ? kinds.get(edit.blockId) : undefined) })),
            'gdd',
          );
        },
        rename: (pageId, title) => wiki.renamePage(pageId, gddLanguage(wiki.page(pageId).projectId) === 'en' ? { titleEn: title } : { titleZh: title }),
        create: async (projectId, title, text) => {
          const pageId = wiki.createPage(projectId, gddLanguage(projectId) === 'en' ? { titleEn: title } : { titleZh: title });
          let after: string | undefined;
          for (const part of text.split(/\n{2,}/).map((one) => one.trim()).filter((one) => one !== '')) after = await wiki.addBlock(pageId, { ...gddBlockShape(part), ...(after ? { after } : {}) });
          return pageId;
        },
      },
      style: {
        confirm: async (pageId, text) => {
          const boardId = pageId.replace(/^style-/, '');
          await styleBooks.fromGdd(boardId, styleFieldsFrom(text, styleBooks.refNames(boardId)));
        },
      },
    },
  });
  gddRef = gdd;
  gdd.start();
  registerGddRoutes(router, { gdd, projectId: (id) => projects.get(id).id, language: () => (settings.value<string>('language.interface') === 'en' ? 'en' : 'zh-TW') });
  // The game's text: where a quest is worked on is its own branch's folder while there is one.
  const textAt = (projectId: string) => ({ folder: projectPlaces.base(projectId, 'game-text') ?? null, project: projects.folderOf(projectId) ?? null, branch: null });
  const textPlaceOf = (questId: string): { folder: string | null; project: string | null; branch: string | null } => {
    const quest = teamwork.get(questId);
    const own = questBranches.of(questId, quest.parentId);
    // A quest's own branch has the text only when the text is in the repository.
    if (!own || !existsSync(own.folder)) return textAt(quest.projectId);
    return { folder: projectPlaces.inProject(quest.projectId, 'game-text') ? own.folder : textAt(quest.projectId).folder, project: own.folder, branch: own.branch };
  };
  const gameTextExports = new GameTextExports(db, gameText);
  const gameTextQuests = new GameTextQuests(db, {
    store: gameText,
    assign: (memberId, input) => teamwork.assign(memberId, input),
    waivePicture: (questId, input) => teamwork.waiveByLudyn(questId, input),
    member: (memberId) => {
      const row = members.find(memberId);
      return row ? { projectId: row.project_id } : undefined;
    },
    languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'),
    folderOf: (questId) => textPlaceOf(questId).folder,
  });
  tools.addTools(
    gameTextTools({
      store: gameText,
      exports: gameTextExports,
      placeOf: (memberId) => {
        const projectId = members.find(memberId)?.project_id;
        if (!projectId) return null;
        const quest = teamwork.currentQuestOf(memberId);
        const { folder, project, branch } = quest ? textPlaceOf(quest.id) : textAt(projectId);
        return folder === null || project === null ? null : { projectId, folder, project, branch, questId: quest?.id ?? null };
      },
    }),
  );
  registerGameTextRoutes(router, { store: gameText, imports: new GameTextImports(gameText), exports: gameTextExports, quests: gameTextQuests, project: (id) => ({ id: projects.get(id).id, folder: projectPlaces.base(id, 'game-text') ?? projects.get(id).folderPath, project: projects.get(id).folderPath }), chosen: (projectId, inProject) => projectPlaces.choose(projectId, 'game-text', inProject), quest: (id) => teamwork.get(id).id });
  // Something went to another place: the watchers go along, before the old files are removed.
  placesMovedRef = (projectId, kinds) => {
    if (kinds.includes('game-text')) gameTextWatch.look();
    if (kinds.includes('design-doc')) designWatch.watchAll();
    if (kinds.includes('team')) people?.writeTeamFiles(projectId);
    if (kinds.includes('skills')) events.publish('skills.changed', 'skills', {});
    for (const topic of ['places.changed', 'design.changed', 'gdd.changed', 'game_text.changed']) events.publish(topic, projectId, { projectId });
  };
  registerPlacesRoutes(router, { places: projectPlaces, projectId: (id) => projects.get(id).id });
  // Store preparation: the checklist; only LUDYN's own window marks an item.
  const storePrep = new StorePrep(db, (projectId) => { try { projects.get(projectId); return true; } catch { return false; } }, Date.now, {
    playShotFile: (shotId) => playLog.shot(shotId)?.file,
    turnInPicture: (pictureId) => teamwork.readPicture(pictureId),
  });
  const storeWindowOnly = (request: { fromOwnWindow?: boolean }) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can change the store checklist.");
  };
  // Batch 3: the project's asset files and their sources (only listed, never judged).
  const storeAssets = new StoreAssets(db, (projectId) => projects.folderOf(projectId), (projectId) => {
    // Each art reference with a file, by its content (read through art references, which know where their folder is).
    return art.boards(projectId).flatMap((board) =>
      art.view(board.id).refs.filter((ref) => ref.file).flatMap((ref) => {
        try {
          return [{ sha256: createHash('sha256').update(art.readFile(ref.id).bytes).digest('hex'), board: board.name, license: ref.license }];
        } catch {
          return [];
        }
      }),
    );
  });
  router.add('GET', '/projects/:projectId/store/assets', (request) => ({ status: 200, body: storeAssets.list(projects.get(request.params.projectId!).id) }));
  router.add('POST', '/projects/:projectId/store/assets/source', async (request) => {
    storeWindowOnly(request);
    return { status: 200, body: storeAssets.setSource(projects.get(request.params.projectId!).id, await request.readJsonObject()) };
  });
  router.add('GET', '/projects/:projectId/store/drafts', (request) => ({ status: 200, body: { waiting: storeDrafts.waitingIn(projects.get(request.params.projectId!).id) } }));
  router.add('GET', '/projects/:projectId/store/drafts/:itemId', (request) => ({ status: 200, body: storeDrafts.of(projects.get(request.params.projectId!).id, request.params.itemId!) }));
  router.add('POST', '/projects/:projectId/store/give', async (request) => {
    storeWindowOnly(request);
    const body = await request.readJsonObject();
    return { status: 201, body: storeDrafts.give(projects.get(request.params.projectId!).id, String(body['item'] ?? ''), String(body['memberId'] ?? '')) };
  });
  router.add('POST', '/projects/:projectId/store/drafts/:draftId/use', (request) => {
    storeWindowOnly(request);
    const projectId = projects.get(request.params.projectId!).id;
    storeDrafts.use(projectId, request.params.draftId!);
    return { status: 200, body: storePrep.view(projectId) };
  });
  router.add('GET', '/quests/:questId/store-draft', (request) => ({ status: 200, body: { draft: storeDrafts.projectOfQuest(request.params.questId!) } }));
  router.add('GET', '/projects/:projectId/store/candidates', (request) => ({ status: 200, body: { items: storePrep.candidates(request.params.projectId!, request.query.get('from')) } }));
  router.add('GET', '/projects/:projectId/store/pictures/:source/:sourceId', (request) => ({ status: 200, file: storePrep.picture(request.params.projectId!, request.params.source!, request.params.sourceId!) }));
  router.add('POST', '/projects/:projectId/store/shots', async (request) => {
    storeWindowOnly(request);
    return { status: 201, body: storePrep.pickShot(request.params.projectId!, await request.readJsonObject()) };
  });
  router.add('PATCH', '/projects/:projectId/store/shots/:shotId', async (request) => {
    storeWindowOnly(request);
    return { status: 200, body: storePrep.setShotAllAges(request.params.projectId!, request.params.shotId!, (await request.readJsonObject())['allAges']) };
  });
  router.add('DELETE', '/projects/:projectId/store/shots/:shotId', (request) => {
    storeWindowOnly(request);
    return { status: 200, body: storePrep.removeShot(request.params.projectId!, request.params.shotId!) };
  });
  router.add('GET', '/projects/:projectId/store', (request) => ({ status: 200, body: storePrep.view(request.params.projectId!) }));
  router.add('POST', '/projects/:projectId/store/:itemId/state', async (request) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can mark a checklist item.");
    return { status: 200, body: storePrep.setState(request.params.projectId!, request.params.itemId!, (await request.readJsonObject())['state']) };
  });
  router.add('GET', '/quests/:questId/style-comparison', (request) => ({ status: 200, body: { books: styleBooks.comparison(request.params.questId!) } }));
  router.add('GET', '/projects/:projectId/style-book-citations', (request) => ({ status: 200, body: { quests: styleBooks.outdated(projects.get(request.params.projectId!).id) } }));

  registerPlayRoutes(router, { passes: windowPasses, signIns: playSignIns, projectId: (id) => projects.get(id).id });
  playCore?.registerRoutes(router, (id) => projects.get(id).id);

  // How far a project is and what to do next: worked out from the records when asked.
  const doc = (projectId: string) => docNow({ store: designStore, docs: designDocs, rounds: designRounds, redrafts: designRedrafts }, projectId);
  const asking = (projectId: string) => {
    const stopped = teamwork.desk().flatMap((item) => (item.kind === 'stopped' && item.memberId ? [{ memberId: item.memberId, since: item.createdAt, deskItemId: item.id }] : []));
    const cards = [...worksheet.waitingCards(), ...windowPasses.waitingCards(), ...helpers.waitingCards(), ...writeUps.waitingCards(), ...triage.waitingCards()].map((card) => ({ memberId: card.memberId, since: card.item.createdAt, deskItemId: null }));
    return [...stopped, ...cards].filter((one) => members.find(one.memberId)?.project_id === projectId);
  };
  const progress = new Progress({
    db,
    doc,
    deletedTitle: (projectId, chapterId) => designStore.deletedTitle(projectId, chapterId),
    asking,
    connected: (projectId) => people?.hasTeammates(projectId) ?? false,
  });
  const progressChanged = (projectId: string) => events.publish('progress.changed', projectId, { projectId });
  const milestones = new Milestones({ db, chapters: (projectId) => doc(projectId).chapters.map((chapter) => chapter.chapterId), publish: progressChanged });
  const board = new WorkBoard({
    db,
    quests: (projectId) => progress.quests(projectId),
    chapters: (projectId) => {
      const titles = new Map(progress.of(projectId).chapters.map((chapter) => [chapter.chapterId, chapter.title]));
      const links = db.prepare('SELECT l.chapter_id AS chapter, COALESCE(l.quest_id, n.quest_id) AS quest, n.id AS note FROM design_links l LEFT JOIN drawer_notes n ON n.id = l.drawer_note_id WHERE l.project_id = ?').all(projectId) as Array<{ chapter: string; quest: string | null; note: string | null }>;
      const found = { quests: new Map<string, { chapterId: string; title: string }>(), notes: new Map<string, { chapterId: string; title: string }>() };
      for (const { chapter, quest, note } of links) {
        const one = { chapterId: chapter, title: titles.get(chapter) ?? designStore.deletedTitle(projectId, chapter) ?? chapter };
        if (quest !== null && !found.quests.has(quest)) found.quests.set(quest, one);
        if (note !== null && !found.notes.has(note)) found.notes.set(note, one);
      }
      return found;
    },
    member: (memberId) => members.find(memberId),
    membersOf: (projectId) => members.rowsOf(projectId),
    connected: (projectId) => people?.hasTeammates(projectId) ?? false,
    teamwork,
    takeNote: (noteId) => drawer.toBoard(noteId),
    noteBecame: (noteId, questId) => drawer.cardBecame(noteId, questId),
    toolsMissing: (memberId) => sessions.toolsMissing(memberId),
    ask: (memberId, work) => teamwork.notice(memberId, askWords(sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW', work)),
    suggest: (projectId, title) => {
      const first = members.rowsOf(projectId)[0];
      const advice = first ? assignAdvisor.advise(projectId, { memberId: first.id, title, text: '' }, settings.value<string>('language.interface') === 'en' ? 'en' : 'zh-TW') : null;
      if (!advice) return { memberId: null, missing: null };
      const memberId = advice.chosen.fits ? first!.id : (advice.people[0]?.id ?? null);
      return { memberId, missing: memberId ? null : advice.target.title };
    },
    publish: (projectId) => events.publish('work.changed', projectId, { projectId }),
  });
  // Work that LUDYN hands out by role, in a plan the user set going. Helpers get none of it: they go when their part is done.
  const interfaceLanguage = () => (settings.value<string>('language.interface') === 'en' ? 'en' : 'zh-TW');
  const dispatch = new Dispatch({
    db,
    board,
    teamwork,
    membersOf: (projectId) => members.rowsOf(projectId).filter((one) => !helpers.isHelper(one.id)).map((one) => ({ id: one.id, project_id: projectId, name: one.name, role_id: one.role_id })),
    canTakeParts: (memberId) => {
      const missing = sessions.toolsMissing(memberId);
      return missing === null || missing === 'next';
    },
    presetOf: (roleId) => roles.presetOf(roleId),
    roles: () => {
      const english = new Map(roles.list('en').map((one) => [one.id, one.title]));
      return roles.list('zh-TW').map((one) => ({ id: one.id, titles: { 'zh-TW': one.title, en: english.get(one.id) ?? one.title } }));
    },
    languageOf: designLanguage,
    language: interfaceLanguage,
    setting: (key, projectId) => settings.valueForProject<string>(key, projectId),
    running: (memberId) => tracker.get(memberId).running,
    inTurn: (memberId) => tracker.get(memberId).turn !== null,
    turnEndedAt: (memberId) => tracker.get(memberId).finished?.at ?? null,
    start: (memberId) => sessions.start(memberId, { mode: 'fresh' }),
    asking,
    teammatesOn: (projectId) => people?.theirFolders(projectId) ?? [],
    changed: (projectId) => events.publish('work.changed', projectId, { projectId }),
    settled: (projectId, runId) => events.publish('dispatch.settled', runId, { projectId, runId }),
    tell: (projectId, run) => events.publish('dispatch.needsYou', run.runId, { projectId, ...run }),
  });
  dispatchRef = dispatch;
  // Asked at each file change: the plan's part in the member's hands, and the folder they work on it in.
  worksheet.planPart = (memberId) => {
    const quest = teamwork.currentQuestOf(memberId);
    const part = quest ? dispatch.editsOf(memberId, quest.id) : null;
    if (!quest || !part) return null;
    const base = questBranchesRef?.of(quest.id)?.folder ?? projects.folderOf(quest.projectId);
    return base === undefined ? null : { ...part, base };
  };
  // Whatever a quest or a card has just become may let the next part go. Looked at once what made it is over.
  let looking = false;
  events.subscribe((event) => {
    if (looking || !['quest.changed', 'desk.changed', 'work.changed'].includes(event.topic)) return;
    looking = true;
    queueMicrotask(() => {
      looking = false;
      dispatch.tick();
    });
  });
  tools.addTools(workTools({ board, dispatch, projectOf: (memberId) => members.find(memberId)?.project_id }));
  const nextSteps = new NextStepList({
    playShown: () => playShown,
    freed: (projectId) => board.freed(projectId),
    db,
    progress: (projectId) => progress.of(projectId),
    asking,
    nameOf: (memberId) => members.find(memberId)?.name ?? '',
    changed: (projectId) =>
      designLinks.changedSinceStart(projectId).flatMap((view) => {
        const link = designLinks.ofQuest(view.questId!).find((one) => one.linkId === view.linkId);
        return link && !link.told && link.holderMemberId ? [{ questId: view.questId!, questTitle: link.questTitle ?? '', chapter: link.chapterTitle, memberId: link.holderMemberId }] : [];
      }),
    store: (projectId) => storePrep.view(projectId),
    git: async (projectId) => {
      const status = await versionControl.status(projectId);
      return status.repository ? { changes: status.files.length, lastCommitAt: status.initial ? null : await versionControl.lastCommitAt(projectId) } : null;
    },
    publish: progressChanged,
  });
  tools.addTools(producerTools({ projectOf: (memberId) => members.find(memberId)?.project_id, languageOf: (memberId) => (sessions.languageOf(memberId) === 'en' ? 'en' : 'zh-TW'), progress: (projectId) => progress.of(projectId), next: (projectId) => nextSteps.of(projectId) }));
  registerProgressRoutes(router, { progress, milestones, board, dispatch, next: nextSteps, projectId: (id) => projects.get(id).id });

  const server = createApiServer({
    token: options.token,
    allowedOrigins: options.allowedOrigins,
    router,
    events,
    terminal: {
      exists: (sessionId) => sessionStore.find(sessionId) !== undefined,
      attach: (sessionId, sink) => sessions.attach(sessionId, sink),
      input: (sessionId, data, source) => sessions.input(sessionId, data, `window:${source ?? 'unknown'}`),
      resize: (sessionId, columns, rows) => sessions.resize(sessionId, columns, rows),
    },
    runSheetTerminal: {
      exists: (commandId) => runSheet.exists(commandId),
      attach: (commandId, sink) => runSheet.attach(commandId, sink),
      input: (commandId, data) => runSheet.input(commandId, data),
      resize: (commandId, columns, rows) => runSheet.resize(commandId, Number(columns), Number(rows)),
    },
    signInTerminal: {
      exists: (signInId) => signIns.exists(signInId),
      attach: (signInId, sink) => signIns.attach(signInId, sink),
      input: (signInId, data) => signIns.input(signInId, data),
      resize: (signInId, columns, rows) => signIns.resize(signInId, Number(columns), Number(rows)),
    },
    acceptsSignalToken: (sessionId, token) => sessions.acceptsSignalToken(sessionId, token),
    acceptsStatusToken: (sessionId, token) => sessions.acceptsStatusToken(sessionId, token),
    acceptsAnswerToken: (sessionId, token) => sessions.acceptsAnswerToken(sessionId, token),
    acceptsToolsToken: (sessionId, token) => sessions.acceptsToolsToken(sessionId, token),
    acceptsSeatCode: (sessionId, code) => sessions.acceptsSeatCode(sessionId, code),
  });

  let port: number;
  try {
    port = await server.listen();
    ownPorts.add(port);
  } catch (error) {
    sessions.close();
    db.close();
    throw error;
  }
  const baseUrl = `http://127.0.0.1:${port}`;
  sessions.setBaseUrl(baseUrl);
  if (options.browserGate) {
    const opened = await openBrowserGate({ port: options.browserGate.port, pairings: browserPairings, art, events, openProjectIds: () => projects.list().filter((one) => one.isOpen).map((one) => one.id), languageSetting: () => settings.value<string>('language.interface') });
    browserGate = opened.gate;
    browserGateState = opened.state;
    browserGatePort = opened.port;
    if (opened.port !== null) ownPorts.add(opened.port);
  }
  team.start();
  updater?.start();
  fixNoteSending.start();
  receivedFixNotes.start();
  // Letters that came while LUDYN was closed are waiting in the mailbox.
  phoneBridge.start();

  let closing: Promise<void> | undefined;
  return {
    port,
    baseUrl,
    // Closing twice gives the same closing, instead of failing on a database that is already shut.
    close: () => (closing ??= closeOnce()),
    windowReset: () => browserPairings.closeCode(),
  };

  async function closeOnce(): Promise<void> {
    const log = closingLog(options.home, options.env ?? process.env);
    log.step('close started');
    dispatch.close();
    clearInterval(statusTimer);
    clearInterval(sentCopiesTimer);
    clearInterval(headTimer);
    clearInterval(designWatchTimer);
    if (lessonGuardTimer) clearInterval(lessonGuardTimer);
    designWatch.close();
    clearInterval(gameTextTimer);
    gameTextWatch.close();
    gdd.stop();
    // YOLO ends as "LUDYN was closed" before anything else, its picks in wet ink taken back and counted.
    yolo.closing();
    // No waiting draft goes out from here on: the CLIs are about to be ended, so it would be lost.
    drafts.close();
    bossWords.close();
    // Running run sheet entries are told to end at once, outside the 15 s budget: nothing waits for them.
    runSheet.close();
    signIns.close();
    // Closed within 15 s: the shift notes first (written without waiting for the roster), then what is still
    // running, until the 15th second and at most 10 s on its own.
    const closingStarted = Date.now();
    // Automatic shift notes for teams nobody left a note in this time.
    await team.closing(5_000, log.detail, options.closingWriteLimitMs);
    log.step('shift notes done');
    // A commit message being written ends now, with its side seat.
    commitMessages.cancelAll();
    // A call that is still on is hung up, and what its copy may have left is removed.
    await calls.endAll();
    embeddings.stop();
    await ownEmbedder?.close();
    log.step('embedding model closed');
    await team.close(Math.min(10_000, Math.max(0, 15_000 - (Date.now() - closingStarted))), log.detail);
    log.step('roster closed');
    stops.close();
    engineTurns.close();
    ownTools.close();
    away.dispose();
    await assetOrders.dispose();
    serviceMembers.dispose();
    conversations.close();
    sessions.close();
    updater?.stop();
    fixNoteSending.stop();
    receivedFixNotes.stop();
    // Told to end, not waited for: a CLI may still be finishing after this line.
    log.step('sessions told to end (the CLIs are not waited for)');
    await browserGate?.close();
    log.step('browser entrance closed');
    await phoneBridge.stop();
    log.step('phone closed');
    await server.close();
    log.step('server closed');
    db.close();
    log.step('server and database closed');
  }
}

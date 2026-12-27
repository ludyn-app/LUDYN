import { CLI_IDS, type About, type CliId, type CoreStatus } from '../shared/api-types.ts';
import { ApiError, badRequest, conflict, unprocessable } from './errors.ts';
import type { ApiRequest, Router } from './http/router.ts';
import type { MemberStore } from './members/member-store.ts';
import type { Drafts } from './messages/drafts.ts';
import type { ProjectArchive } from './projects/archive.ts';
import type { StudioShelf } from './knowledge/studio.ts';
import type { LessonsFromWork } from './knowledge/lessons-from-work.ts';
import type { Numbers } from './simulation/numbers.ts';
import type { ProjectStore } from './projects/project-store.ts';
import { parseLanguage, type RoleStore } from './roles/role-store.ts';
import type { SessionManager } from './sessions/session-manager.ts';
import type { SessionStore } from './sessions/session-store.ts';
import type { Drawer } from './teamwork/drawer.ts';
import type { Stops } from './teamwork/stops.ts';
import type { Teamwork } from './teamwork/teamwork.ts';
import type { ToolServer } from './teamwork/tools.ts';
import { parseScope, type SettingsStore } from './settings/settings-store.ts';
import { SIGNAL_KINDS, type SignalKind, type StatusTracker } from './status/status-tracker.ts';
import type { WorkspaceStore } from './workspace/workspace-store.ts';
import type { People } from './people/people.ts';
import type { ProjectPlaces } from './places/places.ts';
import type { Bench } from './knowledge/bench.ts';
import type { Intake } from './knowledge/intake.ts';
import type { KnowledgeSearch } from './knowledge/search.ts';
import { Shelf } from './knowledge/shelf.ts';
import type { Wiki } from './knowledge/wiki.ts';
import type { LessonMap } from './knowledge/lesson-map.ts';
import type { CodeMap } from './knowledge/code-map.ts';
import type { MeaningMap } from './knowledge/meaning-map.ts';
import type { ScrapPictures } from './knowledge/scrap-pictures.ts';
import { asksLike } from './members/like.ts';
import type { Helpers } from './helpers/helpers.ts';
import type { AssignAdvisor } from './teamwork/assign-advisor.ts';
import type { QuestBranches } from './version-control/quest-branches.ts';
import type { Origins } from './version-control/origins.ts';
import type { CarryOver } from './carry-over/carry-over.ts';
import type { Triage } from './triage/triage.ts';
import type { Away } from './away/away.ts';
import type { Yolo } from './yolo/yolo.ts';
import type { DecisionWall } from './decisions/decision-wall.ts';
import type { VersionControl } from './version-control/version-control.ts';
import type { CommitMessages } from './version-control/commit-message.ts';
import type { SystemMaps } from './knowledge/system-maps.ts';
import type { Napkins } from './knowledge/napkins.ts';
import type { NapkinGrows } from './knowledge/napkin-grow.ts';
import type { WriteUps } from './skills/write-ups.ts';
import type { RoundTableClose } from './knowledge/round-table-close.ts';
import type { RoundTables } from './knowledge/round-table.ts';
import type { Tidy } from './knowledge/tidy.ts';
import type { Fold } from './knowledge/fold.ts';
import type { Updater } from './update/update.ts';
import type { UpdateState } from '../shared/updates.ts';
import type { OwnTools, ServerInput, ToolMark, GrantTarget } from './own-tools/own-tools.ts';
import type { SkillCards, SkillOutcome, SkillStatus } from './skills/skill-cards.ts';
import type { CheckRecipes } from './proofs/check-recipes.ts';
import type { Proofs } from './proofs/proofs.ts';
import type { Graph } from './knowledge/graph.ts';
import { vectorIndexProblem, type Embeddings } from './knowledge/embeddings.ts';
import { runProbe } from './knowledge/probe.ts';
import type { Embedder } from './knowledge/search.ts';
import type { UsageBoard } from './usage/usage-board.ts';
import type { Conversations } from './conversation/conversations.ts';
import type { Worksheet } from './worksheet/worksheet.ts';
import type { WindowPasses } from './play/passes.ts';
import type { PlayLog } from './play/log.ts';
import type { ModelNames } from './models/model-names.ts';
import type { ProjectFiles } from './project-files/project-files.ts';
import { PICTURE_MAX_BYTES, withPictureRule } from './teamwork/pictures.ts';
import type { AssetOrders } from './service/orders.ts';
import type { AssetOrigins } from './service/origins.ts';
import type { Services as ServiceMembers } from './service/service.ts';
import type { RunSheet } from './run-sheet/run-sheet.ts';
import type { Calls } from './calls/calls.ts';
import type { SignIns } from './sign-ins/sign-ins.ts';
import type { CliExtras } from './cli-import/cli-extras.ts';
import { openInEditor, type EditorChoice } from './knowledge/open-in-editor.ts';

export interface Services {
  status: CoreStatus;
  projects: ProjectStore;
  roles: RoleStore;
  members: MemberStore;
  sessionStore: SessionStore;
  sessions: SessionManager;
  /** Usage as the CLIs report it. */
  usage?: UsageBoard;
  /** The worksheet. */
  worksheet?: Worksheet;
  conversations: Conversations;
  /** The play window's window passes: their waiting ones are cards of the waiting tray. */
  windowPasses?: WindowPasses;
  /** The play window's log: a turn's ticket shows the sites touched. */
  playLog?: PlayLog;
  /** LUDYN's files in a project, with the user's consent. */
  projectFiles?: ProjectFiles;
  /** Where LUDYN keeps what it makes for a project. */
  places?: ProjectPlaces;
  tracker: StatusTracker;
  workspace: WorkspaceStore;
  settings: SettingsStore;
  drafts: Drafts;
  teamwork: Teamwork;
  assignAdvisor: AssignAdvisor;
  drawer: Drawer;
  tools: ToolServer;
  stops: Stops;
  people: People;
  bench: Bench;
  intake: Intake;
  knowledgeSearch: KnowledgeSearch;
  shelf: Shelf;
  wiki: Wiki;
  lessonMap: LessonMap;
  versionControl: VersionControl;
  questBranches: QuestBranches;
  origins: Origins;
  decisionWall: DecisionWall;
  carryOver: CarryOver;
  triage: Triage;
  away: Away;
  yolo: Yolo;
  service: ServiceMembers;
  assetOrders: AssetOrders;
  assetOrigins: AssetOrigins;
  helpers: Helpers;
  scrapPictures: ScrapPictures;
  meaningMap: MeaningMap;
  codeMap: CodeMap;
  commitMessages: CommitMessages;
  runSheet: RunSheet;
  signIns: SignIns;
  calls: Calls;
  cliExtras: CliExtras;
  modelNames: ModelNames;
  systemMaps: SystemMaps;
  napkins: Napkins;
  napkinGrows: NapkinGrows;
  roundTables: RoundTables;
  roundTableClose: RoundTableClose;
  writeUps: WriteUps;
  tidy: Tidy;
  fold: Fold;
  updater: Updater | null;
  ownTools: OwnTools;
  skills: SkillCards;
  checkRecipes: CheckRecipes;
  proofSlips: Proofs;
  graph: Graph;
  embeddings: Embeddings;
  /** The model behind the embeddings: the 40-question search test runs on it. */
  embedder: Embedder;
  /** Archived projects. */
  archive: ProjectArchive;
  /** The studio shelf. */
  studio: StudioShelf;
  /** What the work teaches: send-backs, findings, play notes, estimates. */
  fromWork: LessonsFromWork;
  numbers: Numbers;
  /** Reads a project's folder for its engine and fingerprint. */
  readFolder(projectId: string): Promise<void>;
  /** The smokes' test entries (dev-build.ts). */
  testTools: boolean;
  about(): About;
}

/** Every list is answered the same way, so one piece of client code reads them all. */
const list = <T>(items: T[]) => ({ status: 200, body: { items } });

/**
 * Every HTTP route of the local API. Field documentation: docs/api/.
 */
export function registerRoutes(router: Router, services: Services): void {
  const { projects, roles, members, sessionStore, sessions, tracker, workspace, settings, drafts, teamwork, drawer, tools, stops, people, bench, intake, knowledgeSearch, shelf, wiki, lessonMap, versionControl, questBranches, origins, decisionWall, carryOver, helpers, scrapPictures, meaningMap, codeMap, commitMessages, runSheet, systemMaps, napkins, napkinGrows, roundTables, roundTableClose, writeUps, tidy, fold, updater, ownTools, skills, checkRecipes, proofSlips, graph, embeddings, embedder, testTools, archive, studio, readFolder, fromWork, numbers } = services;

  // ---- the Bench: round tables (docs/api/knowledge.md) ---------------------------------------
  router.add('GET', '/projects/:projectId/round-tables', (request) => list(roundTables.list(projects.get(request.params.projectId!).id)));
  router.add('POST', '/projects/:projectId/round-tables', async (request) => ({ status: 201, body: roundTables.table(roundTables.start(projects.get(request.params.projectId!).id, await request.readJsonObject())) }));
  router.add('GET', '/round-tables/:tableId', (request) => ({ status: 200, body: roundTables.table(request.params.tableId!) }));
  router.add('POST', '/round-tables/:tableId/chime', async (request) => {
    roundTables.chimeIn(request.params.tableId!, await request.readJsonObject());
    return { status: 204 };
  });
  router.add('POST', '/round-tables/:tableId/wrap-up', (request) => {
    roundTables.wrapUp(request.params.tableId!);
    return { status: 202, body: {} };
  });
  router.add('POST', '/round-tables/:tableId/next', async (request) => {
    roundTables.next(request.params.tableId!, (await request.readJsonObject())['all'] === true);
    return { status: 202, body: {} };
  });
  router.add('POST', '/round-tables/:tableId/points/:pointId', async (request) => {
    roundTables.mark(request.params.tableId!, request.params.pointId!, await request.readJsonObject());
    return { status: 204 };
  });
  // Closing a round table, and the stamp on what it decided: the user's alone, only from LUDYN's window.
  router.add('POST', '/round-tables/:tableId/close', async (request) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can close a round table.");
    return { status: 200, body: await roundTableClose.close(request.params.tableId!, await request.readJsonObject()) };
  });
  router.add('POST', '/round-table-slips/:slipId', async (request) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can answer this.");
    const take = (await request.readJsonObject())['take'];
    if (typeof take !== 'boolean') throw unprocessable('invalid_answer', 'take must be true or false.');
    await roundTableClose.answer(request.params.slipId!, take);
    return { status: 204 };
  });
  // ---- the decision wall ------------------------------------------------------------------------------------------
  // Carry-over notes (own ideas 2.4). What changes them is the window's only.
  const windowOnly = (request: { fromOwnWindow?: boolean }) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can ask for this.");
  };
  /** "The user saw the reminder about scope" is the user's word: it counts from LUDYN's own window only. */
  const scopeByWindow = (request: { fromOwnWindow?: boolean }, input: Record<string, unknown>): Record<string, unknown> => {
    const { scopeConfirmed, scopeText: _scopeText, ...rest } = input;
    return request.fromOwnWindow === true && scopeConfirmed !== undefined ? { ...rest, scopeConfirmed } : rest;
  };
  router.add('GET', '/members/:memberId/carry-over', (request) => ({ status: 200, body: carryOver.status(members.require(request.params.memberId!).id) }));
  router.add('POST', '/members/:memberId/carry-over/ask', (request) => {
    windowOnly(request);
    return { status: 201, body: carryOver.ask(members.require(request.params.memberId!).id) };
  });
  router.add('POST', '/members/:memberId/carry-over/decline', (request) => {
    windowOnly(request);
    carryOver.decline(members.require(request.params.memberId!).id);
    return { status: 204 };
  });
  // "I'm away for a while": only the user's own window marks it, changes it or ends it.
  router.add('GET', '/away', () => ({ status: 200, body: services.away.state() }));
  router.add('POST', '/away', async (request) => {
    windowOnly(request);
    return { status: 201, body: services.away.start(await request.readJsonObject()) };
  });
  router.add('PATCH', '/away', async (request) => {
    windowOnly(request);
    return { status: 200, body: services.away.change(await request.readJsonObject()) };
  });
  router.add('POST', '/away/back', (request) => {
    windowOnly(request);
    return { status: 200, body: services.away.back() };
  });
  router.add('GET', '/away/:spellId/report', (request) => ({ status: 200, body: services.away.report(request.params.spellId!) }));
  router.add('POST', '/away/:spellId/seen', (request) => {
    windowOnly(request);
    return { status: 200, body: services.away.seen(request.params.spellId!) };
  });
  // YOLO: only the user's own window turns it on or off.
  router.add('GET', '/yolo', () => ({ status: 200, body: services.yolo.state() }));
  router.add('POST', '/yolo', async (request) => {
    windowOnly(request);
    return { status: 201, body: services.yolo.start(await request.readJsonObject()) };
  });
  router.add('DELETE', '/yolo', (request) => {
    windowOnly(request);
    return { status: 200, body: services.yolo.end('off') };
  });
  router.add('POST', '/yolo/seen', (request) => {
    windowOnly(request);
    return { status: 200, body: services.yolo.seen() };
  });
  // Service members: only the user's own window adds them, writes or changes a send card, sends one (after the ink
  // dried there), accepts or sends back. Members write drafts through their tool only.
  router.add('GET', '/projects/:projectId/services', (request) => {
    projects.get(request.params.projectId!);
    return list(services.service.list(request.params.projectId!));
  });
  router.add('POST', '/projects/:projectId/services', async (request) => {
    windowOnly(request);
    projects.get(request.params.projectId!);
    return { status: 201, body: services.service.register(request.params.projectId!, await request.readJsonObject()) };
  });
  router.add('GET', '/services/waiting', () => list(services.service.waiting()));
  router.add('GET', '/services/:serviceId', (request) => ({ status: 200, body: services.service.get(request.params.serviceId!) }));
  router.add('PATCH', '/services/:serviceId', async (request) => {
    windowOnly(request);
    return { status: 200, body: services.service.update(request.params.serviceId!, await request.readJsonObject()) };
  });
  router.add('DELETE', '/services/:serviceId', async (request) => {
    windowOnly(request);
    services.service.remove(request.params.serviceId!);
    // Its key goes with it.
    await services.assetOrders.sweepKeys();
    return { status: 204 };
  });
  // One LUDYN calls through a service's official API: its key, limits and balance. The key only comes in, from LUDYN's
  // own window; no answer has more of it than its last four.
  router.add('GET', '/services/:serviceId/account', async (request) => ({ status: 200, body: await services.assetOrders.account(request.params.serviceId!) }));
  router.add('PUT', '/services/:serviceId/key', async (request) => {
    windowOnly(request);
    return { status: 200, body: await services.assetOrders.setKey(request.params.serviceId!, (await request.readJsonObject())['key']) };
  });
  router.add('DELETE', '/services/:serviceId/key', async (request) => {
    windowOnly(request);
    return { status: 200, body: await services.assetOrders.removeKey(request.params.serviceId!) };
  });
  router.add('PUT', '/services/:serviceId/limits', async (request) => {
    windowOnly(request);
    return { status: 200, body: await services.assetOrders.setLimits(request.params.serviceId!, await request.readJsonObject()) };
  });
  router.add('POST', '/services/:serviceId/balance', async (request) => {
    windowOnly(request);
    return { status: 200, body: await services.assetOrders.balance(request.params.serviceId!) };
  });
  router.add('GET', '/services/:serviceId/money', async (request) => ({ status: 200, body: await services.service.money(request.params.serviceId!) }));
  router.add('GET', '/services/:serviceId/calls', (request) => list(services.service.calls(request.params.serviceId!)));
  router.add('POST', '/services/:serviceId/calls', async (request) => {
    windowOnly(request);
    return { status: 201, body: services.service.draft(request.params.serviceId!, await request.readJsonObject()) };
  });
  router.add('PATCH', '/service-calls/:callId', async (request) => {
    windowOnly(request);
    return { status: 200, body: services.service.change(request.params.callId!, await request.readJsonObject()) };
  });
  router.add('POST', '/service-calls/:callId/drop', (request) => {
    windowOnly(request);
    services.service.drop(request.params.callId!);
    return { status: 204 };
  });
  router.add('POST', '/service-calls/:callId/send', (request) => {
    windowOnly(request);
    return { status: 202, body: services.service.send(request.params.callId!) };
  });
  router.add('POST', '/service-calls/:callId/accept', async (request) => {
    windowOnly(request);
    return { status: 200, body: services.service.accept(request.params.callId!, await request.readJsonObject()) };
  });
  router.add('POST', '/service-calls/:callId/send-back', (request) => {
    windowOnly(request);
    return { status: 200, body: services.service.sendBack(request.params.callId!) };
  });
  router.add('POST', '/service-calls/:callId/again', (request) => {
    windowOnly(request);
    return { status: 201, body: services.service.again(request.params.callId!) };
  });
  router.add('GET', '/service-calls/:callId/pictures/:index', (request) => ({ status: 200, file: services.service.pictureBytes(request.params.callId!, Number(request.params.index)) }));
  router.add('GET', '/service-calls/:callId/hand-in-picture', (request) => ({ status: 200, file: services.service.handInPicture(request.params.callId!) }));
  // Asset orders: work done by hand outside LUDYN, its folder, its cost and where its files came from. Only the user's
  // own window writes, starts, accepts or sends back.
  router.add('GET', '/services/:serviceId/asset-orders', (request) => list(services.assetOrders.list(request.params.serviceId!)));
  router.add('GET', '/services/:serviceId/asset-defaults', (request) => ({ status: 200, body: services.assetOrders.defaults(request.params.serviceId!) }));
  router.add('POST', '/services/:serviceId/asset-orders', async (request) => {
    windowOnly(request);
    return { status: 201, body: services.assetOrders.write(request.params.serviceId!, await request.readJsonObject()) };
  });
  router.add('GET', '/asset-orders/waiting', () => list(services.assetOrders.waiting()));
  router.add('GET', '/asset-orders/:orderId', (request) => ({ status: 200, body: services.assetOrders.get(request.params.orderId!) }));
  router.add('PATCH', '/asset-orders/:orderId', async (request) => {
    windowOnly(request);
    return { status: 200, body: services.assetOrders.change(request.params.orderId!, await request.readJsonObject()) };
  });
  router.add('POST', '/asset-orders/:orderId/drop', (request) => {
    windowOnly(request);
    services.assetOrders.drop(request.params.orderId!);
    return { status: 204 };
  });
  for (const [action, act] of [
    ['start', (id) => services.assetOrders.start(id)],
    ['that-is-all', (id) => services.assetOrders.thatIsAll(id)],
    ['not-yet', (id) => services.assetOrders.notYet(id)],
    ['allow-more', (id) => services.assetOrders.allowMore(id)],
    ['ask-again', (id) => services.assetOrders.askAgain(id)],
    ['again', (id) => services.assetOrders.again(id)],
    ['not-arrived', (id) => services.assetOrders.itDidNot(id)],
  ] as Array<[string, (id: string) => unknown]>) {
    router.add('POST', `/asset-orders/:orderId/${action}`, (request) => {
      windowOnly(request);
      return { status: 200, body: act(request.params.orderId!) };
    });
  }
  // The one request of an asset order that costs money: only a press in LUDYN's own window.
  router.add('POST', '/asset-orders/:orderId/send', async (request) => {
    windowOnly(request);
    return { status: 202, body: await services.assetOrders.send(request.params.orderId!, await request.readJsonObject()) };
  });
  router.add('POST', '/asset-orders/:orderId/charges', async (request) => {
    windowOnly(request);
    return list(await services.assetOrders.charges(request.params.orderId!));
  });
  router.add('POST', '/asset-orders/:orderId/arrived', async (request) => {
    windowOnly(request);
    return { status: 200, body: services.assetOrders.itArrived(request.params.orderId!, (await request.readJsonObject())['taskId']) };
  });
  router.add('POST', '/asset-orders/:orderId/picture', async (request) => {
    windowOnly(request);
    return { status: 201, body: services.assetOrders.addPicture(request.params.orderId!, await request.readBytes!(PICTURE_MAX_BYTES)) };
  });
  router.add('GET', '/asset-orders/:orderId/files/:fileId', (request) => ({ status: 200, file: services.assetOrders.pictureBytes(request.params.orderId!, request.params.fileId!) }));
  router.add('GET', '/asset-orders/:orderId/models/:fileId', (request) => ({ status: 200, file: services.assetOrders.modelBytes(request.params.orderId!, request.params.fileId!) }));
  router.add('GET', '/asset-orders/:orderId/references/:index', (request) => ({ status: 200, file: services.assetOrders.referenceBytes(request.params.orderId!, Number(request.params.index)) }));
  router.add('POST', '/asset-orders/:orderId/accept', async (request) => {
    windowOnly(request);
    return { status: 200, body: await services.assetOrders.accept(request.params.orderId!, await request.readJsonObject()) };
  });
  router.add('POST', '/asset-orders/:orderId/send-back', async (request) => {
    windowOnly(request);
    return { status: 200, body: await services.assetOrders.sendBack(request.params.orderId!, await request.readJsonObject()) };
  });
  router.add('PATCH', '/asset-orders/:orderId/cost', async (request) => {
    windowOnly(request);
    return { status: 200, body: services.assetOrders.setCost(request.params.orderId!, await request.readJsonObject()) };
  });
  router.add('GET', '/quests/:questId/asset-order', (request) => ({ status: 200, body: { order: services.assetOrders.ofQuest(request.params.questId!) } }));
  router.add('GET', '/quests/:questId/asset-origins', (request) => list(services.assetOrigins.ofQuest(request.params.questId!)));
  router.add('GET', '/projects/:projectId/asset-strays', (request) => list(services.assetOrders.strays(projects.get(request.params.projectId!).id)));
  router.add('POST', '/projects/:projectId/asset-strays/give', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    services.assetOrders.giveStray(projects.get(request.params.projectId!).id, body['key'], body['orderId']);
    return { status: 204 };
  });
  router.add('GET', '/projects/:projectId/asset-origins', (request) => {
    const project = projects.get(request.params.projectId!);
    const file = request.query.get('file');
    const found = file ? services.assetOrigins.ofFile(project.id, { path: file }) : null;
    return list(file ? (found ? [found] : []) : services.assetOrigins.list(project.id));
  });
  router.add('PATCH', '/asset-origins/:originId', async (request) => {
    windowOnly(request);
    return { status: 200, body: services.assetOrigins.change(request.params.originId!, await request.readJsonObject()) };
  });
  // The assistant's triage: only the user's own window hands things to her and answers her.
  router.add('GET', '/projects/:projectId/triage', (request) => {
    projects.get(request.params.projectId!);
    return { status: 200, body: services.triage.ready(request.params.projectId!) };
  });
  router.add('PUT', '/projects/:projectId/triage', async (request) => {
    windowOnly(request);
    projects.get(request.params.projectId!);
    return { status: 200, body: services.triage.setSlipsFirst(request.params.projectId!, await request.readJsonObject()) };
  });
  router.add('POST', '/triage', async (request) => {
    windowOnly(request);
    return { status: 201, body: services.triage.ask(await request.readJsonObject()) };
  });
  router.add('GET', '/triage/:matterId', (request) => ({ status: 200, body: services.triage.get(request.params.matterId!) }));
  router.add('POST', '/triage/:matterId/take', async (request) => {
    windowOnly(request);
    return { status: 200, body: await services.triage.take(request.params.matterId!, await request.readJsonObject()) };
  });
  router.add('POST', '/triage/:matterId/leave', (request) => {
    windowOnly(request);
    return { status: 200, body: services.triage.leave(request.params.matterId!) };
  });
  router.add('POST', '/triage/:matterId/withdraw', (request) => {
    windowOnly(request);
    return { status: 200, body: services.triage.withdraw(request.params.matterId!) };
  });
  router.add('POST', '/triage/:matterId/rejudge', async (request) => {
    windowOnly(request);
    return { status: 200, body: services.triage.rejudge(request.params.matterId!, await request.readJsonObject()) };
  });
  router.add('POST', '/triage/:matterId/opened', async (request) => {
    windowOnly(request);
    return { status: 200, body: services.triage.opened(request.params.matterId!, await request.readJsonObject()) };
  });
  router.add('PATCH', '/carry-over/:noteId', async (request) => {
    windowOnly(request);
    return { status: 200, body: carryOver.edit(request.params.noteId!, await request.readJsonObject()) };
  });
  router.add('POST', '/carry-over/:noteId/ask-again', async (request) => {
    windowOnly(request);
    return { status: 200, body: carryOver.askAgain(request.params.noteId!, await request.readJsonObject()) };
  });
  router.add('POST', '/carry-over/:noteId/stop-waiting', (request) => {
    windowOnly(request);
    carryOver.stopWaiting(request.params.noteId!);
    return { status: 204 };
  });
  router.add('GET', '/carry-over/:noteId/first-message', (request) => ({ status: 200, body: { text: carryOver.firstMessage(request.params.noteId!) } }));
  router.add('POST', '/carry-over/:noteId/handed', async (request) => {
    windowOnly(request);
    return { status: 200, body: carryOver.handed(request.params.noteId!, await request.readJsonObject()) };
  });
  router.add('GET', '/quests/:questId/carry-over', (request) => list(carryOver.notesOfQuest(request.params.questId!)));

  router.add('GET', '/projects/:projectId/decisions', (request) => list(decisionWall.list(projects.get(request.params.projectId!).id)));
  // Overturning opens a request slip for the user to stamp, as any slip: only from LUDYN's own window.
  router.add('POST', '/decisions/:entryId/overturn', async (request) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can ask for this.");
    return { status: 201, body: decisionWall.overturn(request.params.entryId!, await request.readJsonObject()) };
  });
  router.add('POST', '/overturn-slips/:slipId', async (request) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can answer this.");
    const take = (await request.readJsonObject())['take'];
    if (typeof take !== 'boolean') throw unprocessable('invalid_answer', 'take must be true or false.');
    decisionWall.answer(request.params.slipId!, take);
    return { status: 204 };
  });
  router.add('POST', '/write-ups/:writeUpId', async (request) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can answer this.");
    const write = (await request.readJsonObject())['write'];
    if (typeof write !== 'boolean') throw unprocessable('invalid_answer', 'write must be true or false.');
    writeUps.answer(request.params.writeUpId!, write);
    return { status: 204 };
  });
  router.add('POST', '/quests/:questId/finish', (request) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can do this to a quest.");
    return { status: 200, body: teamwork.finishOwn(request.params.questId!) };
  });
  // 「不做了」: the user's, from LUDYN's window; members have no tool for it.
  router.add('POST', '/quests/:questId/drop', async (request) => {
    windowOnly(request);
    return { status: 200, body: teamwork.drop(request.params.questId!, await request.readJsonObject()) };
  });
  router.add('POST', '/round-tables/:tableId/take', async (request) => ({ status: 201, body: await roundTables.take(request.params.tableId!, await request.readJsonObject()) }));
  router.add('POST', '/round-tables/:tableId/seen', (request) => {
    roundTables.seen(request.params.tableId!);
    return { status: 204 };
  });

  // ---- "ask crew to tidy" (docs/api/knowledge.md) -------------------------
  router.add('GET', '/projects/:projectId/tidy', (request) => ({ status: 200, body: { latest: tidy.latest(projects.get(request.params.projectId!).id) } }));
  router.add('POST', '/projects/:projectId/tidy', async (request) => ({ status: 201, body: tidy.proposal(tidy.start(projects.get(request.params.projectId!).id, await request.readJsonObject()).id) }));
  router.add('GET', '/tidy/:proposalId', (request) => ({ status: 200, body: tidy.proposal(request.params.proposalId!) }));
  router.add('POST', '/tidy/:proposalId/apply', async (request) => ({ status: 200, body: tidy.apply(request.params.proposalId!, await request.readJsonObject()) }));
  router.add('POST', '/tidy/:proposalId/undo', (request) => ({ status: 200, body: tidy.undo(request.params.proposalId!) }));
  router.add('POST', '/tidy/:proposalId/seen', (request) => {
    tidy.seen(request.params.proposalId!);
    return { status: 204 };
  });

  // ---- "ask crew to fold these together" (docs/api/knowledge.md) ---------
  router.add('GET', '/projects/:projectId/folds', (request) => ({ status: 200, body: { latest: fold.latest(projects.get(request.params.projectId!).id) } }));
  router.add('POST', '/projects/:projectId/folds', async (request) => ({ status: 201, body: fold.proposal(fold.start(projects.get(request.params.projectId!).id, await request.readJsonObject()).id) }));
  router.add('GET', '/folds/:proposalId', (request) => ({ status: 200, body: fold.proposal(request.params.proposalId!) }));
  router.add('POST', '/folds/:proposalId/apply', async (request) => ({ status: 200, body: fold.apply(request.params.proposalId!, await request.readJsonObject()) }));
  router.add('POST', '/folds/:proposalId/dismiss', (request) => ({ status: 200, body: fold.dismiss(request.params.proposalId!) }));
  router.add('POST', '/folds/:proposalId/undo', (request) => ({ status: 200, body: fold.undo(request.params.proposalId!) }));
  router.add('POST', '/folds/:proposalId/seen', (request) => {
    fold.seen(request.params.proposalId!);
    return { status: 204 };
  });
  // Measurements only: the prompt a basket would send, without starting a side seat.
  router.add('POST', '/projects/:projectId/folds/prompt', async (request) => {
    if (!testTools) return { status: 404, body: { code: 'route_not_found', message: 'There is nothing at this path.' } };
    const input = await request.readJsonObject();
    return { status: 200, body: { prompt: fold.promptFor(projects.get(request.params.projectId!).id, Array.isArray(input['lessonIds']) ? (input['lessonIds'] as unknown[]).map(String) : []) } };
  });

  // ---- the Shelf: system maps (docs/api/knowledge.md) ------------------------------------------
  router.add('GET', '/projects/:projectId/system-maps', (request) => list(systemMaps.maps(projects.get(request.params.projectId!).id)));
  router.add('POST', '/projects/:projectId/system-maps', async (request) => {
    const mapId = systemMaps.createMap(projects.get(request.params.projectId!).id, (await request.readJsonObject())['name']);
    return { status: 201, body: systemMaps.map(mapId) };
  });
  // A source's file at its line, in the editor chosen in Settings.
  router.add('POST', '/projects/:projectId/open-source', async (request) => {
    const project = projects.get(request.params.projectId!);
    const opened = openInEditor({
      folder: projects.folderOf(project.id),
      kept: (file) => services.places?.keptFile(project.id, file),
      ref: String((await request.readJsonObject())['ref'] ?? ''),
      choice: settings.value<string>('editor.open') as EditorChoice,
      custom: settings.value<string>('editor.command'),
      env: process.env,
    });
    return { status: 200, body: opened };
  });
  // The napkin (手繪紙). Made from a pile's "+", it also sits in that pile as a scrap.
  router.add('GET', '/projects/:projectId/napkins', (request) => list(napkins.list(projects.get(request.params.projectId!).id)));
  router.add('POST', '/projects/:projectId/napkins', async (request) => {
    const projectId = projects.get(request.params.projectId!).id;
    const input = await request.readJsonObject();
    const made = napkins.create(projectId, input);
    if (typeof input['pileId'] === 'string') bench.attachNapkin(bench.createScrap(projectId, { pileId: input['pileId'], body: made.title }), made.id);
    return { status: 201, body: made };
  });
  router.add('GET', '/napkins/:napkinId', (request) => ({ status: 200, body: napkins.get(request.params.napkinId!) }));
  router.add('PUT', '/napkins/:napkinId', async (request) => {
    const input = await request.readJsonObject();
    const saved = napkins.save(request.params.napkinId!, input);
    if (input['title'] !== undefined) bench.napkinRenamed(saved.id);
    return { status: 200, body: saved };
  });
  router.add('PATCH', '/napkins/:napkinId', async (request) => {
    const renamed = napkins.rename(request.params.napkinId!, (await request.readJsonObject())['title']);
    bench.napkinRenamed(renamed.id);
    return { status: 200, body: renamed };
  });
  router.add('DELETE', '/napkins/:napkinId', (request) => {
    napkins.remove(request.params.napkinId!);
    return { status: 204 };
  });
  router.add('GET', '/napkins/:napkinId/picture', (request) => ({ status: 200, file: napkins.picture(request.params.napkinId!) }));
  router.add('PUT', '/napkins/:napkinId/picture', async (request) => {
    napkins.putPicture(request.params.napkinId!, await request.readJsonObject());
    return { status: 204 };
  });
  // A system map grown from a napkin: kept in memory until it is made or dropped.
  router.add('POST', '/napkins/:napkinId/grow', async (request) => ({ status: 202, body: napkinGrows.start(request.params.napkinId!, await request.readJsonObject()) }));
  router.add('GET', '/napkin-grows/:growId', (request) => ({ status: 200, body: napkinGrows.get(request.params.growId!) }));
  router.add('POST', '/napkin-grows/:growId/stop', (request) => ({ status: 200, body: napkinGrows.stop(request.params.growId!) }));
  router.add('POST', '/napkin-grows/:growId/build', (request) => ({ status: 200, body: napkinGrows.build(request.params.growId!) }));
  router.add('DELETE', '/napkin-grows/:growId', (request) => {
    napkinGrows.discard(request.params.growId!);
    return { status: 204 };
  });
  router.add('POST', '/napkin-notes/:noteId/settle', async (request) => {
    napkins.settleNote(request.params.noteId!, (await request.readJsonObject())['choice']);
    return { status: 204 };
  });
  router.add('GET', '/system-maps/desk', () => list(systemMaps.deskLines()));
  router.add('GET', '/system-maps/:mapId', (request) => ({ status: 200, body: systemMaps.map(request.params.mapId!) }));
  router.add('PATCH', '/system-maps/:mapId', async (request) => {
    systemMaps.renameMap(request.params.mapId!, (await request.readJsonObject())['name']);
    return { status: 200, body: systemMaps.map(request.params.mapId!) };
  });
  router.add('DELETE', '/system-maps/:mapId', (request) => {
    systemMaps.removeMap(request.params.mapId!);
    return { status: 204 };
  });
  router.add('POST', '/system-maps/:mapId/changes', async (request) => {
    const result = systemMaps.change(request.params.mapId!, await request.readJsonObject());
    return { status: 200, body: { ...result, map: systemMaps.map(request.params.mapId!) } };
  });
  router.add('GET', '/system-maps/:mapId/changes', (request) => list(systemMaps.changes(request.params.mapId!)));
  // A napkin of its own from "新的白板": one home in 點子 too, and listed on the Shelf with the whiteboards.
  router.add('POST', '/projects/:projectId/whiteboard-napkins', async (request) => ({ status: 201, body: whiteboardNapkin(request.params.projectId!, (await request.readJsonObject())['title']) }));
  // How many whiteboards hold a card of this reference: deleting it asks with one more sentence then.
  router.add('GET', '/art-refs/:refId/whiteboards', (request) => ({ status: 200, body: { count: systemMaps.mapsWithReference(request.params.refId!) } }));
  // A napkin made on the whiteboard page: it takes no pictures, it sits in 點子 as a scrap, and on this whiteboard as a
  // napkin card, in one go.
  const whiteboardNapkin = (projectId: string, title: unknown) => {
    const made = napkins.create(projectId, { title, noPictures: true });
    bench.attachNapkin(bench.createScrap(projectId, { pileId: bench.whiteboardPile(projectId), body: made.title }), made.id);
    return made;
  };
  router.add('POST', '/system-maps/:mapId/napkins', async (request) => {
    const input = await request.readJsonObject();
    const projectId = systemMaps.map(request.params.mapId!).projectId;
    const made = whiteboardNapkin(projectId, input['title']);
    const placed = systemMaps.change(request.params.mapId!, { ops: [{ op: 'add_node', ref: 'napkin', kind: 'napkin', napkin_id: made.id, x: input['x'], y: input['y'] }], why: 'napkin' });
    return { status: 201, body: { ...placed, napkinId: made.id, map: systemMaps.map(request.params.mapId!) } };
  });
  router.add('POST', '/map-changes/:changeId/revert', (request) => ({ status: 200, body: systemMaps.revert(request.params.changeId!) }));
  router.add('POST', '/map-nodes/:nodeId/child', (request) => ({ status: 200, body: { mapId: systemMaps.openChild(request.params.nodeId!) } }));
  // Talk and votes on a node (白板第二批其餘 2): not changes to the map, not undone with them.
  router.add('GET', '/map-nodes/:nodeId/talk', (request) => ({ status: 200, body: systemMaps.talk(request.params.nodeId!) }));
  router.add('POST', '/map-nodes/:nodeId/talk', async (request) => ({ status: 201, body: systemMaps.addTalk(request.params.nodeId!, await request.readJsonObject()) }));
  router.add('PUT', '/map-nodes/:nodeId/vote', async (request) => ({ status: 200, body: systemMaps.voteAsUser(request.params.nodeId!, await request.readJsonObject()) }));
  router.add('DELETE', '/map-talk/:talkId', (request) => {
    systemMaps.removeTalk(request.params.talkId!);
    return { status: 204 };
  });
  router.add('POST', '/map-nodes/:nodeId/make-topic', (request) => ({ status: 201, body: { topicId: systemMaps.makeTopic(request.params.nodeId!) } }));
  router.add('POST', '/map-proposals/:proposalId/settle', async (request) => {
    systemMaps.settle(request.params.proposalId!, (await request.readJsonObject())['choice']);
    return { status: 204 };
  });

  // ---- the Shelf: the lesson map (docs/api/knowledge.md) ----------------------------------------------------------
  // ---- the user's own version control -----------------------------------------------------------------------------
  const gitProject = (request: { params: Record<string, string | undefined> }) => projects.get(request.params['projectId']!).id;
  const pathsOf = async (request: { readJsonObject(): Promise<Record<string, unknown>> }) => (await request.readJsonObject())['paths'];
  // Run sheet entries: this computer only; run and stop only on the user's press.
  router.add('GET', '/projects/:projectId/run-sheet', (request) => ({ status: 200, body: runSheet.list(projects.get(request.params.projectId!).id) }));
  router.add('POST', '/projects/:projectId/run-sheet', async (request) => ({ status: 201, body: runSheet.create(projects.get(request.params.projectId!).id, await request.readJsonObject()) }));
  router.add('POST', '/projects/:projectId/run-sheet/left-running/dismiss', (request) => {
    runSheet.dismissLeftRunning(projects.get(request.params.projectId!).id);
    return { status: 204 };
  });
  router.add('GET', '/run-sheet/:commandId', (request) => ({ status: 200, body: runSheet.get(request.params.commandId!) }));
  router.add('PATCH', '/run-sheet/:commandId', async (request) => ({ status: 200, body: runSheet.update(request.params.commandId!, await request.readJsonObject()) }));
  router.add('DELETE', '/run-sheet/:commandId', (request) => {
    runSheet.remove(request.params.commandId!);
    return { status: 204 };
  });
  router.add('POST', '/run-sheet/:commandId/run', (request) => ({ status: 200, body: runSheet.run(request.params.commandId!) }));
  router.add('POST', '/run-sheet/:commandId/stop', (request) => ({ status: 200, body: runSheet.stop(request.params.commandId!) }));
  router.add('POST', '/run-sheet/:commandId/hand-over/preview', async (request) => ({
    status: 200,
    body: runSheet.preview(request.params.commandId!, await request.readJsonObject(), parseLanguage(request.query.get('language'))),
  }));
  router.add('POST', '/run-sheet/:commandId/hand-over', async (request) => ({
    status: 200,
    body: runSheet.handOver(request.params.commandId!, await request.readJsonObject(), parseLanguage(request.query.get('language'))),
  }));
  router.add('GET', '/projects/:projectId/git', async (request) => ({ status: 200, body: await versionControl.status(gitProject(request)) }));
  router.add('GET', '/projects/:projectId/git/diff', async (request) => ({
    status: 200,
    body: await versionControl.diff(gitProject(request), request.query.get('path') ?? '', request.query.get('staged') === 'true'),
  }));
  router.add('GET', '/projects/:projectId/git/groups', async (request) => ({ status: 200, body: await versionControl.groups(gitProject(request)) }));
  router.add('POST', '/projects/:projectId/git/assign', async (request) => {
    versionControl.assign(gitProject(request), await request.readJsonObject());
    return { status: 204 };
  });
  router.add('POST', '/projects/:projectId/git/commit-group', async (request) => ({ status: 200, body: await versionControl.commitGroup(gitProject(request), await request.readJsonObject()) }));
  // A line's origin (自研點子 2.6): read only from git; the user's answer changes LUDYN's record only.
  router.add('GET', '/projects/:projectId/git/origin', async (request) => ({
    status: 200,
    body: await origins.file(gitProject(request), { path: request.query.get('path'), rev: request.query.get('rev') }),
  }));
  router.add('GET', '/projects/:projectId/git/origin/recent', async (request) => ({ status: 200, body: await origins.recent(gitProject(request)) }));
  router.add('POST', '/projects/:projectId/git/origin', async (request) => {
    await origins.setByUser(gitProject(request), await request.readJsonObject());
    return { status: 204 };
  });
  router.add('GET', '/projects/:projectId/git/tree', async (request) => ({ status: 200, body: await versionControl.branchTree(gitProject(request)) }));
  router.add('GET', '/projects/:projectId/git/branches', async (request) => ({ status: 200, body: await versionControl.branches(gitProject(request)) }));
  router.add('POST', '/projects/:projectId/git/stage', async (request) => ({ status: 200, body: await versionControl.stage(gitProject(request), await pathsOf(request)) }));
  router.add('POST', '/projects/:projectId/git/unstage', async (request) => ({ status: 200, body: await versionControl.unstage(gitProject(request), await pathsOf(request)) }));
  router.add('POST', '/projects/:projectId/git/commit', async (request) => ({ status: 200, body: await versionControl.commit(gitProject(request), (await request.readJsonObject())['message']) }));
  router.add('POST', '/projects/:projectId/git/push', async (request) => ({ status: 200, body: await versionControl.push(gitProject(request)) }));
  router.add('POST', '/projects/:projectId/git/pull', async (request) => ({ status: 200, body: await versionControl.pull(gitProject(request)) }));
  router.add('POST', '/projects/:projectId/git/fetch', async (request) => ({ status: 200, body: await versionControl.fetch(gitProject(request)) }));
  // #30: what would be sent and to whom; writing; cancelling.
  router.add('GET', '/projects/:projectId/git/commit-message', async (request) => ({
    status: 200,
    body: await commitMessages.preview(gitProject(request), request.query.get('member'), parseLanguage(request.query.get('language'))),
  }));
  router.add('POST', '/projects/:projectId/git/commit-message', async (request) => {
    const input = await request.readJsonObject();
    const memberId = typeof input['memberId'] === 'string' ? input['memberId'] : null;
    return { status: 200, body: await commitMessages.write(gitProject(request), memberId, parseLanguage(request.query.get('language'))) };
  });
  router.add('DELETE', '/projects/:projectId/git/commit-message', (request) => ({ status: 200, body: { cancelled: commitMessages.cancel(gitProject(request)) } }));
  router.add('POST', '/projects/:projectId/git/branch', async (request) => ({ status: 200, body: await versionControl.branch(gitProject(request), await request.readJsonObject()) }));

  router.add('GET', '/projects/:projectId/lesson-map', async (request) => ({ status: 200, body: await lessonMap.data(projects.get(request.params.projectId!).id) }));
  router.add('GET', '/projects/:projectId/lesson-map/meaning', (request) => ({ status: 200, body: meaningMap.data(projects.get(request.params.projectId!).id) }));
  router.add('GET', '/projects/:projectId/lessons/:lessonId/nearest', (request) => list(meaningMap.nearest(projects.get(request.params.projectId!).id, request.params.lessonId!)));
  router.add('POST', '/projects/:projectId/lesson-map/places', async (request) => ({ status: 200, body: { kept: lessonMap.keepPlaces(projects.get(request.params.projectId!).id, await request.readJsonObject()) } }));
  router.add('GET', '/test-tools', () => ({ status: 200, body: { enabled: testTools } }));
  router.add('POST', '/projects/:projectId/lesson-map/test-lessons', async (request) => {
    if (!testTools) return { status: 404, body: { code: 'not_found', message: 'Test entries exist only in a development build started for tests.'} };
    const count = Math.min(1000, Math.max(1, Number((await request.readJsonObject())['count'] ?? 300)));
    return { status: 201, body: { added: shelf.seedForTest(projects.get(request.params.projectId!).id, count) } };
  });

  // ---- the Shelf: the knowledge graph ------------------------
  router.add('GET', '/projects/:projectId/graph', (request) => {
    const projectId = projects.get(request.params.projectId!).id;
    const code = request.query.get('code') === '1' ? codeMap.files(projectId) : [];
    return { status: 200, body: graph.graph(projectId, { relayout: request.query.get('relayout') === '1', code, openFolders: new Set(request.query.getAll('open')) }) };
  });
  // The code layer: looked at only while the user wants it; DELETE stops the reading.
  router.add('GET', '/projects/:projectId/code-map', (request) => {
    const { state, left, files } = codeMap.look(projects.get(request.params.projectId!).id);
    return { status: 200, body: { state, left, files: files.length } };
  });
  router.add('DELETE', '/projects/:projectId/code-map', (request) => {
    codeMap.stop(request.params.projectId!);
    return { status: 204 };
  });
  // The built-in 40-question search test: in a database of its own, in memory.
  router.add('POST', '/knowledge/probe', async () => ({ status: 200, body: await runProbe(embedder) }));
  router.add('GET', '/knowledge/vectors', () => ({ status: 200, body: { ready: embeddings.ready, vectorIndex: embeddings.vectorIndex, vectorIndexProblem, waiting: embeddings.waiting } }));

  // ---- the Shelf: the project wiki (docs/api/knowledge.md) --------------------------------
  router.add('GET', '/projects/:projectId/wiki', (request) => list(wiki.pages(projects.get(request.params.projectId!).id)));
  router.add('POST', '/projects/:projectId/wiki', async (request) => {
    const pageId = wiki.createPage(projects.get(request.params.projectId!).id, await request.readJsonObject());
    return { status: 201, body: wiki.page(pageId) };
  });
  router.add('GET', '/wiki/desk', () => list(wiki.deskLines()));
  router.add('POST', '/projects/:projectId/wiki/export', async (request) => {
    const input = await request.readJsonObject();
    return { status: 200, body: wiki.exportTo(projects.get(request.params.projectId!).id, String(input['folder'] ?? ''), input['format'] === 'html' ? 'html' : 'markdown') };
  });
  router.add('GET', '/wiki/:pageId', (request) => ({ status: 200, body: wiki.page(request.params.pageId!) }));
  router.add('PATCH', '/wiki/:pageId', async (request) => {
    wiki.renamePage(request.params.pageId!, await request.readJsonObject());
    return { status: 200, body: wiki.page(request.params.pageId!) };
  });
  router.add('DELETE', '/wiki/:pageId', (request) => {
    wiki.removePage(request.params.pageId!);
    return { status: 204 };
  });
  router.add('GET', '/wiki/:pageId/timeline', (request) => list(wiki.timeline(request.params.pageId!)));
  router.add('GET', '/wiki/:pageId/versions/:version', (request) => ({ status: 200, body: wiki.pageAt(request.params.pageId!, request.params.version) }));
  router.add('POST', '/wiki/:pageId/restore', async (request) => {
    wiki.restorePage(request.params.pageId!, (await request.readJsonObject())['version']);
    return { status: 200, body: wiki.page(request.params.pageId!) };
  });
  router.add('POST', '/wiki/:pageId/blocks', async (request) => {
    const blockId = await wiki.addBlock(request.params.pageId!, await request.readJsonObject());
    return { status: 201, body: { id: blockId, page: wiki.page(request.params.pageId!) } };
  });
  router.add('POST', '/wiki/:pageId/recheck-request', async (request) => ({ status: 201, body: wiki.askToRecheck(request.params.pageId!, await request.readJsonObject()) }));
  router.add('PATCH', '/wiki-blocks/:blockId', async (request) => {
    await wiki.editBlock(request.params.blockId!, await request.readJsonObject());
    return { status: 204 };
  });
  router.add('POST', '/wiki-blocks/:blockId/move', async (request) => {
    wiki.moveBlock(request.params.blockId!, (await request.readJsonObject())['direction']);
    return { status: 204 };
  });
  router.add('DELETE', '/wiki-blocks/:blockId', (request) => {
    wiki.removeBlock(request.params.blockId!);
    return { status: 204 };
  });
  router.add('GET', '/wiki-blocks/:blockId/history', (request) => list(wiki.blockHistory(request.params.blockId!)));
  router.add('POST', '/wiki-blocks/:blockId/restore', async (request) => {
    wiki.restoreBlock(request.params.blockId!, (await request.readJsonObject())['version']);
    return { status: 204 };
  });
  router.add('POST', '/wiki-blocks/:blockId/editing', (request) => {
    wiki.editing(request.params.blockId!);
    return { status: 204 };
  });
  router.add('DELETE', '/wiki-blocks/:blockId/editing', (request) => {
    wiki.stoppedEditing(request.params.blockId!);
    return { status: 204 };
  });
  router.add('GET', '/proposals/:proposalId', (request) => ({ status: 200, body: wiki.proposal(request.params.proposalId!) }));
  router.add('POST', '/proposals/:proposalId/settle', async (request) => {
    await wiki.settle(request.params.proposalId!, await request.readJsonObject());
    return { status: 200, body: wiki.proposal(request.params.proposalId!) };
  });

  // ---- the Shelf: lessons (docs/api/knowledge.md) -----------------------------------------------
  router.add('GET', '/projects/:projectId/shelf', async (request) => list(await shelf.list(projects.get(request.params.projectId!).id, request.query.get('q') ?? '')));
  router.add('POST', '/projects/:projectId/lessons', async (request) => ({ status: 201, body: await shelf.put(projects.get(request.params.projectId!).id, await request.readJsonObject(), { kind: 'user', id: '' }) }));
  router.add('GET', '/lessons/:lessonId', (request) => ({ status: 200, body: shelf.lesson(request.params.lessonId!) }));

  // ---- the studio shelf -------------------------------------------------------------------------------------------
  // What placing a lesson would keep, read before placing it.
  router.add('GET', '/lessons/:lessonId/studio-snapshot', async (request) => ({ status: 200, body: await studio.snapshotOf(request.params.lessonId!) }));
  // Placing is the user's press (3-A): LUDYN's own window only.
  router.add('POST', '/lessons/:lessonId/studio', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 201, body: await studio.place(request.params.lessonId!, body['reach']) };
  });
  // The digest's own section: confirmed lessons proposed to reach beyond, not placed yet.
  router.add('GET', '/projects/:projectId/studio-proposals', (request) => {
    projects.get(request.params.projectId!);
    return list(studio.proposals(request.params.projectId!));
  });
  // The line atop a project's shelf: how many reach it, and whether the user said 知道了.
  router.add('GET', '/projects/:projectId/studio-line', (request) => ({ status: 200, body: studio.line(projects.get(request.params.projectId!).id) }));
  router.add('POST', '/projects/:projectId/studio-line/seen', (request) => {
    studio.lineSeen(projects.get(request.params.projectId!).id);
    return { status: 204 };
  });
  router.add('GET', '/studio-lessons', (request) => {
    const forProject = request.query.get('forProject') ?? undefined;
    if (forProject) projects.get(forProject);
    return list(studio.list({ forProject, originProjectId: request.query.get('originProjectId') ?? undefined, kind: request.query.get('kind') ?? undefined }));
  });
  router.add('GET', '/studio-lessons/:studioLessonId', (request) => ({ status: 200, body: studio.view(request.params.studioLessonId!) }));
  router.add('PATCH', '/studio-lessons/:studioLessonId', async (request) => {
    windowOnly(request);
    return { status: 200, body: await studio.change(request.params.studioLessonId!, await request.readJsonObject()) };
  });
  router.add('GET', '/lessons/:lessonId/uses', (request) => ({ status: 200, body: { items: shelf.uses(request.params.lessonId!) } }));
  router.add('GET', '/lessons/:lessonId/versions/:version', (request) => ({ status: 200, body: shelf.contentOf(request.params.lessonId!, Number(request.params.version)) }));
  router.add('PATCH', '/lessons/:lessonId', async (request) => {
    await shelf.edit(request.params.lessonId!, await request.readJsonObject());
    return { status: 200, body: shelf.lesson(request.params.lessonId!) };
  });
  router.add('POST', '/lessons/:lessonId/restore', async (request) => {
    shelf.restore(request.params.lessonId!, (await request.readJsonObject())['version']);
    return { status: 200, body: shelf.lesson(request.params.lessonId!) };
  });
  router.add('POST', '/lessons/:lessonId/trust', async (request) => {
    shelf.setTrust(request.params.lessonId!, (await request.readJsonObject())['trust']);
    return { status: 200, body: shelf.lesson(request.params.lessonId!) };
  });
  // The boss saw the desk line for a rule put in force by the boss's own words.
  router.add('POST', '/lessons/:lessonId/heard-seen', (request) => {
    shelf.heardSeen(request.params.lessonId!);
    return { status: 204 };
  });
  router.add('POST', '/lessons/:lessonId/promote', (request) => {
    shelf.promote(request.params.lessonId!);
    return { status: 204 };
  });
  router.add('DELETE', '/lessons/:lessonId', (request) => {
    shelf.remove(request.params.lessonId!);
    return { status: 204 };
  });
  // Knowledge activity: lessons, scraps, wiki blocks and system map changes by members, newest first.
  router.add('GET', '/projects/:projectId/shelf/activity', (request) => {
    const projectId = projects.get(request.params.projectId!).id;
    const memberId = request.query.get('member') ?? '';
    const wikiEntries = wiki.activity(projectId, memberId).map((entry) => ({ entity: 'wiki_block' as const, id: entry.id, version: entry.version, memberName: entry.memberName, memberId: '', at: entry.at, text: entry.text.slice(0, 120) }));
    return list([...shelf.activity(projectId, memberId), ...wikiEntries, ...systemMaps.activity(projectId, memberId)].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, 200));
  });
  // Lessons' lines, and one line per project with open proposals in the wiki or on a system map.
  router.add('GET', '/shelf/desk', () => list([...shelf.deskLines(), ...studio.deskLines().map((line) => ({ kind: line.kind, projectId: '', count: line.projects, lessonId: line.lessonId, claim: line.title })), ...wiki.deskLines().map((line) => ({ kind: 'wiki' as const, projectId: line.projectId, count: line.count })), ...systemMaps.deskLines().map((line) => ({ kind: 'sysmap' as const, projectId: line.projectId, count: line.count, mapId: line.mapId })), ...roundTables.deskLines().map((line) => ({ kind: 'roundtable' as const, projectId: line.projectId, count: line.count })), ...tidy.deskLines().map((line) => ({ kind: 'tidy' as const, projectId: line.projectId, count: line.count })), ...fold.deskLines().map((line) => ({ kind: 'fold' as const, projectId: line.projectId, count: line.count }))]));
  router.add('GET', '/projects/:projectId/topics', (request) => {
    const projectId = projects.get(request.params.projectId!).id;
    return { status: 200, body: { items: shelf.topics(projectId), suggestions: shelf.topicSuggestions(projectId) } };
  });
  router.add('POST', '/projects/:projectId/topics', async (request) => ({ status: 201, body: shelf.saveTopic(projects.get(request.params.projectId!).id, await request.readJsonObject()) }));
  router.add('PATCH', '/projects/:projectId/topics/:topicId', async (request) => ({ status: 200, body: shelf.saveTopic(projects.get(request.params.projectId!).id, await request.readJsonObject(), request.params.topicId!) }));
  router.add('DELETE', '/topics/:topicId', (request) => {
    shelf.removeTopic(request.params.topicId!);
    return { status: 204 };
  });
  // What a member of the project would be told about lessons if it started now (the opening brief).
  router.add('GET', '/members/:memberId/written', (request) => {
    const memberId = members.require(request.params.memberId!).id;
    const since = request.query.get('since') ?? '';
    return { status: 200, body: { ...shelf.writtenSince(memberId, since), wikiBlocks: wiki.writtenSince(memberId, since) } };
  });
  router.add('GET', '/members/:memberId/opening-brief', (request) => {
    // A look at it from the window: not put in front of the member, so nothing is counted or recorded.
    const text = shelf.brief(members.require(request.params.memberId!).id, false);
    // About how many tokens the member is given. How each lesson in it was placed: fits, result and weight, in the
    // brief's order.
    return { status: 200, body: { text, tokens: Shelf.tokens(text), debug: shelf.briefScores(members.require(request.params.memberId!).id) } };
  });
  router.add('POST', '/projects/:projectId/shelf/digest-seen', (request) => {
    shelf.digestSeen(projects.get(request.params.projectId!).id);
    return { status: 204 };
  });
  router.add('POST', '/projects/:projectId/shelf/confirm-new', (request) => ({ status: 200, body: { confirmed: shelf.confirmNew(projects.get(request.params.projectId!).id) } }));

  // ---- the Bench: piles, scraps, brain dumps (docs/api/knowledge.md) ---------------------------
  const projectOf = (request: { params: Record<string, string | undefined> }) => projects.get(request.params.projectId!).id;
  const body = (request: { readJsonObject(): Promise<Record<string, unknown>> }) => request.readJsonObject().catch(() => ({}) as Record<string, unknown>);
  router.add('GET', '/projects/:projectId/bench', (request) => ({ status: 200, body: bench.board(projectOf(request)) }));
  router.add('GET', '/projects/:projectId/bench/search', async (request) => list(await bench.search(projectOf(request), request.query.get('q') ?? '')));
  router.add('POST', '/projects/:projectId/piles', async (request) => ({ status: 201, body: bench.createPile(projectOf(request), await body(request)) }));
  router.add('PATCH', '/piles/:pileId', async (request) => {
    const input = await body(request);
    if (input['name'] !== undefined) bench.renamePile(request.params.pileId!, input);
    if (input['position'] !== undefined) bench.movePile(request.params.pileId!, input['position']);
    return { status: 204 };
  });
  router.add('DELETE', '/piles/:pileId', (request) => {
    bench.removePile(request.params.pileId!);
    return { status: 204 };
  });
  router.add('POST', '/projects/:projectId/scraps', async (request) => ({ status: 201, body: bench.scrap(bench.createScrap(projectOf(request), await body(request))) }));
  router.add('POST', '/scraps/:scrapId/tags', async (request) => {
    bench.tag(request.params.scrapId!, await body(request));
    return { status: 204 };
  });
  router.add('POST', '/projects/:projectId/suggested-tags', async (request) => {
    bench.settleTags(projectOf(request), (await body(request))['keep'] === true);
    return { status: 204 };
  });
  // Pictures on scraps (priority 4-1).
  router.add('POST', '/projects/:projectId/scraps/paste', async (request) => {
    const projectId = projectOf(request);
    const input = await body(request);
    const scrapId = bench.createScrap(projectId, { pileId: input['pileId'], body: input['body'] }, { kind: 'user', id: '' }, { kind: 'paste', ref: String(input['pileId'] ?? '') });
    try {
      bench.addPicture(scrapId, input);
    } catch (error) {
      // No picture, no scrap.
      bench.undoPaste(scrapId);
      throw error;
    }
    return { status: 201, body: bench.scrap(scrapId) };
  });
  router.add('POST', '/scraps/:scrapId/undo-paste', (request) => {
    bench.undoPaste(request.params.scrapId!);
    return { status: 204 };
  });
  router.add('POST', '/scraps/:scrapId/pictures', async (request) => ({ status: 201, body: bench.addPicture(request.params.scrapId!, await body(request)) }));
  router.add('GET', '/scrap-pictures/:pictureId', (request) => ({ status: 200, file: scrapPictures.read(request.params.pictureId!) }));
  router.add('POST', '/scrap-pictures/:pictureId/cover', (request) => {
    bench.changePicture(request.params.pictureId!, 'cover');
    return { status: 204 };
  });
  router.add('DELETE', '/scrap-pictures/:pictureId', (request) => {
    bench.changePicture(request.params.pictureId!, 'remove');
    return { status: 204 };
  });
  router.add('GET', '/scraps/:scrapId', (request) => ({ status: 200, body: bench.scrap(request.params.scrapId!) }));
  router.add('GET', '/scraps/:scrapId/versions/:version', (request) => ({ status: 200, body: bench.versionOf(request.params.scrapId!, Number(request.params.version)) }));
  router.add('PATCH', '/scraps/:scrapId', async (request) => {
    bench.editScrap(request.params.scrapId!, await body(request));
    return { status: 200, body: bench.scrap(request.params.scrapId!) };
  });
  router.add('POST', '/scraps/:scrapId/move', async (request) => {
    bench.moveScrap(request.params.scrapId!, await body(request));
    return { status: 204 };
  });
  router.add('POST', '/scraps/:scrapId/set-aside', async (request) => {
    bench.setAside(request.params.scrapId!, await body(request));
    return { status: 200, body: bench.scrap(request.params.scrapId!) };
  });
  router.add('POST', '/scraps/:scrapId/take-back', (request) => {
    bench.takeBack(request.params.scrapId!);
    return { status: 200, body: bench.scrap(request.params.scrapId!) };
  });
  router.add('POST', '/scraps/:scrapId/wake-seen', (request) => {
    bench.wakeSeen(request.params.scrapId!);
    return { status: 200, body: bench.scrap(request.params.scrapId!) };
  });
  router.add('GET', '/bench/woke', () => list(bench.woke()));
  router.add('POST', '/projects/:projectId/launches', async (request) => ({ status: 201, body: bench.launch(projectOf(request), scopeByWindow(request, await body(request))) }));
  router.add('GET', '/quests/:questId/origins', (request) => list(bench.originsOfQuest(request.params.questId!)));
  router.add('POST', '/projects/:projectId/intakes/split', async (request) => ({ status: 200, body: await intake.split(projectOf(request), await body(request)) }));
  // Split by a side seat: runs in the background; the window follows it by its id.
  router.add('POST', '/projects/:projectId/intakes/seat', async (request) => ({ status: 201, body: intake.startSeat(projectOf(request), await body(request)) }));
  router.add('GET', '/intake-runs/:runId', (request) => ({ status: 200, body: intake.run(request.params.runId!) }));
  router.add('POST', '/intake-runs/:runId/stop', (request) => ({ status: 200, body: intake.stopRun(request.params.runId!) }));
  router.add('POST', '/projects/:projectId/intakes', async (request) => ({ status: 201, body: intake.putAway(projectOf(request), await body(request)) }));
  router.add('GET', '/intakes/:intakeId', (request) => ({ status: 200, body: intake.record(request.params.intakeId!) }));
  router.add('GET', '/projects/:projectId/synonyms', (request) => list(knowledgeSearch.synonyms(projectOf(request))));
  router.add('POST', '/projects/:projectId/synonyms', async (request) => {
    const input = await body(request);
    return { status: 201, body: knowledgeSearch.setSynonyms(projectOf(request), input['words'], typeof input['id'] === 'string' ? input['id'] : undefined) };
  });
  router.add('DELETE', '/synonyms/:synonymId', (request) => {
    knowledgeSearch.removeSynonyms(request.params.synonymId!);
    return { status: 204 };
  });

  // ---- the human team (docs/api/people.md) ----------------------------------------------------
  const teamOf = (request: { params: Record<string, string | undefined> }) => projects.get(request.params.projectId!).id;
  const board = (projectId: string) => ({ status: 200, body: people.view(projectId) });
  router.add('GET', '/projects/:projectId/team', (request) => board(teamOf(request)));
  router.add('POST', '/projects/:projectId/team/sync', async (request) => {
    const projectId = teamOf(request);
    await people.syncNow(projectId);
    return board(projectId);
  });
  router.add('POST', '/projects/:projectId/team/use-branch', async (request) => {
    windowOnly(request);
    const projectId = teamOf(request);
    await people.useBranch(projectId);
    return board(projectId);
  });
  const action = (route: string, run: (projectId: string, body: Record<string, unknown>, params: Record<string, string | undefined>) => Promise<unknown> | unknown) =>
    router.add('POST', `/projects/:projectId/team/${route}`, async (request) => {
      const projectId = teamOf(request);
      const body = await request.readJsonObject().catch(() => ({}) as Record<string, unknown>);
      await run(projectId, body, request.params);
      return board(projectId);
    });
  action('found', (projectId, body) => people.found(projectId, body));
  action('knock', (projectId, body) => people.knock(projectId, body));
  action('profile', (projectId, body) => people.setProfile(projectId, body));
  action('vouch', (projectId, body) => people.vouch(projectId, body));
  action('remove', (projectId, body) => people.remove(projectId, body));
  action('confirm-same', (projectId, body) => people.confirmSame(projectId, body));
  action('go-on', (projectId, body) => people.goOn(projectId, body));
  action('send-to-public', (projectId, body) => people.sendToPublic(projectId, body['send']));
  action('held/admit', (projectId, body) => people.decideHeld(projectId, String(body['file'] ?? ''), 'admit'));
  action('held/discard', (projectId, body) => people.decideHeld(projectId, String(body['file'] ?? ''), 'reject'));
  action('notices', (projectId, body) => people.postNotice(projectId, body));
  action('notices/:noticeId/wrap-up', (projectId, _body, params) => people.wrapUp(projectId, params['noticeId']!));
  action('entries', (projectId, body) => people.postEntry(projectId, body));
  action('entries/:entryId/adopt', (projectId, body, params) => people.adopt(projectId, params['entryId']!, body['versionId']));
  action('entries/:entryId/retire', (projectId, _body, params) => people.retire(projectId, params['entryId']!));
  action('entries/:entryId/object', (projectId, body, params) => people.object(projectId, params['entryId']!, body['reason']));
  action('outbox/:outboxId/send', (projectId, body, params) => people.sendOutbox(projectId, params['outboxId']!, body));
  action('outbox/:outboxId/discard', (projectId, _body, params) => people.discardOutbox(projectId, params['outboxId']!));
  action('warnings/:warningId/dismiss', (projectId, _body, params) => people.dismissWarning(projectId, params['warningId']!));
  // Development panel only: the test buttons.
  action('dev/clock', (_projectId, body) => people.setClockOffset(body['offsetMs']));
  action('dev/generate', (projectId, body) => people.generate(projectId, body['count']));
  // Commissions and shift notes.
  action('commissions', (projectId, body) => people.sendCommission(projectId, body));
  action('commissions/recheck', (projectId) => people.recheckCommits(projectId));
  action('commissions/:commissionId/:step', (projectId, body, params) => people.commissionStep(projectId, params['commissionId']!, params['step'], body));
  action('commission-drafts/:draftId/send', (projectId, _body, params) => people.sendCommissionDraft(projectId, params['draftId']!));
  action('commission-drafts/:draftId/discard', (projectId, _body, params) => people.discardCommissionDraft(projectId, params['draftId']!));
  action('notes', (projectId, body) => people.leaveNote(projectId, body));
  action('notes/ask-member', (projectId, body) => people.askForNoteDraft(projectId, String(body['memberId'] ?? '')));
  action('notes/discard-draft', (projectId) => people.discardNoteDraft(projectId));
  action('claims', (projectId, body) => people.claim(projectId, body));
  action('claims/:claimId/yield', (projectId, _body, params) => people.yieldClaim(projectId, params['claimId']!));
  router.add('GET', '/projects/:projectId/team/notes/start', async (request) => ({ status: 200, body: await people.noteStart(teamOf(request)) }));
  router.add('GET', '/projects/:projectId/team/brief', (request) => ({ status: 200, body: { text: people.brief(teamOf(request)) } }));


  // ---- teamwork: quests, lines, the desk (docs/api/teamwork.md) --------------------------------
  router.add('GET', '/quests', (request) => {
    const projectId = request.query.get('projectId');
    if (projectId) projects.get(projectId);
    return list(teamwork.list(projectId ?? undefined));
  });
  router.add('GET', '/quests/:questId', (request) => ({ status: 200, body: teamwork.withTrail(request.params.questId!) }));
  router.add('POST', '/members/:memberId/quests', async (request) => ({
    status: 201,
    body: teamwork.assign(members.require(request.params.memberId!).id, scopeByWindow(request, await request.readJsonObject())),
  }));
  // A quest put into a service member's hands. Nothing is sent or started by it.
  router.add('POST', '/services/:serviceId/quests', async (request) => {
    windowOnly(request);
    return { status: 201, body: teamwork.assignService(request.params.serviceId!, await request.readJsonObject()) };
  });
  // Who the quest in a dialog looks like work for; null: not clear.
  router.add('POST', '/projects/:projectId/assign-advice', async (request) => {
    windowOnly(request);
    return { status: 200, body: { advice: services.assignAdvisor.advise(projectOf(request), await request.readJsonObject(), parseLanguage(request.query.get('language'))) } };
  });
  // The quest order: only from LUDYN's window; members have no tool for it.
  router.add('POST', '/quests/:questId/place', async (request) => ({ status: 200, body: teamwork.place(request.params.questId!, await request.readJsonObject()) }));
  // A quest's title, and its own branch: the user's, from LUDYN's window.
  const ownQuest = (request: ApiRequest): string => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can do this to a quest.");
    return teamwork.get(request.params['questId']!).id;
  };
  router.add('PATCH', '/quests/:questId', async (request) => ({ status: 200, body: teamwork.rename(ownQuest(request), await request.readJsonObject()) }));
  router.add('POST', '/quests/:questId/branch', async (request) => ({ status: 201, body: await questBranches.begin(ownQuest(request)) }));
  router.add('POST', '/quests/:questId/branch/merge', async (request) => ({ status: 200, body: await questBranches.merge(ownQuest(request)) }));
  router.add('POST', '/quests/:questId/branch/remove', async (request) => ({ status: 200, body: await questBranches.remove(ownQuest(request)) }));
  router.add('POST', '/quests/:questId/branch/forget', (request) => {
    questBranches.forget(ownQuest(request));
    return { status: 204 };
  });
  router.add('GET', '/projects/:projectId/git/quest-branches', async (request) => ({ status: 200, body: await questBranches.list(gitProject(request)) }));
  router.add('POST', '/quests/:questId/move', async (request) => ({ status: 200, body: teamwork.move(request.params.questId!, await request.readJsonObject()) }));
  // A quest turned in must carry a picture: the user may let one quest through without one, only from LUDYN's window.
  router.add('POST', '/quests/:questId/picture-waiver', async (request) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can let a quest through without a picture.");
    return { status: 200, body: teamwork.waivePicture(request.params.questId!, await request.readJsonObject()) };
  });
  router.add('GET', '/handover-pictures/:pictureId', (request) => ({ status: 200, file: teamwork.readPicture(request.params.pictureId!) }));
  router.add('PATCH', '/quests/:questId/stamina', async (request) => ({ status: 200, body: teamwork.setStamina(request.params.questId!, await request.readJsonObject()) }));

  router.add('GET', '/projects/:projectId/lines', (request) => {
    projects.get(request.params.projectId!);
    return list(teamwork.lines(request.params.projectId!));
  });
  router.add('PUT', '/lines', async (request) => {
    const body = await request.readJsonObject();
    return list(teamwork.setLine(String(body['fromMemberId'] ?? ''), String(body['toMemberId'] ?? ''), body['mode']));
  });

  router.add('GET', '/journal', (request) => ({ status: 200, body: teamwork.journal(request.query.get('from'), request.query.get('until')) }));

  router.add('GET', '/hold-all', () => ({ status: 200, body: { on: teamwork.holdAll() } }));
  router.add('PUT', '/hold-all', async (request) => ({ status: 200, body: { on: teamwork.setHoldAll((await request.readJsonObject())['on']) } }));

  router.add('GET', '/desk', () => list(teamwork.desk()));
  router.add('POST', '/desk/:itemId/let-through', async (request) => ({ status: 200, body: teamwork.letThrough(request.params.itemId!, await request.readJsonObject()) }));
  router.add('POST', '/desk/:itemId/keep', (request) => ({ status: 200, body: teamwork.keep(request.params.itemId!) }));
  // A reply goes back with the quest (a member asked through hand_over), or straight into the
  // terminal of a member that stopped there.
  router.add('POST', '/desk/:itemId/reply', async (request) => {
    const body = await request.readJsonObject();
    const item = teamwork.desk().find((candidate) => candidate.id === request.params.itemId);
    if (item?.kind === 'stopped') {
      stops.reply(item.id, body);
      return { status: 204 };
    }
    return { status: 200, body: teamwork.reply(request.params.itemId!, body) };
  });
  router.add('POST', '/desk/:itemId/restate', async (request) => {
    stops.restate(request.params.itemId!, await request.readJsonObject().catch(() => ({}) as Record<string, unknown>));
    return { status: 204 };
  });
  router.add('POST', '/desk/:itemId/dismiss', (request) => {
    stops.dismiss(request.params.itemId!);
    return { status: 204 };
  });
  // Taking or sending back a turn-in may keep lessons from it too (docs/api/knowledge.md). A body is optional for 收下:
  // callers that send none still take it as before.
  router.add('POST', '/desk/:itemId/accept', async (request) => ({ status: 200, body: await fromWork.accept(request.params.itemId!, (request.header?.('content-type') ?? '').includes('json') ? await request.readJsonObject() : {}) }));
  router.add('POST', '/desk/:itemId/send-back', async (request) => ({ status: 200, body: await fromWork.sendBack(request.params.itemId!, await request.readJsonObject()) }));
  router.add('GET', '/quests/:questId/used-lessons', (request) => list(fromWork.usedLessons(teamwork.get(request.params.questId!).id)));
  router.add('GET', '/quests/:questId/findings', (request) => list(fromWork.findings(teamwork.get(request.params.questId!).id)));
  router.add('GET', '/quests/:questId/estimates', (request) => list(fromWork.estimates(teamwork.get(request.params.questId!).id)));
  router.add('POST', '/estimates/:estimateId/actuals', async (request) => ({ status: 201, body: fromWork.addActualByBoss(request.params.estimateId!, await request.readJsonObject()) }));
  router.add('GET', '/estimate-gaps', () => list(fromWork.deskLines()));
  router.add('POST', '/estimate-gaps/:estimateId/keep', async (request) => ({ status: 201, body: await fromWork.keepGap(request.params.estimateId!) }));
  router.add('POST', '/estimate-gaps/:estimateId/dismiss', (request) => {
    fromWork.dismissGap(request.params.estimateId!);
    return { status: 204 };
  });
  router.add('POST', '/projects/:projectId/play-notes', async (request) => ({ status: 201, body: await fromWork.playNote(projects.get(request.params.projectId!).id, await request.readJsonObject()) }));

  // ---- the drawer ---------------------------------------------------------------------------
  router.add('GET', '/drawer', () => list(drawer.list()));
  router.add('POST', '/drawer', async (request) => ({ status: 201, body: drawer.dropByUser(await request.readJsonObject()) }));
  router.add('POST', '/drawer/:noteId/keep', (request) => ({ status: 200, body: drawer.keep(request.params.noteId!) }));
  router.add('POST', '/drawer/:noteId/toss', (request) => {
    drawer.toss(request.params.noteId!);
    return { status: 204 };
  });
  // "Give to them": the note becomes a quest in a member's hands. Only the user does this.
  router.add('POST', '/drawer/:noteId/give', async (request) => {
    const note = drawer.get(request.params.noteId!);
    if (note.questId !== null) throw conflict('already_given', 'This note has already become a quest.');
    const body = await request.readJsonObject().catch(() => ({}) as Record<string, unknown>);
    const memberId = typeof body['memberId'] === 'string' ? body['memberId'] : note.targetMemberId;
    if (!memberId) throw badRequest('member_needed', 'Say which member the note goes to.');
    const quest = teamwork.assign(members.require(memberId).id, { title: note.text.split('\n')[0], text: note.text }, 'drawer');
    drawer.becameQuest(note.id, quest.id);
    return { status: 201, body: quest };
  });
  // Development and tests: pretend a note was written at another time.
  router.add('POST', '/drawer/:noteId/backdate', async (request) => ({
    status: 200,
    body: drawer.backdate(request.params.noteId!, (await request.readJsonObject())['createdAt']),
  }));

  // The development panel's "test member": calls one of the member tools as that member, by
  // hand. It runs the same code a member's CLI reaches through the tool server below.
  router.add('GET', '/tools', () => list(tools.names()));
  router.add('POST', '/members/:memberId/tools/:name', async (request) => {
    const member = members.require(request.params.memberId!);
    const outcome = await tools.call(member.id, request.params.name!, await request.readJsonObject().catch(() => ({})));
    return { status: 200, body: { ok: outcome.ok, result: outcome.value } };
  });

  router.add('GET', '/status', () => ({ status: 200, body: services.status }));
  router.add('GET', '/clis', () => list(sessions.clis()));
  // The accounts the CLIs are signed in to (docs/api/sessions.md). Only the user, in LUDYN's own window, touches them.
  const { signIns } = services;
  // What Claude Code's model names stand for today, as members reported; seen: the marks of the new ones go.
  router.add('GET', '/model-names', () => list(services.modelNames.list()));
  router.add('POST', '/model-names/seen', () => {
    services.modelNames.seen();
    return { status: 204 };
  });
  // MCP servers and skills for members (docs/api/sessions.md). The user's own CLI settings are read by /look and the
  // imports only, each time the user asks. No answer carries a value that may be a key.
  const { cliExtras } = services;
  router.add('GET', '/cli-extras', (request) => (windowOnly(request), { status: 200, body: cliExtras.view() }));
  router.add('POST', '/cli-extras/look', async (request) => (windowOnly(request), { status: 200, body: cliExtras.look(await request.readJsonObject()) }));
  router.add('POST', '/cli-extras/servers', async (request) => (windowOnly(request), { status: 200, body: cliExtras.bringServers(await request.readJsonObject()) }));
  router.add('POST', '/cli-extras/servers/written', async (request) => (windowOnly(request), { status: 201, body: cliExtras.addServer(await request.readJsonObject()) }));
  router.add('POST', '/cli-extras/skills', async (request) => (windowOnly(request), { status: 200, body: cliExtras.bringSkills(await request.readJsonObject()) }));
  router.add('PUT', '/cli-extras/instructions', async (request) => {
    windowOnly(request);
    cliExtras.followInstructions((await request.readJsonObject())['on']);
    return { status: 204 };
  });
  router.add('POST', '/cli-extras/servers/:cli/:name/again', (request) => (windowOnly(request), cliExtras.againServer(request.params.cli!, request.params.name!), { status: 204 }));
  router.add('DELETE', '/cli-extras/servers/:cli/:name', (request) => (windowOnly(request), cliExtras.removeServer(request.params.cli!, request.params.name!), { status: 204 }));
  router.add('POST', '/cli-extras/skills/:cli/:name/again', (request) => (windowOnly(request), cliExtras.againSkill(request.params.cli!, request.params.name!), { status: 204 }));
  router.add('DELETE', '/cli-extras/skills/:cli/:name', (request) => (windowOnly(request), cliExtras.removeSkill(request.params.cli!, request.params.name!), { status: 204 }));
  router.add('GET', '/sign-ins', () => ({ status: 200, body: signIns.list() }));
  router.add('POST', '/sign-ins/check', async (request) => (windowOnly(request), { status: 200, body: await signIns.check(await request.readJsonObject()) }));
  router.add('POST', '/sign-ins', async (request) => (windowOnly(request), { status: 201, body: signIns.create(await request.readJsonObject()) }));
  // The sign-in LUDYN uses for Claude Code and for Codex, always one of its own.
  router.add('GET', '/sign-ins/own', () => ({ status: 200, body: signIns.own() }));
  router.add('POST', '/sign-ins/own', async (request) => (windowOnly(request), { status: 200, body: signIns.makeOwn(await request.readJsonObject()) }));
  router.add('POST', '/sign-ins/own/use', async (request) => (windowOnly(request), { status: 200, body: await signIns.useOwn(await request.readJsonObject()) }));
  router.add('PUT', '/sign-ins/own/chosen', async (request) => (windowOnly(request), { status: 200, body: signIns.choose((await request.readJsonObject())['signIn']) }));
  router.add('POST', '/sign-ins/own/moved-seen', (request) => {
    windowOnly(request);
    signIns.seenEarlier();
    return { status: 204 };
  });
  router.add('PATCH', '/sign-ins/:signInId', async (request) => (windowOnly(request), { status: 200, body: signIns.rename(request.params.signInId!, await request.readJsonObject()) }));
  router.add('DELETE', '/sign-ins/:signInId', async (request) => {
    windowOnly(request);
    await signIns.remove(request.params.signInId!);
    return { status: 204 };
  });
  router.add('POST', '/sign-ins/:signInId/open', (request) => (windowOnly(request), { status: 200, body: signIns.open(request.params.signInId!) }));
  router.add('POST', '/sign-ins/:signInId/stop', (request) => {
    windowOnly(request);
    signIns.stop(request.params.signInId!);
    return { status: 204 };
  });

  // Limits per CLI, LUDYN's turn records per project, and the 95% lines for 我的桌面 (#33, h).
  router.add('GET', '/usage', () => ({ status: 200, body: services.usage?.overview() ?? { quotas: [], projects: [], notices: [] } }));
  router.add('POST', '/usage/notices/dismiss', async (request) => {
    const body = await request.readJsonObject();
    const cli = body['cli'];
    const window = body['window'];
    if (typeof cli !== 'string' || !CLI_IDS.includes(cli as CliId) || (window !== 'fiveHour' && window !== 'sevenDay')) {
      throw unprocessable('invalid_notice', 'cli must be a CLI id and window "fiveHour" or "sevenDay".');
    }
    services.usage?.dismiss(cli as CliId, window, typeof body['signIn'] === 'string' ? body['signIn'] : '');
    return { status: 204 };
  });
  router.add('GET', '/about', () => ({ status: 200, body: services.about() }));

  // ---- settings ----------------------------------------------------------------------------
  router.add('GET', '/settings', (request) => list(settings.entries(parseScope(request.query.get('scope')))));
  // Global values found in the file but no longer allowed (a key LUDYN now uses itself): not used, said once.
  router.add('GET', '/settings/set-aside', () => list(settings.setAside.map(({ key, value }) => ({ key, value: String(value) }))));
  router.add('PATCH', '/settings', async (request) => {
    const body = await request.readJsonObject();
    const entries = settings.update(parseScope(request.query.get('scope')), body['values']);
    people.settingsChanged();
    return list(entries);
  });
  router.add('DELETE', '/settings', () => list(settings.resetGlobal()));
  router.add('GET', '/settings/export', () => ({ status: 200, body: { text: settings.exportText() } }));
  router.add('POST', '/settings/import', async (request) => {
    const body = await request.readJsonObject();
    return list(settings.importText(body['text']));
  });

  // ---- workspace ---------------------------------------------------------------------------
  router.add('GET', '/workspace', () => ({ status: 200, body: workspace.get() }));
  router.add('PATCH', '/workspace', async (request) => ({
    status: 200,
    body: workspace.update(await request.readJsonObject(), (id) => projects.exists(id)),
  }));

  // ---- roles -------------------------------------------------------------------------------
  // The delivery rule as members are told it: with the picture rule in force today.
  router.add('GET', '/roles', (request) => {
    const language = parseLanguage(request.query.get('language'));
    return list(roles.list(language).map((role) => ({ ...role, deliveryTold: withPictureRule(role.delivery, language ?? 'zh-TW') })));
  });
  router.add('POST', '/roles', async (request) => ({
    status: 201,
    body: roles.create(await request.readJsonObject()),
  }));
  router.add('GET', '/roles/:roleId', (request) => ({
    status: 200,
    body: roles.get(request.params.roleId!, parseLanguage(request.query.get('language'))),
  }));
  router.add('PATCH', '/roles/:roleId', async (request) => ({
    status: 200,
    body: roles.update(request.params.roleId!, await request.readJsonObject()),
  }));
  router.add('DELETE', '/roles/:roleId', (request) => {
    roles.remove(request.params.roleId!);
    return { status: 204 };
  });

  // ---- projects ----------------------------------------------------------------------------
  router.add('GET', '/projects', () => list(projects.list()));

  router.add('POST', '/projects', async (request) => {
    const { project, created } = projects.create(await request.readJsonObject());
    if (!created) return { status: 200, body: project };
    // The folder's engine and fingerprint; a folder that was a project before (same path, or same first commit) comes
    // with its archive, so the window can ask whether to bring it back.
    await readFolder(project.id);
    const fingerprint = projects.fingerprint(project.id);
    const archived = archive.matchFor(fingerprint.folderKey, fingerprint.firstCommit);
    // A new project has nobody in it: which tool to use, and whether to start one now, is
    // the user's decision.
    return { status: 201, body: archived ? { ...projects.get(project.id), archived } : projects.get(project.id) };
  });

  router.add('GET', '/projects/:projectId', (request) => ({
    status: 200,
    body: projects.get(request.params.projectId!),
  }));

  router.add('PATCH', '/projects/:projectId', async (request) => {
    const input = await request.readJsonObject();
    const project = projects.update(request.params.projectId!, input);
    // Each open reads the folder's engine again; the answer comes as project.updated.
    if (input['isOpen'] === true || input['engine'] === null) void readFolder(project.id).catch(() => undefined);
    return { status: 200, body: project };
  });

  // The project's stamps, for 先匯出足跡… in the delete confirmation: the window only.
  router.add('GET', '/projects/:projectId/stamps', (request) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can ask for this.");
    projects.get(request.params.projectId!);
    return { status: 200, body: { items: teamwork.projectStamps(request.params.projectId!) } };
  });
  // Removing a project: what it learned goes into an archive first, and the project is removed only once the archive is
  // written and read back. ?knowledge=delete, the box the user ticks, deletes it all as before; nothing else does. A
  // project that learned nothing leaves no archive.
  router.add('DELETE', '/projects/:projectId', (request) => {
    const projectId = request.params.projectId!;
    const { name } = projects.get(projectId);
    const deleting = request.query.get('knowledge') === 'delete';
    const archived = deleting ? null : archive.write(projectId);
    const searched = archive.searched(projectId);
    for (const member of members.rowsOf(projectId)) sessions.discardMember(member.id);
    // What the user made and LUDYN keeps is never deleted with it: it goes into a folder the answer names.
    if (services.places?.codexAnswer(projectId)) services.places.answerCodex(projectId, false);
    const setAside = services.places?.setAside(projectId, name) ?? null;
    // Before its lessons go: the asks to fill them in are found through them.
    fromWork.forgetProject(projectId);
    numbers.forgetProject(projectId);
    archive.purge(projectId);
    // What it carried to the studio stays there, its origin marked removed.
    studio.originRemoved(projectId, deleting);
    for (const one of searched) knowledgeSearch.remove(one.entity, one.entityId);
    projects.remove(projectId);
    settings.forgetProject(projectId);
    return archived || setAside ? { status: 200, body: { ...(archived ? { archived } : {}), ...(setAside ? { setAside } : {}) } } : { status: 204 };
  });

  // ---- archived projects: the settings page, and bringing one back ---------------------------
  router.add('GET', '/archived-projects', () => list(archive.list(projects.fingerprints())));
  router.add('DELETE', '/archived-projects/:archiveId', (request) => {
    windowOnly(request);
    archive.remove(request.params.archiveId!);
    return { status: 204 };
  });
  router.add('POST', '/projects/:projectId/archive-restore', async (request) => {
    windowOnly(request);
    const projectId = projects.get(request.params.projectId!).id;
    const archiveId = (await request.readJsonObject())['archiveId'];
    if (typeof archiveId !== 'string') throw unprocessable('invalid_archive', 'archiveId must be the ID of an archived project.');
    const { search, summary } = archive.restore(archiveId, projectId);
    for (const one of search) {
      knowledgeSearch.remove(one.entity, one.entityId);
      if (one.entity === 'lesson') shelf.indexAgain(one.entityId);
      else wiki.indexAgain(one.entityId);
    }
    studio.originRestored(archiveId, projectId);
    shelf.announceProject(projectId);
    return { status: 200, body: { restored: summary } };
  });

  // ---- members -----------------------------------------------------------------------------
  router.add('GET', '/projects/:projectId/members', (request) => {
    projects.get(request.params.projectId!);
    return list(members.listOf(request.params.projectId!));
  });

  router.add('POST', '/projects/:projectId/members', async (request) => {
    projects.get(request.params.projectId!);
    const input = await request.readJsonObject();
    const member = members.create(request.params.projectId!, input, parseLanguage(request.query.get('language')));
    // Invited from the window: the core starts the CLI in this same request, so a reload or a closed window right after
    // cannot leave the member out. A start that fails leaves the member created; the window shows why, as it did when
    // it started the member itself.
    if (input['start'] !== true) return { status: 201, body: member };
    try {
      await services.signIns.ask(member.cli, member.signIn);
      sessions.start(member.id, { mode: 'fresh', ...(typeof input['language'] === 'string' ? { language: input['language'] } : {}) });
      return { status: 201, body: members.get(member.id) };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return { status: 201, body: { ...members.get(member.id), startProblem: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } } };
    }
  });

  router.add('PUT', '/projects/:projectId/members/order', async (request) => {
    projects.get(request.params.projectId!);
    const body = await request.readJsonObject();
    return list(members.reorder(request.params.projectId!, body['memberIds']));
  });

  router.add('GET', '/members/:memberId', (request) => ({
    status: 200,
    body: members.get(request.params.memberId!),
  }));

  router.add('PATCH', '/members/:memberId', async (request) => ({
    status: 200,
    body: members.update(request.params.memberId!, await request.readJsonObject()),
  }));

  // Another job for the same member, in the same conversation. What LUDYN says there was shown to the user first; it
  // goes in as anything handed over does: at once, after the turn, or into the box for the user to send.
  router.add('POST', '/members/:memberId/job', async (request) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can give a member another job.");
    const memberId = members.require(request.params.memberId!).id;
    const input = await request.readJsonObject();
    const words = typeof input['text'] === 'string' ? input['text'].trim() : '';
    members.setJob(memberId, { roleId: String(input['roleId'] ?? ''), name: input['name'] });
    let delivery: 'sent' | 'after-turn' | 'in-box' | 'none' = 'none';
    if (words !== '' && sessions.runningFor(memberId)) delivery = drafts.handOver(memberId, words);
    else if (words !== '' && sessionStore.latestOf(memberId)) {
      // Not running, but the conversation may be gone on with: waits in the box.
      drafts.leaveInBox(memberId, words);
      delivery = 'in-box';
    }
    return { status: 200, body: { member: members.get(memberId), delivery } };
  });
  // Only a conversation in which something was said can be copied: Claude Code has none to resume before the first turn.
  const copies = (from: { id: string; cli: string }) => (from.cli === 'claude-code' ? sessionStore.conversationWithTurns(from.id) : null);
  router.add('GET', '/members/:memberId/duplicate', (request) => ({ status: 200, body: { carries: copies(members.require(request.params.memberId!)) !== null } }));
  // The telephone on My Desk: a copy of the member's conversation answers (docs/api/members.md).
  const ownWindowOnly = (request: { fromOwnWindow?: boolean }) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can call a member.");
  };
  router.add('GET', '/members/:memberId/call', (request) => ({ status: 200, body: services.calls.check(request.params.memberId!) }));
  router.add('POST', '/members/:memberId/calls', async (request) => {
    ownWindowOnly(request);
    const input = await request.readJsonObject();
    return { status: 201, body: await services.calls.start(request.params.memberId!, input, parseLanguage(typeof input['language'] === 'string' ? input['language'] : null)) };
  });
  router.add('POST', '/calls/:callId/ask', async (request) => {
    ownWindowOnly(request);
    return { status: 200, body: await services.calls.ask(request.params.callId!, await request.readJsonObject()) };
  });
  router.add('DELETE', '/calls/:callId', async (request) => {
    ownWindowOnly(request);
    await services.calls.end(request.params.callId!);
    return { status: 204 };
  });
  // A second member like this one, going on with a copy of the conversation when its CLI can.
  router.add('POST', '/members/:memberId/duplicate', async (request) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can duplicate a member.");
    const from = members.require(request.params.memberId!);
    const input = await request.readJsonObject();
    const language = typeof input['language'] === 'string' ? input['language'] : null;
    const made = members.create(from.project_id, { roleId: from.role_id, cli: from.cli, name: input['name'], model: from.model, effort: from.effort, fastMode: from.fast_mode === 1, extraInstructions: from.extra_instructions, signIn: from.sign_in }, parseLanguage(language));
    for (const mount of skills.mounts(from.project_id)) if (mount.target === 'member' && mount.targetId === from.id) skills.mount({ projectId: from.project_id, code: mount.code, target: 'member', targetId: made.id, take: mount.take });
    const forkOf = copies(from);
    try {
      asksLike(settings, from.id, made.id);
    } catch (error) {
      // Never started looser than the one it was copied from.
      members.remove(made.id);
      throw error;
    }
    try {
      await services.signIns.ask(made.cli, made.signIn);
      sessions.start(made.id, { mode: 'fresh', ...(forkOf ? { forkOf } : {}), ...(language ? { language } : {}) });
      return { status: 201, body: members.get(made.id) };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return { status: 201, body: { ...members.get(made.id), startProblem: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } } };
    }
  });

  router.add('DELETE', '/members/:memberId', (request) => {
    const memberId = request.params.memberId!;
    const member = members.require(memberId);
    services.calls.endOf(memberId);
    // What the member holds comes to the user's desk before the member goes.
    teamwork.memberLeaving(memberId);
    sessions.discardMember(memberId);
    settings.forgetMember(member.project_id, memberId);
    members.remove(memberId);
    return { status: 204 };
  });

  // Explicit actions that change how a member counts as waiting for the user. Looking at
  // a member is not one.
  router.add('POST', '/members/:memberId/break', (request) => {
    const memberId = request.params.memberId!;
    members.require(memberId);
    if (!tracker.takeBreak(memberId)) throw conflict('nothing_to_rest_from', 'Only a member whose turn has finished can take a break.');
    return { status: 200, body: members.get(memberId) };
  });
  router.add('POST', '/members/:memberId/clear-seat', (request) => {
    const memberId = request.params.memberId!;
    members.require(memberId);
    tracker.clearSeat(memberId);
    return { status: 200, body: members.get(memberId) };
  });

  // ---- the message box: one draft per member, its pictures, sending -----------------------------
  router.add('GET', '/members/:memberId/draft', (request) => {
    members.require(request.params.memberId!);
    return { status: 200, body: drafts.get(request.params.memberId!) };
  });
  router.add('PUT', '/members/:memberId/draft', async (request) => {
    members.require(request.params.memberId!);
    return { status: 200, body: drafts.save(request.params.memberId!, await request.readJsonObject()) };
  });
  router.add('POST', '/members/:memberId/messages', async (request) => {
    members.require(request.params.memberId!);
    drafts.send(request.params.memberId!, await request.readJsonObject());
    return { status: 204 };
  });
  router.add('POST', '/members/:memberId/images', async (request) => {
    members.require(request.params.memberId!);
    return { status: 201, body: drafts.saveImage(request.params.memberId!, await request.readJsonObject()) };
  });
  router.add('GET', '/members/:memberId/images/:fileName', (request) => {
    members.require(request.params.memberId!);
    return { status: 200, file: drafts.readImage(request.params.memberId!, request.params.fileName!) };
  });

  // ---- sessions ----------------------------------------------------------------------------
  router.add('GET', '/members/:memberId/sessions', (request) => {
    members.require(request.params.memberId!);
    return list(sessionStore.listOf(request.params.memberId!).map((row) => sessionStore.present(row)));
  });

  router.add('POST', '/members/:memberId/sessions', async (request) => {
    const input = await request.readJsonObject();
    if (input['pick'] === true) drafts.stopWaiting(request.params.memberId!);
    const { cli, sign_in: signIn } = members.requireAny(request.params.memberId!);
    await services.signIns.ask(cli, signIn);
    return { status: 201, body: sessions.start(request.params.memberId!, input) };
  });

  // A CLI that has begun nothing, started again by the user's press with everything that waits for it.
  router.add('POST', '/members/:memberId/begin', (request) => {
    const memberId = request.params.memberId!;
    members.require(memberId);
    if (!drafts.goAlong(memberId, (own) => sessions.beginWith(memberId, own, true))) throw conflict('nothing_to_begin', 'Nothing waits for this member, or its first words are too long for its command line.');
    return { status: 204 };
  });

  // ---- updating LUDYN itself --------------------------------------------------------------------------------------
  // ---- own tools: the user's own MCP servers. Only LUDYN's own window reaches these (the UI token); a member's session token does not, so a member can never read a registration. ----
  const ownInput = (body: Record<string, unknown>): ServerInput => ({
    name: String(body['name'] ?? ''),
    description: typeof body['description'] === 'string' ? body['description'] : '',
    scope: body['scope'] === 'project' ? 'project' : 'personal',
    ...(typeof body['projectId'] === 'string' ? { projectId: body['projectId'] } : {}),
    kind: body['kind'] === 'url' ? 'url' : 'command',
    connection: (typeof body['connection'] === 'object' && body['connection'] !== null ? body['connection'] : {}) as ServerInput['connection'],
    secretFields: (typeof body['secretFields'] === 'object' && body['secretFields'] !== null ? body['secretFields'] : {}) as Record<string, string>,
  });
  router.add('GET', '/own-tools', (request) => list(ownTools.list(request.query.get('projectId') ?? undefined)));
  /** Where a project's cards or tools go is chosen with the first one. */
  const firstPlace = (body: Record<string, unknown>, kind: 'skills' | 'own-tools') => {
    if (typeof body['projectId'] === 'string' && typeof body['inProject'] === 'boolean') services.places?.chooseFirst(projects.get(body['projectId']).id, kind, body['inProject']);
  };
  router.add('POST', '/own-tools', async (request) => {
    const body = await request.readJsonObject();
    if (body['scope'] === 'project') firstPlace(body, 'own-tools');
    return { status: 201, body: ownTools.register(ownInput(body)) };
  });
  router.add('GET', '/own-tools/faults', (request) => list(ownTools.faults(request.query.get('projectId') ?? undefined)));
  router.add('GET', '/own-tools/refused', (request) => list(ownTools.refused(request.query.get('projectId') ?? '')));
  router.add('GET', '/own-tools/secrets', () => list(ownTools.secrets()));
  router.add('PUT', '/own-tools/secrets/:name', async (request) => {
    const body = await request.readJsonObject();
    return { status: 200, body: await ownTools.setSecret(request.params.name!, String(body['value'] ?? '')) };
  });
  router.add('GET', '/own-tools/:id', (request) => ({ status: 200, body: ownTools.get(request.params.id!) }));
  router.add('PUT', '/own-tools/:id', async (request) => ({ status: 200, body: ownTools.update(request.params.id!, ownInput(await request.readJsonObject())) }));
  router.add('DELETE', '/own-tools/:id', (request) => {
    ownTools.remove(request.params.id!);
    return { status: 204 };
  });
  router.add('POST', '/own-tools/:id/confirm', async (request) => ({ status: 200, body: ownTools.confirm(request.params.id!, String((await request.readJsonObject())['seen'] ?? '')) }));
  router.add('POST', '/own-tools/:id/try', async (request) => ({ status: 200, body: await ownTools.tryConnect(request.params.id!) }));
  router.add('POST', '/own-tools/:id/reconnect', async (request) => ({ status: 200, body: await ownTools.reconnect(request.params.id!) }));
  router.add('POST', '/own-tools/:id/recall', (request) => ({ status: 200, body: ownTools.recall(request.params.id!) }));
  router.add('PUT', '/own-tools/:id/tools/:tool', async (request) => {
    const body = await request.readJsonObject();
    return { status: 200, body: ownTools.mark(request.params.id!, request.params.tool!, String(body['mark'] ?? '') as ToolMark, String(body['seen'] ?? '')) };
  });
  router.add('GET', '/projects/:projectId/own-tool-grants', (request) => list(ownTools.grants(request.params.projectId!)));
  router.add('POST', '/projects/:projectId/own-tool-grants', async (request) => {
    const body = await request.readJsonObject();
    ownTools.issue({
      serverId: String(body['serverId'] ?? ''),
      projectId: request.params.projectId!,
      target: String(body['target'] ?? '') as GrantTarget,
      ...(typeof body['targetId'] === 'string' ? { targetId: body['targetId'] } : {}),
      tools: Array.isArray(body['tools']) ? body['tools'].map(String) : null,
      take: body['take'] === true,
    });
    return { status: 201, body: ownTools.grants(request.params.projectId!) };
  });
  router.add('DELETE', '/projects/:projectId/own-tool-grants', (request) => {
    const target = request.query.get('target') as GrantTarget | null;
    ownTools.recallGrants(String(request.query.get('serverId') ?? ''), request.params.projectId!, target ?? undefined, request.query.get('targetId') ?? undefined);
    return { status: 204 };
  });
  router.add('GET', '/members/:memberId/own-tools', (request) => list(ownTools.toolsOf(request.params.memberId!).map((tool) => ({ name: tool.name, serverId: tool.serverId, tool: tool.tool, mark: tool.mark }))));
  // ---- the skill cabinet. Only LUDYN's own window reaches these: putting a card in the cabinet, confirming one
  // and stamping a proposal are the user's alone. -----------------------------------------
  router.add('GET', '/skill-cards', (request) => list(skills.list(request.query.get('projectId') ?? undefined)));
  router.add('POST', '/skill-cards', async (request) => {
    const body = await request.readJsonObject();
    if (body['layer'] === 'project') firstPlace(body, 'skills');
    return { status: 201, body: skills.save({ layer: body['layer'] === 'project' ? 'project' : 'personal', ...(typeof body['projectId'] === 'string' ? { projectId: body['projectId'] } : {}), ...(typeof body['code'] === 'string' ? { code: body['code'] } : {}), text: String(body['text'] ?? ''), ...(Array.isArray(body['roles']) ? { roles: body['roles'].map(String) } : {}) }) };
  });
  router.add('POST', '/skill-cards/draft', async (request) => {
    const body = await request.readJsonObject();
    return { status: 201, body: skills.draftFromLessons({ projectId: String(body['projectId'] ?? ''), lessonIds: Array.isArray(body['lessonIds']) ? body['lessonIds'].map(String) : [], name: String(body['name'] ?? '') }) };
  });
  router.add('GET', '/skill-cards/:id', (request) => ({ status: 200, body: skills.get(request.params.id!) }));
  router.add('GET', '/skill-cards/:id/enclosure', (request) => ({ status: 200, body: skills.enclosure(request.params.id!, request.query.get('name') ?? '') }));
  router.add('POST', '/skill-cards/:id/confirm', async (request) => ({ status: 200, body: skills.confirm(request.params.id!, String((await request.readJsonObject())['seen'] ?? '')) }));
  router.add('PUT', '/skill-cards/:id/status', async (request) => ({ status: 200, body: skills.setStatus(request.params.id!, String((await request.readJsonObject())['status'] ?? '') as SkillStatus) }));
  router.add('POST', '/skill-cards/:id/copy', async (request) => ({ status: 201, body: skills.takeCopy(request.params.id!, String((await request.readJsonObject())['projectId'] ?? '')) }));
  router.add('GET', '/projects/:projectId/skill-mounts', (request) => list(skills.mounts(request.params.projectId!)));
  router.add('POST', '/projects/:projectId/skill-mounts', async (request) => {
    const body = await request.readJsonObject();
    skills.mount({ projectId: request.params.projectId!, code: String(body['code'] ?? ''), target: body['target'] === 'role' ? 'role' : 'member', targetId: String(body['targetId'] ?? ''), take: body['take'] === true });
    return { status: 201, body: skills.mounts(request.params.projectId!) };
  });
  router.add('DELETE', '/skill-mounts/:id', (request) => {
    skills.unmount(request.params.id!);
    return { status: 204 };
  });
  router.add('GET', '/members/:memberId/skill-cards', (request) => list(skills.catalogOf(request.params.memberId!)));
  router.add('GET', '/members/:memberId/skill-opens', (request) => list(skills.opensOf(request.params.memberId!)));
  router.add('GET', '/projects/:projectId/skill-proposals', (request) => list(skills.proposals(request.params.projectId!)));
  router.add('POST', '/skill-proposals/:id/stamp', (request) => ({ status: 200, body: skills.stamp(request.params.id!) }));
  router.add('POST', '/skill-proposals/:id/decline', (request) => {
    skills.decline(request.params.id!);
    return { status: 204 };
  });
  // Test tools only, until the member tools' return shapes are reviewed: what a member's open / report / propose does.
  router.add('POST', '/members/:memberId/skill-cards/:code/open', (request) => {
    if (!testTools) return { status: 404, body: { code: 'route_not_found', message: 'There is nothing at this path.' } };
    return { status: 200, body: skills.open(request.params.memberId!, request.params.code!) };
  });
  router.add('POST', '/members/:memberId/skill-cards/:code/file', async (request) => {
    if (!testTools) return { status: 404, body: { code: 'route_not_found', message: 'There is nothing at this path.' } };
    return { status: 200, body: skills.openFile(request.params.memberId!, request.params.code!, String((await request.readJsonObject())['name'] ?? '')) };
  });
  router.add('POST', '/members/:memberId/skill-cards/:code/report', async (request) => {
    if (!testTools) return { status: 404, body: { code: 'route_not_found', message: 'There is nothing at this path.' } };
    const body = await request.readJsonObject();
    skills.report(request.params.memberId!, request.params.code!, String(body['outcome'] ?? '') as SkillOutcome, typeof body['note'] === 'string' ? body['note'] : undefined);
    return { status: 204 };
  });
  // ---- sending for proof (#19). Only LUDYN's own window reaches these: registering and approving a check recipe, the
  // user's rulings and waivers, opening a judging seat. The member tools wait for review; until then members reach send
  // and judge only through the test-tools routes below.
  const noTestTools = { status: 404, body: { code: 'route_not_found', message: 'There is nothing at this path.' } };
  router.add('GET', '/projects/:projectId/check-recipes', (request) => list(checkRecipes.list(projects.get(request.params.projectId!).id)));
  router.add('POST', '/projects/:projectId/check-recipes', async (request) => ({ status: 201, body: checkRecipes.register(projects.get(request.params.projectId!).id, await request.readJsonObject()) }));
  router.add('PUT', '/check-recipes/:id', async (request) => ({ status: 200, body: checkRecipes.update(request.params.id!, await request.readJsonObject()) }));
  router.add('POST', '/check-recipes/:id/approve', async (request) => ({ status: 200, body: checkRecipes.approve(request.params.id!, String((await request.readJsonObject())['seen'] ?? '')) }));
  router.add('DELETE', '/check-recipes/:id', (request) => {
    checkRecipes.remove(request.params.id!);
    return { status: 204 };
  });
  router.add('GET', '/projects/:projectId/proofs', (request) => list(proofSlips.list(projects.get(request.params.projectId!).id)));
  router.add('GET', '/proofs/desk', (request) => list(proofSlips.desk(request.query.get('projectId') ?? undefined)));
  router.add('GET', '/proofs/:id', (request) => ({ status: 200, body: proofSlips.get(request.params.id!) }));
  router.add('GET', '/proof-exhibits/:id', (request) => ({ status: 200, body: { text: proofSlips.exhibitText(request.params.id!) } }));
  router.add('POST', '/members/:memberId/proofs', async (request) => {
    const body = await request.readJsonObject();
    const sent = await proofSlips.send({ memberId: request.params.memberId!, by: 'user', items: body['items'] });
    return { status: 201, body: proofSlips.get(sent.id) };
  });
  router.add('POST', '/proofs/:id/items/:n/rule', async (request) => {
    const body = await request.readJsonObject();
    return { status: 200, body: proofSlips.rule(request.params.id!, Number(request.params.n), { ruling: body['ruling'], reason: body['reason'] }) };
  });
  router.add('GET', '/proofs/:id/seat-plan', (request) => ({ status: 200, body: proofSlips.seatPlan(request.params.id!) }));
  router.add('POST', '/proofs/:id/seat', async (request) => ({ status: 200, body: await proofSlips.openSeat(request.params.id!) }));
  router.add('POST', '/members/:memberId/proofs/send', async (request) => {
    if (!testTools) return noTestTools;
    const body = await request.readJsonObject();
    const sent = await proofSlips.send({ memberId: request.params.memberId!, by: 'member', items: body['items'] });
    return { status: 201, body: { proof_slip_id: sent.id, status: 'waiting', round: sent.round } };
  });
  router.add('POST', '/members/:memberId/proofs/judge', async (request) => {
    if (!testTools) return noTestTools;
    const body = await request.readJsonObject();
    const slip = proofSlips.judge(request.params.memberId!, { slipId: String(body['proof_slip_id'] ?? ''), item: Number(body['item']), ruling: body['ruling'], reason: body['reason'] });
    const judged = slip.items.find((item) => item.n === Number(body['item']));
    return { status: 200, body: { proof_slip_id: slip.id, item: Number(body['item']), ruling: judged?.ruling ?? null, slip_status: slip.state === 'done' ? slip.result : slip.state } };
  });
  router.add('POST', '/proofs/:id/settled', async (request) => {
    if (!testTools) return noTestTools;
    await proofSlips.settled(request.params.id!);
    return { status: 200, body: proofSlips.get(request.params.id!) };
  });

  router.add('POST', '/members/:memberId/skill-proposals', async (request) => {
    if (!testTools) return { status: 404, body: { code: 'route_not_found', message: 'There is nothing at this path.' } };
    const body = await request.readJsonObject();
    return { status: 201, body: skills.propose(request.params.memberId!, { ...(typeof body['cardCode'] === 'string' ? { cardCode: body['cardCode'] } : {}), name: String(body['name'] ?? ''), whenToUse: String(body['whenToUse'] ?? ''), cardText: String(body['cardText'] ?? '') }) };
  });
  const noUpdates: UpdateState = { offer: null, ready: null, reinstall: null, failedApply: null, tell: null, check: null };
  const updates = () => ({ status: 200, body: updater?.state() ?? noUpdates });
  const answered = (what: (updater: Updater, version: unknown) => void) => async (request: ApiRequest) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can answer this.");
    if (!updater) throw conflict('update_not_offered', 'This version is not waiting for an answer.');
    what(updater, (await request.readJsonObject())['version']);
    return updates();
  };
  router.add('GET', '/update', updates);
  // 知道了 on "the update was not applied".
  router.add('POST', '/update/dismiss', () => ({ status: 200, body: updater?.dismiss() ?? noUpdates }));
  // 「有新版 X，要更新嗎？」: 更新 downloads that version, 先不要 stops My Desk from asking about it.
  router.add('POST', '/update/download', answered((one, version) => one.download(version)));
  router.add('POST', '/update/later', answered((one, version) => one.later(version)));
  // A check now. It goes on by itself (a download may take long); "update.changed" says how it went.
  router.add('POST', '/update/check', () => {
    void updater?.check(true);
    return updates();
  });
  // This version is being told of: only the first to ask is told yes, so there is one notification for each.
  router.add('POST', '/update/told', async (request) => ({ status: 200, body: { first: updater?.told((await request.readJsonObject())['version']) ?? false } }));
  router.add('POST', '/update/apply', async (request) => {
    if (!updater) throw conflict('update_not_ready', 'No update is ready.');
    return { status: 200, body: updater.apply((await request.readJsonObject())['confirmed'] === true) };
  });

  // Debugging only: 404 unless a development build was started for it. The note about LUDYN's
  // tools being blocked by the member's own CLI settings was read.
  router.add('POST', '/sessions/:sessionId/tools-blocked/seen', (request) => {
    sessions.toolsBlockedSeen(request.params.sessionId!);
    return { status: 204 };
  });

  router.add('GET', '/sessions/:sessionId/input-count', (request) => {
    sessionStore.require(request.params.sessionId!);
    const bytes = sessions.inputCount(request.params.sessionId!);
    return bytes === null ? { status: 404, body: { code: 'not_counting', message: 'Input is counted only in a development build started for it.'} } : { status: 200, body: { bytes } };
  });
  router.add('GET', '/sessions/:sessionId', (request) => ({
    status: 200,
    body: sessionStore.present(sessionStore.require(request.params.sessionId!)),
  }));

  router.add('DELETE', '/sessions/:sessionId', (request) => ({
    status: 200,
    body: sessions.end(request.params.sessionId!),
  }));

  // The tool server a member's CLI talks to (MCP over HTTP, one JSON-RPC message per request).
  // It comes with the session's own token, so the member is known from the session.
  router.add(
    'POST',
    '/sessions/:sessionId/tools',
    async (request) => {
      const memberId = sessions.memberIdOf(request.params.sessionId!);
      if (!memberId) throw conflict('member_not_running', 'This session is not running.');
      sessions.toolsSpoke(request.params.sessionId!);
      const answer = await tools.answer(memberId, await request.readJsonObject());
      // A notification gets no answer.
      return answer === null ? { status: 202 } : { status: 200, body: answer };
    },
    { access: 'session-tools' },
  );
  // agy's relay changes the code in its seat file for the token of the line above (adapters/agy-tools-relay.ts).
  router.add(
    'POST',
    '/sessions/:sessionId/tools/seat',
    async (request) => ({ status: 200, body: { token: await sessions.takeSeat(request.params.sessionId!, request.header?.('authorization')?.replace(/^Bearer /, '') ?? '', request.ports) } }),
    { access: 'session-seat' },
  );

  // A CLI's hook asks the user and waits: held open until the user answers on the worksheet, or the CLI gives up.
  router.add(
    'POST',
    '/sessions/:sessionId/asks',
    async (request) => {
      const kind = request.query.get('kind');
      if (kind !== 'permission' && kind !== 'question') throw badRequest('invalid_kind', 'kind must be "permission" or "question".');
      const body = await request.readJsonObject();
      return { status: 200, body: await sessions.ask(request.params.sessionId!, kind, body, request.closed) };
    },
    { access: 'session-answer' },
  );

  // LUDYN's files in a project: what would be written, the user's answer on the card, and removing them.
  const cliOf = (value: unknown): CliId => {
    if (typeof value !== 'string' || !CLI_IDS.includes(value as CliId)) throw unprocessable('invalid_cli', `cli must be one of: ${CLI_IDS.join(', ')}.`);
    return value as CliId;
  };
  const projectFilesOn = () => {
    if (!services.projectFiles) throw conflict('project_files_off', 'There is no place for project files.');
    return services.projectFiles;
  };
  router.add('GET', '/projects/:projectId/project-files', (request) => ({ status: 200, body: projectFilesOn().state(request.params.projectId!, cliOf(request.query.get('cli'))) }));
  // Agreeing and removing are the user's presses: LUDYN's own window only.
  router.add('POST', '/projects/:projectId/project-files', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const answer = body['answer'];
    if (answer !== 'yes' && answer !== 'no' && answer !== 'keep') throw unprocessable('invalid_answer', 'answer must be "yes", "no" or "keep".');
    return { status: 200, body: projectFilesOn().answer(request.params.projectId!, cliOf(body['cli']), answer) };
  });
  router.add('DELETE', '/projects/:projectId/project-files', (request) => {
    windowOnly(request);
    return { status: 200, body: projectFilesOn().remove(request.params.projectId!, cliOf(request.query.get('cli'))) };
  });

  // The worksheet of a member, and the user's answer to a card (only this click answers). Window passes waiting for an
  // answer are cards of the same tray; the window orders the whole list by the quest order, then by when each card came
  // (tray-order.ts).
  router.add('GET', '/sheet/waiting', () => list([...(services.worksheet?.waitingCards() ?? []), ...(services.windowPasses?.waitingCards() ?? []), ...helpers.waitingCards(), ...roundTableClose.waitingCards(), ...decisionWall.waitingCards(), ...writeUps.waitingCards(), ...services.triage.waitingCards()]));
  // A request for a temporary helper: the user's answer, only from LUDYN's window.
  router.add('POST', '/helpers/:helperId', async (request) => {
    if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can answer this.");
    const allow = (await request.readJsonObject())['allow'] === true;
    return { status: 200, body: helpers.answer(request.params['helperId']!, allow) };
  });
  // The conversation and what is on hand: read from the CLI's own record each time, keys covered.
  router.add('GET', '/members/:memberId/conversation', async (request) => {
    services.members.require(request.params.memberId!);
    return { status: 200, body: await services.conversations.conversation(request.params.memberId!, request.query.get('before')) };
  });
  router.add('GET', '/members/:memberId/on-hand', async (request) => {
    services.members.require(request.params.memberId!);
    return { status: 200, body: await services.conversations.onHand(request.params.memberId!) };
  });
  router.add('GET', '/members/:memberId/on-hand/:itemId', async (request) => {
    services.members.require(request.params.memberId!);
    return { status: 200, body: { text: (await services.conversations.onHandText(request.params.memberId!, request.params.itemId!)) ?? null } };
  });
  router.add('GET', '/members/:memberId/on-hand-search', async (request) => {
    services.members.require(request.params.memberId!);
    return { status: 200, body: { ids: await services.conversations.onHandSearch(request.params.memberId!, request.query.get('words') ?? '') } };
  });
  router.add('GET', '/members/:memberId/sheet', async (request) => {
    services.members.require(request.params.memberId!);
    // Each turn's ticket also carries the window passes asked for in it and the play window sites touched, only
    // when there are any.
    const memberId = request.params.memberId!;
    return list(
      (await services.conversations.sheet(memberId, request.query.get('from'))).map((turn) => {
        const windowPasses = services.windowPasses?.ofTurn(memberId, turn.id) ?? [];
        const sitesTouched = services.playLog?.sitesTouched(memberId, turn.id) ?? [];
        return { ...turn, ...(windowPasses.length > 0 ? { windowPasses } : {}), ...(sitesTouched.length > 0 ? { sitesTouched } : {}) };
      }),
    );
  });
  router.add('POST', '/sheet-items/:itemId/answer', async (request) => {
    if (!services.worksheet) throw conflict('worksheet_off', 'There is no worksheet.');
    return { status: 200, body: services.worksheet.answer(request.params.itemId!, await request.readJsonObject()) };
  });
  // Wet ink: take a stamped answer back, or send it before the ink is dry.
  router.add('POST', '/sheet-items/:itemId/withdraw', (request) => {
    if (!services.worksheet) throw conflict('worksheet_off', 'There is no worksheet.');
    return { status: 200, body: services.worksheet.withdraw(request.params.itemId!) };
  });
  router.add('POST', '/sheet-items/:itemId/send-now', (request) => {
    if (!services.worksheet) throw conflict('worksheet_off', 'There is no worksheet.');
    return { status: 200, body: services.worksheet.sendNow(request.params.itemId!) };
  });

  // The always-allow list: only from LUDYN's window (app token); members have no tool for it and never see it.
  const sheet = () => {
    if (!services.worksheet?.alwaysAllow) throw conflict('worksheet_off', 'There is no worksheet.');
    return services.worksheet;
  };
  router.add('GET', '/sheet-items/:itemId/allow-rule', (request) => ({ status: 200, body: sheet().allowRuleOffer(request.params.itemId!) }));
  router.add('POST', '/sheet-items/:itemId/allow-rule', async (request) => ({ status: 200, body: sheet().addAllowRule(request.params.itemId!, await request.readJsonObject()) }));
  router.add('GET', '/members/:memberId/allow-rules', (request) => {
    const member = members.require(request.params.memberId!);
    const gate = sheet().alwaysAllow!;
    const folder = gate.projectOf(member.id)?.folder;
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    return {
      status: 200,
      body: {
        on: gate.enabled(),
        pausedAll: gate.pausedAll(),
        paused: gate.list.paused(member.id),
        bothKinds: gate.list.hasBothKinds(member.id),
        rules: gate.list.list(member.id, folder),
        today: gate.list.usesSince(member.id, midnight.toISOString()).map((use) => ({ ...use, projectGone: !projects.exists(use.projectId) })),
      },
    };
  });
  router.add('DELETE', '/allow-rules/:ruleId', (request) => {
    sheet().alwaysAllow!.list.remove(request.params.ruleId!);
    return { status: 204 };
  });
  router.add('PUT', '/members/:memberId/allow-pause', async (request) => {
    const member = members.require(request.params.memberId!);
    const paused = (await request.readJsonObject())['paused'];
    if (typeof paused !== 'boolean') throw unprocessable('invalid_paused', 'paused must be true or false.');
    sheet().alwaysAllow!.list.setPaused(member.id, paused);
    return { status: 200, body: { paused } };
  });

  // A status line's whole JSON (Antigravity CLI, g), with the session's status token, which opens only this.
  router.add(
    'POST',
    '/sessions/:sessionId/status',
    async (request) => {
      const body = await request.readJsonObject().catch(() => ({}));
      sessions.statusReport(request.params.sessionId!, body);
      return { status: 204 };
    },
    { access: 'session-status' },
  );

  // Called by the CLI itself (hooks / notify), with the session's own token.
  router.add(
    'POST',
    '/sessions/:sessionId/signals',
    async (request) => {
      const kind = request.query.get('kind');
      // Claude Code compacted its context by itself (its PreCompact hook, "auto"): said on the carry-over strip.
      if (kind === 'compacted') {
        carryOver.compacted(sessionStore.require(request.params.sessionId!).member_id);
        return { status: 204 };
      }
      if (!SIGNAL_KINDS.includes(kind as SignalKind)) {
        throw badRequest('invalid_signal_kind', `kind must be one of: ${SIGNAL_KINDS.join(', ')}.`);
      }
      // The body is whatever the CLI sends; only a conversation identifier is read from it.
      const body = await request.readJsonObject().catch(() => ({}));
      sessions.signal(request.params.sessionId!, kind as SignalKind, body);
      return { status: 204 };
    },
    { access: 'session-signal' },
  );
}

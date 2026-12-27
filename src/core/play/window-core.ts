import type { DatabaseSync } from 'node:sqlite';
import { ApiError, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { MessageFromCore, MessageToCore, PlayWindowEvent } from '../process-protocol.ts';
import { ownPlace, ownPlaceOf } from '../../shared/play-places.ts';
import { PlayDesk, PLAY_STOP_KEY_DEFAULT, type PlayTab } from './desk.ts';
import { classify, type Around } from './fence.ts';
import type { PlayLog } from './log.ts';
import { asAddress } from './own-files.ts';
import type { WindowPasses } from './passes.ts';
import { RemotePlayWindow } from './remote-window.ts';
import type { PlaySignIns } from './sign-ins.ts';
import { playToolList, PlayTools, type Language } from './tools.ts';

// The play window put together on core's side: the tab desk, core's handle on main's pages, the twelve member tools,
// the window's routes for its tabs, and what main reports back. Only when core runs under LUDYN's shell is there a
// main to ask (`channel`); without one (tests, a bare core) nothing is registered.

/** What core needs to know about members and projects for the play window. */
export interface PlayWindowCoreDeps {
  db: DatabaseSync;
  events: EventHub;
  passes: WindowPasses;
  log: PlayLog;
  signIns: PlaySignIns;
  /** Sends one message to main. */
  send(message: MessageFromCore): void;
  memberProject(memberId: string): string | undefined;
  projectFolder(projectId: string): string | undefined;
  /** The folders of the project's quests that are worked on in a branch of their own and are not finished. */
  branchFolders?(projectId: string): Array<{ questId: string; folder: string }>;
  /** The quest whose own branch a member works in now, if any. */
  branchOf?(memberId: string): string | null;
  /** The ports LUDYN itself listens on now. */
  ownPorts(): number[];
  /** Whether the play window is on the user's screen at all (setting playWindow.shown); yes when not given. */
  shown?(): boolean;
  questOf(memberId: string): string | null;
  turnOf(memberId: string): string | null;
  languageOf(memberId: string): Language;
  nameOf(memberId: string): string;
  /** The user's heavy slip for one operating action on a payment or account page: true only if allowed. */
  askClearance?(input: { memberId: string; tool: string; url: string; target: string }): Promise<boolean>;
}

/** How long a "waiting for you to open the play window" line stays when nothing else clears it. */
export const WAITING_MS = 10 * 60_000;

export interface PlayWindowCore {
  tools: ReturnType<typeof playToolList>;
  /** A message main sent about the play window; false when it is not one. */
  handle(message: MessageToCore): boolean;
  registerRoutes(router: Router, projectId: (id: string) => string): void;
}

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can do this in the play window.");
}

export function playWindowCore(deps: PlayWindowCoreDeps): PlayWindowCore {
  const changed = (projectId: string, tabId: string | null) => deps.events.publish('play.changed', projectId, { projectId, tabId });
  const desk = new PlayDesk(deps.db, deps.passes, deps.log, Date.now, { onOperating: (operating) => deps.send({ type: 'play.operating', operating, stopKey: PLAY_STOP_KEY_DEFAULT }) });
  const tabProject = (tabId: string): string | undefined => {
    for (const projectId of new Set(desk.allTabs().map((tab) => tab.projectId))) if (desk.tab(projectId, tabId)) return projectId;
    return undefined;
  };
  // Members waiting for the boss to open the play window: one line on the desk per tab, gone once an action there goes
  // through, or after WAITING_MS.
  const waiting = new Map<string, { projectId: string; memberId: string; tabId: string; at: number }>();
  const window = new RemotePlayWindow(deps.send, tabProject, (answer) => {
    if (answer.code === 'play_tab_hidden') {
      const memberId = desk.tab(answer.projectId, answer.tabId)?.operator;
      if (memberId) waiting.set(answer.tabId, { projectId: answer.projectId, memberId, tabId: answer.tabId, at: Date.now() });
      deps.events.publish('play.waiting', answer.projectId, { projectId: answer.projectId, tabId: answer.tabId });
    } else if (answer.ok && waiting.delete(answer.tabId)) deps.events.publish('play.waiting', answer.projectId, { projectId: answer.projectId, tabId: answer.tabId });
  });
  // A project was removed: what core keeps of its play window goes, its screenshots are deleted, and main closes its
  // tabs and clears its session.
  deps.events.subscribe((event) => {
    if (event.topic !== 'project.removed') return;
    const projectId = event.id;
    desk.forgetProject(projectId);
    for (const [tabId, one] of [...waiting]) if (one.projectId === projectId) waiting.delete(tabId);
    deps.log.forgetProject(projectId);
    deps.send({ type: 'play.forget', projectId });
  });
  // The project's folder first, then the branch folders of its quests: a tester opens what an engineer made in theirs.
  const aroundOf = (projectId: string): Around => {
    const folder = deps.projectFolder(projectId);
    return {
      folders: [...(folder === undefined ? [] : [{ place: ownPlace(projectId), folder }]), ...(deps.branchFolders?.(projectId) ?? []).map((one) => ({ place: ownPlace(projectId, one.questId), folder: one.folder }))],
      ownPorts: deps.ownPorts(),
      ...(deps.shown?.() === false ? { noOutside: true } : {}),
    };
  };
  // Tabs left open by a version whose project pages were file: addresses: the same page at its own address.
  for (const tab of desk.allTabs()) {
    if (!/^file:/i.test(tab.url)) continue;
    const address = asAddress(tab.url, aroundOf(tab.projectId).folders, ownPlace(tab.projectId));
    if (address !== null && address !== tab.url) desk.readdress(tab.id, address);
  }
  const placeOf = (memberId: string) => {
    const projectId = deps.memberProject(memberId);
    if (!projectId) throw new ApiError(404, 'member_not_found', 'No such member.');
    const around = aroundOf(projectId);
    const questId = deps.branchOf?.(memberId) ?? null;
    const branch = questId === null ? undefined : around.folders.find((one) => one.place === ownPlace(projectId, questId));
    return { projectId, around, place: branch?.place ?? ownPlace(projectId) };
  };
  const tools = new PlayTools({
    desk,
    log: deps.log,
    window,
    placeOf,
    contextOf: (memberId) => ({ questId: deps.questOf(memberId), turnId: deps.turnOf(memberId) }),
    languageOf: deps.languageOf,
    nameOf: deps.nameOf,
    passes: deps.passes,
    signIns: deps.signIns,
    ...(deps.shown ? { shown: deps.shown } : {}),
    ...(deps.askClearance ? { askClearance: deps.askClearance } : {}),
  });
  // Every member tool call can move a tab (its page, its operator, its log): the window reads the tab again.
  const list = playToolList(tools, deps.shown?.() !== false).map((tool) => ({
    ...tool,
    run: async (memberId: string, input: Record<string, unknown>) => {
      try {
        return await tool.run(memberId, input);
      } finally {
        const projectId = deps.memberProject(memberId);
        if (projectId) changed(projectId, null);
      }
    },
  }));

  const onEvent = (event: PlayWindowEvent) => {
    if (event.kind === 'stop-key') {
      for (const tab of desk.allTabs().filter((one) => one.operator !== null)) {
        desk.stop(tab.projectId, tab.id, null);
        deps.send({ type: 'play.abort', projectId: tab.projectId, tabId: tab.id });
        changed(tab.projectId, tab.id);
      }
      return;
    }
    if (!desk.tab(event.projectId, event.tabId)) return;
    if (event.kind === 'boss-input') {
      desk.takeOver(event.projectId, event.tabId);
      deps.send({ type: 'play.held', projectId: event.projectId, tabId: event.tabId, held: true });
    }
    else if (event.kind === 'page') desk.pageAt(event.tabId, event.url, event.title);
    else if (event.kind === 'fields') desk.fieldsSensitive(event.tabId, event.sensitive);
    else if (event.kind === 'http-auth') {
      // With the play window put away there is nowhere to sign in: main cancelled the question, and that is all.
      if (deps.shown?.() === false) return;
      const memberId = desk.lastMemberOf(event.tabId);
      if (memberId) deps.signIns.ask({ projectId: event.projectId, memberId, tabId: event.tabId, url: event.url, why: 'http_auth' });
      // No member ever on this tab, so no one's line to open: the tab itself says the site wants a sign-in.
      else desk.siteAsksSignIn(event.tabId);
    }
    // The page's own move that main blocked (the member column says "the page").
    else deps.log.record({ projectId: event.projectId, tabId: event.tabId, memberId: null, action: 'open', url: event.url, result: 'blocked', reason: `page_${event.why}` });
    changed(event.projectId, event.tabId);
  };

  // siteSignIn: the tab shows "這個網站要登入".
  const view = (tab: PlayTab) => ({ ...tab, operatorName: tab.operator ? deps.nameOf(tab.operator) : null, siteSignIn: desk.siteSignInAsked(tab.id) });

  return {
    tools: list,
    handle(message) {
      if (message.type === 'play.reply') window.reply(message);
      else if (message.type === 'play.event') onEvent(message.event);
      else if (message.type === 'play.navcheck') {
        const allowed = desk.pageMayGo(message.projectId, message.tabId, message.url, aroundOf(message.projectId));
        deps.send({ type: 'play.navanswer', requestId: message.requestId, allowed });
      } else if (message.type === 'play.filecheck') {
        const place = classify(message.url, aroundOf(message.projectId));
        deps.send({ type: 'play.fileanswer', requestId: message.requestId, file: place.kind === 'project-file' && place.file !== '' ? place.file : null });
      } else return false;
      return true;
    },
    registerRoutes(router, projectIdOf) {
      // The project's play tabs for the window: who operates each, whether the boss took over. Reads are open to the
      // app's token; everything that changes a tab answers only the window.
      router.add('GET', '/projects/:projectId/play/tabs', (request) => {
        const projectId = projectIdOf(request.params['projectId']!);
        return { status: 200, body: { tabs: desk.tabs(projectId).map(view) } };
      });
      router.add('POST', '/projects/:projectId/play/tabs', async (request) => {
        windowOnly(request);
        const projectId = projectIdOf(request.params['projectId']!);
        const tab = desk.openTab(projectId);
        changed(projectId, tab.id);
        return { status: 201, body: view(tab) };
      });
      const tabOf = (request: ApiRequest) => {
        const projectId = projectIdOf(request.params['projectId']!);
        const tab = desk.tab(projectId, request.params['tabId']!);
        if (!tab) throw new ApiError(404, 'play_tab_not_found', 'No such play tab.');
        return { projectId, tab };
      };
      router.add('DELETE', '/projects/:projectId/play/tabs/:tabId', (request) => {
        windowOnly(request);
        const { projectId, tab } = tabOf(request);
        desk.closeTab(projectId, tab.id);
        deps.send({ type: 'play.close', projectId, tabId: tab.id });
        changed(projectId, tab.id);
        return { status: 204 };
      });
      // The boss types an address: the same fence as a member's play_open (no pass is asked for on the boss's behalf;
      // an external site the project has no pass for is refused with the code core already uses).
      router.add('POST', '/projects/:projectId/play/tabs/:tabId/open', async (request) => {
        windowOnly(request);
        const { projectId, tab } = tabOf(request);
        const body = await request.readJsonObject();
        const written = typeof body['url'] === 'string' ? body['url'].trim() : '';
        if (written === '') throw unprocessable('invalid_argument', 'url must be an address.');
        // The address box shows a page of the project by its path: the same path goes back to the place the tab is in.
        const around = aroundOf(projectId);
        const url = asAddress(written, around.folders, ownPlaceOf(tab.url) ?? ownPlace(projectId));
        if (url === null || !desk.pageMayGo(projectId, tab.id, url, around)) throw new ApiError(409, 'play_address_blocked', 'This address cannot be opened in the play window without a window pass.');
        const page = await window.open(tab.id, url, true);
        desk.pageAt(tab.id, page.url, page.title);
        changed(projectId, tab.id);
        return { status: 200, body: view(desk.tab(projectId, tab.id)!) };
      });
      router.add('POST', '/projects/:projectId/play/tabs/:tabId/take-over', (request) => {
        windowOnly(request);
        const { projectId, tab } = tabOf(request);
        desk.takeOver(projectId, tab.id);
        deps.send({ type: 'play.abort', projectId, tabId: tab.id });
        deps.send({ type: 'play.held', projectId, tabId: tab.id, held: true });
        changed(projectId, tab.id);
        return { status: 200, body: view(desk.tab(projectId, tab.id)!) };
      });
      router.add('POST', '/projects/:projectId/play/tabs/:tabId/hand-back', (request) => {
        windowOnly(request);
        const { projectId, tab } = tabOf(request);
        desk.handBack(projectId, tab.id);
        deps.send({ type: 'play.held', projectId, tabId: tab.id, held: false });
        changed(projectId, tab.id);
        return { status: 200, body: view(desk.tab(projectId, tab.id)!) };
      });
      router.add('POST', '/projects/:projectId/play/tabs/:tabId/stop', (request) => {
        windowOnly(request);
        const { projectId, tab } = tabOf(request);
        const ended = desk.stop(projectId, tab.id, null);
        deps.send({ type: 'play.abort', projectId, tabId: tab.id });
        changed(projectId, tab.id);
        return { status: 200, body: { passesEnded: ended } };
      });
      // Who waits for the boss to open the play window (the desk's line), only for the window.
      router.add('GET', '/play/waiting', (request) => {
        windowOnly(request);
        const now = Date.now();
        for (const [tabId, one] of waiting) if (now - one.at >= WAITING_MS || !desk.tab(one.projectId, tabId)) waiting.delete(tabId);
        return { status: 200, body: { items: [...waiting.values()].map((one) => ({ projectId: one.projectId, memberId: one.memberId, memberName: deps.nameOf(one.memberId), tabId: one.tabId, at: new Date(one.at).toISOString() })) } };
      });
      // The tab's activity for the side column, newest first.
      router.add('GET', '/projects/:projectId/play/tabs/:tabId/activity', (request) => {
        const { projectId, tab } = tabOf(request);
        return { status: 200, body: { items: deps.log.list(projectId, { tabId: tab.id, limit: 200 }).map((row) => ({ ...row, memberName: row.memberId ? deps.nameOf(row.memberId) : null })) } };
      });
      // The side column's console and network lists come from main's own record of the page.
      router.add('GET', '/projects/:projectId/play/tabs/:tabId/console', async (request) => {
        const { tab } = tabOf(request);
        return { status: 200, body: { items: await window.console(tab.id, 200, false) } };
      });
      router.add('GET', '/projects/:projectId/play/tabs/:tabId/network', async (request) => {
        const { tab } = tabOf(request);
        return { status: 200, body: { items: await window.network(tab.id, 200, false) } };
      });
    },
  };
}

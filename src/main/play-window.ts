import { pathToFileURL } from 'node:url';
import { globalShortcut, Menu, net, session as electronSession, shell, WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron';
import { pageSaysNoAi, siteSaysNoAi, type PageFacts } from '../shared/art-pin.ts';
import type { MessageFromCore, MessageToCore, PlayOp } from '../core/process-protocol.ts';
import { mayWorkUnseen, OWN_PAGE_SCHEME, ownPlaceOf, withoutQuery } from '../shared/play-places.ts';
import { scanDom, type DomNode } from './play-fields.ts';
import { pageScript, threwIn } from './play-script.ts';
import { asCommand, wake } from './play-unseen.ts';

// The play window's pages. Each play tab is a WebContentsView in the main window; each project has its own persistent
// session (persist:play-<project>), the boss's tabs share one (persist:boss-window) that members never reach. core
// decides what a member may do (the fence, passes, levels) and asks for one page action at a time; main carries it out,
// checks every navigation a second time with core, and tells core about the boss's own input and the page's own moves.
// No preload: a page never sees LUDYN or Electron.

/** The isolated world LUDYN reads pages in, made through the debugger (it does not wait for loading). */
const WORLD = 'ludyn-play';
/** A page that does not answer a read within this long is busy running its own code. */
const READ_TIMEOUT_MS = 3_000;
/** How many frames deep the focus is followed; deeper counts as unreadable. */
const FRAME_DEPTH_MAX = 8;
/** How long an HTTP authentication question waits for the boss's dialog before it is cancelled. */
const AUTH_WAIT_MS = 5 * 60_000;
/** How long the picture of a covered tab may take; none after that. */
const SNAPSHOT_WAIT_MS = 1_500;
/** How long a navigation main started may take before the action answers with where the page is now. */
const LOAD_WAIT_MS = 15_000;
/** An input event within this long of a synthetic one of the same kind is LUDYN's own, not the boss's. */
const EXPECT_MS = 200;
/** The last messages and requests kept per tab. */
const KEEP = 500;
/** One console message is cut to this many characters. */
const MESSAGE_MAX = 1_000;
/** How long main waits for the open play window page to switch to a member's tab, and then lets it settle. */
const SWITCH_WAIT_MS = 2_000;
const SWITCH_SETTLE_MS = 150;
/** A hidden tab a member worked in keeps drawing this long after their last action, then rests. */
const UNSEEN_REST_MS = 10_000;
/** How long one input event through the debugger may take before the action goes on without its answer. */
const UNSEEN_EVENT_MS = 2_000;
/** The longer side of a screenshot as the member sees it in the answer; the file keeps the full size. */
const PICTURE_SEEN_MAX = 1_280;
/** A synthetic key's press lasts at least this long; a long press (hold_ms) longer. */
const KEY_GAP_MS = 20;
/**
 * Where a tab no screen shows is laid out: inside the window at a usual size, but not shown. Off the window's edge the
 * page gets a 0 x 0 viewport and lays nothing out (measured 2026-11-29), so a member could not find anything on it.
 */
const UNSHOWN = { x: 0, y: 0, width: 1280, height: 720 };

/** The actions that work in a page, as against looking at it. */
const OPERATING: ReadonlySet<PlayOp> = new Set<PlayOp>(['click', 'type', 'key', 'scroll']);

const VIEWPORTS: Record<string, { width: number; height: number; mobile: boolean }> = {
  '1280x720': { width: 1280, height: 720, mobile: false },
  '1920x1080': { width: 1920, height: 1080, mobile: false },
  '1366x768': { width: 1366, height: 768, mobile: false },
  '390x844': { width: 390, height: 844, mobile: true },
  '844x390': { width: 844, height: 390, mobile: true },
};

interface Expected {
  type: string;
  x?: number;
  y?: number;
  key?: string;
  at: number;
}

/** A frame of Page.getFrameTree. */
interface FrameTree {
  frame: { id: string };
  childFrames?: FrameTree[];
}

interface Tab {
  id: string;
  projectId: string | null;
  view: WebContentsView;
  console: Array<{ at: string; level: string; text: string; source: string; line: number }>;
  network: Array<{ at: string; method: string; url: string; type: string; status: number | null; fromCache: boolean; error: string | null; blocked: boolean }>;
  expected: Expected[];
  /** Bumped by stop and take-over: a running member action checks it between steps and gives up. */
  generation: number;
  gone: boolean;
  /** The first empty page every view loads; a page action waits for it, so the two loads do not cancel each other. */
  ready: Promise<void>;
  /**
   * The debugger sessions of the page's out-of-process frames (cross-site iframes), by target id, which is also their
   * frame id (fields inside them are read there).
   */
  frameSessions: Map<string, string>;
  /**
   * The boss is the one using this play tab: holding it (taken over, core says so with play.held) or loading an
   * address the boss typed (byBoss loads running now). Only then does HTTP authentication ask the boss in LUDYN's
   * dialog.
   */
  bossHeld: boolean;
  bossLoading: number;
  /**
   * The address (no query) where the boss signed in with HTTP authentication on this play tab, or null. The browser keeps
   * that sign-in for the site while the session lives; the user's decision of 2026-12-05 clears it once the tab is
   * handed back, goes to another address or closes, so a member's later request does not carry the boss's password.
   */
  bossSignedIn: string | null;
  /** While a member works in it unseen: how to let it rest again, and when. */
  unseen: { rest(): Promise<void>; timer: NodeJS.Timeout | undefined } | null;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the window's screen tells main: which tab to show, where, and whether anything covers it. */
export interface PlayLayout {
  tabId: string | null;
  bounds: Bounds | null;
  visible: boolean;
}

export type PlayHostEvent =
  | { kind: 'boss-tabs'; tabs: Array<{ id: string; url: string; title: string }> }
  | { kind: 'stop-key'; registered: boolean }
  /** Where a member just pressed, in page pixels: the screen puts the frame's ticks there. */
  | { kind: 'pointer'; tabId: string; x: number; y: number }
  /** A member wants to operate a tab the open play window page does not show: the page switches to it if it may. */
  | { kind: 'want-tab'; projectId: string; tabId: string }
  /** A page asks for a user name and password (HTTP authentication): the boss's dialog; once only. */
  | { kind: 'auth'; requestId: string; tabId: string; site: string }
  /** That question went away (the tab closed, the time ran out): the dialog closes. */
  | { kind: 'auth-gone'; requestId: string }
  /** A picture of a tab just covered: the screen shows it in the page's place with the paused line. */
  | { kind: 'snapshot'; tabId: string; dataUrl: string }
  /** The user chose 把這張圖釘到美術參考 on a picture (art references, second version): the pane opens with it. */
  | { kind: 'pin-picture'; tabId: string; src: string };

class WindowRefusal extends Error {
  readonly code: string;
  readonly target: string;
  constructor(code: string, target = '') {
    super(code);
    this.code = code;
    this.target = target;
  }
}

/** An address's origin; for LUDYN's own scheme, which Node calls "null", its place. */
const originOf = (address: string): string => {
  const place = ownPlaceOf(address);
  return place === null ? new URL(address).origin : `${OWN_PAGE_SCHEME}://${place}`;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * `work`, or after `ms` what `late` gives (or throws); the timer goes as soon as either comes first, so none is left
 * behind (a race with sleep() kept its timer to the end).
 */
function orAfter<T, L>(work: Promise<T>, ms: number, late: () => L): Promise<T | L> {
  let timer: NodeJS.Timeout | undefined;
  const lateAnswer = new Promise<L>((resolve, reject) => {
    timer = setTimeout(() => {
      try {
        resolve(late());
      } catch (error) {
        reject(error);
      }
    }, ms);
  });
  return Promise.race([work, lateAnswer]).finally(() => clearTimeout(timer));
}
/** The type a page needs to be told for these: Windows' own list may call a script plain text. */
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml', wasm: 'application/wasm', glb: 'model/gltf-binary', gltf: 'model/gltf+json', txt: 'text/plain; charset=utf-8',
};

/** The isolated world the pin pane's reading runs in (its own number; the page's scripts cannot see or answer it). */
const PIN_WORLD = 1103;
/**
 * Reads what a page says about itself, for the pin pane (art references, second version). Only meta tags, rel=license
 * links and JSON-LD: what the page states, nothing guessed from its words. Returns plain strings.
 */
const READ_PAGE_FACTS = `(() => {
  const meta = (selector) => [...document.querySelectorAll(selector)].map((one) => one.getAttribute('content') || '').filter(Boolean);
  const ld = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { const value = JSON.parse(script.textContent || ''); (Array.isArray(value) ? value : [value]).forEach((one) => ld.push(one)); } catch {}
  }
  const nameOf = (value) => typeof value === 'string' ? value : Array.isArray(value) ? nameOf(value[0]) : value && typeof value.name === 'string' ? value.name : '';
  const ldAuthor = ld.map((one) => nameOf(one && (one.author || one.creator))).find(Boolean) || '';
  const ldLicense = ld.map((one) => one && typeof one.license === 'string' ? one.license : '').find(Boolean) || '';
  const link = document.querySelector('a[rel~="license"], link[rel~="license"]');
  return {
    title: document.title || '',
    siteName: meta('meta[property="og:site_name"]')[0] || '',
    author: meta('meta[name="author"]')[0] || meta('meta[property="article:author"]')[0] || ldAuthor,
    licenseText: (link && link.textContent ? link.textContent.trim() : '') || (ldLicense && !/^https?:/i.test(ldLicense) ? ldLicense : ''),
    licenseUrl: (link && link.getAttribute('href')) || (/^https?:/i.test(ldLicense) ? ldLicense : ''),
    robots: [...meta('meta[name="robots"]'), ...meta('meta[name="googlebot"]')],
    tdmReserved: meta('meta[name="tdm-reservation"]').some((value) => value.trim() === '1'),
  };
})()`;

export class PlayWindowHost {
  #window: () => BrowserWindow | null;
  #toCore: (message: MessageToCore) => void;
  #toScreen: (event: PlayHostEvent) => void;
  #tabs = new Map<string, Tab>();
  #sessions = new Map<string, Session>();
  #navWaiting = new Map<string, (allowed: boolean) => void>();
  #fileWaiting = new Map<string, (file: string | null) => void>();
  /** The ports LUDYN listens on (core says them). */
  #ownPorts = new Set<number>();
  #navId = 0;
  #shown: string | null = null;
  #bossCount = 0;
  #authCount = 0;
  /** HTTP authentication questions waiting for the boss's dialog. */
  #auth = new Map<string, { tabId: string; done(answer: { user: string; password: string } | null): void }>();
  /**
   * Projects whose play session remembers an HTTP sign-in the boss typed: the browser keeps it for the whole
   * session, every tab of the project, so before any member request the session's remembered sign-ins are cleared
   * (awaited), and the mark goes.
   */
  #bossSignedInSessions = new Set<string>();
  /** Per project, a clearing of its remembered HTTP sign-ins that has not finished yet. */
  #clearing = new Map<string, Promise<void>>();
  #stopKey: string | null = null;
  /** The project whose play window page is open and not covered, or null. */
  #pageOpenFor: string | null = null;
  /** Per tab (its web contents), what the page's own response said about AI use (art references). */
  #pageHeaders = new Map<number, { url: string; robots: string[]; tdmReserved: boolean }>();
  /** The context menu's 把這張圖釘到美術參考 in the interface's language, given by the play window page; none until then. */
  #pinLabel: string | null = null;

  constructor(options: { window: () => BrowserWindow | null; toCore(message: MessageToCore): void; toScreen(event: PlayHostEvent): void }) {
    this.#window = options.window;
    this.#toCore = options.toCore;
    this.#toScreen = options.toScreen;
  }

  // ---- sessions and their fences --------------------------------------------------

  #sessionFor(projectId: string | null): Session {
    const name = projectId === null ? 'persist:boss-window' : `persist:play-${projectId}`;
    const known = this.#sessions.get(name);
    if (known) return known;
    const made = electronSession.fromPartition(name);
    // Nothing is granted to a page; downloads stop in the play window (the boss window keeps Electron's way).
    made.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    made.setPermissionCheckHandler(() => false);
    made.setDevicePermissionHandler(() => false);
    if (projectId !== null) {
      made.on('will-download', (event, item, contents) => {
        event.preventDefault();
        const tab = this.#tabOf(contents);
        if (tab?.projectId) this.#toCore({ type: 'play.event', event: { kind: 'blocked', projectId: tab.projectId, tabId: tab.id, url: withoutQuery(item.getURL()), why: 'download' } });
      });
      // Every main-frame and sub-frame request is checked with core; one listener per session.
      made.webRequest.onBeforeRequest((details, callback) => {
        const contents = details.webContents;
        const tab = contents ? this.#tabOf(contents) : undefined;
        if (this.#keptOut(details)) {
          if (tab) this.#remember(tab.network, { at: new Date().toISOString(), method: details.method, url: withoutQuery(details.url), type: details.resourceType, status: null, fromCache: false, error: null, blocked: true });
          return callback({ cancel: true });
        }
        if (!tab || !tab.projectId || (details.resourceType !== 'mainFrame' && details.resourceType !== 'subFrame')) return callback({});
        void this.#navCheck(tab.projectId, tab.id, details.url).then((allowed) => {
          if (!allowed) {
            this.#remember(tab.network, { at: new Date().toISOString(), method: details.method, url: withoutQuery(details.url), type: details.resourceType, status: null, fromCache: false, error: null, blocked: true });
            this.#toCore({ type: 'play.event', event: { kind: 'blocked', projectId: tab.projectId!, tabId: tab.id, url: withoutQuery(details.url), why: 'navigation' } });
          }
          callback({ cancel: !allowed });
        });
      });
      made.protocol.handle(OWN_PAGE_SCHEME, (request) => this.#ownPage(projectId, request));
      made.webRequest.onCompleted((details) => {
        const tab = details.webContents ? this.#tabOf(details.webContents) : undefined;
        if (tab) this.#remember(tab.network, { at: new Date().toISOString(), method: details.method, url: withoutQuery(details.url), type: details.resourceType, status: details.statusCode, fromCache: details.fromCache, error: null, blocked: false });
      });
      made.webRequest.onErrorOccurred((details) => {
        const tab = details.webContents ? this.#tabOf(details.webContents) : undefined;
        if (tab) this.#remember(tab.network, { at: new Date().toISOString(), method: details.method, url: withoutQuery(details.url), type: details.resourceType, status: null, fromCache: details.fromCache, error: details.error, blocked: details.error === 'net::ERR_BLOCKED_BY_CLIENT' });
      });
    }
    // Art references, second version: what the page's own response says about AI use, kept per tab for the pin
    // pane (X-Robots-Tag noai / noimageai, a TDMRep tdm-reservation header). Read, never changed.
    made.webRequest.onHeadersReceived((details, callback) => {
      if (details.resourceType === 'mainFrame' && details.webContents) {
        const headers = Object.entries(details.responseHeaders ?? {});
        const values = (name: string) => headers.filter(([key]) => key.toLowerCase() === name).flatMap(([, value]) => value.map((one) => one.toLowerCase()));
        this.#pageHeaders.set(details.webContents.id, { url: details.url, robots: values('x-robots-tag'), tdmReserved: values('tdm-reservation').some((one) => one.trim() === '1') });
      }
      callback({});
    });
    this.#sessions.set(name, made);
    return made;
  }

  /**
   * What no page of a project's session may ask for, whatever kind of request it is: LUDYN's own service (every port it
   * listens on, under any host name), files by their file: address, and a project's page or file from a page of another
   * origin (a site opened with a window pass could otherwise run the project's scripts and read what they hold).
   */
  #keptOut(details: Electron.OnBeforeRequestListenerDetails): boolean {
    let url: URL;
    try {
      url = new URL(details.url);
    } catch {
      return true;
    }
    if (url.protocol === 'file:') return true;
    if (url.port !== '' && this.#ownPorts.has(Number(url.port))) return true;
    const place = ownPlaceOf(details.url);
    if (place === null || details.resourceType === 'mainFrame') return false;
    if (details.webContents && ownPlaceOf(details.webContents.getURL()) !== place) return true;
    return details.resourceType !== 'subFrame' && details.frame != null && ownPlaceOf(details.frame.url) !== place && details.frame.url !== 'about:blank' && !details.frame.url.startsWith('blob:');
  }

  /** One of the project's own pages or their files: core says which file the address means, or none. */
  async #ownPage(projectId: string, request: Request): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const file = await this.#fileCheck(projectId, request.url);
    if (file === null) return new Response(null, { status: 404 });
    const range = request.headers.get('range');
    const given = await net.fetch(pathToFileURL(file).href, { method: request.method, ...(range === null ? {} : { headers: { range } }) });
    const headers = new Headers(given.headers);
    const type = TYPES[file.slice(file.lastIndexOf('.') + 1).toLowerCase()];
    if (type) headers.set('content-type', type);
    // The member changes these files and opens the page again: never an older copy.
    headers.set('cache-control', 'no-store');
    return new Response(given.body, { status: given.status, headers });
  }

  #fileCheck(projectId: string, url: string): Promise<string | null> {
    return new Promise((resolve) => {
      const requestId = `file-${++this.#navId}`;
      const timer = setTimeout(() => {
        this.#fileWaiting.delete(requestId);
        resolve(null);
      }, 5_000);
      this.#fileWaiting.set(requestId, (file) => {
        clearTimeout(timer);
        resolve(file);
      });
      this.#toCore({ type: 'play.filecheck', requestId, projectId, url });
    });
  }

  #navCheck(projectId: string, tabId: string, url: string): Promise<boolean> {
    // about:blank needs no word from core.
    if (url === 'about:blank') return Promise.resolve(true);
    return new Promise((resolve) => {
      const requestId = `nav-${++this.#navId}`;
      const timer = setTimeout(() => {
        this.#navWaiting.delete(requestId);
        resolve(false);
      }, 5_000);
      this.#navWaiting.set(requestId, (allowed) => {
        clearTimeout(timer);
        resolve(allowed);
      });
      this.#toCore({ type: 'play.navcheck', requestId, projectId, tabId, url });
    });
  }

  #remember<T>(list: T[], item: T): void {
    list.push(item);
    if (list.length > KEEP) list.splice(0, list.length - KEEP);
  }

  #tabOf(contents: WebContents): Tab | undefined {
    for (const tab of this.#tabs.values()) if (!tab.view.webContents.isDestroyed() && tab.view.webContents.id === contents.id) return tab;
    return undefined;
  }

  // ---- tabs ----------------------------------------------------------------------------------------------------

  #make(id: string, projectId: string | null): Tab {
    const view = new WebContentsView({
      webPreferences: { session: this.#sessionFor(projectId), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false, spellcheck: false, ...(projectId === null ? {} : { focusOnNavigation: false }) },
    });
    const tab: Tab = { id, projectId, view, console: [], network: [], expected: [], generation: 0, gone: false, ready: Promise.resolve(), frameSessions: new Map(), bossHeld: false, bossLoading: 0, bossSignedIn: null, unseen: null };
    const contents = view.webContents;
    // Art references, second version: a right click on a picture offers 把這張圖釘到美術參考 and nothing else; it only opens the
    // pin pane (no comment, no place on the page). Only the user's own click reaches here: members' tools press with
    // the debugger and raise no context menu of the user's.
    contents.on('context-menu', (_event, params) => {
      if (!this.#pinLabel || params.mediaType !== 'image' || !/^(https?:|data:image\/)/i.test(params.srcURL)) return;
      const window = this.#window();
      if (!window || window.isDestroyed()) return;
      Menu.buildFromTemplate([{ label: this.#pinLabel, click: () => this.#toScreen({ kind: 'pin-picture', tabId: id, src: params.srcURL }) }]).popup({ window });
    });
    // A page never makes windows of its own.
    contents.setWindowOpenHandler(({ url }) => {
      if (projectId) this.#toCore({ type: 'play.event', event: { kind: 'blocked', projectId, tabId: id, url: withoutQuery(url), why: 'new-window' } });
      return { action: 'deny' };
    });
    // The page's own move to another site is stopped before it starts, then asked about. A request cancelled later
    // commits an error page under the blocked address, so the tab would look as if it had gone there. Allowed, LUDYN
    // loads it itself (its own loadURL is not an event the page raises). Same-site moves go on; the request filter
    // still checks them.
    if (projectId) {
      const stopCrossSite = (event: Electron.Event, url: string, isMainFrame: boolean) => {
        if (!isMainFrame || contents.isDestroyed()) return;
        let here = '';
        let there = '';
        try {
          here = originOf(contents.getURL());
          there = originOf(url);
        } catch {
          // An address without an origin (about:, data:) is judged by core below.
        }
        if (here !== '' && here === there && here !== 'null') return;
        event.preventDefault();
        void this.#navCheck(projectId, id, url).then((allowed) => {
          if (allowed && !contents.isDestroyed()) void contents.loadURL(url).catch(() => {});
          else this.#toCore({ type: 'play.event', event: { kind: 'blocked', projectId, tabId: id, url: withoutQuery(url), why: 'navigation' } });
        });
      };
      contents.on('will-frame-navigate', (event) => stopCrossSite(event as unknown as Electron.Event, event.url, event.isMainFrame));
      contents.on('will-redirect', (event) => stopCrossSite(event as unknown as Electron.Event, event.url, event.isMainFrame));
    }
    contents.on('select-bluetooth-device', (event, _devices, callback) => {
      event.preventDefault();
      callback('');
    });
    contents.on('console-message', (event) => {
      const details = event as unknown as { level: string; message: string; lineNumber: number; sourceId: string };
      this.#remember(tab.console, { at: new Date().toISOString(), level: String(details.level), text: String(details.message).slice(0, MESSAGE_MAX), source: String(details.sourceId ?? ''), line: Number(details.lineNumber ?? 0) });
    });
    const reportPage = () => {
      if (contents.isDestroyed()) return;
      if (projectId) {
        this.#toCore({ type: 'play.event', event: { kind: 'page', projectId, tabId: id, url: contents.getURL(), title: contents.getTitle() } });
        void this.#scanFields(tab);
      } else this.#bossTabsChanged();
    };
    // HTTP authentication. On a play tab LUDYN's dialog asks only while the boss is the one using it (holding the tab,
    // or loading an address the boss typed). Any other time (a member acting, a member just done, the page asking by
    // itself in the background) it is cancelled, nothing is sent, and the boss is asked to sign in on the tab, so the
    // boss is never asked without knowing who wants it. The boss's own tabs ask as before. What the boss types goes to
    // this one callback and nowhere else: not stored, not written, not filled in next time.
    contents.on('login', (event, details, authInfo, callback) => {
      event.preventDefault();
      const site = authInfo.port && ![80, 443].includes(authInfo.port) ? `${authInfo.host}:${authInfo.port}` : authInfo.host;
      if (projectId && !tab.bossHeld && tab.bossLoading === 0) {
        callback();
        this.#toCore({ type: 'play.event', event: { kind: 'http-auth', projectId, tabId: id, url: withoutQuery(details.url) } });
        return;
      }
      const requestId = `auth-${++this.#authCount}`;
      const done = (answer: { user: string; password: string } | null) => {
        if (!this.#auth.delete(requestId)) return;
        clearTimeout(timer);
        if (answer) {
          if (projectId) {
            tab.bossSignedIn = withoutQuery(details.url);
            this.#bossSignedInSessions.add(projectId);
          }
          callback(answer.user, answer.password);
        } else callback();
      };
      const timer = setTimeout(() => {
        done(null);
        this.#toScreen({ kind: 'auth-gone', requestId });
      }, AUTH_WAIT_MS);
      this.#auth.set(requestId, { tabId: id, done });
      this.#toScreen({ kind: 'auth', requestId, tabId: id, site });
    });
    // Another address after the boss signed in here: the sign-in the browser remembers is cleared.
    contents.on('did-navigate', (_event, url) => {
      if (tab.bossSignedIn !== null && withoutQuery(url) !== tab.bossSignedIn) this.#forgetSignIn(tab);
    });
    contents.on('did-navigate', reportPage);
    contents.on('did-navigate-in-page', reportPage);
    contents.on('page-title-updated', reportPage);
    contents.on('did-finish-load', reportPage);
    contents.on('render-process-gone', () => {
      tab.gone = true;
    });
    // The boss's own press, wheel or key in a play tab takes it over; LUDYN's own synthetic events do not.
    if (projectId) {
      contents.on('input-event', (_event, input) => {
        const type = input.type;
        const counts = type === 'mouseDown' || type === 'mouseWheel' || type === 'rawKeyDown' || type === 'keyDown' || type === 'touchStart';
        // A tab no screen shows cannot be the boss's: what arrives there is LUDYN's own.
        if (!counts || this.#shown !== id) return;
        const now = Date.now();
        tab.expected = tab.expected.filter((one) => now - one.at <= EXPECT_MS);
        const mouse = input as { x?: number; y?: number };
        const key = (input as { key?: string }).key;
        const at = tab.expected.findIndex((one) => (one.type === type || (one.type === 'keyDown' && type === 'rawKeyDown')) && (one.x === undefined || (Math.abs((mouse.x ?? -99) - one.x) <= 2 && Math.abs((mouse.y ?? -99) - one.y!) <= 2)) && (one.key === undefined || !key || one.key.toLowerCase() === key.toLowerCase() || ELECTRON_KEY[key] === one.key));
        if (at >= 0) {
          // A synthetic key arrives as rawKeyDown and keyDown both: a key's entry stays until it runs out of time.
          if (tab.expected[at]!.key === undefined) tab.expected.splice(at, 1);
          return;
        }
        tab.generation += 1;
        this.#toCore({ type: 'play.event', event: { kind: 'boss-input', projectId, tabId: id } });
      });
    }
    this.#tabs.set(id, tab);
    // Every view starts on an empty page: one that never loaded anything takes the whole app down when pictured
    // (seen 2026-11-29 with a new boss tab). about:blank reaches no site.
    tab.ready = contents.loadURL('about:blank').catch(() => {});
    const window = this.#window();
    if (window && !window.isDestroyed()) {
      window.contentView.addChildView(view);
      view.setBounds(UNSHOWN);
      view.setVisible(false);
      // Nobody sees it: nobody hears it either, until it is shown (layout).
      if (projectId !== null) contents.setAudioMuted(true);
    }
    return tab;
  }

  /** Clears the remembered HTTP sign-ins of the tab's session once the boss signed in on it. */
  #forgetSignIn(tab: Tab): void {
    if (tab.bossSignedIn === null || tab.projectId === null) return;
    tab.bossSignedIn = null;
    this.#bossSignedInSessions.delete(tab.projectId);
    void this.#clearAuth(tab.projectId);
  }

  /**
   * Clears the project's remembered HTTP sign-ins and keeps the clearing as the project's "being cleared" promise until
   * it is done: a member's request that comes meanwhile waits for it, even when the boss's sign-in was already struck
   * off by whoever started the clearing.
   */
  #clearAuth(projectId: string): Promise<void> {
    const clearing: Promise<void> = this.#sessionFor(projectId)
      .clearAuthCache()
      .catch(() => {})
      .finally(() => {
        if (this.#clearing.get(projectId) === clearing) this.#clearing.delete(projectId);
      });
    this.#clearing.set(projectId, clearing);
    return clearing;
  }

  /** Before a member's request, a sign-in the boss typed in this project is forgotten first (awaited). */
  async #forgetBossSignInBeforeMember(projectId: string): Promise<void> {
    if (this.#bossSignedInSessions.has(projectId)) {
      this.#bossSignedInSessions.delete(projectId);
      for (const one of this.#tabs.values()) if (one.projectId === projectId) one.bossSignedIn = null;
      void this.#clearAuth(projectId);
    }
    // A clearing already under way (started here, by another member's request or by the boss's tab) is waited for.
    await this.#clearing.get(projectId);
  }

  #tab(projectId: string, tabId: string): Tab {
    const known = this.#tabs.get(tabId);
    if (known && known.projectId === projectId) return known;
    // The guarantee on main's side: a member's action only ever reaches that project's play session.
    if (known) throw new WindowRefusal('play_page_gone');
    return this.#make(tabId, projectId);
  }

  close(tabId: string): void {
    const tab = this.#tabs.get(tabId);
    if (!tab) return;
    this.#tabs.delete(tabId);
    this.#letRest(tab);
    this.#forgetSignIn(tab);
    // Its HTTP authentication questions end unanswered; their dialogs close.
    for (const [requestId, question] of [...this.#auth]) {
      if (question.tabId !== tabId) continue;
      question.done(null);
      this.#toScreen({ kind: 'auth-gone', requestId });
    }
    const window = this.#window();
    if (window && !window.isDestroyed()) window.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    if (this.#shown === tabId) this.#shown = null;
    if (tab.projectId === null) this.#bossTabsChanged();
  }

  /**
   * A project was removed: its tabs close and its session's cookies, storage, cache and remembered HTTP
   * authentication are cleared. The partition's folder itself stays (Electron cannot drop a session it made).
   */
  async #forget(projectId: string): Promise<void> {
    for (const tab of [...this.#tabs.values()]) if (tab.projectId === projectId) this.close(tab.id);
    const made = electronSession.fromPartition(`persist:play-${projectId}`);
    await made.clearStorageData().catch(() => {});
    await made.clearCache().catch(() => {});
    await made.clearAuthCache().catch(() => {});
    await made.cookies.flushStore().catch(() => {});
  }

  // ---- the screen's side (layout, the boss's tabs) ---------------------------------------------------------------

  /** Shows one tab where the screen says; every other tab is hidden (its page keeps running). */
  layout(input: PlayLayout, projectId: string | null): void {
    const window = this.#window();
    if (!window || window.isDestroyed()) return;
    let shownTab: Tab | null = null;
    if (input.tabId) {
      const known = this.#tabs.get(input.tabId);
      shownTab = known ?? (projectId ? this.#make(input.tabId, projectId) : null);
    }
    const wasShown = this.#shown;
    for (const tab of this.#tabs.values()) {
      if (tab === shownTab && input.bounds && input.visible) {
        tab.view.setBounds({ x: Math.round(input.bounds.x), y: Math.round(input.bounds.y), width: Math.max(1, Math.round(input.bounds.width)), height: Math.max(1, Math.round(input.bounds.height)) });
        tab.view.setVisible(true);
      } else {
        // Not shown: keeps the size it was last shown at (the page lays out as the boss saw it), hidden.
        tab.view.setVisible(false);
      }
    }
    this.#shown = shownTab && input.visible ? shownTab.id : null;
    for (const tab of this.#tabs.values()) {
      if (tab.projectId === null || tab.view.webContents.isDestroyed()) continue;
      tab.view.webContents.setAudioMuted(tab.id !== this.#shown);
      if (tab.id === this.#shown) this.#letRest(tab);
    }
    // The tab that was showing and is now covered (the same tab chosen, something lies over it): its picture, taken
    // hidden (stayHidden), goes to the screen for the place it leaves. Without a picture the line stays alone.
    if (shownTab && !input.visible && input.bounds && wasShown === shownTab.id) {
      const covered = shownTab;
      void orAfter(covered.view.webContents.capturePage(undefined, { stayHidden: true }), SNAPSHOT_WAIT_MS, () => null)
        .then((image) => {
          if (image && !image.isEmpty() && this.#shown !== covered.id) this.#toScreen({ kind: 'snapshot', tabId: covered.id, dataUrl: image.toDataURL() });
        })
        .catch(() => {});
    }
    // Whose play window page is open and showing right now.
    this.#pageOpenFor = input.visible && input.bounds ? projectId : null;
  }

  /** The page showing now and where it is in the window, for a picture of the whole window (a fix note); null when none shows or it gives no picture. */
  async pictureShown(): Promise<{ image: Electron.NativeImage; bounds: Bounds } | null> {
    const tab = this.#shown === null ? undefined : this.#tabs.get(this.#shown);
    if (!tab) return null;
    const bounds = tab.view.getBounds();
    const image = await orAfter(tab.view.webContents.capturePage().catch(() => null), SNAPSHOT_WAIT_MS, () => null);
    return image && !image.isEmpty() ? { image, bounds } : null;
  }

  openBossTab(url: string): string {
    const id = `boss-${++this.#bossCount}`;
    const tab = this.#make(id, null);
    // It starts on about:blank (#make); an http or https address is loaded after that.
    if (/^https?:/i.test(url)) void tab.ready.then(() => tab.view.webContents.loadURL(url)).catch(() => {});
    this.#bossTabsChanged();
    return id;
  }

  /** The boss's answer in the HTTP authentication dialog: the user name and password for that one request, or none. */
  answerAuth(requestId: string, answer: { user: string; password: string } | null): void {
    this.#auth.get(requestId)?.done(answer);
  }

  goBoss(tabId: string, url: string): void {
    const tab = this.#tabs.get(tabId);
    if (tab && tab.projectId === null && /^https?:/i.test(url)) void tab.view.webContents.loadURL(url).catch(() => {});
  }

  /** The boss's tabs as they are now (a play window page that opens asks for them; it missed earlier reports). */
  bossTabs(): Array<{ id: string; url: string; title: string }> {
    return [...this.#tabs.values()].filter((tab) => tab.projectId === null && !tab.view.webContents.isDestroyed()).map((tab) => ({ id: tab.id, url: tab.view.webContents.getURL(), title: tab.view.webContents.getTitle() }));
  }

  #bossTabsChanged(): void {
    this.#toScreen({ kind: 'boss-tabs', tabs: this.bossTabs() });
  }

  /** "用外部瀏覽器開": only the boss's click, only the tab's http or https address. */
  openExternal(tabId: string): void {
    const tab = this.#tabs.get(tabId);
    if (!tab || tab.view.webContents.isDestroyed()) return;
    const url = tab.view.webContents.getURL();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  }

  /** Whether the page in this tab does not agree to AI use: its site's default, its response's X-Robots-Tag or TDMRep header, its robots or tdm-reservation meta. */
  async #saysNoAi(contents: WebContents): Promise<boolean> {
    const url = contents.getURL();
    if (siteSaysNoAi(url)) return true;
    const headers = this.#pageHeaders.get(contents.id);
    const sameUrl = headers !== undefined && headers.url.split('#')[0] === url.split('#')[0];
    const read = (await contents.executeJavaScriptInIsolatedWorld(PIN_WORLD, [{ code: READ_PAGE_FACTS }]).catch(() => null)) as Partial<PageFacts> | null;
    const robots = [...(Array.isArray(read?.robots) ? read.robots.filter((one): one is string => typeof one === 'string').map((one) => one.toLowerCase()) : []), ...(sameUrl ? headers.robots : [])];
    return pageSaysNoAi({ robots, tdmReserved: read?.tdmReserved === true || (sameUrl ? headers.tdmReserved : false) });
  }

  /** The context menu's words for pinning a picture, in the interface's language (the play window page gives them). */
  setPinLabel(label: string): void {
    this.#pinLabel = label.trim() === '' ? null : label.slice(0, 80);
  }

  /**
   * What the pin pane needs (art references, second version): a picture of what the page shows now, what the page says
   * about itself (author, licence, the no-AI marks) and, for a picture chosen with the right click, that picture. Read
   * in an isolated world so the page's own scripts cannot answer for us; what it says is data. The picture is fetched
   * once with the tab's own session, as the page itself showed it: one picture, the user's own act (no crawling).
   */
  async pinFacts(tabId: string, src: string | null): Promise<{ facts: PageFacts; page: string; picture: { dataUrl: string; name: string } | null; pictureFailed: boolean }> {
    const tab = this.#tabs.get(tabId);
    if (!tab || tab.view.webContents.isDestroyed()) throw new Error('play_tab_gone');
    const contents = tab.view.webContents;
    const page = (await contents.capturePage()).toDataURL();
    const read = (await contents.executeJavaScriptInIsolatedWorld(PIN_WORLD, [{ code: READ_PAGE_FACTS }]).catch(() => null)) as Partial<PageFacts> | null;
    const url = contents.getURL();
    const headers = this.#pageHeaders.get(contents.id);
    const sameUrl = headers && headers.url.split('#')[0] === url.split('#')[0];
    const text = (value: unknown, max = 300) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
    const facts: PageFacts = {
      url,
      title: text(read?.title ?? contents.getTitle()),
      siteName: text(read?.siteName, 120),
      author: text(read?.author, 200),
      licenseText: text(read?.licenseText, 200),
      licenseUrl: text(read?.licenseUrl, 500),
      robots: [...(Array.isArray(read?.robots) ? read.robots.filter((one): one is string => typeof one === 'string').map((one) => one.toLowerCase().slice(0, 200)) : []), ...(sameUrl ? headers.robots : [])],
      tdmReserved: read?.tdmReserved === true || (sameUrl ? headers.tdmReserved : false),
    };
    let picture: { dataUrl: string; name: string } | null = null;
    let pictureFailed = false;
    if (src) {
      try {
        picture = await this.#picture(contents.session, src);
      } catch {
        pictureFailed = true;
      }
    }
    return { facts, page, picture, pictureFailed };
  }

  /** One picture, as the page showed it: a data: picture as it is, an http(s) one fetched with the tab's session. */
  async #picture(session: Session, src: string): Promise<{ dataUrl: string; name: string }> {
    if (/^data:image\//i.test(src)) return { dataUrl: src, name: 'picture' };
    if (!/^https?:\/\//i.test(src)) throw new Error('scheme');
    const response = await session.fetch(src, { redirect: 'follow' });
    const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!response.ok || !type.startsWith('image/')) throw new Error(`not a picture: ${response.status} ${type}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const name = decodeURIComponent(new URL(response.url || src).pathname.split('/').pop() ?? '') || 'picture';
    return { dataUrl: `data:${type};base64,${bytes.toString('base64')}`, name };
  }

  /** The boss's own screen size for a tab (the same presets as play_viewport). */
  setViewport(tabId: string, preset: string): void {
    const tab = this.#tabs.get(tabId);
    if (tab) this.#viewport(tab, preset);
  }

  // ---- core's side --------------------------------------------------------------------------------------------------

  handle(message: MessageFromCore): boolean {
    if (message.type === 'play.navanswer') {
      const waiting = this.#navWaiting.get(message.requestId);
      this.#navWaiting.delete(message.requestId);
      waiting?.(message.allowed);
    } else if (message.type === 'play.fileanswer') {
      const waiting = this.#fileWaiting.get(message.requestId);
      this.#fileWaiting.delete(message.requestId);
      waiting?.(message.file);
    } else if (message.type === 'play.ports') this.#ownPorts = new Set(message.ports);
    else if (message.type === 'play.close') this.close(message.tabId);
    else if (message.type === 'play.forget') void this.#forget(message.projectId);
    else if (message.type === 'play.held') {
      const tab = this.#tabs.get(message.tabId);
      if (tab) tab.bossHeld = message.held;
      // Handed back to the members: the boss's sign-in is not left for them.
      if (tab && !message.held) this.#forgetSignIn(tab);
    }
    else if (message.type === 'play.abort') {
      const tab = this.#tabs.get(message.tabId);
      if (tab) tab.generation += 1;
    } else if (message.type === 'play.operating') this.#operating(message.operating, message.stopKey);
    else if (message.type === 'play.request') {
      void this.#request(message.projectId, message.tabId, message.op, message.args).then(
        (value) => this.#toCore({ type: 'play.reply', requestId: message.requestId, ok: true, value }),
        (error: unknown) =>
          this.#toCore(
            error instanceof WindowRefusal
              ? { type: 'play.reply', requestId: message.requestId, ok: false, code: error.code, target: error.target }
              : { type: 'play.reply', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) },
          ),
      );
    } else return false;
    return true;
  }

  /** The stop key is registered only while a member operates the play window. */
  #operating(on: boolean, key: string): void {
    if (on && this.#stopKey === null && key !== '') {
      const ok = globalShortcut.register(key, () => this.#toCore({ type: 'play.event', event: { kind: 'stop-key' } }));
      this.#stopKey = ok ? key : '';
      this.#toScreen({ kind: 'stop-key', registered: ok });
    } else if (!on && this.#stopKey !== null) {
      if (this.#stopKey !== '') globalShortcut.unregister(this.#stopKey);
      this.#stopKey = null;
    }
  }

  async #request(projectId: string, tabId: string, op: PlayOp, args: Record<string, unknown>): Promise<unknown> {
    const tab = this.#tab(projectId, tabId);
    await tab.ready;
    const contents = tab.view.webContents;
    if (tab.gone || contents.isDestroyed()) throw new WindowRefusal('play_page_gone');
    // The boss's own address (byBoss): while it loads, an HTTP authentication question is the boss's to answer.
    const byBoss = args['byBoss'] === true;
    // A member's request never goes out while the session remembers the boss's sign-in.
    if (!byBoss) await this.#forgetBossSignInBeforeMember(projectId);
    if (byBoss) tab.bossLoading += 1;
    try {
      return await this.#requestOn(tab, projectId, op, args);
    } finally {
      if (byBoss) {
        tab.bossLoading -= 1;
        // The boss typed this address and looks at the page: the keyboard goes there, as in a browser.
        if (this.#shown === tab.id && !contents.isDestroyed()) contents.focus();
      } else if (tab.unseen) {
        clearTimeout(tab.unseen.timer);
        tab.unseen.timer = setTimeout(() => this.#letRest(tab), UNSEEN_REST_MS);
      }
    }
  }

  async #requestOn(tab: Tab, projectId: string, op: PlayOp, args: Record<string, unknown>): Promise<unknown> {
    const contents = tab.view.webContents;
    const generation = tab.generation;
    // Stop and take-over: what is still to be sent for a member is dropped at once.
    const alive = () => {
      if (tab.generation !== generation) throw new WindowRefusal('play_page_gone');
      if (tab.gone || contents.isDestroyed()) throw new WindowRefusal('play_page_gone');
      // Judged by where the page is at this very step: one that went to an outside site is operated no further unseen.
      if (OPERATING.has(op) && this.#shown !== tab.id && !mayWorkUnseen(contents.getURL())) throw new WindowRefusal('play_tab_hidden');
    };
    if (tab.unseen) clearTimeout(tab.unseen.timer);
    // With this project's play window page open (and the boss not holding a tab), the page switches to the member's tab;
    // anywhere else nothing is taken from the boss's screen. A tab no screen shows is then worked in unseen, but only on
    // the project's own pages and local addresses: on an outside site the boss is to see what is done.
    if (OPERATING.has(op) && this.#shown !== tab.id) {
      if (this.#pageOpenFor === projectId) {
        this.#toScreen({ kind: 'want-tab', projectId, tabId: tab.id });
        for (let waited = 0; waited < SWITCH_WAIT_MS && this.#shown !== tab.id; waited += 50) await sleep(50);
      }
      // The page laid out the tab a moment ago: let it settle before the first event goes in.
      if (this.#shown === tab.id) await sleep(SWITCH_SETTLE_MS);
      else alive();
    }
    // A page the member looks at or works in unseen runs as it would on the screen (a game goes on drawing).
    if (args['byBoss'] !== true && (OPERATING.has(op) || op === 'read' || op === 'screenshot' || op === 'script')) await this.#workUnseen(tab, OPERATING.has(op));
    // Fields that appear after the page loaded (a one-page site) count too. core asks for a fresh scan before deciding
    // on a heavy slip ('fields'); and right here, before the first event, the page is scanned again: payment or
    // password fields core was not told about (they appeared in between) stop an action that has no slip behind it.
    if (op === 'fields' || op === 'click' || op === 'type' || op === 'key') await this.#debugger(tab); // the developer tools' refusal comes first
    if (op === 'fields') return { sensitive: await this.#scanFields(tab) };
    if ((op === 'click' || op === 'type' || op === 'key') && args['cleared'] !== true && (await this.#scanFields(tab))) throw new WindowRefusal('play_sensitive_refused');
    // Art references, second version: a page that does not agree to AI use, by its own mark or its site's default, is
    // not read or pictured for a member. The boss's own tabs are not here.
    if ((op === 'read' || op === 'screenshot' || op === 'script') && (await this.#saysNoAi(contents))) throw new WindowRefusal('play_no_ai');
    switch (op) {
      case 'open':
      {
        const page = await this.#open(tab, String(args['url']));
        if (args['byBoss'] !== true) await this.#workUnseen(tab, false);
        return page;
      }
      case 'read':
        return this.#read(tab);
      case 'screenshot': {
        const image = await contents.capturePage();
        const size = image.getSize();
        const longer = Math.max(size.width, size.height);
        const seen = longer > PICTURE_SEEN_MAX ? image.resize(size.width >= size.height ? { width: PICTURE_SEEN_MAX, quality: 'best' } : { height: PICTURE_SEEN_MAX, quality: 'best' }).toPNG().toString('base64') : null;
        return { png: image.toPNG().toString('base64'), seen, width: size.width, height: size.height, url: contents.getURL() };
      }
      case 'console': {
        const onlyErrors = args['onlyErrors'] === true;
        return tab.console.filter((one) => !onlyErrors || one.level === 'error').slice(-Number(args['count'] ?? 15));
      }
      case 'network': {
        const onlyFailed = args['onlyFailed'] === true;
        return tab.network.filter((one) => !onlyFailed || one.blocked || one.error !== null || (one.status !== null && one.status >= 400)).slice(-Number(args['count'] ?? 15));
      }
      case 'viewport':
        return this.#viewport(tab, String(args['preset']));
      case 'script':
        // Allowed for the project's own page: not for whatever page the tab has gone to since.
        if (args['ownPage'] === true && ownPlaceOf(contents.getURL()) === null) throw new WindowRefusal('play_script_not_local');
        return this.#evaluateMain(tab, String(args['code']));
      case 'click':
        return this.#click(tab, args['target'] as Target, args['button'] === 'right' ? 'right' : 'left', args['double'] === true, alive);
      case 'type':
        return this.#type(tab, (args['target'] as Target | null) ?? null, String(args['text'] ?? ''), args['submit'] === true, alive);
      case 'key':
        return this.#key(tab, args['press'] as { key: string; modifiers: string[] }, Number(args['holdMs'] ?? 0), Number(args['repeat'] ?? 1), alive);
      case 'scroll':
        return this.#scroll(tab, (args['target'] as Target | null) ?? null, args['by'] as { dx: number; dy: number }, alive);
    }
  }

  /**
   * Keeps a tab no screen shows awake while a member works in it. `must`: an action that needs it; otherwise a page that
   * cannot be kept awake (the boss has the developer tools open) is left as it is.
   */
  async #workUnseen(tab: Tab, must: boolean): Promise<void> {
    if (tab.unseen || this.#shown === tab.id || !mayWorkUnseen(tab.view.webContents.getURL())) return;
    try {
      const rest = await wake(await this.#debugger(tab));
      // Shown, or closed, meanwhile.
      if (this.#shown === tab.id || tab.view.webContents.isDestroyed() || tab.unseen) return void rest();
      tab.unseen = { rest, timer: undefined };
    } catch (error) {
      if (must) throw error;
    }
  }

  #letRest(tab: Tab): void {
    const unseen = tab.unseen;
    if (!unseen) return;
    tab.unseen = null;
    clearTimeout(unseen.timer);
    if (!tab.view.webContents.isDestroyed()) void unseen.rest().catch(() => {});
  }

  async #open(tab: Tab, url: string): Promise<{ url: string; title: string }> {
    const contents = tab.view.webContents;
    // LUDYN's own loadURL is not an event the page can stop: core already judged it; the request filter checks again.
    await orAfter(contents.loadURL(url).catch(() => {}), LOAD_WAIT_MS, () => undefined);
    return { url: contents.getURL(), title: contents.getTitle() };
  }

  #viewport(tab: Tab, preset: string): { width: number; height: number } {
    const contents = tab.view.webContents;
    const size = VIEWPORTS[preset];
    if (!size) {
      contents.disableDeviceEmulation();
      const bounds = tab.view.getBounds();
      return { width: bounds.width, height: bounds.height };
    }
    const bounds = tab.view.getBounds();
    const scale = Math.min(1, bounds.width / size.width, bounds.height / size.height);
    contents.enableDeviceEmulation({ screenPosition: size.mobile ? 'mobile' : 'desktop', screenSize: { width: size.width, height: size.height }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, viewSize: { width: size.width, height: size.height }, scale });
    return { width: size.width, height: size.height };
  }

  // ---- reading in LUDYN's own isolated world, through the debugger -----------------------------------

  async #debugger(tab: Tab) {
    const contents = tab.view.webContents;
    // While the boss has the developer tools open, members' page actions wait.
    if (contents.isDevToolsOpened()) throw new WindowRefusal('play_devtools_open');
    const dbg = contents.debugger;
    if (!dbg.isAttached()) {
      try {
        dbg.attach('1.3');
      } catch {
        throw new WindowRefusal('play_devtools_open');
      }
      // Cross-site iframes run in their own process, a target of their own. Attach to each (and to the ones inside
      // them) so their fields can be read; a frame LUDYN has no session for counts as unreadable.
      tab.frameSessions.clear();
      const onMessage = (_event: unknown, method: string, params: Record<string, unknown>) => {
        if (method === 'Target.attachedToTarget') {
          const info = params['targetInfo'] as { targetId: string; type: string };
          const sessionId = String(params['sessionId']);
          if (info.type !== 'iframe') return;
          tab.frameSessions.set(info.targetId, sessionId);
          void dbg.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
        } else if (method === 'Target.detachedFromTarget') {
          for (const [targetId, sessionId] of tab.frameSessions) if (sessionId === params['sessionId']) tab.frameSessions.delete(targetId);
        }
      };
      dbg.on('message', onMessage as never);
      dbg.once('detach', () => {
        dbg.removeListener('message', onMessage as never);
        tab.frameSessions.clear();
        // What kept a hidden page awake went with it.
        clearTimeout(tab.unseen?.timer);
        tab.unseen = null;
      });
      await dbg.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
      // A file chooser the page opens by script never shows.
      await dbg.sendCommand('Page.enable').catch(() => {});
      await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {});
    }
    return dbg;
  }

  /**
   * An isolated world in one frame, in whichever debugger session holds it (the page's, or a cross-site iframe's);
   * undefined when none does (the caller counts that frame as unreadable).
   */
  async #worldIn(tab: Tab, frameId: string): Promise<{ sessionId: string | undefined; contextId: number } | undefined> {
    const dbg = await this.#debugger(tab);
    const own = tab.frameSessions.get(frameId);
    const tries = [own, undefined, ...Array.from(tab.frameSessions.values()).filter((one) => one !== own)];
    for (const sessionId of tries) {
      try {
        const world = (await dbg.sendCommand('Page.createIsolatedWorld', { frameId, worldName: WORLD, grantUniveralAccess: false }, sessionId)) as { executionContextId: number };
        return { sessionId, contextId: world.executionContextId };
      } catch {
        // Not this session's frame.
      }
    }
    return undefined;
  }

  /**
   * The element that will take typed characters, followed into open shadow roots and into frames (same-site and
   * cross-site), and whether it is a password or payment field. Anything that cannot be followed (a closed shadow
   * root, a frame with no session, a read that fails) counts as a field LUDYN must not type into. `unreadable` says
   * which of these it was.
   */
  async #focusedField(tab: Tab): Promise<{ refused: boolean; tag: string; text: string; unreadable?: string }> {
    const dbg = await this.#debugger(tab);
    const stop = (unreadable: string) => ({ refused: true, tag: '', text: '', unreadable });
    type Focus = { refused: boolean; tag: string; text: string; unreadable?: string } | { frame: string } | null;
    // What one frame has focused: a field (judged), a frame to follow, or nothing in particular (the body). `followed`:
    // the page around it has this frame focused. A cross-site frame followed that way with only its body focused stops
    // the typing: LUDYN's characters do not reach a cross-site frame (measured 2026-11-29: the page around it had the
    // iframe focused, the frame itself its body, and none of the 4 characters arrived), so nothing would be typed.
    const focusIn = async (frameId: string, followed: boolean): Promise<Focus> => {
      const world = await this.#worldIn(tab, frameId);
      if (!world) return stop('frame');
      const { sessionId } = world;
      const found = (await dbg.sendCommand('Runtime.evaluate', { expression: `(${deepActiveElement.toString()})()`, contextId: world.contextId, returnByValue: false, objectGroup: WORLD }, sessionId)) as { result: { objectId?: string }; exceptionDetails?: unknown };
      if (found.exceptionDetails) return stop('read');
      const objectId = found.result.objectId;
      const crossSite = world.sessionId !== undefined;
      if (!objectId) return followed && crossSite ? stop('cross-site-frame') : null;
      try {
        const described = (await dbg.sendCommand('DOM.describeNode', { objectId, depth: 1, pierce: true }, sessionId)) as { node: { nodeName: string; frameId?: string; shadowRoots?: Array<{ shadowRootType?: string }> } };
        const node = described.node;
        if (/^(IFRAME|FRAME|OBJECT|EMBED|FENCEDFRAME|PORTAL)$/.test(node.nodeName)) return node.frameId ? { frame: node.frameId } : stop('frame');
        if (node.nodeName === 'BODY' || node.nodeName === 'HTML') return followed && crossSite ? stop('cross-site-frame') : null;
        if ((node.shadowRoots ?? []).some((root) => root.shadowRootType === 'closed')) return stop('closed-shadow');
        const judged = (await dbg.sendCommand('Runtime.callFunctionOn', { functionDeclaration: judgeField.toString(), objectId, returnByValue: true }, sessionId)) as { result: { value: { refused: boolean; tag: string; text: string } }; exceptionDetails?: unknown };
        if (judged.exceptionDetails) return stop('read');
        return judged.result.value;
      } finally {
        await dbg.sendCommand('Runtime.releaseObjectGroup', { objectGroup: WORLD }, sessionId).catch(() => {});
      }
    };
    const reading = (async () => {
      const tree = (await dbg.sendCommand('Page.getFrameTree')) as { frameTree: FrameTree };
      let frameId = tree.frameTree.frame.id;
      for (let depth = 0; depth < FRAME_DEPTH_MAX; depth += 1) {
        const focus = await focusIn(frameId, depth > 0);
        if (focus && 'frame' in focus) {
          frameId = focus.frame;
          continue;
        }
        if (focus) return focus;
        // Nothing in particular is focused here. A cross-site iframe can hold the focus without its owner element being
        // the focused one in the page around it (measured 2026-11-29: the top document still says body), so every
        // frame is asked: a password or payment field focused in any of them stops the typing; so does a frame that
        // cannot be asked.
        for (const other of await this.#allFrames(tab)) {
          if (other === frameId) continue;
          const there = await focusIn(other, false);
          if (there && 'refused' in there && there.refused) return there;
        }
        return { refused: false, tag: 'body', text: '' };
      }
      return stop('frame');
    })();
    const answer = await orAfter(reading.catch(() => stop('read')), READ_TIMEOUT_MS, () => stop('read'));
    return answer;
  }

  /** Every frame of the page, the page's own and those of each cross-site iframe session. */
  async #allFrames(tab: Tab): Promise<string[]> {
    const dbg = await this.#debugger(tab);
    const ids: string[] = [];
    for (const sessionId of [undefined, ...tab.frameSessions.values()]) {
      const tree = (await dbg.sendCommand('Page.getFrameTree', {}, sessionId)) as { frameTree: FrameTree };
      const stack = [tree.frameTree];
      while (stack.length > 0) {
        const node = stack.pop()!;
        if (!ids.includes(node.frame.id)) ids.push(node.frame.id);
        stack.push(...(node.childFrames ?? []));
      }
    }
    return ids;
  }

  /**
   * Whether payment or password fields are on the page now, in every frame and every shadow root (the debugger's DOM
   * sees closed ones too). A frame LUDYN cannot read (no session for a cross-site frame, a read that fails or takes too
   * long) makes the whole page count as a payment or account page.
   */
  async #sensitive(tab: Tab): Promise<{ sensitive: boolean; unreadable: boolean }> {
    const dbg = await this.#debugger(tab);
    const scanning = (async () => {
      const sessions: Array<string | undefined> = [undefined, ...tab.frameSessions.values()];
      let found = false;
      let unreadable = false;
      for (const sessionId of sessions) {
        const { root } = (await dbg.sendCommand('DOM.getDocument', { depth: -1, pierce: true }, sessionId)) as { root: DomNode };
        const scanned = scanDom(root, (frameId) => tab.frameSessions.has(frameId));
        found ||= scanned.found;
        unreadable ||= scanned.unreadable;
      }
      return { sensitive: found || unreadable, unreadable };
    })();
    return orAfter(scanning.catch(() => ({ sensitive: true, unreadable: true })), READ_TIMEOUT_MS, () => ({ sensitive: true, unreadable: true }));
  }

  /** Runs `expression` in LUDYN's isolated world of the top frame and returns its value; READ_TIMEOUT_MS at most. */
  async #isolated<T>(tab: Tab, expression: string): Promise<T> {
    const dbg = await this.#debugger(tab);
    const tree = (await dbg.sendCommand('Page.getFrameTree')) as { frameTree: { frame: { id: string } } };
    const world = (await dbg.sendCommand('Page.createIsolatedWorld', { frameId: tree.frameTree.frame.id, worldName: WORLD, grantUniveralAccess: false })) as { executionContextId: number };
    const run = dbg.sendCommand('Runtime.evaluate', { expression, contextId: world.executionContextId, returnByValue: true, awaitPromise: true }) as Promise<{ result: { value: T }; exceptionDetails?: unknown }>;
    const answer = await orAfter(run, READ_TIMEOUT_MS, () => null);
    if (answer === null) throw new Error('play_page_busy');
    if (answer.exceptionDetails) throw new Error('The page could not be read.');
    return answer.result.value;
  }

  async #read(tab: Tab) {
    const page = await this.#isolated<{ text: string; hiddenSkipped: number; controls: Array<{ role: string; text: string }> }>(tab, `(${readPage.toString()})()`);
    const contents = tab.view.webContents;
    return { url: contents.getURL(), title: contents.getTitle(), ...page };
  }

  async #evaluateMain(tab: Tab, code: string): Promise<unknown> {
    // play_script: only local pages and only at that level, which core judged; the page's own world.
    const script = pageScript(code);
    if ('problem' in script) throw new WindowRefusal('play_script_failed', script.problem);
    const value = await orAfter(
      tab.view.webContents.executeJavaScript(script.run, true).catch((error: unknown) => {
        throw new WindowRefusal('play_script_failed', String(error).slice(0, 300));
      }),
      READ_TIMEOUT_MS,
      () => {
        throw new WindowRefusal('play_script_failed', `no result after ${READ_TIMEOUT_MS / 1000} seconds`);
      },
    );
    const threw = threwIn(value);
    if (threw !== null) throw new WindowRefusal('play_script_failed', threw);
    return value;
  }

  async #scanFields(tab: Tab): Promise<boolean> {
    if (!tab.projectId) return false;
    try {
      const { sensitive } = await this.#sensitive(tab);
      this.#toCore({ type: 'play.event', event: { kind: 'fields', projectId: tab.projectId, tabId: tab.id, sensitive } });
      return sensitive;
    } catch {
      // The boss's developer tools are open: every member action waits anyway; the next move looks again.
      return true;
    }
  }

  // ---- operating: synthetic input events, each one expected so it is not taken for the boss -----------

  async #send(tab: Tab, event: Electron.MouseInputEvent | Electron.MouseWheelInputEvent | Electron.KeyboardInputEvent): Promise<void> {
    const type = event.type;
    if (type === 'mouseDown' || type === 'mouseWheel') tab.expected.push({ type, x: (event as Electron.MouseInputEvent).x, y: (event as Electron.MouseInputEvent).y, at: Date.now() });
    else if (type === 'keyDown') tab.expected.push({ type, key: (event as Electron.KeyboardInputEvent).keyCode, at: Date.now() });
    if (this.#shown === tab.id) return tab.view.webContents.sendInputEvent(event);
    // Not on the screen (any more): Electron's event would be lost.
    await this.#workUnseen(tab, true);
    const [command, params] = asCommand(event);
    await orAfter((await this.#debugger(tab)).sendCommand(command, params), UNSEEN_EVENT_MS, () => undefined);
  }

  async #find(tab: Tab, target: Target): Promise<Found> {
    const found = await this.#isolated<Found>(tab, `(${findTarget.toString()})(${JSON.stringify(target)})`);
    const named = 'selector' in target ? target.selector : 'text' in target ? target.text : `${target.x},${target.y}`;
    if (!found.found) throw new WindowRefusal('play_target_not_found', named);
    if (found.covered) throw new WindowRefusal('play_target_covered', named);
    if (found.file) throw new WindowRefusal('play_file_input', named);
    return found;
  }

  async #click(tab: Tab, target: Target, button: 'left' | 'right', double: boolean, alive: () => void) {
    const found = await this.#find(tab, target);
    alive();
    const x = Math.round(found.x);
    const y = Math.round(found.y);
    await this.#send(tab, { type: 'mouseMove', x, y });
    for (let count = 1; count <= (double ? 2 : 1); count += 1) {
      alive();
      await this.#send(tab, { type: 'mouseDown', x, y, button, clickCount: count });
      await this.#send(tab, { type: 'mouseUp', x, y, button, clickCount: count });
    }
    this.#toScreen({ kind: 'pointer', tabId: tab.id, x, y });
    await sleep(50);
    return { clicked: { tag: found.tag, role: found.role, text: found.text, x, y }, matches: found.matches, urlAfter: tab.view.webContents.getURL() };
  }

  /** Before every character, the focused element must not be a password or payment field. */
  async #guardFocus(tab: Tab): Promise<{ tag: string; text: string }> {
    const focus = await this.#focusedField(tab);
    if (focus.refused) throw new WindowRefusal('play_password_field');
    return { tag: focus.tag, text: focus.text };
  }

  async #type(tab: Tab, target: Target | null, text: string, submit: boolean, alive: () => void) {
    if (target) await this.#click(tab, target, 'left', false, alive);
    let into = await this.#guardFocus(tab);
    let typed = 0;
    for (const character of text) {
      alive();
      into = await this.#guardFocus(tab);
      await this.#send(tab, { type: 'char', keyCode: character });
      typed += 1;
    }
    if (submit) {
      alive();
      await this.#guardFocus(tab);
      await this.#send(tab, { type: 'keyDown', keyCode: 'Enter' });
      await this.#send(tab, { type: 'char', keyCode: 'Enter' });
      await this.#send(tab, { type: 'keyUp', keyCode: 'Enter' });
    }
    return { typedChars: typed, into };
  }

  async #key(tab: Tab, press: { key: string; modifiers: string[] }, holdMs: number, repeat: number, alive: () => void): Promise<void> {
    const modifiers = press.modifiers.map((one) => one.toLowerCase()) as Electron.InputEvent['modifiers'];
    const printable = press.key.length === 1 && press.modifiers.every((one) => one === 'Shift');
    // sendInputEvent takes Electron's key names (its accelerator names), not the page's: ArrowLeft is Left, " " is Space.
    const keyCode = ELECTRON_KEY[press.key] ?? press.key;
    for (let round = 0; round < Math.max(1, repeat); round += 1) {
      alive();
      // A printable key goes into a field: the same guard as typing.
      if (printable) await this.#guardFocus(tab);
      await this.#send(tab, { type: 'keyDown', keyCode, modifiers });
      if (printable) this.#send(tab, { type: 'char', keyCode, modifiers });
      await sleep(Math.max(KEY_GAP_MS, holdMs));
      await this.#send(tab, { type: 'keyUp', keyCode, modifiers });
    }
  }

  async #scroll(tab: Tab, target: Target | null, by: { dx: number; dy: number }, alive: () => void) {
    let x = 0;
    let y = 0;
    if (target) {
      const found = await this.#find(tab, target);
      x = Math.round(found.x);
      y = Math.round(found.y);
    } else {
      const bounds = tab.view.getBounds();
      x = Math.round(bounds.width / 2);
      y = Math.round(bounds.height / 2);
    }
    alive();
    await this.#send(tab, { type: 'mouseWheel', x, y, deltaX: -by.dx, deltaY: -by.dy, canScroll: true });
    await sleep(100);
    return this.#isolated<{ scrollX: number; scrollY: number }>(tab, '({ scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) })');
  }
}

/** The page's key names (KeyboardEvent.key, as members write them) that Electron's input events name differently. */
const ELECTRON_KEY: Record<string, string> = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', ' ': 'Space', Spacebar: 'Space', Esc: 'Escape' };

type Target = { selector: string } | { text: string; role?: string } | { x: number; y: number };
interface Found {
  found: boolean;
  covered: boolean;
  file: boolean;
  x: number;
  y: number;
  tag: string;
  role: string;
  text: string;
  matches: number;
}

// ---- the scripts run in LUDYN's isolated world (they are sent as text; nothing outside them is in scope) ---------------

/** The visible text, how much hidden text was skipped, and up to 50 controls. */
function readPage(): { text: string; hiddenSkipped: number; controls: Array<{ role: string; text: string }> } {
  let hidden = 0;
  const parts: string[] = [];
  const skipTags = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);
  const shown = (element: Element): boolean => {
    if (element.getAttribute('aria-hidden') === 'true') return false;
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const box = element.getBoundingClientRect();
    if (box.width === 0 && box.height === 0 && style.display !== 'contents') return false;
    if (style.color === style.backgroundColor && style.backgroundColor !== 'rgba(0, 0, 0, 0)') return false;
    return true;
  };
  const walk = (node: Node, visible: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? '').replace(/\s+/g, ' ');
      if (text.trim() === '') return;
      if (visible) parts.push(text);
      else hidden += text.trim().length;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    if (skipTags.has(element.tagName)) return;
    const now = visible && shown(element);
    const block = /^(DIV|P|LI|H[1-6]|TR|SECTION|ARTICLE|HEADER|FOOTER|BR|UL|OL|TABLE)$/.test(element.tagName);
    if (block && now) parts.push('\n');
    for (const child of Array.from(element.childNodes)) walk(child, now);
    if (block && now) parts.push('\n');
  };
  if (document.body) walk(document.body, true);
  const text = parts.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const controls: Array<{ role: string; text: string }> = [];
  for (const element of Array.from(document.querySelectorAll('button, a[href], input, textarea, select, [role="button"], [role="link"]'))) {
    if (controls.length >= 50) break;
    if (!shown(element)) continue;
    const role = element.getAttribute('role') ?? (element.tagName === 'A' ? 'link' : element.tagName === 'BUTTON' ? 'button' : 'textbox');
    const label = (element as HTMLInputElement).value && element.tagName === 'INPUT' && ['button', 'submit'].includes((element as HTMLInputElement).type) ? (element as HTMLInputElement).value : element.getAttribute('aria-label') ?? element.getAttribute('placeholder') ?? (element.textContent ?? '');
    controls.push({ role, text: label.replace(/\s+/g, ' ').trim().slice(0, 60) });
  }
  return { text, hiddenSkipped: hidden, controls };
}

/** The focused element, followed down through open shadow roots (runs in LUDYN's isolated world). */
function deepActiveElement(): Element | null {
  let element: Element | null = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement) element = element.shadowRoot.activeElement;
  return element;
}

/** Whether this element is a password or payment field, and what it is (called on the found element). */
function judgeField(this: HTMLInputElement): { refused: boolean; tag: string; text: string } {
  // The same words as SENSITIVE_AUTOCOMPLETE in play-fields.ts: this runs in the page and cannot import.
  const words = ['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-exp', 'cc-exp-month', 'cc-exp-year', 'cc-csc', 'cc-name', 'cc-given-name', 'cc-family-name'];
  const kind = (this.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/);
  const refused = (this.tagName === 'INPUT' && this.type === 'password') || words.some((word) => kind.includes(word));
  const text = (this.getAttribute('aria-label') ?? this.getAttribute('placeholder') ?? this.getAttribute('name') ?? '').slice(0, 60);
  return { refused, tag: this.tagName.toLowerCase(), text };
}

/** The target named by selector, visible text (with a role) or page pixels; its centre, if seen and uncovered. */
function findTarget(target: { selector?: string; text?: string; role?: string; x?: number; y?: number }): { found: boolean; covered: boolean; file: boolean; x: number; y: number; tag: string; role: string; text: string; matches: number } {
  const none = { found: false, covered: false, file: false, x: 0, y: 0, tag: '', role: '', text: '', matches: 0 };
  const visible = (element: Element) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0;
  };
  const roleOf = (element: Element) => element.getAttribute('role') ?? (element.tagName === 'A' ? 'link' : element.tagName === 'BUTTON' ? 'button' : element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' ? 'textbox' : '');
  const describe = (element: Element, x: number, y: number, matches: number) => {
    const isFile = (element.tagName === 'INPUT' && (element as HTMLInputElement).type === 'file') || (element.tagName === 'LABEL' && (element as HTMLLabelElement).control?.getAttribute('type') === 'file');
    return { found: true, covered: false, file: isFile, x, y, tag: element.tagName.toLowerCase(), role: roleOf(element), text: (element.textContent ?? (element as HTMLInputElement).value ?? '').replace(/\s+/g, ' ').trim().slice(0, 60), matches };
  };
  if (typeof target.x === 'number' && typeof target.y === 'number') {
    const element = document.elementFromPoint(target.x, target.y);
    return element ? describe(element, target.x, target.y, 1) : { ...none, found: true, x: target.x, y: target.y };
  }
  let candidates: Element[] = [];
  if (target.selector) {
    try {
      candidates = Array.from(document.querySelectorAll(target.selector));
    } catch {
      return none;
    }
  } else if (target.text) {
    const wanted = target.text.trim();
    const all = Array.from(document.querySelectorAll('button, a, input, textarea, select, label, [role], summary, h1, h2, h3, h4, li, td, span, div, p'));
    const textOf = (element: Element) => ((element as HTMLInputElement).value && element.tagName === 'INPUT' ? (element as HTMLInputElement).value : element.getAttribute('aria-label') ?? element.textContent ?? '').replace(/\s+/g, ' ').trim();
    const matchRole = (element: Element) => !target.role || roleOf(element) === target.role;
    const exact = all.filter((element) => matchRole(element) && textOf(element) === wanted);
    const partial = all.filter((element) => matchRole(element) && textOf(element).includes(wanted));
    // The innermost of nested matches (a span inside the button names the same thing).
    const innermost = (list: Element[]) => list.filter((element) => !list.some((other) => other !== element && element.contains(other)));
    candidates = exact.length > 0 ? innermost(exact) : innermost(partial);
  }
  const seen = candidates.filter(visible);
  if (seen.length === 0) return none;
  const element = seen[0]!;
  element.scrollIntoView({ block: 'center', inline: 'center' });
  const box = element.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const top = document.elementFromPoint(x, y);
  const result = describe(element, x, y, seen.length);
  if (!top || !(top === element || element.contains(top) || top.contains(element))) return { ...result, covered: true };
  return result;
}

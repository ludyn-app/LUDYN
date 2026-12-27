import type { DatabaseSync } from 'node:sqlite';
import { newId } from '../ids.ts';
import { classify, levelAt, mayUse, sensitivePath, type Around, type PlayLevel, type PlayTool } from './fence.ts';
import type { PlayLog } from './log.ts';
import type { WindowPasses } from './passes.ts';

// The play window's tabs and who may act in them, on the core side. This is the gate every member tool call passes
// before anything is sent to the page: the tab must exist in this project, the boss must not have taken over or pressed
// stop, no other member may be operating it, and the fence must allow the tool at the page's current address. Refusals
// are logged like actions. How the boss's input is noticed is not here: the window part calls takeOver() once it knows.

/** The error codes a gate can answer with. */
export type GateCode =
  | 'play_tab_not_found'
  | 'play_taken_over'
  | 'play_stopped'
  | 'play_pass_needed'
  | 'play_level_too_low'
  | 'play_script_not_local'
  | 'play_address_blocked';

/** A member stays a tab's operator this long after their last action, so two members do not take turns mid-task. */
export const OPERATOR_HOLD_MS = 30_000;
/**
 * The stop key's default: main registers it only while operating() is on. The setting playWindow.stopKey (change or
 * clear it) comes with the play window's screens and its labels.
 */
export const PLAY_STOP_KEY_DEFAULT = 'Ctrl+Alt+F12';
/** After the last member action ends, "someone is operating" stays on this long (the stop key's 5 s). */
export const OPERATING_LINGER_MS = 5_000;
/** 本機位址預設可碰: on, at "operate". */
const LOCAL_BY_DEFAULT: PlayLevel = 'operate';

export interface PlayTab {
  id: string;
  projectId: string;
  url: string;
  title: string;
  viewport: string | null;
  /** The member operating it now, or null. */
  operator: string | null;
  /** The boss took over: members wait until hand-back. */
  takenOver: boolean;
  /** Came back from the last run and is not loaded until the boss presses it. */
  waitingToLoad: boolean;
}

export interface GateInput {
  projectId: string;
  tabId: string;
  memberId: string;
  questId: string | null;
  turnId: string | null;
  tool: Exclude<PlayTool, 'play_tabs'>;
  /** For play_open: the address asked for; otherwise the tab's current address is used. */
  url?: string;
  around: Around;
}

/** `by`: who holds the tab (play_taken_over); `level`: what the member has here (play_level_too_low). */
export type GateAnswer = { ok: true } | { ok: false; code: GateCode; by?: string; level?: PlayLevel };

const ACTION_OF = {
  play_open: 'open', play_read: 'read', play_click: 'click', play_type: 'type', play_key: 'key', play_scroll: 'scroll',
  play_screenshot: 'screenshot', play_console: 'console', play_network: 'network', play_viewport: 'viewport', play_script: 'script',
} as const;

export class PlayDesk {
  #db: DatabaseSync;
  #passes: WindowPasses;
  #log: PlayLog;
  #clock: () => number;
  #tabs = new Map<string, PlayTab>();
  #lastActed = new Map<string, number>();
  /** tab id → the member who last acted there and their quest (kept past the operator hold, for stop). */
  #lastMember = new Map<string, { memberId: string; questId: string | null }>();
  /** tab id → the window found payment or account fields on the page now; cleared when the page moves. */
  #sensitiveFields = new Set<string>();
  /** Tabs whose page asked for HTTP sign-in in the background with no member ever on them. */
  #siteSignIn = new Set<string>();
  /** member id → the quest whose stop the member has not been told about yet. */
  #stopped = new Map<string, string | null>();

  /** tab id → member actions under way there (started, not yet finished). */
  #running = new Map<string, number>();
  #operating = false;
  #linger: ReturnType<typeof setTimeout> | null = null;
  #onOperating: ((operating: boolean) => void) | undefined;
  #lingerMs: number;

  /**
   * `onOperating` is told when "a member is operating the play window" turns on (at the first action) and off (5 s
   * after the last one ended): main registers the stop key only in between.
   */
  constructor(db: DatabaseSync, passes: WindowPasses, log: PlayLog, clock: () => number = Date.now, options: { onOperating?: (operating: boolean) => void; lingerMs?: number } = {}) {
    this.#db = db;
    this.#passes = passes;
    this.#log = log;
    this.#clock = clock;
    this.#onOperating = options.onOperating;
    this.#lingerMs = options.lingerMs ?? OPERATING_LINGER_MS;
    // Tabs still open when LUDYN closed come back, not loaded (no external site is reached just by starting LUDYN).
    for (const row of db.prepare('SELECT * FROM play_tabs WHERE closed_at IS NULL ORDER BY created_at, rowid').all() as Record<string, unknown>[]) {
      const tab: PlayTab = { id: row['id'] as string, projectId: row['project_id'] as string, url: row['url'] as string, title: row['title'] as string, viewport: row['viewport'] as string | null, operator: null, takenOver: false, waitingToLoad: true };
      this.#tabs.set(tab.id, tab);
    }
  }

  #now(): string {
    return new Date(this.#clock()).toISOString();
  }

  tabs(projectId: string): PlayTab[] {
    this.#expireOperators();
    return [...this.#tabs.values()].filter((tab) => tab.projectId === projectId).map((tab) => ({ ...tab }));
  }

  /** Every open play tab of every project (core's own lookups: which project a tab is in). */
  allTabs(): PlayTab[] {
    return [...this.#tabs.values()].map((tab) => ({ ...tab }));
  }

  tab(projectId: string, tabId: string): PlayTab | undefined {
    const tab = this.#tabs.get(tabId);
    return tab && tab.projectId === projectId ? { ...tab } : undefined;
  }

  openTab(projectId: string, url = 'about:blank'): PlayTab {
    const tab: PlayTab = { id: newId('tab'), projectId, url, title: '', viewport: null, operator: null, takenOver: false, waitingToLoad: false };
    this.#db.prepare('INSERT INTO play_tabs (id, project_id, url, title, created_at) VALUES (?, ?, ?, ?, ?)').run(tab.id, projectId, url, '', this.#now());
    this.#tabs.set(tab.id, tab);
    return { ...tab };
  }

  closeTab(projectId: string, tabId: string): void {
    const tab = this.#tabs.get(tabId);
    if (!tab || tab.projectId !== projectId) return;
    this.#tabs.delete(tabId);
    this.#siteSignIn.delete(tabId);
    this.#db.prepare('UPDATE play_tabs SET closed_at = ? WHERE id = ?').run(this.#now(), tabId);
  }

  /**
   * A play tab no member has acted on whose page asks for HTTP sign-in in the background (main cancelled it: nobody
   * is holding the tab) shows "這個網站要登入" on the tab, with nobody's name, so the boss can sign in themself. Nothing is
   * sent for them. It goes with another address, the boss taking the tab, or closing it.
   */
  siteAsksSignIn(tabId: string): void {
    if (this.#tabs.has(tabId)) this.#siteSignIn.add(tabId);
  }

  siteSignInAsked(tabId: string): boolean {
    return this.#siteSignIn.has(tabId);
  }

  /** The window part reports where the page is now (after a navigation it allowed) and its title. */
  pageAt(tabId: string, url: string, title: string): void {
    const tab = this.#tabs.get(tabId);
    if (!tab) return;
    // Another address: the sign-in line was about the page before (a title change alone keeps it).
    if (tab.url !== url) this.#siteSignIn.delete(tabId);
    tab.url = url;
    tab.title = title;
    tab.waitingToLoad = false;
    this.#sensitiveFields.delete(tabId);
    this.#db.prepare('UPDATE play_tabs SET url = ?, title = ? WHERE id = ?').run(url, title, tabId);
  }

  /** The same page under another address (kept, not loaded). */
  readdress(tabId: string, url: string): void {
    const tab = this.#tabs.get(tabId);
    if (!tab) return;
    tab.url = url;
    this.#db.prepare('UPDATE play_tabs SET url = ? WHERE id = ?').run(url, tabId);
  }

  #expireOperators(): void {
    const now = this.#clock();
    for (const tab of this.#tabs.values()) {
      if (tab.operator && now - (this.#lastActed.get(tab.id) ?? 0) >= OPERATOR_HOLD_MS) tab.operator = null;
    }
  }

  /**
   * Whether a member's tool call may go to the page now. Answers with the first reason it may not, logs refusals (an
   * action row with that result), and on success makes the member the tab's operator. Being told about a stop clears
   * it: the member's next call is judged afresh (external sites then need a new window pass).
   */
  gate(input: GateInput): GateAnswer {
    this.#expireOperators();
    const tab = this.#tabs.get(input.tabId);
    const logged = (result: 'refused' | 'blocked' | 'taken_over' | 'stopped', code: GateCode, by?: string): GateAnswer => {
      this.#log.record({ projectId: input.projectId, tabId: tab ? tab.id : null, memberId: input.memberId, questId: input.questId, turnId: input.turnId, action: ACTION_OF[input.tool], url: input.url ?? tab?.url ?? '', result, reason: code });
      return by ? { ok: false, code, by } : { ok: false, code };
    };
    if (!tab || tab.projectId !== input.projectId) return logged('refused', 'play_tab_not_found');
    if (this.#stopped.has(input.memberId)) {
      this.#stopped.delete(input.memberId);
      return logged('stopped', 'play_stopped');
    }
    if (tab.takenOver) return logged('taken_over', 'play_taken_over', 'boss');
    if (tab.operator && tab.operator !== input.memberId) return logged('taken_over', 'play_taken_over', tab.operator);
    const address = input.tool === 'play_open' && input.url ? input.url : tab.url;
    const place = classify(address, input.around);
    if (input.tool === 'play_script' && place.kind !== 'local' && place.kind !== 'project-file') return logged('refused', 'play_script_not_local');
    const fence = { place, allowed: this.#passes.allowed(input.projectId), localByDefault: LOCAL_BY_DEFAULT, passes: this.#passes.grantedFor(input.memberId) };
    const verdict = mayUse(input.tool, fence);
    if (!verdict.ok) {
      if (verdict.reason === 'blocked') return logged('blocked', 'play_address_blocked');
      if (verdict.reason === 'pass_needed') return logged('blocked', 'play_pass_needed');
      const have = levelAt(fence);
      logged('refused', 'play_level_too_low');
      return 'level' in have ? { ok: false, code: 'play_level_too_low', level: have.level } : { ok: false, code: 'play_level_too_low' };
    }
    tab.operator = input.memberId;
    this.#lastActed.set(tab.id, this.#clock());
    this.#lastMember.set(tab.id, { memberId: input.memberId, questId: input.questId });
    return { ok: true };
  }

  /**
   * The highest level a member has at a tab's current address (play_tabs and play_open answer with it), or null when
   * they have none there (the address is blocked or needs a window pass). Not a gate: nothing is logged.
   */
  levelFor(projectId: string, tabId: string, memberId: string, around: Around): PlayLevel | null {
    const tab = this.#tabs.get(tabId);
    if (!tab || tab.projectId !== projectId) return null;
    const have = levelAt({ place: classify(tab.url, around), allowed: this.#passes.allowed(projectId), localByDefault: LOCAL_BY_DEFAULT, passes: this.#passes.grantedFor(memberId) });
    return 'level' in have ? have.level : null;
  }

  /**
   * main's second check before a play tab's page goes somewhere (requests, redirects, the page's own moves): the
   * address must not be blocked, and must be local or the project folder (the allowed list, local by default) or a site
   * some granted window pass of this project covers. Whose pass does not matter here: the page itself is moving, not a
   * member's tool call (those are judged by gate()).
   */
  pageMayGo(projectId: string, tabId: string, url: string, around: Around): boolean {
    const tab = this.#tabs.get(tabId);
    if (!tab || tab.projectId !== projectId) return false;
    return 'level' in levelAt({ place: classify(url, around), allowed: this.#passes.allowed(projectId), localByDefault: LOCAL_BY_DEFAULT, passes: this.#passes.grantedIn(projectId) });
  }

  /** The window part found (or no longer finds) payment or account fields on a tab's page. */
  fieldsSensitive(tabId: string, found: boolean): void {
    if (!this.#tabs.has(tabId)) return;
    if (found) this.#sensitiveFields.add(tabId);
    else this.#sensitiveFields.delete(tabId);
  }

  /**
   * Whether a tab's page counts as a payment or account page now: the window found such fields, the path names one, or
   * the boss marked the site heavy on the allowed list. Every operating action there needs a heavy slip.
   */
  sensitive(projectId: string, tabId: string, around: Around): boolean {
    const tab = this.#tabs.get(tabId);
    if (!tab || tab.projectId !== projectId) return false;
    if (this.#sensitiveFields.has(tabId) || sensitivePath(tab.url)) return true;
    const place = classify(tab.url, around);
    return 'origin' in place && this.#passes.allowed(projectId).some((site) => site.heavy && site.origin === place.origin);
  }

  /** Whether a member is operating the play window now (an action under way, or ended less than 5 s ago). */
  operating(): boolean {
    return this.#operating;
  }

  /** A member's action that passed the gate is under way (waiting for a heavy slip counts: it is queued). */
  started(tabId: string): void {
    this.#running.set(tabId, (this.#running.get(tabId) ?? 0) + 1);
    if (this.#linger) clearTimeout(this.#linger);
    this.#linger = null;
    if (!this.#operating) {
      this.#operating = true;
      this.#onOperating?.(true);
    }
  }

  /** That action ended, however it ended. Once none is under way, "operating" goes off after the linger. */
  finished(tabId: string): void {
    const left = (this.#running.get(tabId) ?? 0) - 1;
    if (left > 0) this.#running.set(tabId, left);
    else this.#running.delete(tabId);
    if (this.#running.size > 0 || !this.#operating || this.#linger) return;
    this.#linger = setTimeout(() => {
      // started() cancels this timer, so when it fires nothing is under way.
      this.#linger = null;
      this.#operating = false;
      this.#onOperating?.(false);
    }, this.#lingerMs);
    this.#linger.unref?.();
  }

  /** The member's action finished: they stay the operator for OPERATOR_HOLD_MS from now. */
  acted(tabId: string): void {
    if (this.#tabs.has(tabId)) this.#lastActed.set(tabId, this.#clock());
  }

  /** The boss's input was noticed in the page (play-window.ts decides how): members wait until hand-back. */
  takeOver(projectId: string, tabId: string): void {
    const tab = this.#tabs.get(tabId);
    if (!tab || tab.projectId !== projectId || tab.takenOver) return;
    tab.takenOver = true;
    tab.operator = null;
    // The boss is on the tab now: signing in is in their hands (the dialog asks while they hold it).
    this.#siteSignIn.delete(tabId);
    this.#log.record({ projectId, tabId, memberId: null, action: 'take-over', url: tab.url, result: 'ok' });
  }

  handBack(projectId: string, tabId: string): void {
    const tab = this.#tabs.get(tabId);
    if (!tab || tab.projectId !== projectId || !tab.takenOver) return;
    tab.takenOver = false;
    this.#log.record({ projectId, tabId, memberId: null, action: 'hand-back', url: tab.url, result: 'ok' });
  }

  /** A project was removed: its tabs are no longer known here (their rows went with the project). */
  forgetProject(projectId: string): void {
    for (const [tabId, tab] of [...this.#tabs]) {
      if (tab.projectId !== projectId) continue;
      this.#tabs.delete(tabId);
      this.#sensitiveFields.delete(tabId);
      this.#siteSignIn.delete(tabId);
      this.#lastMember.delete(tabId);
    }
  }

  /** The member who last acted on a tab (who gets the sign-in line), if any. */
  lastMemberOf(tabId: string): string | null {
    return this.#lastMember.get(tabId)?.memberId ?? null;
  }

  /**
   * The boss pressed stop on a tab: the member who last acted in it loses the tab, every window pass of their
   * quest is taken back, and their next call answers play_stopped. Returns how many passes ended.
   */
  stop(projectId: string, tabId: string, member: { memberId: string; questId: string | null } | null): number {
    const tab = this.#tabs.get(tabId);
    if (!tab || tab.projectId !== projectId) return 0;
    const who = member ?? this.#lastMember.get(tabId) ?? null;
    tab.operator = null;
    this.#log.record({ projectId, tabId, memberId: null, action: 'stop', url: tab.url, result: 'ok', target: who?.memberId ?? '' });
    if (!who) return 0;
    this.#stopped.set(who.memberId, who.questId);
    return this.#passes.revokeOnStop(who.memberId, who.questId);
  }
}

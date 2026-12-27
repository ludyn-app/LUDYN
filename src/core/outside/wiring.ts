import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { CliId, CliInfo, Language, MemberNow, Session, SessionUsage, SheetTurn } from '../../shared/api-types.ts';
import { ApiError, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import type { Bench } from '../knowledge/bench.ts';
import type { MemberStore } from '../members/member-store.ts';
import type { ProjectStore } from '../projects/project-store.ts';
import type { RoleStore } from '../roles/role-store.ts';
import type { SessionManager } from '../sessions/session-manager.ts';
import type { SettingsStore } from '../settings/settings-store.ts';
import type { SignalKind, StatusTracker } from '../status/status-tracker.ts';
import type { Teamwork } from '../teamwork/teamwork.ts';
import type { Worksheet } from '../worksheet/worksheet.ts';
import type { Confinement } from './confine.ts';
import { folderProblem, type FolderProblem } from './folder.ts';
import { Outside, OUTSIDE_CLIS } from './outside.ts';
import { cliVersion, NEEDED_VERSION, newEnough } from './version.ts';

// The member outside every project, put together from core's parts.

const FOLDER_NAME: Record<Language, string> = { 'zh-TW': '專案以外', en: 'Outside projects' };
const FOLDER_SETTING = 'outside.folder';

export interface OutsideParts {
  db: DatabaseSync;
  home: string;
  documents: string | undefined;
  env: NodeJS.ProcessEnv;
  events: EventHub;
  members: MemberStore;
  roles: RoleStore;
  projects: ProjectStore;
  settings: SettingsStore;
  sessions: SessionManager;
  tracker: StatusTracker;
  worksheet: Worksheet;
  bench: Bench;
  teamwork: Teamwork;
}

/** What her column shows. */
export interface OutsideView {
  id: string | null;
  name: string;
  roleId: string;
  cli: CliId;
  /** The sign-in her CLI uses; '': the one chosen for LUDYN. */
  signIn: string;
  now: MemberNow | null;
  session: Session | null;
  usage: SessionUsage | null;
  folder: string;
  /** Why she may not work in that folder (a project was added there since), or null. */
  folderProblem: FolderProblem | null;
  clis: Array<CliInfo & { canPick: boolean }>;
  turns: SheetTurn[];
  cards: ReturnType<Outside['cards']>;
  /** What the user said that never reached her, for the box; null when nothing. */
  unsent: string | null;
}

export type OutsideWiring = ReturnType<typeof wireOutside>;

export function wireOutside(parts: OutsideParts) {
  const { db, events, members, roles, projects, settings, sessions, tracker, worksheet, bench, teamwork } = parts;
  const userHome = parts.env['USERPROFILE'] ?? os.homedir();
  /** Where the folder's default name follows the language her window speaks; kept once she has started there. */
  let language: Language = 'zh-TW';
  /** What she was started with, until her first turn begins: if it never does, the words go back to the box. */
  let first: { text: string } | null = null;
  let unsent: string | null = null;
  /** The folder her running CLI was started in, whatever the setting says since. */
  let startedIn: string | null = null;
  const changed = () => events.publish('outside.changed', members.outside()?.id ?? 'outside', null);

  const folder = () => {
    const chosen = settings.value<string>(FOLDER_SETTING).trim();
    return chosen !== '' ? chosen : path.join(parts.documents ?? path.join(userHome, 'Documents'), 'LUDYN', FOLDER_NAME[language]);
  };
  /** Conversations belong to the folder and the instructions they began with: after those change, the next one is new. */
  const newConversation = () => {
    const id = members.outside()?.id;
    if (id) db.prepare('UPDATE sessions SET conversation_id = NULL WHERE member_id = ?').run(id);
  };
  const setFolder = (value: string) => void settings.update({ scope: 'global' }, { [FOLDER_SETTING]: value });
  const projectFolders = () => projects.list().map((project) => project.folderPath);
  const problemOf = (value: string) =>
    folderProblem(value, {
      projectFolders: projectFolders(),
      home: userHome,
      cliSettings: [path.join(userHome, '.claude'), ...(parts.env['CLAUDE_CONFIG_DIR'] ? [parts.env['CLAUDE_CONFIG_DIR']] : [])],
      ludynHome: parts.home,
      ...(parts.documents ? { documents: parts.documents } : {}),
    });

  const outside = new Outside({
    db,
    row: () => members.outside(),
    create: (input) => members.createOutside(input),
    setRole: (roleId, name) => {
      const id = members.outside()?.id;
      members.setOutsideRole(roleId, name);
      // Claude Code keeps the instructions a conversation began with, so the next thing said begins another.
      const running = id ? sessions.runningFor(id) : undefined;
      if (running) sessions.end(running.row.id);
      newConversation();
    },
    roleName: (roleId, lang) => {
      const role = roles.get(roleId, lang);
      return role.memberName ?? role.title;
    },
    projects: () => projects.list().map((project) => ({ id: project.id, name: project.name, folderPath: project.folderPath })),
    membersOf: (projectId) => members.rowsOf(projectId).map((row) => ({ id: row.id, name: row.name, roleId: row.role_id })),
    now: (memberId) => tracker.get(memberId),
    sessionId: () => {
      const id = members.outside()?.id;
      return (id && sessions.runningFor(id)?.row.id) || null;
    },
    openTurn: (memberId) => worksheet.openTurnOf(memberId),
    asking: (memberId) => tracker.signal(memberId, 'needs-answer'),
    goingOn: (memberId) => tracker.signal(memberId, 'activity'),
    endSession: () => {
      const id = members.outside()?.id;
      const running = id ? sessions.runningFor(id) : undefined;
      if (running) sessions.end(running.row.id);
    },
    jot: (projectId, pileName, text, memberId) => {
      const pile = bench.pileNamed(projectId, pileName) ?? bench.createPile(projectId, { name: pileName });
      return bench.createScrap(projectId, { pileId: pile.id, body: text }, { kind: 'member', id: memberId }, { kind: 'member', ref: memberId });
    },
    takeBackJot: (scrapId) => bench.withdraw(scrapId),
    assign: (memberId, input) => teamwork.assign(memberId, input),
    language: () => {
      const id = members.outside()?.id;
      return (id && sessions.languageOf(id) === 'en') || language === 'en' ? 'en' : 'zh-TW';
    },
    folder,
    setFolder: (value) => {
      setFolder(value);
      newConversation();
    },
    folderProblem: problemOf,
    workingIn: () => startedIn ?? folder(),
    forget: (memberId) => {
      first = unsent = null;
      sessions.discardMember(memberId);
      db.prepare('DELETE FROM sheet_items WHERE member_id = ?').run(memberId);
      db.prepare('DELETE FROM sheet_turns WHERE member_id = ?').run(memberId);
      db.prepare('DELETE FROM sessions WHERE member_id = ?').run(memberId);
    },
    changed,
    draftsChanged: (projectId) => events.publish('quest-drafts.changed', projectId, { projectId }),
  });

  events.subscribe((event) => {
    if (event.topic === 'project.created' || event.topic === 'project.updated' || event.topic === 'project.removed') outside.projectsChanged();
    // Her folder changed by another way than her own page (the settings file, an import): she stops all the same.
    if (event.topic === 'settings.changed' && startedIn !== null && folder() !== startedIn) {
      startedIn = null;
      outside.stop();
      newConversation();
    }
    if (event.topic === 'sheet.changed' && outside.isOutside(event.id)) changed();
  });

  return {
    outside,

    /** Her folder and what keeps her there, asked when her CLI is about to start; a reason not to is thrown. */
    start(cli: CliId, executable: string, env: NodeJS.ProcessEnv): Confinement {
      if (!OUTSIDE_CLIS.includes(cli)) throw unprocessable('outside_cli_not_possible', 'LUDYN cannot keep project files out of reach in this CLI yet.');
      const version = cliVersion(executable, env);
      if (!newEnough(version)) throw new ApiError(422, 'outside_cli_too_old', `Claude Code ${NEEDED_VERSION} or newer is needed to keep her out of the projects' files.`, { found: version ?? '', needed: NEEDED_VERSION });
      const where = folder();
      const problem = problemOf(where);
      if (problem) throw new ApiError(422, 'outside_folder_not_allowed', 'She cannot work in this folder.', { problem });
      mkdirSync(where, { recursive: true });
      // Once more, now that it is there: what it is made under may be a link.
      const now = problemOf(where);
      if (now) throw new ApiError(422, 'outside_folder_not_allowed', 'She cannot work in this folder.', { problem: now });
      if (settings.value<string>(FOLDER_SETTING).trim() === '') setFolder(where);
      startedIn = where;
      return { folder: where, projectFolders: projectFolders() };
    },

    /** What her CLI reported: a turn beginning or ending, or her conversation ending, closes what was allowed. */
    reported(memberId: string, kind: SignalKind | null): void {
      if (!outside.isOutside(memberId)) return;
      // It reports: it has begun.
      if (kind !== null) first = null;
      if (kind === null && first) {
        // Ended before anything began (not trusted, not signed in, gone at once).
        unsent = first.text;
        first = null;
        changed();
      }
      if (outside.isOutside(memberId) && (kind === null || kind === 'turn-started' || kind === 'turn-finished')) outside.close();
    },

    nowChanged(memberId: string): void {
      if (outside.isOutside(memberId)) changed();
    },

    view(asked: Language): OutsideView {
      language = asked;
      const who = outside.who(asked);
      const row = who.id ? members.outside() : undefined;
      const latest = row ? members.sessionOf(row.id) : null;
      return {
        ...who,
        signIn: row?.sign_in ?? '',
        now: row ? tracker.get(row.id) : null,
        session: latest,
        usage: row ? members.usageOf(row.id) : null,
        folder: folder(),
        folderProblem: problemOf(folder()),
        clis: sessions.clis().map((cli) => ({ ...cli, canPick: OUTSIDE_CLIS.includes(cli.id) })),
        turns: row ? worksheet.turnsOf(row.id, 50) : [],
        cards: outside.cards(),
        unsent,
      };
    },

    /**
     * Something the user says to her. Her CLI starts with it when it is not running (a new conversation, or the one
     * before); nothing else ever starts it. `taken` is false when that CLI could not be given it on its command line:
     * it has started, and the words stay in the box.
     */
    say(text: string, asked: Language): { taken: boolean } {
      language = asked;
      const message = text.trim();
      if (message === '') throw unprocessable('empty_message', 'A message needs text.');
      const row = outside.ensure(asked);
      const running = sessions.runningFor(row.id);
      if (running) {
        // Started with the user's words and nothing begun yet: it may be asking something (whether to trust the folder), and
        // what is typed there now would answer that.
        if (first) throw new ApiError(409, 'outside_not_begun', 'Her CLI has not begun yet; it may be asking something in its terminal.');
        if (!tracker.canTake(row.id)) throw new ApiError(409, 'member_working', 'She is in the middle of a turn.');
        sessions.deliver(row.id, message, []);
        return { taken: true };
      }
      // Only a conversation something was said in can be gone on with: the ID is kept when the CLI is started, before there is one.
      const id = members.conversationOf(row.id);
      const resume = id !== null && db.prepare('SELECT 1 FROM sheet_turns t JOIN sessions s ON s.id = t.session_id WHERE s.member_id = ? AND s.conversation_id = ? LIMIT 1').get(row.id, id) !== undefined;
      const started = sessions.start(row.id, { mode: resume ? 'resume' : 'fresh', firstMessage: message, language: asked }) as Session & { firstMessageTaken?: boolean };
      const taken = started.firstMessageTaken === true;
      unsent = null;
      first = taken ? { text: message } : null;
      changed();
      return { taken };
    },
  };
}

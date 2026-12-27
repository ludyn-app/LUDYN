import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { keepLast, readSizes, TERMINAL_SIZE, withSize, type SizeFrom } from '../../shared/terminal-sizes.ts';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { placesIn, type ProfilePlaces } from '../config.ts';
import { DEV_BUILD } from '../dev-build.ts';
import type { CliId, CliInfo, Session, TerminalServerMessage } from '../../shared/api-types.ts';
import { startChoice, type ModelName } from '../../shared/model-catalog.ts';
import type { CliAdapter } from '../adapters/adapter.ts';
import { AgySeats } from '../adapters/agy-tools-relay.ts';
import { startedBy } from '../adapters/caller-program.ts';
import { unauthorized } from '../http/guards.ts';
import { cliVersion } from '../outside/version.ts';
import { findGitBash,readStatusLineSettings } from '../adapters/claude-statusline.ts';
import { CliExtras } from '../cli-import/cli-extras.ts';
import { findCodexSessionFile, readTail } from '../usage/codex-session-file.ts';
import { fromAgyStatus, fromClaudeStatus, fromCodexSessionFile } from '../usage/parse.ts';
import type { Confinement } from '../outside/confine.ts';
import type { UsageBoard } from '../usage/usage-board.ts';
import type { HookOutput, Worksheet } from '../worksheet/worksheet.ts';
import { ludynToolRefused } from '../adapters/claude-code.ts';
import { CODEX_HOOKS_FILE } from '../adapters/codex-hooks.ts';
import { describeCli, measureStartCommand, resolveCli, startCommand, StartCommandTooLong } from '../adapters/locate.ts';
import { ApiError, conflict, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';
import type { MemberStore } from '../members/member-store.ts';
import { buildInstructions } from '../roles/instructions.ts';
import { ScreenText } from '../terminal/screen-text.ts';
import { parseLanguage, type RoleStore } from '../roles/role-store.ts';
import type { SettingsStore } from '../settings/settings-store.ts';
import type { SignalKind, StatusTracker } from '../status/status-tracker.ts';
import type { TerminalHost, TerminalProcess } from '../terminal/host.ts';
import type { SessionRow, SessionStore } from './session-store.ts';

/** How much terminal output is kept per session (characters). */
const SCROLLBACK_LIMIT = 1_000_000;
/** State is saved at least every 10 seconds. */
export const SAVE_INTERVAL_MS = 10_000;
const KILL_GRACE_MS = 3000;
/** How long after a ring we wait for the "turn finished" call before reading it as a question. */
const RING_WAIT_MS = 1200;
// Pressing Enter for a pasted message. A CLI needs a moment to take a paste in, so Enter
// waits until the CLI has shown the paste and its screen has been still for a moment.
// That is not always enough: measured with Claude Code 2.1.325, after a paste that names a
// picture file it ignored Enter both 250 ms and about 500 ms later, with a still screen, and
// the message sat unsent in its prompt (Enter pressed a minute later did send it). So for a
// CLI that reports its turn starts, Enter is pressed again while no start has been reported.
/** How long to wait for a "turn started" before pressing Enter again, and how many times. */
const RESUBMIT_EVERY_MS = 1500;
const RESUBMIT_TRIES = 4;
/** Never sooner than this after the paste. */
const SUBMIT_AFTER_PASTE_MS = 250;
/** The screen counts as still after this long without output. */
const SUBMIT_AFTER_STILL_MS = 300;
/** Enter is pressed by now even if the screen never showed anything or never got still. */
const SUBMIT_AT_LATEST_MS = 4000;
const SUBMIT_CHECK_EVERY_MS = 50;
/** How long what LUDYN delivered is remembered, to tell it from the boss's words when the prompt hook carries it back. */
const DELIVERED_KEPT_MS = 10 * 60_000;
/**
 * How long a line typed in LUDYN's terminal and a prompt the hook carried wait for each other: a line typed during a
 * turn is queued by the CLI and submitted, and its hook sent, only when the turn ends.
 */
const PAIR_MS = 10 * 60_000;
/** What a CLI writes into a prompt for a picture or a long paste: not the boss's words, left out when lines are paired. */
const PROMPT_MARKERS = /\[(?:Image|Pasted text)[^\]]*\]/giu;

const CLI_PATH_SETTING = { 'claude-code': 'cli.claudeCodePath', codex: 'cli.codexPath', antigravity: 'cli.antigravityPath' } as const;
export const CLI_MODEL_SETTING = { 'claude-code': 'cli.claudeCodeModel', codex: 'cli.codexModel', antigravity: 'cli.antigravityModel' } as const;


export interface TerminalSink {
  send(message: TerminalServerMessage): void;
}

interface LiveSession {
  row: SessionRow;
  /** Bytes typed into the terminal, counted only for the smokes. */
  inputBytes: number;
  process: TerminalProcess;
  adapter: CliAdapter;
  /** The last status line report (Antigravity CLI), for the usage view. */
  lastStatus?: Record<string, unknown>;
  /** The state of that report, to tell a change. */
  statusState?: string | null;
  onList: boolean;
  signalToken: string;
  /** The language this member was told to reply in (what LUDYN says to it in this session, too). */
  language: string;
  /** Opens only this session's status endpoint. */
  statusToken: string;
  /** Opens only this session's asks endpoint. */
  answerToken: string;
  /** Opens only LUDYN's tools as this member (agy's relay). */
  toolsToken: string;
  /** Its tool server has spoken to LUDYN in this session. */
  toolsConnected: boolean;
  /** This session's seat file, if it has one: the process ID it was written for and the code that is good now. */
  seat: { pid: number; code: string } | null;
  /** What the terminal shows, as text (for the last lines on the desk). */
  screen: ScreenText;
  scrollback: string;
  /** The sizes the terminal had while that was printed. */
  sizes: SizeFrom[];
  unsaved: boolean;
  sinks: Set<TerminalSink>;
  finishedSignalAt: number;
  /** When the program last printed anything. */
  lastOutputAt: number;
  /** When the CLI last reported anything through its hooks. */
  lastSignalAt: number;
  /** When the user last typed something (not a control sequence) into this terminal. */
  lastTypedAt: number;
  ringTimer: ReturnType<typeof setTimeout> | null;
  killTimer: ReturnType<typeof setTimeout> | null;
  /** Its first words go on its command line, not into its terminal (see SessionManager.opensWithWords). */
  opensWithWords: boolean;
  /** These words as its command line can carry them (as they are, or on one line); null: it cannot. */
  carries(words: string): string | null;
  /** Words that it could not, kept so that the same ones are not tried again and again. */
  heldWords: string | null;
  /** It was given its first words that way: what comes next waits for the end of that turn. */
  gotWords: boolean;
  /** The program asked for pasted text to be marked (bracketed paste mode). */
  marksPastes: boolean;
  /** A message is being put in and not submitted yet; others wait their turn (one after another). */
  delivering: boolean;
  waitingDeliveries: Array<() => void>;
  /** The model its command line named, until the CLI's first report says which version that is. */
  startedModel: string | null;
  /** The CLI is past the questions it asks at its start, as far as it can tell LUDYN (CliAdapter.reportsAtPrompt). */
  begun: boolean;
  /** What LUDYN put into the terminal lately (spaces and marks out): a prompt that is one of these is not the boss's words. */
  delivered: Array<{ words: string; at: number }>;
  /** The line the user is typing in LUDYN's terminal, as best LUDYN can tell, and whether a paste is open. */
  typedLine: string;
  inPaste: boolean;
  /**
   * The CLI's prompt hook reports what is submitted (Claude Code; Codex with LUDYN's hooks file, or any CLI once a
   * prompt came): then a line counts as the boss's only when the hook and LUDYN's own terminal both saw it.
   */
  promptHook: boolean;
  /** Lines typed in LUDYN's terminal, and prompts the hook carried, each waiting a while for the other (spaces and marks out). */
  typedWaiting: Array<{ text: string; words: string; at: number }>;
  promptsWaiting: Array<{ words: string; at: number }>;
}

import { inputLog, type InputLog } from '../input-log.ts';
import { plain } from '../knowledge/boss-words.ts';
import { reflogMarker } from '../version-control/origins.ts';

export interface SessionManagerOptions {
  /** LUDYN's home folder (core/config.ts). */
  home: string;
  host: TerminalHost;
  adapters: Record<CliId, CliAdapter>;
  /** The environment CLIs are searched in and started with. */
  env: NodeJS.ProcessEnv;
  store: SessionStore;
  members: MemberStore;
  roles: RoleStore;
  settings: SettingsStore;
  status: StatusTracker;
  events: EventHub;
  /** `env` as a sign-in needs it (sign-ins/sign-ins.ts): to read what a CLI left there. */
  signInEnv(cli: CliId, signIn: string): NodeJS.ProcessEnv;
  /** Which sign-in a start uses and its environment; throws when the CLI may not start (nobody is signed in to LUDYN's own). */
  enter(member: { id: string; name: string; cli: CliId; signIn: string }): { signIn: string; env: NodeJS.ProcessEnv };
  /** Resolves a project's folder; undefined when the project does not exist. */
  projectFolder(projectId: string): string | undefined;
  /** The file that gives LUDYN's tools to a CLI without them (ProjectFiles.toolsFile). */
  toolsFile?(projectId: string): { since: number } | 'unasked' | null;
  /** What a member of the project is told about the human team at start-up. */
  teamBrief?(projectId: string, memberId: string): string;
  /** How to use the game engine, for a member who was given it; '' for everyone else. */
  engineBrief?(memberId: string): string;
  /** Lessons from the Shelf for this member (opening brief). */
  knowledgeBrief?(memberId: string, count?: boolean): string;
  /** Those lessons with one 動手前 pitfall less at a time until `fits`, and kept so; false when leaving them all out does
   * not help. */
  fitKnowledgeBrief?(memberId: string, fits: (knowledge: string) => boolean): boolean;
  /** Model, effort, context and limits as the CLIs report them. */
  usage?: UsageBoard;
  /** Turns, commands, changes and the cards the user answers. */
  worksheet?: Worksheet;
  /** A hook named the file the CLI writes this conversation to (conversation/conversations.ts). */
  recordNamed?(conversationId: string, file: string): void;
  /**
   * The member outside every project: the folder she works in and what keeps her there, for the CLI found at
   * `executable`. Throws when she may not be started (that CLI, its version, the folder).
   */
  /** Folders besides the project's that a member works in (a quest's own branch). */
  extraFolders?(memberId: string): string[];
  /** Folders outside the project that its members read but do not change (places.ts). */
  readFolders?(projectId: string): string[];
  outsideStart?(cli: CliId, executable: string, env: NodeJS.ProcessEnv): Confinement;
  /** A CLI reported something, or (null) its conversation ended. */
  onReport?(memberId: string, kind: SignalKind | null): void;
  /** A member's CLI is past the questions it asks at its start (CliAdapter.reportsAtPrompt). */
  onBegun?(memberId: string): void;
  /** What LUDYN has waiting for a member's terminal, the next of it; `given` once a start took it along. */
  waitingWords?(memberId: string): { text: string; given(): void } | null;
  /** Everything LUDYN has waiting for a member's terminal, as one text; `given` once a start took it along. */
  queuedWords?(memberId: string): { text: string; given(): void } | null;
  /** The project has a team of people that this LUDYN is on. */
  inTeam?(projectId: string): boolean;
  /** What Claude Code's model names stand for, as members reported (models/model-names.ts). */
  modelNames?(): ModelName[];
  /** Puts the user's name where LUDYN's words have its mark (shared/user-name.ts). */
  named?(text: string, language: string): string;
  /** A Claude Code started with `model` runs the version `name`. */
  modelReported?(model: string, name: string): void;
  /**
   * What the boss said in a member's terminal: the prompt a CLI's hook carries, unless LUDYN put it there, or the line
   * LUDYN's terminal saw the user type before Enter.
   */
  bossSaid?(memberId: string, source: 'prompt' | 'typed', text: string): void;
  /**
   * Priority 8: what to add to the environment of a member's CLI as it starts, so that it keeps a copy of what it sends
   * (only for the one member whose copy is kept), and what to delete when the member goes.
   */
  sentCopies?: {
    launchEnv(memberId: string, sessionId: string, cli: CliId, projectFolder: string | undefined): Record<string, string>;
    forget(memberId: string): void;
  };
}

/**
 * Claude Code's statusLine may report the turn's last numbers a moment after the Stop hook (it is debounced 300 ms,
 * statusline docs): a finished turn is counted this long after its signal.
 */
const TURN_COST_SETTLE_MS = 1500;

function size(input: unknown, kind: keyof typeof TERMINAL_SIZE): number {
  const [minimum, maximum, fallback] = TERMINAL_SIZE[kind];
  if (input === undefined) return fallback;
  if (typeof input !== 'number' || !Number.isInteger(input) || input < minimum || input > maximum) {
    throw unprocessable('invalid_terminal_size', `${kind} must be an integer from ${minimum} to ${maximum}.`);
  }
  return input;
}

/** A short digest of a brief; '' stays '' (no brief is not the same as an unknown one, but both need no notice). */
function digestOf(brief: string): string {
  return createHash('sha256').update(brief).digest('hex').slice(0, 32);
}

function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

/**
 * A CLI started by LUDYN is a top-level program of its own. Variables that only make sense
 * inside the process that launched LUDYN are not passed on.
 */
export function terminalEnvironment(env: NodeJS.ProcessEnv, extra: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (/^(ELECTRON_|CLAUDECODE$|CLAUDE_CODE_|LUDYN_|NODE_OPTIONS$|NODE_CHANNEL_FD$)/.test(name)) continue;
    result[name] = value;
  }
  return { ...result, ...extra };
}

/** Starts CLIs for members, carries their terminal traffic and keeps what they printed. */
export class SessionManager {
  /** The skill cards a member carries, for its starting instructions (set by core once the cabinet exists). */
  skillCatalogOf: ((memberId: string) => Array<{ code: string; name: string; whenToUse: string }>) | null = null;
  #options: SessionManagerOptions;
  #live = new Map<string, LiveSession>();
  #baseUrl = '';
  #saveTimer: ReturnType<typeof setInterval>;
  #places: ProfilePlaces;
  #seats: AgySeats;

  #inputLog: InputLog;

  constructor(options: SessionManagerOptions) {
    this.#options = options;
    this.#inputLog = inputLog(options.home);
    this.#places = placesIn(options.home);
    this.#seats = new AgySeats(options.home);
    mkdirSync(this.#places.screensDir, { recursive: true });
    this.#saveTimer = setInterval(() => this.saveAll(), SAVE_INTERVAL_MS);
    this.#saveTimer.unref();
  }

  /** Known only once the API is listening. */
  setBaseUrl(baseUrl: string): void {
    this.#baseUrl = baseUrl;
  }

  #screenFile(sessionId: string): string {
    return this.#places.screenFile(sessionId);
  }

  #forgetScreen(sessionId: string): void {
    const file = this.#screenFile(sessionId);
    rmSync(file, { force: true });
    rmSync(`${file}.sizes`, { force: true });
  }

  #handoffDir(memberId: string): string {
    return this.#places.handoffDir(memberId);
  }

  #brief(projectId: string, memberId: string, count: boolean, knowledge = this.#options.knowledgeBrief?.(memberId, count) ?? ''): string {
    return [this.#options.teamBrief?.(projectId, memberId) ?? '', this.#options.engineBrief?.(memberId) ?? '', knowledge].filter((part) => part !== '').join('\n\n');
  }

  /**
   * Compares the brief each running conversation holds with the one LUDYN would give now and
   * tells the window when that changes. Nothing is typed into the member's terminal.
   */
  checkBriefs(): void {
    const { store, members } = this.#options;
    for (const live of this.#live.values()) {
      const member = members.find(live.row.member_id);
      if (!member || live.row.brief_digest === '') continue;
      const stale = digestOf(this.#brief(member.project_id, member.id, false)) !== live.row.brief_digest;
      if (stale === (live.row.brief_stale === 1)) continue;
      live.row.brief_stale = stale ? 1 : 0;
      store.setBriefStale(live.row.id, stale);
      members.announce(member.id);
    }
  }

  /**
   * For finding out why typed text did not arrive: only in a development build with the switch below, which the
   * smoke tests set. Normally nothing is counted and this answers null.
   */
  get #countsInput(): boolean {
    return DEV_BUILD && this.#options.env['LUDYN_COUNT_INPUT'] === '1';
  }

  inputCount(sessionId: string): number | null {
    return this.#countsInput ? (this.#live.get(sessionId)?.inputBytes ?? 0) : null;
  }

  clis(): CliInfo[] {
    return Object.values(this.#options.adapters).map((adapter) =>
      describeCli(adapter, this.#options.env, this.#options.settings.value<string>(CLI_PATH_SETTING[adapter.id])),
    );
  }

  /** How many members' CLIs are running now (asked before "Restart and update"). */
  runningCount(): number {
    return this.#live.size;
  }

  runningMembers(): string[] {
    return [...this.#live.values()].map((live) => live.row.member_id);
  }

  /** The language a running member replies in (zh-TW or en); undefined when it is not running. */
  languageOf(memberId: string): string | undefined {
    return this.runningFor(memberId)?.language;
  }

  runningFor(memberId: string): LiveSession | undefined {
    for (const live of this.#live.values()) {
      if (live.row.member_id === memberId) return live;
    }
    return undefined;
  }

  #envOf(cli: CliId, signIn: string): NodeJS.ProcessEnv {
    return this.#options.signInEnv(cli, signIn);
  }

  start(memberId: string, input: Record<string, unknown>, why: { lost?: boolean; again?: boolean } = {}): Session {
    const { store, members, roles, adapters, host, settings } = this.#options;
    const member = members.requireAny(memberId);
    const { env, signIn } = this.#options.enter({ id: memberId, name: member.name, cli: member.cli, signIn: member.sign_in });

    const asked = input['mode'] ?? 'fresh';
    if (asked !== 'fresh' && asked !== 'resume') {
      throw unprocessable('invalid_mode', 'mode must be "fresh" or "resume".');
    }
    // Another sign-in than last time, and no conversation of the member's under it: there is nothing to go on with.
    const mode = asked === 'resume' && input['pick'] !== true && store.changesSignIn(memberId) && store.lastConversationId(memberId) === null ? 'fresh' : asked;
    const columns = size(input['columns'], 'columns');
    const rows = size(input['rows'], 'rows');
    // What members reply in is a setting of its own; "interface" follows the interface language,
    // which the caller passes when that one follows the system.
    const replyLanguage = settings.value<string>('language.replies', memberId);
    const interfaceLanguage = settings.value<string>('language.interface');
    const language = parseLanguage(
      replyLanguage !== 'interface'
        ? replyLanguage
        : interfaceLanguage !== 'system'
          ? interfaceLanguage
          : typeof input['language'] === 'string'
            ? input['language']
            : null,
    );

    if (this.runningFor(memberId)) {
      throw conflict('session_already_running', 'This member already has a running session.');
    }
    const adapter = adapters[member.cli];
    const executable = resolveCli(adapter, env, settings.value<string>(CLI_PATH_SETTING[adapter.id]));
    if (!executable) {
      throw unprocessable('cli_not_found', `${adapter.displayName} is not installed on this computer.`);
    }

    const confine = member.project_id === null ? this.#options.outsideStart?.(adapter.id, executable, env) : undefined;
    const folder = member.project_id === null ? confine?.folder : this.#options.projectFolder(member.project_id);
    let folderIsThere = false;
    try {
      folderIsThere = folder !== undefined && statSync(folder).isDirectory();
    } catch {
      folderIsThere = false;
    }
    if (!folderIsThere) {
      throw unprocessable('project_folder_missing', "The project's folder cannot be found.");
    }

    const role = roles.get(member.role_id, language);
    const sessionId = newId('ses');
    const signalToken = randomBytes(32).toString('base64url');
    // A second token, only for the status endpoint: a status line puts it on a command line.
    const statusToken = randomBytes(32).toString('base64url');
    // A third, only for asking the user on this session's behalf and waiting.
    const answerToken = randomBytes(32).toString('base64url');
    // A fourth, only for LUDYN's tools: agy's relay runs as a program of its own.
    const toolsToken = randomBytes(32).toString('base64url');
    const toolsUrl = `${this.#baseUrl}/sessions/${sessionId}/tools`;
    const version = adapter.asksVersion ? cliVersion(executable, env) : null;
    const toolsFile = member.project_id === null || adapter.hasLudynTools ? null : this.#options.toolsFile?.(member.project_id);
    const toolsFileThere = typeof toolsFile === 'object' && toolsFile !== null;
    const handoffDir = this.#handoffDir(memberId);
    mkdirSync(handoffDir, { recursive: true });

    // Claude Code: the user's own statusLine, read (never written) so LUDYN's can print it too.
    const claudeStatusLine = adapter.id === 'claude-code' && !confine ? readStatusLineSettings(folder!, env) : null;
    // Not counted as given yet: it may still be shortened below, or the start refused.
    let brief = member.project_id === null ? '' : this.#brief(member.project_id, memberId, false);
    // The user's first message, sent before the CLI was running: handed over as the CLI's opening prompt when its
    // adapter documents one and the conversation is new. Otherwise it is not taken and the window keeps it in the
    // message box.
    const wanted = typeof input['firstMessage'] === 'string' ? input['firstMessage'].trim() : '';
    const goesOnWith = mode === 'resume' && input['pick'] !== true && adapter.takesFirstMessageOnResume === true ? store.lastConversationId(memberId) : null;
    let firstMessage = (mode === 'fresh' || confine || goesOnWith !== null) && adapter.takesFirstMessage && wanted !== '' ? wanted : undefined;
    // A CLI that does not tell when it is past the questions of its start is given what waits for the member the same way,
    // instead of having it typed into one of them.
    const waiting = (mode === 'fresh' || goesOnWith !== null) && !confine && firstMessage === undefined && adapter.takesFirstMessage && !adapter.reportsAtPrompt ? (this.#options.waitingWords?.(memberId) ?? null) : null;
    if (waiting) firstMessage = this.#named(waiting.text, language);
    const pick = mode === 'resume' && input['pick'] === true && adapter.picksConversation === true;
    if (input['pick'] === true && !pick) throw unprocessable('cli_has_no_list', `${adapter.displayName} has no list of conversations to choose from.`);
    const forkOf = mode === 'fresh' && adapter.id === 'claude-code' && typeof input['forkOf'] === 'string' && /^[0-9a-f-]{36}$/i.test(input['forkOf']) ? input['forkOf'] : undefined;
    // The member's own model wins; otherwise the default set for its CLI, if any. Fast mode may need another version of it.
    const chosen = startChoice(adapter.id, member.model !== '' ? member.model : settings.value<string>(CLI_MODEL_SETTING[adapter.id], memberId), member.fast_mode === 1, this.#options.modelNames?.() ?? []);
    const planWith = (extraInstructions: string, words = firstMessage) => adapter.plan({
      ...(words ? { firstMessage: this.#named(words, language) } : {}),
      ...(forkOf ? { forkOf } : {}),
      ...(confine ? {} : { extraFolders: this.#options.extraFolders?.(memberId) ?? [], readFolders: member.project_id === null ? [] : (this.#options.readFolders?.(member.project_id) ?? []) }),
      ...(pick ? { pick } : {}),
      mode,
      conversationId: mode === 'resume' && !pick ? store.lastConversationId(memberId) : null,
      instructions: this.#named(buildInstructions({
        language,
        role,
        personality: roles.personality(member.role_id, language),
        memberName: member.name,
        extraInstructions,
        teamBrief: brief,
        skillCards: confine ? [] : (this.skillCatalogOf?.(memberId) ?? []),
        outside: confine !== undefined,
        ...(member.project_id !== null && this.#options.inTeam ? { hasTeam: this.#options.inTeam(member.project_id) } : {}),
        // Where the tools depend on a file in the project, its being there is what can be known before the start.
        askBeforeActing: !adapter.warnsBeforeActing && (adapter.hasLudynTools || toolsFileThere),
      }), language),
      brief: this.#named(brief, language),
      model: chosen.model,
      ...(adapter.id === 'claude-code' ? { fastMode: chosen.fast } : {}),
      effort: member.effort,
      ...(claudeStatusLine ? { claudeStatusLine: { user: claudeStatusLine.user, gitBash: findGitBash(env) } } : {}),
      permissionMode: !confine && settings.value<string>('cli.permissionMode', memberId) === 'auto' ? 'auto' : 'ask',
      handoffDir,
      signalUrl: `${this.#baseUrl}/sessions/${sessionId}/signals`,
      statusUrl: `${this.#baseUrl}/sessions/${sessionId}/status`,
      statusToken,
      answerUrl: `${this.#baseUrl}/sessions/${sessionId}/asks`,
      answerToken,
      toolsUrl,
      toolsToken,
      cliVersion: version,
      signalToken,
      ...(adapter.id === 'claude-code' && !confine && CliExtras.claudeServersFile(env) !== null ? { serversFile: CliExtras.claudeServersFile(env)! } : {}),
      onlyLudynTools: confine !== undefined || settings.value<boolean>('members.onlyLudynTools', memberId) === true,
      ...(confine ? { confine } : {}),
    });
    let plan = planWith(member.extra_instructions);
    // A first message this way of starting cannot carry (a line break through cmd.exe, or too long for the command
    // line): the CLI starts without it, and the message stays in the box. Through cmd.exe, a "!" is not carried either:
    // as with a line break, it stays in the box.
    if (firstMessage) {
      const canCarry = () => {
        try {
          return !(typeof startCommand(executable, plan.args, env).args === 'string' && firstMessage!.includes('!'));
        } catch {
          return false;
        }
      };
      let carried = canCarry();
      if (!carried && waiting) {
        // On one line, as LUDYN also types it into a program that does not mark pastes.
        firstMessage = firstMessage.replace(/\s*\n\s*/g, ' ');
        plan = planWith(member.extra_instructions);
        carried = canCarry();
      }
      if (!carried) {
        firstMessage = undefined;
        plan = planWith(member.extra_instructions);
      }
    }
    // Too long for Windows: the pitfalls put first for a CLI without the reminder give way, the last one first, so a
    // member that started before they were there still does.
    const tooLong = () => {
      try {
        const { length, limit } = measureStartCommand(executable, plan.args, env);
        return length > limit;
      } catch {
        return false; // Cannot be started this way at all: said below.
      }
    };
    if (member.project_id !== null && tooLong()) {
      const projectId = member.project_id;
      this.#options.fitKnowledgeBrief?.(memberId, (knowledge) => {
        brief = this.#brief(projectId, memberId, false, knowledge);
        plan = planWith(member.extra_instructions);
        return !tooLong();
      });
    }
    const digest = digestOf(brief);
    // Which brief the conversation will hold: a new one, or one the CLI refreshes on resume, gets
    // today's; otherwise it keeps what the session it continues held.
    const previous = mode === 'resume' ? store.latestOf(memberId) : undefined;
    const held = mode === 'fresh' || adapter.refreshesBriefOnResume || !previous || previous.brief_digest === '' ? digest : previous.brief_digest;
    for (const file of plan.files) {
      if (!path.resolve(file.path).startsWith(handoffDir + path.sep)) {
        throw new Error(`The ${adapter.id} adapter tried to write outside the member's handoff folder.`);
      }
      writeFileSync(file.path, file.content, 'utf8');
    }

    let command: ReturnType<typeof startCommand>;
    try {
      command = startCommand(executable, plan.args, env);
    } catch (error) {
      if (error instanceof StartCommandTooLong) {
        // How long the extra instructions may be: measure the same start without them, then see how
        // much each character of them adds (escaping makes some count more than once).
        const count = [...member.extra_instructions].length;
        const bare = measureStartCommand(executable, planWith('').args, env);
        if (bare.length > bare.limit || count === 0) {
          throw unprocessable('opening_brief_too_long', `${error.message} Even without extra instructions the start command is ${bare.length} characters: the opening brief (team data and Shelf lessons) is too long.`, { name: member.name, cli: adapter.displayName });
        }
        const perCharacter = (error.length - bare.length) / count;
        const max = Math.max(0, Math.floor((bare.limit - bare.length) / perCharacter) - 50);
        throw unprocessable('start_command_too_long', `${error.message} Shorten ${member.name}'s extra instructions to at most ${max} characters (now ${count}).`, { name: member.name, cli: adapter.displayName, max, count });
      }
      throw unprocessable('cli_cannot_start', error instanceof Error ? error.message : String(error));
    }
    // The lessons in this brief are now put in front of the member.
    if (member.project_id !== null) this.#options.knowledgeBrief?.(memberId, true);
    let process: TerminalProcess;
    try {
      process = host.spawn({
        file: command.file,
        args: command.args,
        cwd: folder!,
        env: terminalEnvironment(env, {
          ...(this.#options.sentCopies?.launchEnv(memberId, sessionId, adapter.id, folder) ?? {}),
          ...plan.env,
          LUDYN_SESSION_ID: sessionId,
          LUDYN_MEMBER_ID: memberId,
          // A line's origin (自研點子 2.6): git marks what is done from this terminal in HEAD's reflog (never pushed).
          GIT_REFLOG_ACTION: reflogMarker(memberId),
        }),
        columns,
        rows,
      });
    } catch (error) {
      console.error('[core] could not start a terminal', error);
      throw new ApiError(500, 'terminal_unavailable', 'The terminal could not be started.');
    }

    const row: SessionRow = {
      id: sessionId,
      member_id: memberId,
      state: 'running',
      launch_mode: mode,
      conversation_id: plan.conversationId,
      columns,
      rows,
      exit_code: null,
      started_at: new Date().toISOString(),
      ended_at: null,
      brief_digest: held,
      brief_stale: held === digest ? 0 : 1,
      tools_blocked: '',
      started_model: member.model,
      started_effort: member.effort,
      started_fast: member.fast_mode,
      sign_in: signIn,
      conversation_lost: why.lost ? 1 : 0,
      begun_again: why.again ? 1 : 0,
    };
    store.insert(row);
    // Only the newest session's screen is kept.
    for (const olderId of store.olderThanLatest(memberId)) this.#forgetScreen(olderId);

    const live: LiveSession = {
      row,
      language,
      inputBytes: 0,
      process,
      adapter,
      signalToken,
      statusToken,
      answerToken,
      toolsToken,
      toolsConnected: false,
      seat: null,
      screen: new ScreenText(row.columns, row.rows),
      scrollback: '',
      sizes: [],
      unsaved: false,
      sinks: new Set(),
      finishedSignalAt: 0,
      lastOutputAt: 0,
      lastSignalAt: 0,
      lastTypedAt: 0,
      delivered: waiting && firstMessage ? [{ words: plain(firstMessage), at: Date.now() }] : [],
      typedLine: '',
      inPaste: false,
      promptHook: adapter.id === 'claude-code' || (adapter.id === 'codex' && existsSync(path.join(folder!, CODEX_HOOKS_FILE))),
      typedWaiting: [],
      promptsWaiting: [],
      ringTimer: null,
      killTimer: null,
      marksPastes: false,
      delivering: false,
      waitingDeliveries: [],
      startedModel: chosen.model,
      // Managed settings with a status line of their own: no report comes, so there is nothing to wait for.
      // Words on the command line are taken in once those questions are answered: whatever comes after them waits for it.
      begun: adapter.reportsAtPrompt === 'turn' ? mode !== 'fresh' : adapter.reportsAtPrompt ? claudeStatusLine?.managed === true : false,
      onList: pick,
      gotWords: firstMessage !== undefined,
      carries: (words) => {
        for (const text of [words, words.replace(/\s*\n\s*/g, ' ')]) {
          try {
            const { args } = planWith(member.extra_instructions, text);
            const { length, limit } = measureStartCommand(executable, args, env);
            if (length <= limit && !(typeof startCommand(executable, args, env).args === 'string' && text.includes('!'))) return text;
          } catch {
            // A line break through a batch file: on one line then.
          }
        }
        return null;
      },
      heldWords: null,
      opensWithWords: !confine && !pick && adapter.takesFirstMessage === true && !adapter.reportsAtPrompt && firstMessage === undefined && (mode === 'fresh' || goesOnWith !== null),
    };
    this.#live.set(sessionId, live);
    this.#options.usage?.begin(sessionId, memberId, member.project_id, adapter.id, claudeStatusLine?.managed ? 'managed-status-line' : null, signIn);
    this.#options.status.cliStarted(memberId, { reportsTurnStart: adapter.reportsTurnStart, asksAtStart: !live.begun && (adapter.reportsAtPrompt !== undefined || firstMessage !== undefined) });
    process.onData((data) => this.#onOutput(live, data));
    process.onExit((exitCode) => this.#finish(live, 'exited', exitCode));
    if (adapter.needsSeat) {
      process.onStarted?.((pid) => {
        if (!this.#live.has(sessionId)) return;
        this.#writeSeat(live, pid);
      });
    }

    const session = store.present(row);
    this.#options.events.publish('session.started', session.id, session);
    members.announce(memberId);
    if (waiting) {
      if (firstMessage) waiting.given();
      return session;
    }
    return firstMessage ? { ...session, firstMessageTaken: true } : session;
  }

  /** Stops a running session. The CLI and everything it started are ended. */
  end(sessionId: string): Session {
    const { store } = this.#options;
    const live = this.#live.get(sessionId);
    if (!live) return store.present(store.require(sessionId));
    live.process.kill();
    // If the program ignores the request, stop waiting and record the end ourselves.
    live.killTimer ??= setTimeout(() => this.#finish(live, 'exited', null), KILL_GRACE_MS);
    return store.present(live.row);
  }

  /** Ends the member's session now and deletes what LUDYN stored for the member. */
  discardMember(memberId: string): void {
    const live = this.runningFor(memberId);
    if (live) {
      live.process.kill();
      this.#finish(live, 'exited', null, { announce: false });
    }
    for (const row of this.#options.store.listOf(memberId)) this.#forgetScreen(row.id);
    rmSync(this.#handoffDir(memberId), { recursive: true, force: true });
    this.#options.sentCopies?.forget(memberId);
  }

  /** Writes into a member's terminal. `source`: where it came from, for the input log. */
  input(sessionId: string, data: string, source = 'ludyn'): void {
    const live = this.#live.get(sessionId);
    if (!live || data === '') return;
    this.#inputLog({ sessionId, memberId: live.row.member_id, source, data });
    live.process.write(data);
    if (this.#countsInput) live.inputBytes += Buffer.byteLength(data);
    if (!data.startsWith('\x1b')) live.lastTypedAt = Date.now();
    this.#options.status.input(live.row.member_id, data);
    if (source.startsWith('window:')) this.#typed(live, data);
  }

  /**
   * Follows what the user types in the window's terminal and hands each line to bossSaid at Enter (best effort: an
   * input method's composing and cursor editing can make it differ from what the screen shows).
   */
  #typed(live: LiveSession, data: string): void {
    const said = this.#options.bossSaid;
    if (!said) return;
    let rest = data;
    while (rest !== '') {
      if (rest.startsWith('\x1b[200~')) { live.inPaste = true; rest = rest.slice(6); continue; }
      if (rest.startsWith('\x1b[201~')) { live.inPaste = false; rest = rest.slice(6); continue; }
      if (rest.startsWith('\x1b')) {
        // A key's escape sequence (arrows, function keys): the line may now differ from the screen; skip the sequence.
        const sequence = /^\x1b(\[[0-9;?]*[ -\/]*[@-~]|O.|.)?/.exec(rest)![0];
        rest = rest.slice(Math.max(1, sequence.length));
        continue;
      }
      const ch = rest[0]!;
      rest = rest.slice(1);
      if (live.inPaste) { live.typedLine += ch === '\r' ? '\n' : ch; continue; }
      if (ch === '\r' || ch === '\n') {
        const line = live.typedLine.trim();
        live.typedLine = '';
        if (line !== '') this.#typedLine(live, line);
      } else if (ch === '\x7f' || ch === '\b') live.typedLine = [...live.typedLine].slice(0, -1).join('');
      else if (ch === '\x15' || ch === '\x03') live.typedLine = '';
      else if (ch >= ' ') live.typedLine = (live.typedLine + ch).slice(-4000);
    }
  }

  /**
   * Hands a whole message to the member's CLI as if it had been pasted and then
   * submitted. Attached images go along as their file paths, one per line.
   */
  deliver(memberId: string, text: string, attachmentPaths: string[]): void {
    const live = this.runningFor(memberId);
    if (!live) throw conflict('member_not_running', "This member's CLI is not running.");
    // Whoever asks: on the CLI's own list of conversations the Enter would choose one for the user.
    if (live.onList) throw conflict('member_on_list', "The member's CLI is on its own list of conversations.");
    // Whoever asks: at a question the CLI asks at its start, the Enter would answer it for the user.
    if (!live.begun) {
      live.waitingDeliveries.push(() => this.deliver(memberId, text, attachmentPaths));
      return;
    }
    // Two messages put in at the same moment (a hand-over and something the user sent) would
    // run together into one line. Each waits until the one before it has been submitted.
    if (live.delivering) {
      live.waitingDeliveries.push(() => this.deliver(memberId, text, attachmentPaths));
      return;
    }
    live.delivering = true;
    const said = this.#named(text, live.language);
    const lines = [...(live.adapter.typable?.(said) ?? said).replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n'), ...attachmentPaths];
    // Kept for a while: the prompt hook will carry these words, and they are LUDYN's (or a teammate's), not the boss's.
    const now = Date.now();
    live.delivered = [...live.delivered.filter((entry) => now - entry.at < DELIVERED_KEPT_MS), { words: plain(lines.join('\n')), at: now }];
    // Marked as a paste, line breaks stay inside the message. A program that has not asked
    // for pastes to be marked would submit at the first line break, so there the lines are
    // joined instead.
    const body = live.marksPastes ? `\x1b[200~${lines.join('\r')}\x1b[201~` : lines.join(' ');
    const pastedAt = Date.now();
    this.#inputLog({ sessionId: live.row.id, memberId: live.row.member_id, source: 'ludyn:deliver', data: body });
    live.process.write(body);
    const stillThere = () => this.#live.get(live.row.id) === live;
    const pressEnter = () => {
      this.#inputLog({ sessionId: live.row.id, memberId: live.row.member_id, source: 'ludyn:deliver-enter', data: '\r' });
      live.process.write('\r');
      this.#options.status.input(live.row.member_id, '\r', { byLudyn: true });
    };
    // A CLI that reports its turn starts tells us whether Enter worked. If nothing was
    // reported, the message is still sitting in its prompt, and Enter is pressed again.
    const pressAgainUnlessStarted = (triesLeft: number) => {
      // Once the user types in this terminal, it is theirs: pressing Enter again would submit
      // whatever they are halfway through typing.
      if (!stillThere() || live.lastSignalAt >= pastedAt || live.lastTypedAt >= pastedAt || triesLeft === 0) return;
      pressEnter();
      setTimeout(() => pressAgainUnlessStarted(triesLeft - 1), RESUBMIT_EVERY_MS);
    };
    const submitWhenTakenIn = () => {
      if (!stillThere()) return;
      const now = Date.now();
      const shown = live.lastOutputAt >= pastedAt;
      const still = now - live.lastOutputAt >= SUBMIT_AFTER_STILL_MS;
      if ((shown && still) || now - pastedAt >= SUBMIT_AT_LATEST_MS) {
        pressEnter();
        live.delivering = false;
        const next = live.waitingDeliveries.shift();
        if (next) setTimeout(() => stillThere() && next(), SUBMIT_AFTER_PASTE_MS);
        if (live.adapter.reportsTurnStart) setTimeout(() => pressAgainUnlessStarted(RESUBMIT_TRIES), RESUBMIT_EVERY_MS);
      } else {
        setTimeout(submitWhenTakenIn, SUBMIT_CHECK_EVERY_MS);
      }
    };
    setTimeout(submitWhenTakenIn, SUBMIT_AFTER_PASTE_MS);
  }

  resize(sessionId: string, columns: unknown, rows: unknown): void {
    const live = this.#live.get(sessionId);
    if (!live) return;
    let nextColumns: number;
    let nextRows: number;
    try {
      nextColumns = size(columns, 'columns');
      nextRows = size(rows, 'rows');
    } catch {
      return;
    }
    if (nextColumns === live.row.columns && nextRows === live.row.rows) return;
    live.row.columns = nextColumns;
    live.row.rows = nextRows;
    this.#options.status.resized(live.row.member_id);
    live.process.resize(nextColumns, nextRows);
    live.screen.resize(nextColumns, nextRows);
    live.sizes = withSize(live.sizes, live.scrollback.length, nextColumns, nextRows);
    live.unsaved = true;
    this.#options.store.setSize(sessionId, nextColumns, nextRows);
  }

  /**
   * Connects a viewer. It first receives everything printed so far, then live output.
   * For a session that has ended, it receives the saved screen and the end notice.
   * Returns the function that disconnects it.
   */
  attach(sessionId: string, sink: TerminalSink): () => void {
    const { store } = this.#options;
    const live = this.#live.get(sessionId);
    if (live) {
      sink.send({ type: 'ready', session: store.present(live.row) });
      // Also when nothing was printed yet: the viewer takes its own size only after this.
      sink.send({ type: 'output', data: live.scrollback, sizes: live.sizes.length > 0 ? live.sizes : withSize([], 0, live.row.columns, live.row.rows) });
      live.sinks.add(sink);
      return () => live.sinks.delete(sink);
    }

    const session = store.present(store.require(sessionId));
    sink.send({ type: 'ready', session });
    const file = this.#screenFile(sessionId);
    if (existsSync(file)) {
      const data = readFileSync(file, 'utf8');
      let sizes: SizeFrom[] = [];
      try {
        sizes = readSizes(readFileSync(`${file}.sizes`, 'utf8'), data.length);
      } catch {
        // Kept before sizes were: shown as before.
      }
      sink.send({ type: 'output', data, sizes });
    }
    sink.send({ type: 'exit', session });
    return () => {};
  }

  /** True when `token` is the one handed to this running session's CLI. */
  /** The last lines of what a member's terminal shows, as plain text; empty when no CLI is running. */
  tailOf(memberId: string, lines: number): Promise<string> {
    const live = this.runningFor(memberId);
    return live ? live.screen.tail(lines) : Promise.resolve('');
  }

  /** Types keys into a member's terminal exactly as given (an answer to a confirmation). */
  typeInto(memberId: string, keys: string): void {
    const live = this.runningFor(memberId);
    if (!live) throw conflict('member_not_running', "This member's CLI is not running.");
    this.input(live.row.id, keys, 'ludyn:type-into');
  }

  /** True while a message is being put into the member's terminal and has not been submitted yet. */
  /** Started on the CLI's own list of conversations: keys LUDYN typed there would choose one. */
  startedOnList(memberId: string): boolean {
    return this.runningFor(memberId)?.onList === true;
  }

  #named(text: string, language: string): string {
    return this.#options.named?.(text, language) ?? text;
  }

  /**
   * A CLI that does not tell when it is past the questions of its start, and has had no turn: words are not typed into
   * it. They are its first: it is started again with them on its command line (beginWith), where a question of its start
   * comes before them. Not once the user typed in its terminal: it may be updating, or theirs.
   */
  opensWithWords(memberId: string): boolean {
    const live = this.runningFor(memberId);
    if (!live || live.begun || live.adapter.reportsAtPrompt || live.gotWords || live.onList) return false;
    if (live.opensWithWords && live.lastTypedAt === 0) return true;
    this.#options.status.waitsAtStart(memberId);
    return false;
  }

  /** Its command line cannot carry what waits for it: the words stay in line until its first turn, or the user's press. */
  holdsWords(memberId: string): boolean {
    return this.runningFor(memberId)?.heldWords != null;
  }

  /**
   * Starts the member's CLI again, once, with everything that waits for it as its first words, and `own` (what the user
   * sends now) after that. False, and nothing touched, where its command line cannot carry them. `pressed`: the user
   * asked for it, so it is done although they typed in its terminal, with "!" written full-width where it must be.
   */
  beginWith(memberId: string, own = '', pressed = false): boolean {
    const live = this.runningFor(memberId);
    if (!live || (pressed ? live.begun || live.gotWords : !this.opensWithWords(memberId))) return false;
    const queued = this.#options.queuedWords?.(memberId) ?? null;
    const words = [queued?.text ?? '', own].filter((one) => one !== '').join('\n\n');
    if (words === '') return false;
    const text = !pressed && words === live.heldWords ? null : live.carries(words) ?? (pressed ? live.carries(words.replaceAll('!', '！')) : null);
    if (text === null) {
      live.heldWords = words;
      this.#options.status.waitsAtStart(memberId);
      return false;
    }
    const { launch_mode: mode, columns, rows } = live.row;
    live.process.kill();
    this.#finish(live, 'exited', null, { announce: false });
    this.start(memberId, { mode, columns, rows, language: live.language, firstMessage: text }, { again: true });
    const again = this.runningFor(memberId);
    if (again) again.delivered = [{ words: plain(this.#named(text, live.language)), at: Date.now() }];
    queued?.given();
    return true;
  }

  /** Its CLI is past the questions it asks at its start, as far as it can tell LUDYN. */
  hasBegun(memberId: string): boolean {
    return this.runningFor(memberId)?.begun !== false;
  }

  /** The CLI told LUDYN something it only tells once it is past the questions of its start. */
  #began(live: LiveSession): void {
    if (live.begun) return;
    live.begun = true;
    this.#options.status.pastItsStart(live.row.member_id);
    live.waitingDeliveries.shift()?.();
    this.#options.onBegun?.(live.row.member_id);
  }

  isDelivering(memberId: string): boolean {
    return this.runningFor(memberId)?.delivering === true;
  }

  /** The member a running session belongs to. */
  memberIdOf(sessionId: string): string | undefined {
    return this.#live.get(sessionId)?.row.member_id;
  }

  acceptsAnswerToken(sessionId: string, token: string): boolean {
    const live = this.#live.get(sessionId);
    return live !== undefined && sameSecret(token, live.answerToken);
  }

  /**
   * A CLI's hook asks the user: a card on the worksheet, answered only by the user's click. The hook is held open until
   * then; if the CLI stops waiting (closed), the card goes to the terminal.
   */
  async ask(sessionId: string, kind: 'permission' | 'question', body: Record<string, unknown>, closed?: AbortSignal): Promise<HookOutput> {
    const live = this.#live.get(sessionId);
    if (!live) {
      this.#options.store.require(sessionId);
      throw conflict('session_not_running', 'This session is not running.');
    }
    const worksheet = this.#options.worksheet;
    // AskUserQuestion also raises a permission request (measured); its own card already asks, so this one decides nothing.
    if (!worksheet || (kind === 'permission' && body['tool_name'] === 'AskUserQuestion')) return {};
    const { itemId, output } = worksheet.ask(sessionId, live.row.member_id, live.adapter.id, kind, body, closed);
    // A slip YOLO stamped does not stop the member on the user: no call, no sound, no flashing. Taken back, it does
    // (Worksheet.onWaitsAgain).
    // One LUDYN let through at once (the plan the user agreed to, the always-allow list) never waited for the user.
    if (worksheet.waitsForUser(itemId)) this.#options.status.signal(live.row.member_id, 'needs-answer');
    return output;
  }

  /** A session's tool server spoke to LUDYN: for a CLI not known to have the tools, that is what shows it has them. */
  toolsSpoke(sessionId: string): void {
    const live = this.#live.get(sessionId);
    if (!live || live.toolsConnected) return;
    live.toolsConnected = true;
    if (!live.adapter.hasLudynTools && this.#options.members.find(live.row.member_id)) this.#options.members.announce(live.row.member_id);
  }

  /** Why a member cannot use LUDYN's tools now (Member.toolsMissing), or null when it can. */
  toolsMissing(memberId: string): 'unasked' | 'next' | 'restart' | 'off' | null {
    const member = this.#options.members.findAny(memberId);
    if (!member || member.project_id === null || this.#options.adapters[member.cli].hasLudynTools) return null;
    const live = this.runningFor(memberId);
    if (live?.toolsConnected) return null;
    const file = this.#options.toolsFile?.(member.project_id) ?? null;
    if (file === 'unasked') return 'unasked';
    if (file === null) return 'off';
    return live && Date.parse(live.row.started_at) < file.since ? 'restart' : 'next';
  }

  acceptsToolsToken(sessionId: string, token: string): boolean {
    const live = this.#live.get(sessionId);
    return live !== undefined && sameSecret(token, live.toolsToken);
  }

  acceptsSeatCode(sessionId: string, code: string): boolean {
    const live = this.#live.get(sessionId);
    return live?.seat != null && sameSecret(code, live.seat.code);
  }

  /**
   * The session's tools token for the code in its seat file, when the one asking was started by this session's own CLI.
   * The code is used up first, whoever asks and whatever comes of it, and the file holds the next one.
   */
  async takeSeat(sessionId: string, code: string, ports: { caller: number | undefined; ours: number | undefined } | undefined): Promise<string> {
    if (!this.acceptsSeatCode(sessionId, code)) throw unauthorized();
    const live = this.#live.get(sessionId)!;
    const { pid } = live.seat!;
    this.#writeSeat(live, pid);
    const own = await startedBy(pid, ports?.caller, ports?.ours);
    if (!own) console.error('[core] a program that this session did not start asked for its seat; it got nothing');
    if (!own || this.#live.get(sessionId) !== live) throw unauthorized();
    return live.toolsToken;
  }

  #writeSeat(live: LiveSession, pid: number): void {
    const code = randomBytes(32).toString('base64url');
    live.seat = this.#seats.put(pid, `${this.#baseUrl}/sessions/${live.row.id}/tools`, code) ? { pid, code } : null;
    // The old code is not left in the file when the next one could not be written.
    if (live.seat === null) this.#seats.remove(pid);
  }

  acceptsStatusToken(sessionId: string, token: string): boolean {
    const live = this.#live.get(sessionId);
    return live !== undefined && sameSecret(token, live.statusToken);
  }

  acceptsSignalToken(sessionId: string, token: string): boolean {
    const live = this.#live.get(sessionId);
    return live !== undefined && sameSecret(token, live.signalToken);
  }

  /** One status line report: remembered for the usage view (#33), and a signal when the state changed. */
  statusReport(sessionId: string, body: Record<string, unknown>): void {
    const live = this.#live.get(sessionId);
    if (!live) {
      this.#options.store.require(sessionId);
      throw conflict('session_not_running', 'This session is not running.');
    }
    live.lastStatus = body;
    if (live.adapter.reportsAtPrompt === true) this.#began(live);
    if (live.adapter.id === 'claude-code') {
      const report = fromClaudeStatus(body);
      this.#options.usage?.report(sessionId, report);
      // Only the first: later the user may have changed the model in the terminal.
      if (live.startedModel !== null && report.model) {
        this.#options.modelReported?.(live.startedModel, report.model.name);
        live.startedModel = null;
      }
    }
    if (live.adapter.id === 'antigravity') this.#options.usage?.report(sessionId, fromAgyStatus(body));
    const conversationId = live.adapter.conversationIdFrom(body);
    if (conversationId && conversationId !== live.row.conversation_id) {
      live.row.conversation_id = conversationId;
      this.#options.store.setConversationId(sessionId, conversationId);
    }
    const result = live.adapter.signalFromStatus?.(body, live.statusState ?? null);
    if (!result) return;
    live.statusState = result.state;
    if (result.kind) this.signal(sessionId, result.kind, body);
  }

  signal(sessionId: string, kind: SignalKind, body: Record<string, unknown>): void {
    const live = this.#live.get(sessionId);
    if (!live) {
      this.#options.store.require(sessionId);
      throw conflict('session_not_running', 'This session is not running.');
    }
    const conversationId = live.adapter.conversationIdFrom(body);
    if (conversationId && conversationId !== live.row.conversation_id) {
      live.row.conversation_id = conversationId;
      this.#options.store.setConversationId(sessionId, conversationId);
    }
    if (live.row.conversation_id && typeof body['transcript_path'] === 'string') this.#options.recordNamed?.(live.row.conversation_id, body['transcript_path']);
    live.lastSignalAt = Date.now();
    // A question may be one of those it asks at its start.
    if (kind !== 'needs-answer') this.#began(live);
    // A turn the CLI itself reported (never one guessed from keys and quiet): the list is behind it.
    if (live.onList && (kind === 'turn-started' || kind === 'turn-finished')) {
      live.onList = false;
      this.#options.members.announce(live.row.member_id);
    }
    if (kind === 'turn-started') this.#options.usage?.turnStarted(sessionId);
    if (kind === 'turn-started' && typeof body['prompt'] === 'string') this.#prompted(live, body['prompt']);
    if (kind === 'turn-finished') this.#turnUsage(live);
    this.#sheet(live, kind, body);
    if (kind === 'turn-finished') {
      live.finishedSignalAt = Date.now();
      if (live.ringTimer) clearTimeout(live.ringTimer);
      live.ringTimer = null;
      // Did the member's own Claude Code settings refuse one of LUDYN's tools in this turn?
      if (live.adapter.id === 'claude-code' && typeof body['transcript_path'] === 'string') this.#checkRefusedTools(live, body['transcript_path']);
    }
    this.#options.onReport?.(live.row.member_id, kind);
    // A card of this session waits for the user: what else is reported meanwhile (Claude Code runs both hooks of a
    // question at once, and other tools beside it) does not say that the member went on. Answering does (onAnswered).
    if (kind === 'activity' && this.#options.worksheet?.holds(sessionId)) return;
    this.#options.status.signal(live.row.member_id, kind);
  }

  /**
   * A line typed in LUDYN's terminal. Where the CLI has a prompt hook it counts only once the hook carries the same
   * line: a password typed into a program the member started sends no hook, and is never kept. Without a hook, the
   * terminal line alone is what there is.
   */
  #typedLine(live: LiveSession, line: string): void {
    const said = this.#options.bossSaid!;
    if (!live.promptHook) {
      said(live.row.member_id, 'typed', line);
      return;
    }
    const words = plain(line);
    if (words === '') return;
    const now = Date.now();
    live.promptsWaiting = live.promptsWaiting.filter((entry) => now - entry.at < PAIR_MS);
    const pair = live.promptsWaiting.findIndex((entry) => samePrompt(entry.words, words));
    if (pair >= 0) {
      live.promptsWaiting.splice(pair, 1);
      said(live.row.member_id, 'typed', line);
      return;
    }
    live.typedWaiting = [...live.typedWaiting.filter((entry) => now - entry.at < PAIR_MS), { text: line, words, at: now }].slice(-20);
  }

  /**
   * A prompt the CLI's hook carried. Something LUDYN delivered is not the boss's (what the boss sent from LUDYN is kept
   * where it was sent). Anything else is kept only when LUDYN's own terminal saw the same line typed: a hook alone may
   * be one a member sent itself.
   */
  #prompted(live: LiveSession, prompt: string): void {
    const said = this.#options.bossSaid;
    live.promptHook = true;
    const words = plain(prompt.replace(PROMPT_MARKERS, ''));
    if (!said || words === '') return;
    const now = Date.now();
    const ours = live.delivered.findIndex((entry) => now - entry.at < DELIVERED_KEPT_MS && entry.words !== '' && (words.includes(entry.words) || entry.words.includes(words)));
    if (ours >= 0) {
      live.delivered.splice(ours, 1);
      return;
    }
    live.typedWaiting = live.typedWaiting.filter((entry) => now - entry.at < PAIR_MS);
    const pair = live.typedWaiting.findIndex((entry) => samePrompt(entry.words, words));
    if (pair >= 0) {
      const [typed] = live.typedWaiting.splice(pair, 1);
      said(live.row.member_id, 'typed', typed!.text);
      return;
    }
    live.promptsWaiting = [...live.promptsWaiting.filter((entry) => now - entry.at < PAIR_MS), { words, at: now }].slice(-20);
  }

  /** What a signal adds to the worksheet: Claude Code's hooks carry the prompt, tools and last words; Codex's notify
   * its last words. */
  #sheet(live: LiveSession, kind: SignalKind, body: Record<string, unknown>): void {
    const worksheet = this.#options.worksheet;
    if (!worksheet) return;
    const { id: sessionId, member_id: memberId } = live.row;
    const cli = live.adapter.id;
    if (kind === 'turn-started') worksheet.turnStarted(sessionId, memberId, cli, body);
    else if (kind === 'activity' && typeof body['tool_name'] === 'string') {
      if (body['hook_event_name'] === 'PreToolUse') worksheet.toolStarting(sessionId, memberId, cli, body);
      else worksheet.toolRan(sessionId, memberId, cli, body);
    }
    else if (kind === 'turn-finished') {
      const words = body['last_assistant_message'] ?? body['last-assistant-message'];
      worksheet.turnFinished(sessionId, memberId, cli, typeof words === 'string' ? words : '');
    }
  }

  /** A finished turn's usage: Codex from its session file; the others after their last status report. */
  #turnUsage(live: LiveSession): void {
    const usage = this.#options.usage;
    if (!usage) return;
    const sessionId = live.row.id;
    if (live.adapter.id === 'codex') {
      const threadId = live.row.conversation_id;
      const file = threadId ? findCodexSessionFile(this.#envOf(live.adapter.id, live.row.sign_in ?? ''), threadId, new Date(live.row.started_at)) : null;
      if (file) usage.report(sessionId, fromCodexSessionFile(readTail(file)));
      usage.turnFinished(sessionId);
      return;
    }
    const timer = setTimeout(() => usage.turnFinished(sessionId), TURN_COST_SETTLE_MS);
    timer.unref();
  }

  #checkRefusedTools(live: LiveSession, transcriptPath: string): void {
    let tail = '';
    try {
      // Only the end: a turn's entries are there, and a long conversation's file can be large.
      const size = statSync(transcriptPath).size;
      const length = Math.min(size, 512 * 1024);
      const handle = openSync(transcriptPath, 'r');
      try {
        const buffer = Buffer.alloc(length);
        readSync(handle, buffer, 0, length, size - length);
        tail = buffer.toString('utf8');
      } finally {
        closeSync(handle);
      }
    } catch {
      return;
    }
    const tool = ludynToolRefused(tail);
    if (!tool || tool === (live.row.tools_blocked ?? '')) return;
    live.row.tools_blocked = tool;
    this.#options.store.setToolsBlocked(live.row.id, tool);
    this.#options.members.announce(live.row.member_id);
  }

  /** The user read the note about blocked tools. */
  toolsBlockedSeen(sessionId: string): void {
    const live = this.#live.get(sessionId);
    if (live) live.row.tools_blocked = '';
    this.#options.store.setToolsBlocked(sessionId, '');
    const row = this.#options.store.require(sessionId);
    this.#options.members.announce(row.member_id);
  }

  /** Writes every changed screen to disk. Runs every 10 seconds and when a session ends. */
  saveAll(): void {
    for (const live of this.#live.values()) this.#save(live);
  }

  /** Saves everything and ends every CLI. Used when LUDYN quits. */
  close(): void {
    clearInterval(this.#saveTimer);
    for (const live of [...this.#live.values()]) {
      live.process.kill();
      this.#finish(live, 'exited', null, { announce: false });
    }
  }

  #save(live: LiveSession): void {
    if (!live.unsaved) return;
    const file = this.#screenFile(live.row.id);
    try {
      writeFileSync(`${file}.tmp`, live.scrollback, 'utf8');
      renameSync(`${file}.tmp`, file);
      writeFileSync(`${file}.sizes`, JSON.stringify({ length: live.scrollback.length, sizes: live.sizes }), 'utf8');
      live.unsaved = false;
    } catch (error) {
      console.error('[core] could not save a terminal screen', error);
    }
  }

  #onOutput(live: LiveSession, data: string): void {
    // The size it began with, in front of the first thing printed.
    if (live.sizes.length === 0) live.sizes = withSize([], live.scrollback.length, live.row.columns, live.row.rows);
    live.scrollback += data;
    if (live.scrollback.length > SCROLLBACK_LIMIT * 1.2) {
      const last = keepLast(live.scrollback, live.sizes, SCROLLBACK_LIMIT);
      live.scrollback = last.kept;
      live.sizes = last.sizes;
    }
    live.unsaved = true;
    live.screen.write(data);
    live.lastOutputAt = Date.now();
    // The last of these in a chunk decides ("h" turns marking on, "l" off).
    const pasteSwitch = data.lastIndexOf('\x1b[?2004');
    if (pasteSwitch !== -1) live.marksPastes = data[pasteSwitch + 7] === 'h';
    for (const sink of live.sinks) sink.send({ type: 'output', data });
    this.#options.status.output(live.row.member_id);

    if (live.adapter.ringsForAttention && data.includes('\x1b]9;')) this.#onRing(live);
  }

  /** See adapters/codex.ts: a ring without a "turn finished" call means the CLI is asking. */
  #onRing(live: LiveSession): void {
    const rangAt = Date.now();
    if (rangAt - live.finishedSignalAt < RING_WAIT_MS) return;
    if (live.ringTimer) clearTimeout(live.ringTimer);
    live.ringTimer = setTimeout(() => {
      live.ringTimer = null;
      if (this.#live.has(live.row.id) && live.finishedSignalAt < rangAt) {
        this.#options.status.signal(live.row.member_id, 'needs-answer');
      }
    }, RING_WAIT_MS);
  }

  #finish(
    live: LiveSession,
    state: 'exited',
    exitCode: number | null,
    options: { announce: boolean } = { announce: true },
  ): void {
    if (!this.#live.delete(live.row.id)) return;
    if (live.ringTimer) clearTimeout(live.ringTimer);
    if (live.seat !== null) this.#seats.remove(live.seat.pid);
    this.#save(live);
    live.screen.dispose();
    const { store, status, events, members } = this.#options;
    this.#options.usage?.end(live.row.id);
    this.#options.worksheet?.sessionEnded(live.row.id, live.row.member_id);
    this.#options.onReport?.(live.row.member_id, null);
    store.finish(live.row.id, state, exitCode);
    const session = store.present(store.require(live.row.id));
    for (const sink of live.sinks) sink.send({ type: 'exit', session });
    live.sinks.clear();
    // Ended by itself with an error: that is a crash. Ended because LUDYN asked (the user
    // ended it, removed the member, or is quitting): that is not.
    const asked = live.killTimer !== null || !options.announce || exitCode === null;
    const lost = !asked && exitCode !== 0 && live.row.launch_mode === 'resume' && !live.begun && live.adapter.noSuchConversation?.test(live.scrollback.replace(ESCAPES, '')) === true;
    status.cliEnded(live.row.member_id, { badly: !asked && exitCode !== 0 && !lost });
    if (live.killTimer) clearTimeout(live.killTimer);

    if (options.announce) {
      events.publish('session.ended', session.id, session);
      if (members.findAny(live.row.member_id)) members.announce(live.row.member_id);
    }
    // The conversation is not there (nothing was ever said in it, or the CLI cleared it away): a new one, and a line that
    // says so, instead of a member that crashed.
    if (lost && members.findAny(live.row.member_id)) {
      try {
        this.start(live.row.member_id, { mode: 'fresh', columns: live.row.columns, rows: live.row.rows, language: live.language }, { lost: true });
      } catch (error) {
        console.error('[core] a new conversation could not be started in place of one that is gone', error);
      }
    }
  }
}

/** The terminal's own sequences, in what a program printed. */
const ESCAPES = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|.)/g;

/** A typed line and a prompt are the same submission: equal, or one holding the other and at least 0.8 of it. */
function samePrompt(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long.includes(short) && [...short].length >= 0.8 * [...long].length;
}

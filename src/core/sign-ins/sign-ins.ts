import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { CLI_IDS, type CliId, type OwnSignIn, type OwnSignIns, type SignIn, type SignInList, type SignInState, type SignInTerminalServerMessage } from '../../shared/api-types.ts';
import type { CliAdapter } from '../adapters/adapter.ts';
import { resolveCli, startCommand } from '../adapters/locate.ts';
import { ApiError, conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';
import { endChild } from '../process-tree.ts';
import { terminalEnvironment } from '../sessions/session-manager.ts';
import type { TerminalHost, TerminalProcess } from '../terminal/host.ts';

// Which accounts the CLIs are signed in to. Signing in is each CLI's own command in a terminal the user looks at; LUDYN
// types nothing there, opens no credential file, and asks one question only, by the CLI's own status command: is
// somebody signed in (exit code 0) or not (1).
//
// More than one account at once:
// - Claude Code: a folder per account, named by CLAUDE_CONFIG_DIR (https://code.claude.com/docs/en/authentication).
// - Codex: a folder per account, named by CODEX_HOME, with the sign-in kept in that folder instead of Windows' own store
//   (cli_auth_credentials_store = "file", https://learn.chatgpt.com/docs/auth).
// - Antigravity CLI: one account at a time; it has no such folder.
//
// Claude Code and Codex keep conversations, settings and the sign-in in one folder, so nothing LUDYN starts may use the
// user's own: every start goes through door() below with a sign-in made in LUDYN, whose folder is under the profile, and
// without one it does not start. There is no way to choose the user's own. Antigravity CLI is the exception: it has one
// account and no folder that could be another one, so it runs as it does for the user.

const NAME_LIMIT = 40;
/** A status command that has not answered by then is taken as not knowing. */
const STATUS_LIMIT_MS = 15_000;
const COLUMNS = 100;
const ROWS = 24;
/** What the terminal printed, kept for a viewer that connects late. */
const KEPT_CHARACTERS = 200_000;

const COMMANDS: Record<CliId, { status: string[]; signIn: string[] }> = {
  'claude-code': { status: ['auth', 'status'], signIn: ['auth', 'login'] },
  codex: { status: ['login', 'status'], signIn: ['login'] },
  antigravity: { status: ['login', '--status'], signIn: ['login'] },
};
/** The variable that names an account's folder; a CLI without one has one account at a time. */
const FOLDER_VARIABLE: Partial<Record<CliId, string>> = { 'claude-code': 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' };
/** Keys in the environment would be used instead of the account the user chose, so a named sign-in is started without them. */
const KEYS_THAT_WIN = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CODEX_API_KEY|CODEX_ACCESS_TOKEN)$/i;

const defaultId = (cli: CliId) => `default-${cli}`;
/** The CLIs that run on LUDYN's own sign-ins only. */
export type LudynCli = Exclude<CliId, 'antigravity'>;
export const CLIS_WITH_OWN_SIGN_INS: readonly LudynCli[] = ['claude-code', 'codex'];
const isLudynCli = (cli: unknown): cli is LudynCli => (CLIS_WITH_OWN_SIGN_INS as readonly unknown[]).includes(cli);

export interface SignInTerminalSink {
  send(message: SignInTerminalServerMessage): void;
}

interface Row {
  id: string;
  cli: CliId;
  name: string;
}

/** What a start goes on with; closed: there is no sign-in of LUDYN's for this CLI yet, or nobody is signed in there. */
export interface Door {
  signIn: string;
  closed: null | 'none' | 'out';
}

interface Run {
  process: TerminalProcess | null;
  /** The terminal has ended and the CLI is being asked whether it worked: still open to the window. */
  settling: boolean;
  /** The user closed it: it is about to end. */
  stopped: boolean;
  /** Done once it has ended and the CLI has said whether it worked. */
  over: Promise<void>;
  output: string;
  sinks: Set<SignInTerminalSink>;
}

export interface SignInsOptions {
  db: DatabaseSync;
  events: EventHub;
  /** The profile folder. */
  home: string;
  env: NodeJS.ProcessEnv;
  host: TerminalHost;
  adapters: Record<CliId, CliAdapter>;
  /** The path the user set for a CLI by hand, or ''. */
  cliPath(cli: CliId): string;
  /** A sign-in was added, renamed or removed. */
  onNames?(cli: CliId): void;
  onRemoved?(id: string): void;
  /** Which sign-in the user chose for a CLI's new members and work that is no member's ('' not said), and keeping it. */
  chosen?(cli: LudynCli): string;
  choose?(cli: LudynCli, id: string): void;
  /** The name LUDYN's own sign-in is given, in the interface's language. */
  ownName?(): string;
  /** A sign-in was made; `from`: the one LUDYN used for this CLI until now. */
  onMade?(cli: LudynCli, folder: string, from: string | null): void;
  /** Members were moved to another sign-in. */
  onMoved?(memberIds: string[]): void;
  /** Somebody is signed in now where these members were waiting for it. */
  onOpened?(memberIds: string[]): void;
}

export class SignIns {
  #o: SignInsOptions;
  #known = new Map<string, { state: SignInState; at: string }>();
  #asking = new Map<string, Promise<SignInState>>();
  #runs = new Map<string, Run>();
  /** Status commands that have not answered yet, each with what ends it. */
  #statuses = new Set<() => void>();
  /** Who was not started because nobody is signed in: a member's ID, or '' for work that is no member's. */
  #waiting = new Map<string, { cli: LudynCli; id: string; name: string; signIn: string }>();

  constructor(options: SignInsOptions) {
    this.#o = options;
  }

  #folder(id: string): string {
    return path.join(this.#o.home, 'sign-ins', id);
  }

  #rows(): Row[] {
    const named = this.#o.db.prepare('SELECT id, cli, name FROM sign_ins ORDER BY created_at, id').all() as unknown as Row[];
    return CLI_IDS.flatMap((cli) => (isLudynCli(cli) ? named.filter((row) => row.cli === cli) : [{ id: defaultId(cli), cli, name: '' }]));
  }

  #row(id: string): Row {
    const row = this.#rows().find((one) => one.id === id);
    if (!row) throw notFound('cli_sign_in_not_found', 'No sign-in has this ID.');
    return row;
  }

  #present(row: Row): SignIn {
    const known = this.#known.get(row.id);
    const members = this.#o.db.prepare('SELECT COUNT(*) AS n FROM members WHERE cli = ? AND sign_in = ? AND project_id IS NOT NULL').get(row.cli, row.name === '' ? '' : row.id) as { n: number };
    return {
      id: row.id,
      cli: row.cli,
      name: row.name === '' ? null : row.name,
      state: known?.state ?? 'unknown',
      checkedAt: known?.at ?? null,
      members: members.n,
      open: ((run) => run !== undefined && (run.process !== null || run.settling))(this.#runs.get(row.id)),
    };
  }

  list(): SignInList {
    return { items: this.#rows().map((row) => this.#present(row)), canAdd: [...CLIS_WITH_OWN_SIGN_INS] };
  }

  get(id: string): SignIn {
    return this.#present(this.#row(id));
  }

  #changed(): void {
    const opened = [...this.#waiting].filter(([, one]) => this.door(one.cli, one.signIn).closed === null);
    for (const [key] of opened) this.#waiting.delete(key);
    this.#o.events.publish('signIns.changed', 'sign-ins', null);
    const ids = opened.map(([, one]) => one.id).filter((id) => id !== '');
    if (ids.length > 0) this.#o.onOpened?.(ids);
  }

  // ---- the one door every start goes through --------------------------------------------------------------------------

  /** Which sign-in a start uses, and whether it may start: the one it was given, else the one LUDYN uses for this CLI. */
  door(cli: CliId, signIn: string): Door {
    if (!isLudynCli(cli)) return { signIn: '', closed: null };
    const id = this.named(cli).includes(signIn) ? signIn : this.usual(cli);
    if (id === '') return { signIn: '', closed: 'none' };
    return { signIn: id, closed: this.#known.get(id)?.state === 'out' ? 'out' : null };
  }

  /** The environment to start a CLI with; throws when the door is closed. `who`: said on the user's desk until it opens. */
  enter(cli: CliId, signIn: string, who: { id: string; name: string }): { signIn: string; env: NodeJS.ProcessEnv } {
    const door = this.door(cli, signIn);
    if (door.closed !== null && isLudynCli(cli)) {
      this.#waiting.set(`${cli} ${who.id}`, { cli, id: who.id, name: who.name, signIn });
      this.#o.events.publish('signIns.changed', 'sign-ins', null);
      throw new ApiError(409, cli === 'codex' ? 'codex_sign_in_needed' : 'claude_sign_in_needed', `${cli} is not started: nobody is signed in to LUDYN's own sign-in for it.`, { why: door.closed });
    }
    this.#waiting.delete(`${cli} ${who.id}`);
    return { signIn: door.signIn, env: this.env(cli, door.signIn) };
  }

  /** Asks whether somebody is signed in there when that is not known yet, so the door knows. */
  async ask(cli: CliId, signIn: string): Promise<void> {
    const { signIn: id } = this.door(cli, signIn);
    const row = isLudynCli(cli) && id !== '' && !this.#known.has(id) ? this.#rows().find((one) => one.id === id) : undefined;
    if (row) await this.#ask(row);
  }

  /** Whether anybody, in a project or outside, works with this CLI. */
  hasMembers(cli: LudynCli): boolean {
    return this.#o.db.prepare('SELECT 1 FROM members WHERE cli = ? LIMIT 1').get(cli) !== undefined;
  }

  /** What stands still for a CLI: on the user's desk until somebody is signed in. */
  #needed(cli: LudynCli): OwnSignIn['needed'] {
    const waiting = [...this.#waiting.values()].filter((one) => one.cli === cli).map((one) => ({ name: one.name, door: this.door(cli, one.signIn) })).filter((one) => one.door.closed !== null);
    if (waiting.length === 0) return null;
    return { why: waiting[0]!.door.closed!, signIn: waiting[0]!.door.signIn === '' ? null : waiting[0]!.door.signIn, names: [...new Set(waiting.map((one) => one.name).filter((name) => name !== ''))] };
  }

  /** Members without a sign-in go to the one LUDYN uses for their CLI. */
  settle(): string[] {
    const moved: string[] = [];
    for (const cli of CLIS_WITH_OWN_SIGN_INS) {
      const id = this.usual(cli);
      if (id === '') continue;
      const without = (this.#o.db.prepare("SELECT id FROM members WHERE cli = ? AND sign_in = ''").all(cli) as Array<{ id: string }>).map((row) => row.id);
      if (without.length > 0) this.#o.db.prepare("UPDATE members SET sign_in = ?, updated_at = ? WHERE cli = ? AND sign_in = ''").run(id, new Date().toISOString(), cli);
      moved.push(...without);
    }
    return moved;
  }

  /**
   * Members that worked on the user's own sign-in, from before LUDYN used only its own: written down once, for the one card
   * on the desk that says so. Their earlier conversations stay where they are.
   */
  noteEarlier(): void {
    const { db } = this.#o;
    if (db.prepare('SELECT 1 FROM sign_ins_moved').get() !== undefined) return;
    const names = (db.prepare("SELECT m.name FROM members m WHERE m.cli IN ('claude-code', 'codex') AND m.sign_in = '' AND EXISTS (SELECT 1 FROM sessions s WHERE s.member_id = m.id AND s.sign_in = '') ORDER BY m.created_at").all() as Array<{ name: string }>).map((row) => row.name);
    db.prepare('INSERT INTO sign_ins_moved (one, names, seen) VALUES (1, ?, ?)').run(JSON.stringify(names), names.length === 0 ? 1 : 0);
  }
  seenEarlier(): void {
    this.#o.db.prepare('UPDATE sign_ins_moved SET seen = 1').run();
    this.#changed();
  }

  // ---- what a CLI is started with ------------------------------------------------------------------------------------

  /** What a member's `signIn` may be: a sign-in of the same CLI. Nothing said: the one LUDYN uses for it. */
  choice(cli: CliId, value: unknown): string {
    if (value === undefined || value === null || value === '') return this.usual(cli);
    const row = typeof value === 'string' ? this.#rows().find((one) => one.id === value) : undefined;
    if (!row || row.cli !== cli) throw unprocessable('invalid_sign_in', 'signIn must be "" or the ID of a sign-in of the same CLI.');
    return row.name === '' ? '' : row.id;
  }

  /** The name a member's or a session's sign-in has, or null when it has none. */
  nameOf(signIn: string): string | null {
    return signIn === '' ? null : (this.#rows().find((one) => one.id === signIn)?.name ?? null);
  }

  /** What a member's card shows: the sign-in's name, or null while its CLI has only one. */
  shownName(cli: CliId, signIn: string): string | null {
    return this.named(cli).length < 2 ? null : (this.nameOf(signIn) ?? '');
  }

  /** The IDs of a CLI's sign-ins, oldest first; Antigravity CLI has none of LUDYN's. */
  named(cli: CliId): string[] {
    return this.#rows().filter((row) => row.cli === cli && row.name !== '').map((row) => row.id);
  }

  /** The sign-in LUDYN uses for a CLI: the one the user chose, else the oldest; '' while there is none. */
  usual(cli: CliId): string {
    const named = this.named(cli);
    const chosen = isLudynCli(cli) ? (this.#o.chosen?.(cli) ?? '') : '';
    return named.includes(chosen) ? chosen : (named[0] ?? '');
  }
  /** Its folder, or null while there is none. */
  usualFolder(cli: LudynCli): string | null {
    const id = this.usual(cli);
    return id === '' ? null : this.#folder(id);
  }
  /** The folder of every sign-in of a CLI. */
  folders(cli: LudynCli): string[] {
    return this.named(cli).map((id) => this.#folder(id));
  }

  /** For work that is no member's (a round table, a commit message): through the door like any other start. */
  async signedInEnv(cli: CliId): Promise<NodeJS.ProcessEnv> {
    await this.ask(cli, '');
    return this.enter(cli, '', { id: '', name: '' }).env;
  }

  /** The folder all of them are in, and the one a member's start would use. */
  get root(): string {
    return path.dirname(this.#folder('sin_0'));
  }
  folderOf(cli: CliId, signIn: string): string | null {
    const { signIn: id } = this.door(cli, signIn);
    return id === '' ? null : this.#folder(id);
  }

  /** For a call to a copy of a member's conversation: on the member's own sign-in, and nobody is started for it later. */
  async forCall(cli: CliId, signIn: string): Promise<{ signIn: string; env: NodeJS.ProcessEnv }> {
    await this.ask(cli, signIn);
    return this.enter(cli, signIn, { id: '', name: '' });
  }

  /**
   * LUDYN's own environment, pointed at a sign-in's folder. Without one (nothing was made yet) it names a folder that is
   * not there, never the user's own: whoever asks only to look finds nothing.
   */
  env(cli: CliId, signIn: string): NodeJS.ProcessEnv {
    const variable = FOLDER_VARIABLE[cli];
    if (variable === undefined) return this.#o.env;
    const env: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(this.#o.env)) if (!KEYS_THAT_WIN.test(name) && name.toUpperCase() !== variable) env[name] = value;
    env[variable] = this.#folder(signIn || this.usual(cli) || 'none');
    return env;
  }

  // ---- the first sign-in ---------------------------------------------------------------------------------------------

  own(): OwnSignIns {
    const row = this.#o.db.prepare('SELECT names, seen FROM sign_ins_moved').get() as { names: string; seen: number } | undefined;
    return {
      items: CLIS_WITH_OWN_SIGN_INS.map((cli) => ({ cli, chosen: this.usual(cli), needed: this.#needed(cli) })),
      moved: row && row.seen === 0 ? (JSON.parse(row.names) as string[]) : null,
    };
  }

  #cli(input: unknown): LudynCli {
    if (!isLudynCli(input)) throw unprocessable('invalid_cli', `cli must be one of: ${CLIS_WITH_OWN_SIGN_INS.join(', ')}.`);
    return input;
  }

  /** The sign-in LUDYN uses for a CLI, made when there is none yet. Signing in comes next, then useOwn. */
  makeOwn(input: Record<string, unknown>): SignIn {
    const cli = this.#cli(input['cli']);
    return this.get(this.usual(cli) || this.create({ cli, name: this.#o.ownName?.() ?? 'LUDYN' }).id);
  }

  /** Somebody is signed in there: members without a sign-in go to it, and what waited starts. */
  async useOwn(input: Record<string, unknown>): Promise<{ members: number }> {
    const id = this.usual(this.#cli(input['cli']));
    if (id === '') throw notFound('cli_sign_in_not_found', 'No sign-in has this ID.');
    await this.check({ id, again: true });
    if (this.#known.get(id)?.state !== 'in') throw conflict('sign_in_not_in', 'Nobody is signed in there yet.');
    const moved = this.settle();
    this.#changed();
    this.#o.onMoved?.(moved);
    return { members: moved.length };
  }

  /** Which one new members and round tables use from now on. */
  choose(value: unknown): OwnSignIns {
    const row = typeof value === 'string' ? this.#rows().find((one) => one.id === value) : undefined;
    if (!row || !isLudynCli(row.cli)) throw unprocessable('invalid_sign_in', 'signIn must be the ID of a sign-in of Claude Code or Codex.');
    this.#o.choose?.(row.cli, row.id);
    this.#o.onMoved?.(this.settle());
    this.#changed();
    return this.own();
  }

  // ---- adding, naming, taking away -----------------------------------------------------------------------------------

  #name(cli: CliId, input: unknown, except = ''): string {
    const name = typeof input === 'string' ? input.trim() : '';
    if (name === '' || name.length > NAME_LIMIT) throw unprocessable('invalid_name', `name must be 1 to ${NAME_LIMIT} characters.`);
    if (this.#rows().some((row) => row.cli === cli && row.id !== except && row.name.toLowerCase() === name.toLowerCase())) throw conflict('sign_in_name_taken', 'This CLI already has a sign-in with this name.');
    return name;
  }

  create(input: Record<string, unknown>): SignIn {
    const cli = CLI_IDS.find((one) => one === input['cli']);
    if (!cli) throw unprocessable('invalid_cli', `cli must be one of: ${CLI_IDS.join(', ')}.`);
    if (!isLudynCli(cli)) throw unprocessable('one_sign_in_only', 'This CLI can be signed in to one account at a time.');
    const name = this.#name(cli, input['name']);
    const from = this.usualFolder(cli);
    const id = newId('sin');
    mkdirSync(this.#folder(id), { recursive: true });
    // Without this Codex may keep every account in the same place of Windows' own store.
    if (cli === 'codex') writeFileSync(path.join(this.#folder(id), 'config.toml'), 'cli_auth_credentials_store = "file"\n', 'utf8');
    this.#o.onMade?.(cli, this.#folder(id), from);
    this.#o.db.prepare('INSERT INTO sign_ins (id, cli, name, created_at) VALUES (?, ?, ?, ?)').run(id, cli, name, new Date().toISOString());
    this.#known.set(id, { state: 'out', at: new Date().toISOString() });
    this.#changed();
    this.#o.onNames?.(cli);
    return this.get(id);
  }

  rename(id: string, input: Record<string, unknown>): SignIn {
    const row = this.#row(id);
    if (row.name === '') throw unprocessable('default_sign_in', 'The sign-in the CLI already uses has no name of its own.');
    this.#o.db.prepare('UPDATE sign_ins SET name = ? WHERE id = ?').run(this.#name(row.cli, input['name'], id), id);
    this.#changed();
    this.#o.onNames?.(row.cli);
    return this.get(id);
  }

  /** Refuses the default one, one that members use, and one the user is signing in to. */
  #removable(id: string): Row {
    const row = this.#row(id);
    if (row.name === '') throw unprocessable('default_sign_in', 'The sign-in the CLI already uses cannot be removed here.');
    const running = this.#o.db.prepare("SELECT 1 FROM sessions WHERE sign_in = ? AND state = 'running' LIMIT 1").get(id) !== undefined;
    if (running || this.#present(row).members > 0) throw conflict('sign_in_in_use', 'Members use this sign-in. Give them another one first.');
    const run = this.#runs.get(id);
    if (run?.process && !run.stopped) throw conflict('sign_in_open', 'Signing in is still open. Close it first.');
    return row;
  }

  /** The folder goes with it: the sign-in and the conversations the CLI kept there. */
  async remove(id: string): Promise<void> {
    this.#removable(id);
    // Closed a moment ago, or being asked about: its folder is still in use until that is over.
    await this.#runs.get(id)?.over;
    await this.#asking.get(id);
    const row = this.#removable(id);
    // Before the row: a file still held by a CLI leaves the sign-in in the list, to be tried again.
    try {
      rmSync(this.#folder(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      throw conflict('sign_in_folder_held', 'A program still holds a file of this sign-in.');
    }
    this.#o.db.prepare('DELETE FROM sign_ins WHERE id = ?').run(id);
    this.#known.delete(id);
    this.#runs.delete(id);
    if (isLudynCli(row.cli) && this.#o.chosen?.(row.cli) === id) this.#o.choose?.(row.cli, '');
    this.#changed();
    this.#o.onRemoved?.(id);
    this.#o.onNames?.(row.cli);
  }

  // ---- is somebody signed in ------------------------------------------------------------------------------------------

  /** Asks the CLIs. Without `again`, only the sign-ins nobody asked about since LUDYN opened. */
  async check(input: { cli?: unknown; id?: unknown; again?: unknown } = {}): Promise<SignInList> {
    const wanted = this.#rows().filter((row) => (input.id === undefined || row.id === input.id) && (input.cli === undefined || row.cli === input.cli) && (input.again === true || !this.#known.has(row.id)));
    await Promise.all(wanted.map((row) => this.#ask(row)));
    return this.list();
  }

  /** Asked again only when it was thought to be signed out: a turn just ended, so the user may have signed in there. */
  maybeIn(cli: CliId, signIn: string): void {
    const id = signIn || this.usual(cli) || defaultId(cli);
    const row = this.#known.get(id)?.state === 'out' ? this.#rows().find((one) => one.id === id) : undefined;
    if (row) void this.#ask(row);
  }

  #ask(row: Row): Promise<SignInState> {
    const under = this.#asking.get(row.id);
    if (under) return under;
    const asked = this.#status(row).then((state) => {
      const before = this.#known.get(row.id)?.state;
      this.#asking.delete(row.id);
      this.#known.set(row.id, { state, at: new Date().toISOString() });
      if (before !== state && this.#o.db.isOpen) this.#changed();
      return state;
    });
    this.#asking.set(row.id, asked);
    return asked;
  }

  #status(row: Row): Promise<SignInState> {
    return new Promise((resolve) => {
      const env = this.env(row.cli, row.id);
      const executable = resolveCli(this.#o.adapters[row.cli], env, this.#o.cliPath(row.cli));
      if (!executable) return resolve('unknown');
      try {
        const { file, args } = startCommand(executable, COMMANDS[row.cli].status, env);
        const child = spawn(file, typeof args === 'string' ? [args] : args, {
          // Not in a project: a project's own settings have no say in who is signed in.
          cwd: this.#o.home,
          env: { ...terminalEnvironment(env, {}), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
          stdio: 'ignore',
          windowsHide: true,
          windowsVerbatimArguments: typeof args === 'string',
        });
        const answered = (state: SignInState) => (clearTimeout(limit), this.#statuses.delete(give), resolve(state));
        const give = () => (endChild(child), child.unref(), answered('unknown'));
        const limit = setTimeout(give, STATUS_LIMIT_MS);
        this.#statuses.add(give);
        child.on('error', () => answered('unknown'));
        child.on('exit', (code) => answered(code === 0 ? 'in' : code === 1 ? 'out' : 'unknown'));
      } catch {
        resolve('unknown');
      }
    });
  }

  // ---- the terminal the user signs in in -----------------------------------------------------------------------------

  /** Opens the CLI's own sign-in. Open already: that one goes on. */
  open(id: string): SignIn {
    const row = this.#row(id);
    const before = this.#runs.get(id);
    if (before?.process) return this.get(id);
    const env = this.env(row.cli, id);
    const executable = resolveCli(this.#o.adapters[row.cli], env, this.#o.cliPath(row.cli));
    if (!executable) throw unprocessable('cli_not_found', `${this.#o.adapters[row.cli].displayName} is not installed on this computer.`);
    const { file, args } = startCommand(executable, COMMANDS[row.cli].signIn, env);
    const process = this.#o.host.spawn({ file, args, cwd: this.#o.home, env: terminalEnvironment(env, { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }), columns: COLUMNS, rows: ROWS });
    let over = () => {};
    const run: Run = { process, settling: false, stopped: false, over: new Promise((resolve) => (over = resolve)), output: '', sinks: before?.sinks ?? new Set() };
    this.#runs.set(id, run);
    for (const sink of run.sinks) sink.send({ type: 'ready', command: { state: 'running' } });
    process.onData((data) => {
      run.output = (run.output + data).slice(-KEPT_CHARACTERS);
      for (const sink of run.sinks) sink.send({ type: 'output', data });
    });
    process.onExit(() => {
      run.process = null;
      for (const sink of run.sinks) sink.send({ type: 'exit', command: { state: 'exited' } });
      if (!this.#o.db.isOpen) return over();
      // Asked afresh, not with an answer from before the end; said even when it is the same: the window waits for it.
      run.settling = true;
      void Promise.resolve(this.#asking.get(id)).then(() => this.#ask(row)).then(() => {
        run.settling = false;
        if (this.#o.db.isOpen) this.#changed();
        over();
      });
    });
    this.#changed();
    return this.get(id);
  }

  stop(id: string): void {
    this.#row(id);
    const run = this.#runs.get(id);
    if (!run?.process) return;
    run.stopped = true;
    run.process.kill();
  }

  exists(id: string): boolean {
    return this.#rows().some((row) => row.id === id);
  }

  attach(id: string, sink: SignInTerminalSink): () => void {
    let run = this.#runs.get(id);
    if (!run) this.#runs.set(id, (run = { process: null, settling: false, stopped: false, over: Promise.resolve(), output: '', sinks: new Set() }));
    sink.send({ type: 'ready', command: { state: run.process ? 'running' : 'exited' } });
    if (run.output !== '') sink.send({ type: 'output', data: run.output });
    const { sinks } = run;
    sinks.add(sink);
    return () => sinks.delete(sink);
  }

  /** What the user types there, for example a code from the browser. */
  input(id: string, data: string): void {
    this.#runs.get(id)?.process?.write(data);
  }

  resize(id: string, columns: number, rows: number): void {
    if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 2 || rows < 1 || columns > 1000 || rows > 1000) return;
    this.#runs.get(id)?.process?.resize(columns, rows);
  }

  close(): void {
    for (const give of [...this.#statuses]) give();
    for (const run of this.#runs.values()) {
      try {
        run.process?.kill();
      } catch {
        // Already ended.
      }
    }
  }
}

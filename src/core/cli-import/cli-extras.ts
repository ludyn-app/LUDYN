import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { EXTRA_CLIS, type Brought, type CliExtrasView, type ExtraCli, type ExtraOrigin, type FoundServer, type FoundSkill, type LookedAt } from '../../shared/cli-extras.ts';
import { ApiError, conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { randomBytes } from 'node:crypto';
import { entryFor, keysOf, nameProblem, typeOf } from './servers.ts';
import { lookForServers, lookForSkills, skillHead, userFolders, type Entry, type SourceServer } from './sources.ts';
import { readToml, tomlTable, withoutTable } from './toml.ts';

// The MCP servers and skills members get besides LUDYN's own tools. They are kept in the folders of LUDYN's sign-ins, in
// every one of the CLI they are for:
// - Claude Code: ludyn-mcp.json in the folder, given to each start with --mcp-config. Not .claude.json: Claude Code writes
//   that one while it runs, and would put its own copy over what LUDYN wrote.
// - Codex: [mcp_servers.<name>] in config.toml, which Codex reads from CODEX_HOME.
// - Skills: skills/<name>, a copy. Codex calls that place the older one and still reads it; the newer one is in the user's
//   own folder, so LUDYN does not use it.
// The database keeps only what each is called and where it came from. A value may be somebody's key: it goes from file to
// file, and no answer, event, log or error here carries one.

export const CLAUDE_SERVERS_FILE = 'ludyn-mcp.json';
const SKILL_LIMIT = { files: 2_000, bytes: 50 * 1024 * 1024 };
/** Claude Code uses these two names itself. */
const SKILL_NAMES_TAKEN = new Set(['synced', 'anthropic-skills']);

export interface CliExtrasOptions {
  db: DatabaseSync;
  events: EventHub;
  env: NodeJS.ProcessEnv;
  /** The folder of every sign-in of a CLI made in LUDYN. */
  folders(cli: ExtraCli): string[];
  projectFolder(projectId: string): string | undefined;
}

type Fields = Record<string, unknown>;
interface ServerRow { cli: ExtraCli; name: string; origin: ExtraOrigin; file: string; source_name: string; project_folder: string }
interface SkillRow { cli: ExtraCli; folder: string; origin: ExtraOrigin; file: string }

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const unreadable = () => new ApiError(409, 'cli_settings_unreadable', "The settings of LUDYN's own sign-in could not be read.");

const aside = () => `ludyn-${randomBytes(6).toString('hex')}`;
/** Beside the file, then in its place: a crash leaves the old one whole. */
function putFile(file: string, text: string): void {
  const beside = `${file}.${aside()}`;
  writeFileSync(beside, text, 'utf8');
  try {
    renameSync(beside, file);
  } catch (error) {
    rmSync(beside, { force: true });
    throw error;
  }
}

export class CliExtras {
  #o: CliExtrasOptions;

  constructor(options: CliExtrasOptions) {
    this.#o = options;
  }

  // ---- what members have ------------------------------------------------------------------------------------------------

  #servers(): ServerRow[] {
    return this.#o.db.prepare('SELECT cli, name, origin, file, source_name, project_folder FROM cli_servers ORDER BY name COLLATE NOCASE, cli').all() as unknown as ServerRow[];
  }
  #skills(): SkillRow[] {
    return this.#o.db.prepare('SELECT cli, folder, origin, file FROM cli_skills ORDER BY folder COLLATE NOCASE, cli').all() as unknown as SkillRow[];
  }
  #ready(): ExtraCli[] {
    return EXTRA_CLIS.filter((cli) => this.#o.folders(cli).length > 0);
  }

  #entries(cli: ExtraCli, folder: string): Record<string, Entry> {
    const file = path.join(folder, cli === 'codex' ? 'config.toml' : CLAUDE_SERVERS_FILE);
    if (!existsSync(file)) return {};
    try {
      const text = readFileSync(file, 'utf8');
      const all = cli === 'codex' ? readToml(text)['mcp_servers'] : (JSON.parse(text) as Fields)['mcpServers'];
      return isObject(all) ? (all as Record<string, Entry>) : {};
    } catch {
      throw unreadable();
    }
  }

  view(): CliExtrasView {
    const ready = this.#ready();
    const has = Object.fromEntries(ready.map((cli) => {
      try {
        return [cli, this.#entries(cli, this.#o.folders(cli)[0]!)];
      } catch {
        return [cli, {}];
      }
    })) as Partial<Record<ExtraCli, Record<string, Entry>>>;
    return {
      ready,
      servers: this.#servers().flatMap((row) => {
        const entry = has[row.cli]?.[row.name];
        return entry ? [{ cli: row.cli, name: row.name, type: typeOf(row.cli, entry), keys: keysOf(entry), origin: row.origin, file: row.file }] : [];
      }),
      skills: this.#skills().flatMap((row) => {
        const folder = this.#o.folders(row.cli)[0];
        const file = folder && path.join(folder, 'skills', row.folder, 'SKILL.md');
        if (!file || !existsSync(file)) return [];
        const head = skillHead(readFileSync(file, 'utf8'));
        return [{ cli: row.cli, folder: row.folder, name: head.name || row.folder, description: head.description, origin: row.origin, file: row.file }];
      }),
      instructions: this.#o.folders('claude-code').some((folder) => this.#pointsBack(folder)),
    };
  }

  /** What a start of Claude Code is given besides LUDYN's own tools; null when there is nothing. */
  static claudeServersFile(env: NodeJS.ProcessEnv): string | null {
    const file = env['CLAUDE_CONFIG_DIR'] ? path.join(env['CLAUDE_CONFIG_DIR'], CLAUDE_SERVERS_FILE) : null;
    return file && existsSync(file) ? file : null;
  }

  // ---- looking at the user's own ------------------------------------------------------------------------------------------

  #project(input: Fields): string | undefined {
    return typeof input['projectId'] === 'string' && input['projectId'] !== '' ? this.#o.projectFolder(input['projectId']) : undefined;
  }
  #idOf = (one: SourceServer) => `${one.origin}/${one.name}`;

  /** Reads the user's own Claude Code and Codex, because they asked for it now. */
  look(input: Fields): LookedAt {
    const servers = lookForServers(this.#o.env, this.#project(input));
    const skills = lookForSkills(this.#o.env);
    const have = this.#servers(), haveSkills = this.#skills();
    return {
      servers: servers.found.map((one): FoundServer => {
        const problem: FoundServer['problem'] = {};
        for (const cli of EXTRA_CLIS) {
          const made = entryFor(cli, one.name, one.cli, one.entry);
          if ('problem' in made) problem[cli] = made.problem;
        }
        return { id: this.#idOf(one), name: one.name, type: typeOf(one.cli, one.entry), origin: one.origin, file: one.file, keys: keysOf(one.entry), problem, has: have.filter((row) => row.name === one.name).map((row) => row.cli) };
      }),
      skills: skills.found.map(({ path: _path, ...one }): FoundSkill => ({ ...one, has: haveSkills.filter((row) => row.folder.toLowerCase() === one.folder.toLowerCase()).map((row) => row.cli) })),
      instructions: existsSync(this.#instructions().file),
      unread: [...servers.unread, ...skills.unread],
    };
  }

  // ---- MCP servers --------------------------------------------------------------------------------------------------------

  #to(input: unknown): ExtraCli[] {
    const to = EXTRA_CLIS.filter((cli) => Array.isArray(input) && input.includes(cli));
    if (to.length === 0) throw unprocessable('invalid_cli', `to must name at least one of: ${EXTRA_CLIS.join(', ')}.`);
    if (to.some((cli) => this.#o.folders(cli).length === 0)) throw conflict('cli_not_signed_in_here', 'That CLI is not signed in to inside LUDYN yet.');
    return to;
  }

  /** Puts one server into every sign-in of the CLI, or takes it out (null). */
  #put(cli: ExtraCli, name: string, entry: Entry | null): void {
    const written = this.#o.folders(cli).map((folder): [string, string] => {
      const file = path.join(folder, cli === 'codex' ? 'config.toml' : CLAUDE_SERVERS_FILE);
      if (cli === 'claude-code') {
        const { [name]: _before, ...rest } = this.#entries(cli, folder);
        return [file, `${JSON.stringify({ mcpServers: entry ? { ...rest, [name]: entry } : rest }, null, 2)}\n`];
      }
      this.#entries(cli, folder);
      const text = existsSync(file) ? readFileSync(file, 'utf8').replaceAll('\r\n', '\n') : 'cli_auth_credentials_store = "file"\n';
      const without = withoutTable(text, ['mcp_servers', name]).trimEnd();
      const next = `${without}\n${entry ? `\n${tomlTable(['mcp_servers', name], entry as never)}` : ''}`;
      // Read back before it is kept: whatever this file holds, it stays one Codex can read.
      const there = (readToml(next)['mcp_servers'] as Fields | undefined)?.[name];
      if ((there !== undefined) !== (entry !== null)) throw unreadable();
      return [file, next];
    });
    for (const [file, text] of written) putFile(file, text);
  }

  #keep(cli: ExtraCli, name: string, from: { origin: ExtraOrigin; file: string; name: string; projectFolder: string }): void {
    this.#o.db
      .prepare('INSERT OR REPLACE INTO cli_servers (cli, name, origin, file, source_name, project_folder, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(cli, name, from.origin, from.file, from.name, from.projectFolder, new Date().toISOString());
  }
  #said(): void {
    this.#o.events.publish('cliExtras.changed', 'cli-extras', null);
  }

  bringServers(input: Fields): Brought {
    const to = this.#to(input['to']);
    const ids = Array.isArray(input['items']) ? input['items'].filter((one) => typeof one === 'string') : [];
    if (ids.length === 0) throw unprocessable('invalid_items', 'items must name at least one server.');
    const replace = new Set(Array.isArray(input['replace']) ? input['replace'] : []);
    const project = this.#project(input);
    const { found } = lookForServers(this.#o.env, project);
    const skipped: Brought['skipped'] = [];
    let added = 0;
    for (const id of ids) {
      const one = found.find((each) => this.#idOf(each) === id);
      if (!one) {
        skipped.push({ name: String(id).split('/').slice(1).join('/'), clis: to });
        continue;
      }
      const left: ExtraCli[] = [];
      for (const cli of to) {
        const made = entryFor(cli, one.name, one.cli, one.entry);
        const there = this.#servers().some((row) => row.cli === cli && row.name === one.name);
        if ('problem' in made || (there && !replace.has(id))) {
          left.push(cli);
          continue;
        }
        this.#put(cli, one.name, made.entry);
        this.#keep(cli, one.name, { origin: one.origin, file: one.file, name: one.name, projectFolder: project ?? '' });
      }
      if (left.length < to.length) added += 1;
      if (left.length > 0) skipped.push({ name: one.name, clis: left });
    }
    this.#said();
    return { added, skipped };
  }

  /** One the user wrote in LUDYN: { name, type, command, args, env, url, headers, to }. */
  addServer(input: Fields): Brought {
    const to = this.#to(input['to']);
    const name = typeof input['name'] === 'string' ? input['name'].trim() : '';
    const wrong = nameProblem(name);
    if (wrong) throw unprocessable(wrong === 'reserved' ? 'server_name_reserved' : 'invalid_server_name', 'name must be 1 to 64 letters, digits, - or _.');
    const said = (key: string) => (typeof input[key] === 'string' ? input[key].trim() : '');
    const pairs = (key: string) => (isObject(input[key]) ? Object.fromEntries(Object.entries(input[key]).filter(([one, value]) => one !== '' && typeof value === 'string')) : {});
    let entry: Entry;
    if (input['type'] === 'http') {
      if (!/^https?:\/\/\S+$/.test(said('url'))) throw unprocessable('invalid_server_url', 'url must begin with http:// or https://.');
      const headers = pairs('headers');
      entry = { type: 'http', url: said('url'), ...(Object.keys(headers).length > 0 ? { headers } : {}) };
    } else {
      if (said('command') === '') throw unprocessable('invalid_server_command', 'command must not be empty.');
      const env = pairs('env');
      entry = { type: 'stdio', command: said('command'), args: Array.isArray(input['args']) ? input['args'].filter((one) => typeof one === 'string') : [], ...(Object.keys(env).length > 0 ? { env } : {}) };
    }
    if (input['replace'] !== true && this.#servers().some((row) => to.includes(row.cli) && row.name === name)) throw conflict('server_name_taken', 'There is one of this name already.');
    const made = to.map((cli) => [cli, entryFor(cli, name, 'claude-code', entry)] as const);
    if (made.some(([, one]) => 'problem' in one)) throw unprocessable('server_not_for_cli', 'This CLI cannot use a server written like this.');
    for (const [cli, one] of made) {
      this.#put(cli, name, (one as { entry: Entry }).entry);
      this.#keep(cli, name, { origin: 'hand', file: '', name, projectFolder: '' });
    }
    this.#said();
    return { added: 1, skipped: [] };
  }

  #server(cli: string, name: string): ServerRow {
    const row = this.#servers().find((one) => one.cli === cli && one.name === name);
    if (!row) throw notFound('cli_extra_not_found', 'Members have no such server.');
    return row;
  }
  removeServer(cli: string, name: string): void {
    const row = this.#server(cli, name);
    this.#put(row.cli, row.name, null);
    this.#o.db.prepare('DELETE FROM cli_servers WHERE cli = ? AND name = ?').run(row.cli, row.name);
    this.#said();
  }
  /** Copied again from where it came from, as it is there now. */
  againServer(cli: string, name: string): void {
    const row = this.#server(cli, name);
    const one = row.origin === 'hand' ? undefined : lookForServers(this.#o.env, row.project_folder || undefined).found.find((each) => each.origin === row.origin && each.name === row.source_name);
    if (!one) throw conflict('cli_extra_source_gone', 'It is not there any more.');
    const made = entryFor(row.cli, row.name, one.cli, one.entry);
    if ('problem' in made) throw unprocessable('server_not_for_cli', 'This CLI cannot use a server written like this.');
    this.#put(row.cli, row.name, made.entry);
    this.#keep(row.cli, row.name, { origin: row.origin, file: one.file, name: row.source_name, projectFolder: row.project_folder });
    this.#said();
  }

  // ---- skills --------------------------------------------------------------------------------------------------------------

  /** Copies a skill's whole folder; links inside it are left out, so nothing outside it comes along. */
  #copySkill(from: string, to: string): void {
    let files = 0, bytes = 0;
    const copy = (a: string, b: string) => {
      mkdirSync(b, { recursive: true });
      for (const name of readdirSync(a)) {
        const one = path.join(a, name);
        const what = lstatSync(one);
        if (what.isSymbolicLink()) continue;
        if (what.isDirectory()) copy(one, path.join(b, name));
        else if (what.isFile()) {
          files += 1;
          bytes += what.size;
          if (files > SKILL_LIMIT.files || bytes > SKILL_LIMIT.bytes) throw unprocessable('skill_too_large', 'This skill has too many files, or they are too large.');
          copyFileSync(one, path.join(b, name));
        }
      }
    };
    const beside = `${to}.${aside()}`;
    const before = `${to}.${aside()}`;
    mkdirSync(path.dirname(to), { recursive: true });
    try {
      copy(from, beside);
      if (existsSync(to)) renameSync(to, before);
      try {
        renameSync(beside, to);
      } catch (error) {
        if (existsSync(before)) renameSync(before, to);
        throw error;
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw conflict('skill_folder_held', 'A program still holds a file of this skill.');
    } finally {
      for (const left of [beside, before]) rmSync(left, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }
  #putSkill(cli: ExtraCli, folder: string, from: string): void {
    for (const home of this.#o.folders(cli)) this.#copySkill(from, path.join(home, 'skills', folder));
  }
  #keepSkill(cli: ExtraCli, folder: string, origin: ExtraOrigin, file: string): void {
    this.#o.db.prepare('INSERT OR REPLACE INTO cli_skills (cli, folder, origin, file, added_at) VALUES (?, ?, ?, ?, ?)').run(cli, folder, origin, file, new Date().toISOString());
  }

  bringSkills(input: Fields): Brought {
    const to = this.#to(input['to']);
    const ids = Array.isArray(input['items']) ? input['items'].filter((one) => typeof one === 'string') : [];
    if (ids.length === 0) throw unprocessable('invalid_items', 'items must name at least one skill.');
    const replace = new Set(Array.isArray(input['replace']) ? input['replace'] : []);
    const { found } = lookForSkills(this.#o.env);
    const skipped: Brought['skipped'] = [];
    let added = 0;
    for (const id of ids) {
      const one = found.find((each) => each.id === id);
      const left: ExtraCli[] = [];
      for (const cli of to) {
        // By the folder, on a disk that does not tell capitals apart; also one LUDYN did not put there.
        const there = one && this.#o.folders(cli).some((home) => existsSync(path.join(home, 'skills', one.folder)));
        if (!one || SKILL_NAMES_TAKEN.has(one.folder.toLowerCase()) || (there && !replace.has(id))) {
          left.push(cli);
          continue;
        }
        this.#putSkill(cli, one.folder, one.path);
        this.#keepSkill(cli, one.folder, one.origin, one.file);
      }
      if (left.length < to.length) added += 1;
      if (left.length > 0) skipped.push({ name: one?.folder ?? String(id).split('/').slice(1).join('/'), clis: left });
    }
    this.#said();
    return { added, skipped };
  }

  #skill(cli: string, folder: string): SkillRow {
    const row = this.#skills().find((one) => one.cli === cli && one.folder === folder);
    if (!row) throw notFound('cli_extra_not_found', 'Members have no such skill.');
    return row;
  }
  removeSkill(cli: string, folder: string): void {
    const row = this.#skill(cli, folder);
    try {
      for (const home of this.#o.folders(row.cli)) rmSync(path.join(home, 'skills', row.folder), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      throw conflict('skill_folder_held', 'A program still holds a file of this skill.');
    }
    this.#o.db.prepare('DELETE FROM cli_skills WHERE cli = ? AND folder = ?').run(row.cli, row.folder);
    this.#said();
  }
  againSkill(cli: string, folder: string): void {
    const row = this.#skill(cli, folder);
    const one = lookForSkills(this.#o.env).found.find((each) => each.origin === row.origin && each.folder === row.folder);
    if (!one) throw conflict('cli_extra_source_gone', 'It is not there any more.');
    this.#putSkill(row.cli, row.folder, one.path);
    this.#keepSkill(row.cli, row.folder, one.origin, one.file);
    this.#said();
  }

  // ---- the user's own instructions ------------------------------------------------------------------------------------------
  // One line in Claude Code's CLAUDE.md that brings the user's own in (https://code.claude.com/docs/en/memory): the file
  // itself is not opened. Codex has no way to name another file in AGENTS.md, so it is not offered there.

  #instructions(): { file: string; written: string } {
    const file = path.join(userFolders(this.#o.env).claude, 'CLAUDE.md');
    return { file, written: this.#o.env['CLAUDE_CONFIG_DIR'] ? `@${file.replaceAll('\\', '/')}\n` : '@~/.claude/CLAUDE.md\n' };
  }
  #pointsBack(folder: string): boolean {
    const here = path.join(folder, 'CLAUDE.md');
    return existsSync(here) && readFileSync(here, 'utf8') === this.#instructions().written;
  }
  followInstructions(on: unknown): void {
    if (typeof on !== 'boolean') throw unprocessable('invalid_on', 'on must be true or false.');
    const { file, written } = this.#instructions();
    if (on && !existsSync(file)) throw conflict('cli_extra_source_gone', 'It is not there any more.');
    this.#to(['claude-code']);
    for (const folder of this.#o.folders('claude-code')) {
      const here = path.join(folder, 'CLAUDE.md');
      // A file somebody else put there is left alone.
      if (on && !existsSync(here)) writeFileSync(here, written, 'utf8');
      else if (!on && this.#pointsBack(folder)) rmSync(here);
    }
    this.#said();
  }

  // ---- another account ------------------------------------------------------------------------------------------------------

  /** A new sign-in gets what the others of its CLI have. */
  carryOver(cli: ExtraCli, folder: string, from: string | null): void {
    if (from === null) return;
    const have = this.#entries(cli, from);
    const servers = this.#servers().filter((row) => row.cli === cli && have[row.name]);
    if (cli === 'claude-code' && servers.length > 0) putFile(path.join(folder, CLAUDE_SERVERS_FILE), `${JSON.stringify({ mcpServers: Object.fromEntries(servers.map((row) => [row.name, have[row.name]])) }, null, 2)}\n`);
    if (cli === 'codex' && servers.length > 0) {
      const file = path.join(folder, 'config.toml');
      putFile(file, `${readFileSync(file, 'utf8').trimEnd()}\n${servers.map((row) => `\n${tomlTable(['mcp_servers', row.name], have[row.name] as never)}`).join('')}`);
    }
    for (const row of this.#skills()) if (row.cli === cli && existsSync(path.join(from, 'skills', row.folder))) this.#copySkill(path.join(from, 'skills', row.folder), path.join(folder, 'skills', row.folder));
    if (cli === 'claude-code' && this.#pointsBack(from)) writeFileSync(path.join(folder, 'CLAUDE.md'), this.#instructions().written, 'utf8');
  }
}

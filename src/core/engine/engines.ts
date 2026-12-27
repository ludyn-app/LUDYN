import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { EngineScene, EngineState, EngineView } from '../../shared/api-types.ts';
import { conflict } from '../errors.ts';
import type { EventHub } from '../events.ts';
import type { ToolResult, UpstreamTool } from '../own-tools/mcp-client.ts';
import { commandHash, type OwnTools, type ServerConnection } from '../own-tools/own-tools.ts';
import { detectEngine } from '../projects/engine.ts';
import { gradeOf, LINE_TOOLS } from './unity-grades.ts';
import { locateUnityCli, packageTooOld, PIPELINE_PACKAGE, readUnityProject, unitySupported } from './unity-project.ts';
import { argsFor, listWith, objectWith, textOf } from './unity-reply.ts';

// A project's line to its game engine. The line is one own tool server (the official `unity mcp`), registered by the
// user's press on this computer only; OwnTools starts it, relays it and keeps its calls. What is added here: whether
// the editor behind it can be used. "The line runs" says nothing about that: `unity mcp` starts without an editor.
// LUDYN never opens or closes the editor and never answers its dialogs.

/** How long LUDYN's own question to the editor may take; past it the editor is busy. */
export const ASK_MS = 10_000;

/** What LUDYN starts in place of the installed CLI (tests): the program, and arguments before `mcp`. */
export interface UnityCli {
  command: string;
  prefix?: string[];
}

export interface EnginesDeps {
  db: DatabaseSync;
  events: EventHub;
  ownTools: OwnTools;
  folderOf(projectId: string): string | undefined;
  env: NodeJS.ProcessEnv;
  unityCli?: UnityCli;
  askMs?: number;
}

/** What the editor said when last asked. */
export interface EngineLook {
  state: EngineState;
  /** The editor's or the CLI's own words, for the user; '' when there are none. */
  detail: string;
  playing: boolean;
  paused: boolean;
  frame: number | null;
  codeLoads: number | null;
  /** The open scenes; null when not asked or not readable. */
  scenes: EngineScene[] | null;
  at: string;
}

export interface LinkRow {
  project_id: string;
  server_id: string;
  engine: 'unity';
  approved_at: string;
}

// Unity's own data collection is off for the copy LUDYN starts; the user's own setting is not touched.
// https://docs.unity.com/en-us/unity-cli/data-collection-privacy-controls/turn-off-data-collection (2026-12-19)
const QUIET_ENV = { DO_NOT_TRACK: '1', UNITY_NO_CLI_INVOKED_TELEMETRY: '1', UNITY_NO_CRASH_REPORT: '1', UNITY_NO_UPDATE_CHECK: '1' };

const real = (folder: string): string => {
  let at = path.resolve(folder);
  try {
    at = realpathSync.native(at);
  } catch {
    // Not there (any more): compared as written.
  }
  return at.replace(/[\\/]+$/, '').toLowerCase().normalize('NFC');
};
export const sameFolder = (a: string, b: string): boolean => real(a) === real(b);

const numberOf = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export class Engines {
  readonly #deps: EnginesDeps;
  readonly #looks = new Map<string, EngineLook>();
  readonly #asking = new Map<string, Promise<EngineLook>>();

  constructor(deps: EnginesDeps) {
    this.#deps = deps;
  }

  linkOf(projectId: string): LinkRow | undefined {
    return this.#deps.db.prepare('SELECT * FROM engine_links WHERE project_id = ?').get(projectId) as LinkRow | undefined;
  }

  linkOfServer(serverId: string): LinkRow | undefined {
    return this.#deps.db.prepare('SELECT * FROM engine_links WHERE server_id = ?').get(serverId) as LinkRow | undefined;
  }

  links(): LinkRow[] {
    return this.#deps.db.prepare('SELECT * FROM engine_links').all() as unknown as LinkRow[];
  }

  changed(projectId: string): void {
    this.#deps.events.publish('engine.changed', projectId, { projectId });
  }

  // ---- connecting -------------------------------------------------------------------------------------------------

  #cli(): UnityCli | null {
    if (this.#deps.unityCli) return this.#deps.unityCli.command === '' ? null : this.#deps.unityCli;
    const found = locateUnityCli(this.#deps.env);
    return found ? { command: found } : null;
  }

  #connection(folder: string): ServerConnection | null {
    const cli = this.#cli();
    if (!cli) return null;
    return { command: cli.command, args: [...(cli.prefix ?? []), 'mcp', '--project-path', folder, '--tools', LINE_TOOLS.join(',')], cwd: folder, env: { ...QUIET_ENV } };
  }

  /** What has to be put right before the line can be used, from files alone. */
  #missing(folder: string, engine: string): EngineState | null {
    const unity = engine.startsWith('unity-') ? readUnityProject(folder) : null;
    if (!unity || !unitySupported(unity.version)) return 'unsupported';
    if (!this.#cli()) return 'no_cli';
    if (unity.package === null) return 'no_package';
    return packageTooOld(unity.package) ? 'package_old' : null;
  }

  /** The engine part of a project's settings; null when its folder holds no engine LUDYN knows. */
  view(projectId: string): EngineView | null {
    const folder = this.#deps.folderOf(projectId);
    const engine = folder ? detectEngine(folder) : '';
    if (!folder || engine === '') return null;
    const unity = engine.startsWith('unity-') ? readUnityProject(folder) : null;
    const link = this.linkOf(projectId);
    const connection = this.#connection(folder);
    const missing = this.#missing(folder, engine);
    const look = this.#looks.get(projectId);
    const hash = connection ? commandHash('command', connection) : null;
    return {
      projectId,
      engine,
      version: unity?.version ?? '',
      packageVersion: unity?.package ?? null,
      installCommand: `unity pipeline install --project-path "${folder}"`,
      packageName: PIPELINE_PACKAGE,
      connected: link !== undefined,
      serverId: link?.server_id ?? null,
      command: connection ? [connection.command!, ...connection.args!].map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(' ') : null,
      commandHash: hash,
      // What would be started now is no longer what the user agreed to (the CLI moved, or LUDYN's list grew).
      outdated: link !== undefined && hash !== null && this.#deps.ownTools.get(link.server_id).commandHash !== hash,
      state: missing ?? (link ? (look?.state ?? 'not_checked') : 'not_connected'),
      detail: missing === null && link ? (look?.detail ?? '') : '',
      playing: look?.playing ?? false,
      scenes: look?.scenes ?? null,
      checkedAt: look?.at ?? null,
      ...this.turnsOf(projectId),
      roles: link ? this.#deps.ownTools.grants(projectId).filter((grant) => grant.serverId === link.server_id && grant.target === 'role' && !grant.take).map((grant) => grant.targetId!) : [],
      changedTools: link ? this.#deps.ownTools.get(link.server_id).tools.filter((tool) => tool.isNew).map(({ name, definition }) => ({ name, definition })) : [],
    };
  }

  /** Who has the editor and who waits for it (EngineTurns). Set by core. */
  turnsOf: (projectId: string) => Pick<EngineView, 'holder' | 'wait'> = () => ({ holder: null, wait: null });

  /** The user's choice of roles: exactly these have the engine's tools. Grants to one member are left as they are. */
  setRoles(projectId: string, roles: string[]): void {
    const link = this.linkOf(projectId);
    if (!link) throw conflict('engine_not_ready', 'The engine is not connected.');
    for (const grant of this.#deps.ownTools.grants(projectId)) {
      if (grant.serverId === link.server_id && grant.target === 'role') this.#deps.ownTools.recallGrants(link.server_id, projectId, 'role', grant.targetId!);
    }
    for (const role of new Set(roles)) this.#deps.ownTools.issue({ serverId: link.server_id, projectId, target: 'role', targetId: role });
    this.changed(projectId);
  }

  /** The user looked at the tools whose input changed, as they were shown: they are given out again, graded as before. */
  toolsLooked(projectId: string, looked: Array<{ name: string; definition: string }>): void {
    const link = this.linkOf(projectId);
    if (!link) return;
    for (const { name, definition } of looked) {
      const grade = gradeOf(name);
      if (grade) this.#deps.ownTools.mark(link.server_id, name, grade, definition);
    }
    this.changed(projectId);
  }

  /** Whether this member was given the engine of its project, whether or not the editor was ever open. */
  givenTo(memberId: string, projectId: string | undefined, roleId: string | undefined): boolean {
    const link = projectId ? this.linkOf(projectId) : undefined;
    if (!link) return false;
    const mine = this.#deps.ownTools.grants(projectId!).filter((grant) => grant.serverId === link.server_id && (grant.target === 'team' || (grant.target === 'role' && grant.targetId === roleId) || (grant.target === 'member' && grant.targetId === memberId)));
    return mine.some((grant) => !grant.take) && !mine.some((grant) => grant.take && grant.tools === null);
  }

  /** The user read the whole command and what it means, and pressed connect. `seen` is the hash of what was shown. */
  async connect(projectId: string, seen: string): Promise<EngineView> {
    const folder = this.#deps.folderOf(projectId);
    const engine = folder ? detectEngine(folder) : '';
    if (!folder || this.#missing(folder, engine) !== null) throw conflict('engine_not_ready', 'Something the engine connection needs is missing.');
    const connection = this.#connection(folder)!;
    if (seen !== commandHash('command', connection)) throw conflict('own_server_changed', 'The command changed since it was shown; look at it again.');
    const input = { name: 'Unity', scope: 'personal', kind: 'command', connection } as const;
    const link = this.linkOf(projectId);
    if (link) {
      this.#deps.ownTools.update(link.server_id, input);
      this.#deps.db.prepare('UPDATE engine_links SET approved_at = ? WHERE project_id = ?').run(new Date().toISOString(), projectId);
    } else {
      const server = this.#deps.ownTools.register(input);
      this.#deps.db.prepare('INSERT INTO engine_links (project_id, server_id, engine, approved_at) VALUES (?, ?, ?, ?)').run(projectId, server.id, 'unity', new Date().toISOString());
    }
    this.#looks.delete(projectId);
    await this.look(projectId);
    this.changed(projectId);
    return this.view(projectId)!;
  }

  /** Ends the line and everything issued from it. The project's files and the editor are not touched. */
  disconnect(projectId: string): void {
    const link = this.linkOf(projectId);
    if (!link) return;
    this.#looks.delete(projectId);
    // The link and the grants go with the server (ON DELETE CASCADE).
    this.#deps.ownTools.remove(link.server_id);
    this.changed(projectId);
  }

  /** A fresh start of the line (after it broke, or was paused). */
  async reconnect(projectId: string): Promise<void> {
    const link = this.linkOf(projectId);
    if (!link) return;
    // What went wrong shows as the state.
    await this.#deps.ownTools.reconnect(link.server_id).catch(() => undefined);
    await this.look(projectId);
  }

  // ---- whether the editor can be used -------------------------------------------------------------------------------

  /** LUDYN's own call of an engine tool, with its arguments under the names the tool gives them. */
  ask(projectId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
    const link = this.linkOf(projectId);
    if (!link) return Promise.reject(new Error('not connected'));
    return this.#deps.ownTools.askLine(link.server_id, tool, argsFor(this.#deps.ownTools.schemaOf(link.server_id, tool), args));
  }

  /** As `look`, but asked after this call: an answer already on its way may be from before something changed. */
  async lookNow(projectId: string): Promise<EngineLook> {
    await this.#asking.get(projectId)?.catch(() => undefined);
    return this.look(projectId);
  }

  /** Asks the editor how it is. One question at a time for a project; a later caller gets the same answer. */
  look(projectId: string): Promise<EngineLook> {
    const under = this.#asking.get(projectId);
    if (under) return under;
    const asking = this.#look(projectId)
      .then((look) => {
        const before = this.#looks.get(projectId);
        if (this.linkOf(projectId)) this.#looks.set(projectId, look);
        const dirty = (one: EngineLook | undefined) => one?.scenes?.some((scene) => scene.isDirty) ?? null;
        if (before?.state !== look.state || before.playing !== look.playing || dirty(before) !== dirty(look)) this.changed(projectId);
        return look;
      })
      .finally(() => this.#asking.delete(projectId));
    this.#asking.set(projectId, asking);
    return asking;
  }

  async #look(projectId: string): Promise<EngineLook> {
    const look = (state: EngineState, detail = ''): EngineLook => ({ state, detail: detail.slice(0, 2000), playing: false, paused: false, frame: null, codeLoads: null, scenes: null, at: new Date().toISOString() });
    const link = this.linkOf(projectId);
    const folder = this.#deps.folderOf(projectId);
    if (!link || !folder) return look('not_connected');
    const missing = this.#missing(folder, detectEngine(folder));
    if (missing) return look(missing);
    if (this.#deps.ownTools.paused(link.server_id)) return look('disconnected');
    const ask = (tool: string) => this.#within(this.#deps.ownTools.askLine(link.server_id, tool, {}));
    try {
      let tools = await this.#within(this.#deps.ownTools.listLine(link.server_id));
      if (!tools.some((tool) => tool.name === 'editor_status')) {
        // Only unity-cli-status is there: its description says why, and calling it makes the CLI look again.
        const said = textOf(await ask('unity-cli-status'));
        tools = await this.#within(this.#deps.ownTools.listLine(link.server_id));
        if (!tools.some((tool) => tool.name === 'editor_status')) return look(...notThere(tools, said));
      }
      const answer = await ask('editor_status');
      const status = objectWith(answer, 'playMode') ?? objectWith(answer, 'projectPath') ?? objectWith(answer, 'status');
      if (!status) return look(...troubleIn(textOf(answer)));
      if (String(status['status'] ?? '') === 'blocked_by_dialog') return look('dialog', JSON.stringify(status['dialog'] ?? ''));
      if (typeof status['projectPath'] === 'string' && !sameFolder(status['projectPath'], folder)) return look('other_project', status['projectPath']);
      const busy = status['compiling'] === true || status['domainReloadInProgress'] === true || ['settling', 'busy'].includes(String(status['status'] ?? ''));
      const mode = String(status['playMode'] ?? '').toLowerCase();
      const scenes = busy ? undefined : listWith(await ask('scene_list_open'), 'isDirty');
      return {
        ...look(busy ? 'busy' : 'ready'),
        playing: /^(play|paus|enter|exiting)/.test(mode),
        paused: mode.startsWith('paus'),
        frame: numberOf(status['frameCount']),
        codeLoads: numberOf(status['codeLoadCount']),
        scenes: scenes?.map((scene) => ({ name: String(scene['name'] ?? ''), path: String(scene['path'] ?? ''), isDirty: scene['isDirty'] === true, isActive: scene['isActive'] === true })) ?? null,
      };
    } catch (error) {
      if (error instanceof TooLong) return look('busy');
      return look('disconnected', error instanceof Error ? error.message : String(error));
    }
  }

  async #within<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new TooLong()), this.#deps.askMs ?? ASK_MS)))]);
    } finally {
      clearTimeout(timer);
      // Given up on: its own late failure has nobody waiting for it.
      work.catch(() => undefined);
    }
  }
}

class TooLong extends Error {}

/**
 * Why the editor's tools are missing, from the CLI's own words. The pages do not list those words (待查), so only the ones
 * the official skill names are recognised; anything else is "not open", with the words shown to the user.
 */
function notThere(tools: UpstreamTool[], said: string): [EngineState, string] {
  const words = [tools.find((tool) => tool.name === 'unity-cli-status')?.description ?? '', said].filter(Boolean).join('\n');
  if (/safe ?mode/i.test(words)) return ['safe_mode', words];
  if (/blocked_by_dialog|modal dialog/i.test(words)) return ['dialog', words];
  if (/PIPELINE_LOAD_PENDING|compiling|importing/i.test(words)) return ['busy', words];
  return ['not_open', words];
}

/** The editor is there but did not answer with its status. */
function troubleIn(words: string): [EngineState, string] {
  if (/blocked_by_dialog/i.test(words)) return ['dialog', words];
  if (/safe ?mode/i.test(words)) return ['safe_mode', words];
  return ['busy', words];
}

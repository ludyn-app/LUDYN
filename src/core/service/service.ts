import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ServiceCall, ServiceMember, ServicePicture, ServiceMoney } from '../../shared/api-types.ts';
import { ApiError, conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';
import type { OwnServer, ServerState } from '../own-tools/own-tools.ts';
import type { ToolResult } from '../own-tools/mcp-client.ts';
import { SECRET_NAMES } from '../version-control/commit-message.ts';
import { changesRules, insideProject, realPath, suspiciousPath } from '../worksheet/heavy.ts';
import { TRIPO_TERMS } from './tripo.ts';

// Service members.
// - A service member is one of the user's own tools that takes one call at a time; LUDYN calls it, in this process, with
//   the key read from the vault: never through a CLI member (whose relay of that server is turned off).
// - Every call that costs money is a send card: a draft (written by the user, a member or the service asking for a next
//   step), its estimate (the service's, or the user's own figure; none means it cannot be sent), then one call per press
//   of Send in the window. Members can only write drafts. Nothing is ever sent again on its own.
// - One who works by hand, or through a service's official API (way: 'by_hand', 'api'), is in the same list and has no
//   send cards: its work is in orders.ts, and nothing is called, estimated or sent for it here.
// - What comes back waits in LUDYN's holding folder, with a picture; accepting moves it into the project (a folder LUDYN
//   checks, names cut to their last part); sending back keeps it 7 days, then it is cleared.

/** How long what came back is kept after it was sent back (or the call failed or was dropped). */
export const KEEP_RETURNED_DAYS = 7;
/** At most this many pictures go with one call, each at most this big. */
export const PICTURES_LIMIT = 4;
export const PICTURE_BYTES_LIMIT = 10 * 1024 * 1024;
export const TEXT_LIMIT = 4000;
export const NAME_LIMIT = 40;
export const DRAFT_TOOL = 'draft_service_call';
/** The holding folder's own place for the service's preview picture, apart from the files that come back. */
const PREVIEW_FOLDER = '.preview';
/** A card's error that is LUDYN's own reason for not sending, kept as a code; the window says it in its language. */
const NOT_SENT = 'ludyn:not_sent:';
export const PICTURE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const TYPE_EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
const SWEEP_EVERY_MS = 60 * 60 * 1000;
const MONEY_FRESH_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What a member is told, in the language it replies in. */
const SAY = {
  'zh-TW': {
    drafted: (name: string) => `送出卡已經放在⟦user⟧面前。只有⟦user⟧按「送出」才會送給${name}；你不能替⟦user⟧按，⟦user⟧不在時也一樣。`,
    draftedByHand: (name: string) => `素材單的草稿已經放在⟦user⟧面前。${name}沒有終端機，要等⟦user⟧按「開始做」；做好的檔案由⟦user⟧收下後才會進專案。`,
    draftedApi: (name: string) => `素材單的草稿已經放在⟦user⟧面前。只有⟦user⟧按「送出」才會送給${name}，會花⟦user⟧的錢；你不能替⟦user⟧按，⟦user⟧不在時也一樣。做好的檔案由⟦user⟧收下後才會進專案。`,
    accepted: (name: string, title: string, where: string) => `⟦user⟧收下了${name}交的「${title}」，檔案在 ${where}。`,
  },
  en: {
    drafted: (name: string) => `The send card is in front of the person you work for. Only their press of Send sends it to ${name}; you cannot press it for them, even while they are away.`,
    draftedByHand: (name: string) => `The draft of the asset order is in front of the person you work for. ${name} has no terminal: that person starts it, and the files go into the project once they accept them.`,
    draftedApi: (name: string) => `The draft of the asset order is in front of the person you work for. Only their press of Send sends it to ${name}, and it costs them money; you cannot press it for them, even while they are away. The files go into the project once they accept them.`,
    accepted: (name: string, title: string, where: string) => `The person you work for accepted what ${name} handed in for "${title}"; the files are in ${where}.`,
  },
} as const;

interface ServiceRow {
  id: string;
  project_id: string;
  name: string;
  role: string;
  way: ServiceMember['way'];
  tool: string;
  plan: ServiceMember['plan'];
  server_id: string;
  call_tool: string;
  estimate_tool: string | null;
  balance_tool: string | null;
  cost_mode: 'service' | 'own';
  cost_each: string;
  terms_url: string;
  terms_agreed_at: string;
  out_folder: string;
  position: number;
  created_at: string;
}

interface CallRow {
  id: string;
  service_id: string;
  quest_id: string | null;
  title: string;
  written_by: string | null;
  text: string;
  pictures: string;
  state: ServiceCall['state'];
  estimate: string | null;
  estimate_from: 'service' | 'own' | null;
  cost: string | null;
  report: string;
  files: string;
  picture: string | null;
  error: string | null;
  follows: string | null;
  moved_to: string | null;
  created_at: string;
  sent_at: string | null;
  done_at: string | null;
  settled_at: string | null;
}

export interface ServicesOptions {
  db: DatabaseSync;
  events: EventHub;
  ownTools: {
    get(serverId: string): OwnServer;
    lastFourOf(serverId: string): string | null;
    callDirect(serverId: string, tool: string, args: Record<string, unknown>, who: string): Promise<ToolResult>;
  };
  folderOfProject(projectId: string): string | undefined;
  /** LUDYN's own folder; what comes back waits in its service-holding folder. */
  home: string;
  member(memberId: string): { id: string; project_id: string; name: string } | undefined;
  languageOf(memberId: string): string | undefined;
  /** The quest a member works on now, if any. */
  questOf(memberId: string): { id: string; title: string } | null;
  /** `holder`: the ID of the member or the service member that has it; null, and only then: the user. */
  quest(questId: string): { id: string; projectId: string; title: string; holder: string | null; finished: boolean } | undefined;
  /** A quest in the user's own hands, made for what was accepted; and finishing one in the user's hands. */
  keepForUser(projectId: string, title: string, text: string): string;
  finishOwn(questId: string): void;
  /** Finishing a quest this service member holds, with what it made. */
  finishFor(questId: string, serviceId: string, made: { note: string; files: string[] }): void;
  /** A service member is about to be removed: what it holds goes back to the user's desk. */
  leaving(serviceId: string): void;
  notice(memberId: string, text: string): void;
  /** Files of a service's hand-in went into the project: where they came from is written down. */
  accepted?(made: { service: ServiceMember; callId: string; questId: string | null; title: string; files: Array<{ path: string; sha256: string; size: number }> }): void;
  now?(): number;
}

/** What asset orders (orders.ts) do for a service member who works with them (not through an own tool). Set by core. */
export interface ByHand {
  status(serviceId: string, way: ServiceMember['way']): ServiceMember['status'];
  /** Throws when the service member cannot be removed now. */
  mayLeave(serviceId: string): void;
  /** One was added, or the last one of the project may have gone. */
  roster(projectId: string): void;
  /** A member's draft of an asset order. */
  drafted(serviceId: string, writer: { memberId: string }, content: { title: string; text: string; pictures: string[] }): { id: string };
}

const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text);
const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** A file name as the service gave it, cut to its last part with drive letters, `..` and odd characters taken out. */
export function safeName(given: string, fallback: string): string {
  const last = given.split(/[\\/]/).pop() ?? '';
  const cleaned = last.replace(/^[a-zA-Z]:/, '').replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '');
  return cleaned && !suspiciousPath(cleaned) ? cleaned.slice(0, 120) : fallback;
}

export class Services {
  #o: ServicesOptions;
  #db: DatabaseSync;
  #timer: ReturnType<typeof setInterval> | null = null;
  #money = new Map<string, { at: number; money: ServiceMoney }>();
  #closed = false;
  byHand: ByHand | null = null;

  constructor(options: ServicesOptions) {
    this.#o = options;
    this.#db = options.db;
    // A call under way when LUDYN closed never finished: it is a failed call now (nothing is sent again by itself).
    this.#db.prepare("UPDATE service_calls SET state = 'failed', error = 'LUDYN closed before the service answered.', done_at = ?, settled_at = ? WHERE state = 'running'").run(this.#iso(), this.#iso());
    this.sweep();
    this.#timer = setInterval(() => this.sweep(), SWEEP_EVERY_MS);
    this.#timer.unref?.();
  }

  dispose(): void {
    this.#closed = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  #now(): number {
    return this.#o.now?.() ?? Date.now();
  }
  #iso(): string {
    return new Date(this.#now()).toISOString();
  }
  #holding(callId: string): string {
    return path.join(this.#o.home, 'service-holding', callId);
  }
  #announce(projectId: string): void {
    if (this.#closed) return;
    this.#o.events.publish('service.changed', projectId, { projectId });
    this.#o.events.publish('desk.changed', projectId, {});
  }

  // ---- service members ----------------------------------------------------------------------------------------------

  #row(id: string): ServiceRow {
    const row = this.#db.prepare('SELECT * FROM service_members WHERE id = ?').get(id) as ServiceRow | undefined;
    if (!row) throw notFound('service_not_found', 'There is no such service member.');
    return row;
  }

  #server(row: ServiceRow): OwnServer | null {
    try {
      return this.#o.ownTools.get(row.server_id);
    } catch {
      return null;
    }
  }

  /** Why the service cannot be called now: the own tool's state, or 'missing' when the own tool is gone. */
  #fault(row: ServiceRow, server: OwnServer | null): ServerState | 'missing' | null {
    if (!server) return 'missing';
    if (server.state === 'ok' || server.state === 'unchecked') return null;
    return server.state;
  }

  #present(row: ServiceRow): ServiceMember {
    const server = this.#server(row);
    const open = this.#db.prepare("SELECT state FROM service_calls WHERE service_id = ? AND state IN ('draft', 'running', 'handed_in')").all(row.id) as Array<{ state: string }>;
    const has = (state: string) => open.some((call) => call.state === state);
    return {
      id: row.id,
      projectId: row.project_id,
      name: row.name,
      role: row.role,
      way: row.way,
      tool: row.tool,
      plan: row.plan,
      serverId: row.server_id,
      serverName: server?.name ?? '',
      lastFour: server ? this.#o.ownTools.lastFourOf(row.server_id) : null,
      callTool: row.call_tool,
      estimateTool: row.estimate_tool,
      balanceTool: row.balance_tool,
      costMode: row.cost_mode,
      costEach: row.cost_each,
      termsUrl: row.terms_url,
      termsAgreedAt: row.terms_agreed_at,
      outFolder: row.out_folder,
      fault: row.way !== 'own_tool' ? null : this.#fault(row, server),
      // One of three, the one nearest the user first (handed in, then waiting to be sent, then working).
      status: row.way !== 'own_tool' ? (this.byHand?.status(row.id, row.way) ?? null) : has('handed_in') ? 'handedIn' : has('draft') ? 'ready' : has('running') ? 'working' : null,
    };
  }

  list(projectId?: string): ServiceMember[] {
    const rows = (projectId ? this.#db.prepare('SELECT * FROM service_members WHERE project_id = ? ORDER BY position').all(projectId) : this.#db.prepare('SELECT * FROM service_members ORDER BY project_id, position').all()) as unknown as ServiceRow[];
    return rows.map((row) => this.#present(row));
  }

  get(id: string): ServiceMember {
    return this.#present(this.#row(id));
  }

  /** Whether a service member uses this own tool (then members never get it relayed). */
  usesServer(serverId: string): boolean {
    return this.#db.prepare('SELECT 1 FROM service_members WHERE server_id = ?').get(serverId) !== undefined;
  }

  /** The service members that use this own tool, in every project, by name (the own-tools page says so). */
  namesUsing(serverId: string): string[] {
    return (this.#db.prepare('SELECT name FROM service_members WHERE server_id = ? ORDER BY created_at').all(serverId) as Array<{ name: string }>).map((row) => row.name);
  }

  #checkFolder(projectId: string, folder: string): string {
    const project = this.#o.folderOfProject(projectId);
    if (!project) throw notFound('project_not_found', 'There is no such project.');
    const given = folder.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
    if (!given || path.isAbsolute(given) || /^[a-zA-Z]:/.test(given) || given.split('/').some((part) => part === '..' || part === '') || suspiciousPath(given)) throw unprocessable('folder_outside', 'The folder must be inside the project.');
    if (!insideProject(project, given) || changesRules(project, given)) throw unprocessable('folder_outside', 'The folder must be inside the project.');
    return given;
  }

  #validate(input: Record<string, unknown>, projectId: string, way: ServiceRow['way'], except?: string): Omit<ServiceRow, 'id' | 'project_id' | 'position' | 'created_at' | 'terms_agreed_at'> {
    const name = str(input['name']);
    const role = str(input['role']);
    if (!name || name.length > NAME_LIMIT) throw unprocessable('service_name_required', `A name of 1 to ${NAME_LIMIT} characters is needed.`);
    if (!role || role.length > NAME_LIMIT) throw unprocessable('service_role_required', `A role of 1 to ${NAME_LIMIT} characters is needed.`);
    const taken =
      this.#db.prepare('SELECT 1 FROM service_members WHERE project_id = ? AND name = ? AND id IS NOT ?').get(projectId, name, except ?? null) ??
      this.#db.prepare('SELECT 1 FROM members WHERE project_id = ? AND name = ?').get(projectId, name);
    if (taken) throw conflict('service_name_taken', 'Someone in this project already has that name.');
    if (way !== 'own_tool') {
      const plan = input['plan'] === 'free' || input['plan'] === 'paid' ? input['plan'] : 'unknown';
      const outFolder = this.#checkFolder(projectId, str(input['outFolder']) || 'service-output');
      // Tripo is the only service LUDYN knows the API of.
      const [tool, termsUrl] = way === 'api' ? ['Tripo', TRIPO_TERMS] : [str(input['tool']).slice(0, 80), ''];
      return { name, role, way, tool, plan, server_id: '', call_tool: '', estimate_tool: null, balance_tool: null, cost_mode: 'own', cost_each: '', terms_url: termsUrl, out_folder: outFolder };
    }
    const serverId = str(input['serverId']);
    let server: OwnServer;
    try {
      server = this.#o.ownTools.get(serverId);
    } catch {
      throw unprocessable('server_required', 'Choose one of your own tools.');
    }
    if (server.scope === 'project' && server.projectId !== projectId) throw unprocessable('server_required', 'Choose one of your own tools.');
    const tools = new Set(server.tools.map((tool) => tool.name));
    const callTool = str(input['callTool']);
    if (!tools.has(callTool)) throw unprocessable('call_tool_required', 'Choose the tool that makes the work.');
    const optionalTool = (key: string) => {
      const value = str(input[key]);
      if (!value) return null;
      if (!tools.has(value)) throw unprocessable('tool_unknown', 'That tool is not one of this own tool.');
      return value;
    };
    const costMode = input['costMode'] === 'own' ? 'own' : input['costMode'] === 'service' ? 'service' : null;
    if (!costMode) throw unprocessable('cost_mode_required', 'Choose how the cost is known.');
    const costEach = str(input['costEach']).slice(0, 60);
    if (costMode === 'own' && !costEach) throw unprocessable('cost_each_required', 'Enter about how much each call costs.');
    const termsUrl = str(input['termsUrl']);
    if (termsUrl && !/^https?:\/\/\S+$/.test(termsUrl)) throw unprocessable('terms_url_invalid', 'The terms page must be an http or https address.');
    const outFolder = this.#checkFolder(projectId, str(input['outFolder']) || 'service-output');
    const estimateTool = optionalTool('estimateTool');
    const balanceTool = optionalTool('balanceTool');
    // The estimate and the balance are asked by themselves, before any press: never the tool that costs money.
    if (estimateTool === callTool || balanceTool === callTool) throw unprocessable('service_tool_paid', 'The estimate and balance tools cannot be the tool that makes the work: that one costs money.');
    return { name, role, way, tool: '', plan: 'unknown', server_id: server.id, call_tool: callTool, estimate_tool: estimateTool, balance_tool: balanceTool, cost_mode: costMode, cost_each: costEach, terms_url: termsUrl, out_folder: outFolder };
  }

  /** The user adds a service member (three steps in the window); the terms must be ticked by the user. */
  register(projectId: string, input: Record<string, unknown>): ServiceMember {
    if (!this.#o.folderOfProject(projectId)) throw notFound('project_not_found', 'There is no such project.');
    const way = input['way'] ?? 'own_tool';
    if (way !== 'own_tool' && way !== 'by_hand' && way !== 'api') throw unprocessable('service_way_unknown', "A service member works by hand, with one of your own tools, or through a service's API.");
    // By hand, LUDYN calls nothing and sends nothing: the terms are between the user and the program.
    if (way !== 'by_hand' && input['termsAgreed'] !== true) throw unprocessable('terms_not_agreed', 'Tick that you read the terms yourself.');
    const fields = this.#validate(input, projectId, way);
    const id = newId('svc');
    const position = (this.#db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM service_members WHERE project_id = ?').get(projectId) as { next: number }).next;
    this.#db
      .prepare(
        'INSERT INTO service_members (id, project_id, name, role, way, tool, plan, server_id, call_tool, estimate_tool, balance_tool, cost_mode, cost_each, terms_url, terms_agreed_at, out_folder, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, projectId, fields.name, fields.role, fields.way, fields.tool, fields.plan, fields.server_id, fields.call_tool, fields.estimate_tool, fields.balance_tool, fields.cost_mode, fields.cost_each, fields.terms_url, way === 'by_hand' ? '' : this.#iso(), fields.out_folder, position, this.#iso());
    if (way === 'by_hand') this.byHand?.roster(projectId);
    this.#announce(projectId);
    return this.get(id);
  }

  /** The user changes a service member (its settings). A changed own tool needs the terms ticked again. */
  update(id: string, input: Record<string, unknown>): ServiceMember {
    const row = this.#row(id);
    // How it works stays as it was added: what it has done would mean something else.
    const fields = this.#validate(input, row.project_id, row.way, id);
    const agreedAt = fields.server_id === row.server_id && fields.terms_url === row.terms_url ? row.terms_agreed_at : input['termsAgreed'] === true ? this.#iso() : null;
    if (agreedAt === null) throw unprocessable('terms_not_agreed', 'Tick that you read the terms yourself.');
    this.#db
      .prepare('UPDATE service_members SET name = ?, role = ?, tool = ?, plan = ?, server_id = ?, call_tool = ?, estimate_tool = ?, balance_tool = ?, cost_mode = ?, cost_each = ?, terms_url = ?, terms_agreed_at = ?, out_folder = ? WHERE id = ?')
      .run(fields.name, fields.role, fields.tool, fields.plan, fields.server_id, fields.call_tool, fields.estimate_tool, fields.balance_tool, fields.cost_mode, fields.cost_each, fields.terms_url, agreedAt, fields.out_folder, id);
    this.#money.delete(id);
    this.#announce(row.project_id);
    return this.get(id);
  }

  remove(id: string): void {
    const row = this.#row(id);
    if (this.#db.prepare("SELECT 1 FROM service_calls WHERE service_id = ? AND state = 'running'").get(id)) throw conflict('service_working', 'Wait until the service answers.');
    this.byHand?.mayLeave(id);
    for (const call of this.#db.prepare('SELECT id FROM service_calls WHERE service_id = ?').all(id) as Array<{ id: string }>) rmSync(this.#holding(call.id), { recursive: true, force: true });
    // While it is still there: the desk and the trail keep its name.
    this.#o.leaving(id);
    this.#db.prepare('DELETE FROM service_members WHERE id = ?').run(id);
    if (row.way !== 'own_tool') this.byHand?.roster(row.project_id);
    this.#money.delete(id);
    this.#announce(row.project_id);
  }

  /** Balance and spent this month, only as the service gives them (never added up by LUDYN); fetched at most once a minute. */
  async money(id: string): Promise<ServiceMoney> {
    const row = this.#row(id);
    if (!row.balance_tool || this.#fault(row, this.#server(row))) return { given: false };
    const cached = this.#money.get(id);
    if (cached && this.#now() - cached.at < MONEY_FRESH_MS) return cached.money;
    let money: ServiceMoney = { given: false };
    try {
      const result = await this.#o.ownTools.callDirect(row.server_id, row.balance_tool, {}, `service:${id}`);
      const balance = str(result.structured?.['balance']);
      const spent = str(result.structured?.['spent']);
      if (!result.isError && (balance || spent)) money = { given: true, ...(balance ? { balance: clip(balance, 40) } : {}), ...(spent ? { spent: clip(spent, 40) } : {}) };
    } catch {
      // Not given this time: the line says the service gives none.
    }
    this.#money.set(id, { at: this.#now(), money });
    return money;
  }

  // ---- send cards ---------------------------------------------------------------------------------------------------

  #call(id: string): CallRow {
    const row = this.#db.prepare('SELECT * FROM service_calls WHERE id = ?').get(id) as CallRow | undefined;
    if (!row) throw notFound('service_call_not_found', 'There is no such send card.');
    return row;
  }

  /** The same checks for an asset order's reference pictures; `file`: its real place, when nothing is wrong. */
  checkPicture(projectId: string, given: string): ServicePicture & { file: string | null } {
    const checked = this.#picture(projectId, given);
    return { ...checked, file: checked.problem ? null : realPath(path.resolve(this.#o.folderOfProject(projectId)!, given)) };
  }

  /** A folder of the project accepted files may go into, as it is kept; throws otherwise. */
  checkFolder(projectId: string, folder: string): string {
    return this.#checkFolder(projectId, folder);
  }

  /** A picture to send: a file of the project (links resolved), not a secret file, a picture, not too big. */
  #picture(projectId: string, given: string): ServicePicture {
    const project = this.#o.folderOfProject(projectId);
    const relative = given.replace(/\\/g, '/');
    const out: ServicePicture = { path: relative, size: null, problem: null };
    if (!project) return { ...out, problem: 'outside' };
    if (path.isAbsolute(given) || /^[a-zA-Z]:/.test(given) || suspiciousPath(given) || !insideProject(project, given)) return { ...out, problem: 'outside' };
    const real = realPath(path.resolve(project, given));
    const parts = path.relative(realPath(project), real).split(/[\\/]/).filter(Boolean);
    const name = (parts.at(-1) ?? '').toLowerCase();
    if (name.startsWith('.env') || SECRET_NAMES.some((pattern) => pattern.test(parts.join('/')))) return { ...out, problem: 'secret' };
    if (!existsSync(real) || !statSync(real).isFile()) return { ...out, problem: 'missing' };
    const size = statSync(real).size;
    if (!PICTURE_TYPES[path.extname(name)]) return { ...out, size, problem: 'not_picture' };
    if (size > PICTURE_BYTES_LIMIT) return { ...out, size, problem: 'too_big' };
    return { ...out, size };
  }

  /** The bytes of a picture to send (for the card's thumbnail), only when it passes the checks. */
  pictureBytes(callId: string, index: number): { contentType: string; bytes: Buffer } {
    const call = this.#call(callId);
    const service = this.#row(call.service_id);
    const given = (JSON.parse(call.pictures) as string[])[index];
    if (given === undefined) throw notFound('picture_not_found', 'There is no such picture.');
    const checked = this.#picture(service.project_id, given);
    if (checked.problem) throw unprocessable(`picture_${checked.problem}`, 'This picture cannot be sent.');
    const file = realPath(path.resolve(this.#o.folderOfProject(service.project_id)!, given));
    return { contentType: PICTURE_TYPES[path.extname(file).toLowerCase()]!, bytes: readFileSync(file) };
  }

  /** The picture of what came back (from the holding folder). */
  handInPicture(callId: string): { contentType: string; bytes: Buffer } {
    const call = this.#call(callId);
    if (!call.picture || call.state === 'accepted') throw notFound('picture_not_found', 'There is no such picture.');
    const file = path.join(this.#holding(callId), call.picture);
    if (!existsSync(file)) throw notFound('picture_not_found', 'There is no such picture.');
    return { contentType: PICTURE_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', bytes: readFileSync(file) };
  }

  #presentCall(row: CallRow, service: ServiceRow): ServiceCall {
    const pictures = (JSON.parse(row.pictures) as string[]).map((given) => (row.state === 'draft' ? this.#picture(service.project_id, given) : { path: given.replace(/\\/g, '/'), size: null, problem: null }));
    const writer = row.written_by === null ? null : row.written_by === service.id ? { id: service.id, name: service.name } : this.#o.member(row.written_by);
    const fault = this.#fault(service, this.#server(service));
    const problem: ServiceCall['problem'] =
      row.state !== 'draft' ? null : fault ? 'fault' : !row.text.trim() ? 'empty' : pictures.some((picture) => picture.problem) ? 'picture' : row.estimate === null ? 'no_estimate' : null;
    const notSent = row.error === `${NOT_SENT}changed` ? 'changed' : row.error === `${NOT_SENT}tool` ? 'tool' : null;
    return {
      id: row.id,
      serviceId: service.id,
      projectId: service.project_id,
      questId: row.quest_id,
      title: row.title,
      writtenBy: row.written_by,
      writtenByName: writer?.name ?? null,
      text: row.text,
      pictures,
      state: row.state,
      estimate: row.estimate,
      estimateFrom: row.estimate_from,
      cost: row.cost,
      report: row.report,
      files: JSON.parse(row.files) as ServiceCall['files'],
      picture: row.picture,
      error: notSent ? null : row.error,
      notSent,
      follows: row.follows,
      movedTo: row.moved_to,
      createdAt: row.created_at,
      sentAt: row.sent_at,
      doneAt: row.done_at,
      settledAt: row.settled_at,
      problem,
    };
  }

  /** A service member's cards, newest first (dropped ones left out). */
  calls(serviceId: string): ServiceCall[] {
    const service = this.#row(serviceId);
    const rows = this.#db.prepare("SELECT * FROM service_calls WHERE service_id = ? AND state != 'dropped' ORDER BY created_at DESC, rowid DESC").all(serviceId) as unknown as CallRow[];
    return rows.map((row) => this.#presentCall(row, service));
  }

  getCall(callId: string): ServiceCall {
    const row = this.#call(callId);
    return this.#presentCall(row, this.#row(row.service_id));
  }

  /** What waits for the user, for My desk's tray: drafts to send and hand-ins to accept, oldest first. */
  waiting(projectId?: string): ServiceCall[] {
    const rows = this.#db
      .prepare(`SELECT c.* FROM service_calls c JOIN service_members s ON s.id = c.service_id WHERE c.state IN ('draft', 'handed_in') ${projectId ? 'AND s.project_id = ?' : ''} ORDER BY c.created_at, c.rowid`)
      .all(...(projectId ? [projectId] : [])) as unknown as CallRow[];
    return rows.map((row) => this.#presentCall(row, this.#row(row.service_id)));
  }

  #content(input: Record<string, unknown>): { title: string; text: string; pictures: string[] } {
    const text = typeof input['text'] === 'string' ? input['text'].trim() : '';
    if (text.length > TEXT_LIMIT) throw unprocessable('service_text_too_long', `At most ${TEXT_LIMIT} characters.`);
    const pictures = Array.isArray(input['pictures']) ? input['pictures'].filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim()) : [];
    if (pictures.length > PICTURES_LIMIT) throw unprocessable('service_too_many_pictures', `At most ${PICTURES_LIMIT} pictures.`);
    const title = str(input['title']) || clip(text.split('\n')[0] ?? '', 60);
    return { title: clip(title, 80), text, pictures };
  }

  #insert(service: ServiceRow, fields: { title: string; text: string; pictures: string[]; questId: string | null; writtenBy: string | null; follows: string | null }): string {
    const id = newId('svx');
    this.#db
      .prepare("INSERT INTO service_calls (id, service_id, quest_id, title, written_by, text, pictures, state, follows, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)")
      .run(id, service.id, fields.questId, fields.title || service.role, fields.writtenBy, fields.text, JSON.stringify(fields.pictures), fields.follows, this.#iso());
    void this.#estimate(id);
    this.#announce(service.project_id);
    return id;
  }

  /**
   * The estimate shown before sending: the service's, else the user's own figure; none when neither is there (then it
   * cannot be sent). Nothing the user wrote reaches the service before Send: its estimate tool gets only how many
   * characters, how many pictures and how many bytes, never the text, the pictures or their names.
   */
  async #estimate(callId: string): Promise<void> {
    const call = this.#call(callId);
    const service = this.#row(call.service_id);
    const own = service.cost_each ? { estimate: service.cost_each, from: 'own' as const } : null;
    let found: { estimate: string; from: 'service' | 'own' } | null = own;
    if (service.cost_mode === 'service' && service.estimate_tool && !this.#fault(service, this.#server(service))) {
      try {
        const attached = JSON.parse(call.pictures) as string[];
        const bytes = attached.reduce((sum, one) => sum + (this.#picture(service.project_id, one).size ?? 0), 0);
        const result = await this.#o.ownTools.callDirect(service.server_id, service.estimate_tool, { characters: [...call.text].length, pictures: attached.length, bytes }, `service:${service.id}`);
        const given = str(result.structured?.['estimate']) || str((result.content.find((item) => (item as { type?: string }).type === 'text') as { text?: string } | undefined)?.text);
        if (!result.isError && given) found = { estimate: clip(given, 60), from: 'service' };
      } catch {
        // No estimate from the service this time: the user's own figure, if any.
      }
    }
    if (this.#closed) return;
    const now = this.#db.prepare('SELECT state, text, pictures FROM service_calls WHERE id = ?').get(callId) as { state: string; text: string; pictures: string } | undefined;
    // Changed meanwhile: that change asked for its own estimate.
    if (!now || now.state !== 'draft' || now.text !== call.text || now.pictures !== call.pictures) return;
    this.#db.prepare('UPDATE service_calls SET estimate = ?, estimate_from = ? WHERE id = ?').run(found?.estimate ?? null, found?.from ?? null, callId);
    this.#announce(service.project_id);
  }

  /** The user writes a send card on the service member's page; a quest in the user's own hands, or in this one's, may go with it. */
  draft(serviceId: string, input: Record<string, unknown>): ServiceCall {
    const service = this.#row(serviceId);
    if (service.way !== 'own_tool') throw conflict('service_by_hand', 'This one works from asset orders, not send cards.');
    const content = this.#content(input);
    const questId = str(input['questId']) || null;
    if (questId) {
      const quest = this.#o.quest(questId);
      if (!quest || quest.projectId !== service.project_id || quest.finished || (quest.holder !== null && quest.holder !== service.id)) throw unprocessable('quest_not_yours', 'Choose a quest in your own hands in this project.');
      if (!str(input['title'])) content.title = quest.title;
    }
    return this.getCall(this.#insert(service, { ...content, questId, writtenBy: null, follows: null }));
  }

  /** A member writes a send card for the user (the member tool): it waits for the user's press like any other. */
  drafted(memberId: string, args: Record<string, unknown>): Record<string, unknown> {
    const member = this.#o.member(memberId);
    if (!member) throw notFound('member_not_found', 'There is no such member.');
    const name = str(args['service']);
    const service = this.#db.prepare('SELECT * FROM service_members WHERE project_id = ? AND name = ?').get(member.project_id, name) as ServiceRow | undefined;
    if (!service) {
      const names = (this.#db.prepare('SELECT name FROM service_members WHERE project_id = ? ORDER BY position').all(member.project_id) as Array<{ name: string }>).map((row) => row.name);
      return { result: 'no_such_service', services: names };
    }
    const content = this.#content(args);
    if (!content.text) throw unprocessable('service_text_required', 'Write what is to be sent.');
    const quest = this.#o.questOf(memberId);
    const lang = this.#o.languageOf(memberId) === 'en' ? 'en' : 'zh-TW';
    // An asset order's draft. The member's own quest stays the member's; starting the order makes one of its own.
    if (service.way !== 'own_tool' && this.byHand) {
      const order = this.byHand.drafted(service.id, { memberId }, content);
      return { result: 'waiting_for_user', card_id: order.id, said: SAY[lang][service.way === 'api' ? 'draftedApi' : 'draftedByHand'](service.name) };
    }
    const id = this.#insert(service, { ...content, title: quest?.title ?? content.title, questId: quest?.id ?? null, writtenBy: memberId, follows: null });
    return { result: 'waiting_for_user', card_id: id, said: SAY[lang].drafted(service.name) };
  }

  /** The user changes what a draft sends (anyone's draft); the estimate is asked again. */
  change(callId: string, input: Record<string, unknown>): ServiceCall {
    const call = this.#call(callId);
    if (call.state !== 'draft') throw conflict('service_call_not_draft', 'Only a card not yet sent can be changed.');
    const content = this.#content({ title: call.title, ...input });
    this.#db.prepare('UPDATE service_calls SET title = ?, text = ?, pictures = ?, estimate = NULL, estimate_from = NULL WHERE id = ?').run(content.title, content.text, JSON.stringify(content.pictures), callId);
    void this.#estimate(callId);
    const service = this.#row(call.service_id);
    this.#announce(service.project_id);
    return this.getCall(callId);
  }

  /** 先不送: the draft goes away; nothing was sent. */
  drop(callId: string): void {
    const call = this.#call(callId);
    if (call.state !== 'draft') throw conflict('service_call_not_draft', 'Only a card not yet sent can be put away.');
    this.#db.prepare("UPDATE service_calls SET state = 'dropped', settled_at = ? WHERE id = ?").run(this.#iso(), callId);
    this.#announce(this.#row(call.service_id).project_id);
  }

  /** 改內容再送…: a new draft with what a sent-back or failed card sent; it waits for the user's press like any other. */
  again(callId: string): ServiceCall {
    const call = this.#call(callId);
    if (call.state !== 'returned' && call.state !== 'failed') throw conflict('service_call_not_settled', 'Only a card sent back or failed can be written again.');
    const service = this.#row(call.service_id);
    // The user's own one written again earlier (not a next step the service asked for, which follows it too).
    const open = this.#db.prepare("SELECT id FROM service_calls WHERE follows = ? AND state = 'draft' AND written_by IS NULL").get(callId) as { id: string } | undefined;
    if (open) return this.getCall(open.id);
    return this.getCall(this.#insert(service, { title: call.title, text: call.text, pictures: JSON.parse(call.pictures) as string[], questId: call.quest_id, writtenBy: null, follows: callId }));
  }

  /**
   * The user pressed Send and the ink dried (the window waits the 3 s before asking): one call, now. Answers at once;
   * the card shows the service working and then what came back.
   */
  send(callId: string): ServiceCall {
    const call = this.#call(callId);
    const service = this.#row(call.service_id);
    if (call.state !== 'draft') throw conflict('service_call_not_draft', 'This card was already sent.');
    const presented = this.#presentCall(call, service);
    if (presented.problem) throw conflict(`service_${presented.problem}`, 'This card cannot be sent now.');
    const sentAt = this.#iso();
    const changed = this.#db.prepare("UPDATE service_calls SET state = 'running', sent_at = ? WHERE id = ? AND state = 'draft'").run(sentAt, callId);
    if (changed.changes !== 1) throw conflict('service_call_not_draft', 'This card was already sent.');
    this.#money.delete(service.id);
    this.#announce(service.project_id);
    void this.#run(callId);
    return this.getCall(callId);
  }

  async #run(callId: string): Promise<void> {
    const call = this.#call(callId);
    const service = this.#row(call.service_id);
    const project = this.#o.folderOfProject(service.project_id)!;
    const finish = (fields: Record<string, string | null>) => {
      if (this.#closed) return;
      const keys = Object.keys(fields);
      this.#db.prepare(`UPDATE service_calls SET ${keys.map((key) => `${key} = ?`).join(', ')}, done_at = ? WHERE id = ?`).run(...keys.map((key) => fields[key]!), this.#iso(), callId);
      this.#announce(service.project_id);
    };
    let result: ToolResult;
    try {
      const pictures = (JSON.parse(call.pictures) as string[]).map((given) => {
        const file = realPath(path.resolve(project, given));
        return { name: path.basename(file), mimeType: PICTURE_TYPES[path.extname(file).toLowerCase()]!, data: readFileSync(file).toString('base64') };
      });
      result = await this.#o.ownTools.callDirect(service.server_id, service.call_tool, { text: call.text, pictures }, `service:${service.id}`);
    } catch (error) {
      const { notSent } = error as { notSent?: 'changed' | 'tool' };
      finish({ state: 'failed', error: notSent ? `${NOT_SENT}${notSent}` : clip((error as Error).message, 500), settled_at: this.#iso() });
      return;
    }
    const structured = result.structured ?? {};
    const texts = result.content.filter((item) => (item as { type?: string }).type === 'text').map((item) => String((item as { text?: unknown }).text ?? ''));
    const cost = str(structured['cost']) ? clip(str(structured['cost']), 60) : null;
    if (result.isError) {
      finish({ state: 'failed', error: clip(texts.join('\n') || 'The service answered with an error.', 500), cost, settled_at: this.#iso() });
      return;
    }
    // What came back goes to the holding folder only, under names LUDYN chose from the last part of what the service said.
    const folder = this.#holding(callId);
    mkdirSync(folder, { recursive: true });
    const files: Array<{ name: string; size: number }> = [];
    let picture: string | null = null;
    const put = (wanted: string, bytes: Buffer) => {
      let name = wanted;
      for (let n = 2; files.some((file) => file.name.toLowerCase() === name.toLowerCase()); n++) name = `${path.parse(wanted).name}-${n}${path.extname(wanted)}`;
      writeFileSync(path.join(folder, name), bytes);
      files.push({ name, size: bytes.length });
      return name;
    };
    result.content.forEach((item, index) => {
      const entry = item as { type?: string; data?: string; mimeType?: string; resource?: { uri?: string; blob?: string; text?: string; mimeType?: string } };
      if (entry.type === 'image' && typeof entry.data === 'string') {
        // The service's own picture of the work is a preview, not one of the files: kept apart in the holding folder,
        // never moved into the project; only the first is shown.
        if (picture) return;
        mkdirSync(path.join(folder, PREVIEW_FOLDER), { recursive: true });
        picture = path.join(PREVIEW_FOLDER, `preview${TYPE_EXT[entry.mimeType ?? ''] ?? '.png'}`);
        writeFileSync(path.join(folder, picture), Buffer.from(entry.data, 'base64'));
      } else if (entry.type === 'resource' && entry.resource && (typeof entry.resource.blob === 'string' || typeof entry.resource.text === 'string')) {
        const name = put(safeName(String(entry.resource.uri ?? '').replace(/^[a-z]+:\/\//i, ''), `file-${index + 1}`), typeof entry.resource.blob === 'string' ? Buffer.from(entry.resource.blob, 'base64') : Buffer.from(entry.resource.text!, 'utf8'));
        if (!picture && PICTURE_TYPES[path.extname(name).toLowerCase()]) picture = name;
      }
    });
    finish({ state: 'handed_in', cost, report: clip(str(structured['report']) || texts.join('\n').trim(), 1000), files: JSON.stringify(files), picture });
    // The service asks for a next step: a new card that waits for the user's press; nothing goes on its own.
    const next = str(structured['next']);
    if (next && !this.#closed) this.#insert(service, { title: call.title, text: clip(next, TEXT_LIMIT), pictures: [], questId: call.quest_id, writtenBy: service.id, follows: callId });
  }

  /**
   * 收下: what came back moves into the project, into the folder LUDYN checks (the service's own, or one the user chose
   * on the card). A file there by the same name is asked about first (`replace`). The quest is handed in.
   */
  accept(callId: string, input: Record<string, unknown>): ServiceCall {
    const call = this.#call(callId);
    if (call.state !== 'handed_in') throw conflict('service_call_not_handed_in', 'Nothing waits to be accepted on this card.');
    const service = this.#row(call.service_id);
    const project = this.#o.folderOfProject(service.project_id);
    if (!project) throw notFound('project_not_found', 'There is no such project.');
    const folder = this.#checkFolder(service.project_id, str(input['folder']) || service.out_folder);
    const files = JSON.parse(call.files) as Array<{ name: string }>;
    const target = path.resolve(project, folder);
    const clashes = files.filter((file) => existsSync(path.join(target, file.name))).map((file) => file.name);
    if (clashes.length > 0 && input['replace'] !== true) throw new ApiError(409, 'file_exists', 'A file by that name is already there.', { names: clashes.join(', ') });
    mkdirSync(target, { recursive: true });
    const placed: Array<{ path: string; sha256: string; size: number }> = [];
    for (const file of files) {
      const destination = path.join(target, file.name);
      if (!insideProject(project, destination) || changesRules(project, destination)) throw unprocessable('folder_outside', 'The folder must be inside the project.');
      const bytes = readFileSync(path.join(this.#holding(callId), file.name));
      writeFileSync(destination, bytes);
      placed.push({ path: path.posix.join(folder, file.name), sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length });
    }
    rmSync(this.#holding(callId), { recursive: true, force: true });
    this.#db.prepare("UPDATE service_calls SET state = 'accepted', moved_to = ?, settled_at = ? WHERE id = ?").run(folder, this.#iso(), callId);
    // The quest: one in the user's hands is handed in; one in this service member's hands is turned in by it and accepted;
    // with none, one is kept for the record and handed in; a member's quest stays the member's, who is told where the
    // files are.
    const quest = call.quest_id ? this.#o.quest(call.quest_id) : undefined;
    const writer = this.#writer(call, service);
    if (quest && !quest.finished && quest.holder === null) this.#o.finishOwn(quest.id);
    else if (quest && !quest.finished && quest.holder === service.id) this.#o.finishFor(quest.id, service.id, { note: call.report, files: files.map((file) => `${folder}/${file.name}`) });
    else if (!quest) {
      const questId = this.#o.keepForUser(service.project_id, call.title, `${service.name}: ${call.report}`.trim());
      this.#db.prepare('UPDATE service_calls SET quest_id = ? WHERE id = ?').run(questId, callId);
      this.#o.finishOwn(questId);
    }
    if (placed.length > 0) this.#o.accepted?.({ service: this.#present(service), callId, questId: this.#call(callId).quest_id, title: call.title, files: placed });
    if (writer) this.#o.notice(writer.id, SAY[this.#o.languageOf(writer.id) === 'en' ? 'en' : 'zh-TW'].accepted(service.name, call.title, folder));
    this.#announce(service.project_id);
    return this.getCall(callId);
  }

  /** The member who first wrote this card's content: itself, or back along what it follows (written again, next steps). */
  #writer(call: CallRow, service: ServiceRow): { id: string } | undefined {
    const seen = new Set<string>();
    for (let at: CallRow | undefined = call; at && !seen.has(at.id); at = at.follows ? (this.#db.prepare('SELECT * FROM service_calls WHERE id = ?').get(at.follows) as CallRow | undefined) : undefined) {
      seen.add(at.id);
      if (at.written_by && at.written_by !== service.id) return this.#o.member(at.written_by);
    }
    return undefined;
  }

  /** 退回再做: nothing is sent; what came back stays in the holding folder for a while, then is cleared. */
  sendBack(callId: string): ServiceCall {
    const call = this.#call(callId);
    if (call.state !== 'handed_in') throw conflict('service_call_not_handed_in', 'Nothing waits to be accepted on this card.');
    this.#db.prepare("UPDATE service_calls SET state = 'returned', settled_at = ? WHERE id = ?").run(this.#iso(), callId);
    this.#announce(this.#row(call.service_id).project_id);
    return this.getCall(callId);
  }

  /** Clears what came back for cards sent back, failed or put away more than KEEP_RETURNED_DAYS ago. */
  sweep(): number {
    const before = new Date(this.#now() - KEEP_RETURNED_DAYS * DAY_MS).toISOString();
    const rows = this.#db.prepare("SELECT id FROM service_calls WHERE state IN ('returned', 'failed', 'dropped') AND settled_at IS NOT NULL AND settled_at < ? AND (files != '[]' OR picture IS NOT NULL)").all(before) as Array<{ id: string }>;
    for (const row of rows) {
      rmSync(this.#holding(row.id), { recursive: true, force: true });
      this.#db.prepare("UPDATE service_calls SET files = '[]', picture = NULL WHERE id = ?").run(row.id);
    }
    // Folders whose card is gone (its service member was removed while LUDYN was closed).
    const root = path.join(this.#o.home, 'service-holding');
    if (existsSync(root)) for (const name of readdirSync(root)) if (!this.#db.prepare('SELECT 1 FROM service_calls WHERE id = ?').get(name)) rmSync(path.join(root, name), { recursive: true, force: true });
    return rows.length;
  }
}

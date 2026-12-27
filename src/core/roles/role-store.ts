import type { DatabaseSync } from 'node:sqlite';
import type { CliId, Language, Role, RoleSkill } from '../../shared/api-types.ts';
import { MODEL_CATALOG } from '../../shared/model-catalog.ts';
import { ApiError, conflict, invalidCode, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';
import english from './data/roles.en.json' with { type: 'json' };
import chinese from './data/roles.zh-TW.json' with { type: 'json' };

// Role text lives in the data files next to this one (zh-TW is the source, en mirrors it).

export interface CatalogRole {
  title: string;
  memberName: string | null;
  specialty: string;
  instructions: string;
  personality: string | null;
  // The cast fields.
  scope: string;
  delivery: string;
  ludynUse: string;
  skills: RoleSkill[];
  catchphrase: string;
  look: { props: string | null; color: string | null; text?: string } | null;
  suggested: { cli: string; model: string; effort: string };
  pending: string[];
  drafted: string[];
}

export interface RoleCatalog {
  common: string[];
  nameLine: string;
  personaLine: string;
  extraHeading: string;
  /** The small headings in front of the scope, delivery and LUDYN parts of the job's instructions. */
  sectionHeadings: { scope: string; delivery: string; ludynUse: string };
  roles: Record<string, CatalogRole>;
}

export const ROLE_CATALOGS: Record<Language, RoleCatalog> = { 'zh-TW': chinese, en: english };

const CLI_IDS: readonly CliId[] = ['claude-code', 'codex', 'antigravity'];
const asCli = (value: string): CliId => (CLI_IDS.includes(value as CliId) ? (value as CliId) : 'claude-code');

/** Portraits shipped in assets/roles (file name without extension). */
export const BUILTIN_AVATARS = Object.keys(chinese.roles);

const MAX_AVATAR_CHARACTERS = 400_000;
const LIMITS = { name: 60, memberName: 60, specialty: 200, instructions: 20_000, personality: 500, scope: 2_000, delivery: 2_000, ludynUse: 2_000 };
const MAX_SKILLS = 6;

interface CustomRoleRow {
  id: string;
  name: string;
  specialty: string;
  instructions: string;
  avatar: string;
  created_at: string;
  updated_at: string;
  member_name: string;
  personality: string;
  scope: string;
  delivery: string;
  ludyn_use: string;
  skills: string;
  suggested_cli: string;
  suggested_model: string;
  suggested_effort: string;
  based_on: string;
  listed: number;
}

function skillsInput(input: unknown): RoleSkill[] {
  if (!Array.isArray(input) || input.length > MAX_SKILLS) throw unprocessable('invalid_skills', `skills must be a list of at most ${MAX_SKILLS}.`);
  return input.map((item) => {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    const purpose = typeof item?.purpose === 'string' ? item.purpose.trim() : '';
    if (name === '' || name.length > 60 || purpose.length > 200) throw unprocessable('invalid_skills', 'Each skill needs a name (at most 60 characters) and a purpose (at most 200).');
    return { name, purpose };
  });
}

/** A suggested CLI, model and effort: the CLI must be one LUDYN knows; model and effort are free text, as for a member. */
function suggestedInput(input: unknown): { cli: CliId; model: string; effort: string } {
  const value = (input ?? {}) as Record<string, unknown>;
  const cli = typeof value['cli'] === 'string' && CLI_IDS.includes(value['cli'] as CliId) ? (value['cli'] as CliId) : null;
  if (!cli) throw unprocessable('invalid_suggested', 'suggested.cli must be claude-code, codex or antigravity.');
  const model = typeof value['model'] === 'string' ? value['model'].trim().slice(0, 100) : '';
  const effort = typeof value['effort'] === 'string' ? value['effort'].trim() : '';
  if (effort !== '' && !MODEL_CATALOG[cli].efforts.includes(effort)) throw unprocessable('invalid_suggested', `suggested.effort must be one of: ${MODEL_CATALOG[cli].efforts.join(', ')}.`);
  return { cli, model, effort };
}

function text(input: unknown, field: keyof typeof LIMITS, required: boolean): string {
  if (typeof input !== 'string') {
    throw unprocessable(invalidCode(field), `${field} must be a string.`);
  }
  const value = input.trim();
  if (required && value === '') {
    throw unprocessable(invalidCode(field), `${field} must not be empty.`);
  }
  if (value.length > LIMITS[field]) {
    throw unprocessable(invalidCode(field), `${field} must be at most ${LIMITS[field]} characters.`);
  }
  return value;
}

function avatar(input: unknown): string {
  if (typeof input === 'string') {
    if (BUILTIN_AVATARS.includes(input)) return input;
    if (
      /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(input) &&
      input.length <= MAX_AVATAR_CHARACTERS
    ) {
      return input;
    }
  }
  throw unprocessable(
    'invalid_avatar',
    'avatar must be a built-in portrait key or a PNG, JPEG or WebP data URL under 400,000 characters.',
  );
}

function toRole(row: CustomRoleRow): Role {
  let skills: RoleSkill[] = [];
  try {
    skills = JSON.parse(row.skills) as RoleSkill[];
  } catch {
    // A broken list shows as none.
  }
  return {
    id: row.id,
    kind: 'custom',
    title: row.name,
    memberName: row.member_name === '' ? null : row.member_name,
    specialty: row.specialty,
    instructions: row.instructions,
    avatar: row.avatar,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    personality: row.personality,
    scope: row.scope,
    delivery: row.delivery,
    ludynUse: row.ludyn_use,
    skills,
    catchphrase: '',
    look: null,
    suggested: { cli: asCli(row.suggested_cli), model: row.suggested_model, effort: row.suggested_effort },
    pending: [],
    drafted: [],
    listed: row.listed === 1,
    basedOn: row.based_on === '' ? null : row.based_on,
  };
}

export function builtinRole(id: string, role: CatalogRole): Role {
  return {
    id,
    kind: 'builtin',
    title: role.title,
    memberName: role.memberName,
    specialty: role.specialty,
    instructions: role.instructions,
    avatar: id,
    createdAt: null,
    updatedAt: null,
    personality: role.personality ?? '',
    scope: role.scope,
    delivery: role.delivery,
    ludynUse: role.ludynUse,
    skills: role.skills,
    catchphrase: role.catchphrase,
    look: role.look,
    suggested: { cli: asCli(role.suggested.cli), model: role.suggested.model, effort: role.suggested.effort },
    pending: role.pending,
    drafted: role.drafted,
    listed: true,
    basedOn: null,
  };
}

export class RoleStore {
  #db: DatabaseSync;
  #events: EventHub;

  constructor(db: DatabaseSync, events: EventHub) {
    this.#db = db;
    this.#events = events;
  }

  list(language: Language): Role[] {
    const catalog = ROLE_CATALOGS[language];
    const builtin: Role[] = Object.entries(catalog.roles).map(([id, role]) => builtinRole(id, role));
    const custom = (
      this.#db.prepare('SELECT * FROM custom_roles ORDER BY sequence').all() as unknown as CustomRoleRow[]
    ).map(toRole);
    return [...builtin, ...custom];
  }

  get(id: string, language: Language): Role {
    const role = this.list(language).find((candidate) => candidate.id === id);
    if (!role) throw notFound('role_not_found', 'No role has this ID.');
    return role;
  }

  /**
   * The preset role a role is, or was adjusted from: a built-in role is its own id; a custom role is its based_on.
   * Null when that is not known (a custom role made from nothing, or no such role).
   */
  presetOf(id: string): string | null {
    if (id in chinese.roles) return id;
    const row = this.#row(id);
    return row && row.based_on !== '' ? row.based_on : null;
  }

  exists(id: string): boolean {
    return id in chinese.roles || this.#row(id) !== undefined;
  }

  /** The personality of a role's character, when one is defined (built-in, or written in a custom role). */
  personality(id: string, language: Language): string | null {
    const builtin = ROLE_CATALOGS[language].roles[id];
    if (builtin) return builtin.personality ?? null;
    const row = this.#row(id);
    return row && row.personality !== '' ? row.personality : null;
  }

  create(input: Record<string, unknown>): Role {
    const now = new Date().toISOString();
    const basedOn = typeof input['basedOn'] === 'string' && input['basedOn'] in chinese.roles ? input['basedOn'] : '';
    const suggested = suggestedInput(input['suggested'] ?? { cli: 'claude-code' });
    const row: CustomRoleRow = {
      id: newId('rol'),
      name: text(input['title'], 'name', true),
      specialty: text(input['specialty'] ?? '', 'specialty', false),
      instructions: text(input['instructions'] ?? '', 'instructions', false),
      avatar: avatar(input['avatar'] ?? (basedOn || 'custom')),
      created_at: now,
      updated_at: now,
      member_name: text(input['memberName'] ?? '', 'memberName', false),
      personality: text(input['personality'] ?? '', 'personality', false),
      scope: text(input['scope'] ?? '', 'scope', false),
      delivery: text(input['delivery'] ?? '', 'delivery', false),
      ludyn_use: text(input['ludynUse'] ?? '', 'ludynUse', false),
      skills: JSON.stringify(skillsInput(input['skills'] ?? [])),
      suggested_cli: suggested.cli,
      suggested_model: suggested.model,
      suggested_effort: suggested.effort,
      based_on: basedOn,
      listed: input['listed'] === false ? 0 : 1,
    };
    this.#db
      .prepare(
        `INSERT INTO custom_roles (id, name, specialty, instructions, avatar, created_at, updated_at, member_name, personality, scope,
           delivery, ludyn_use, skills, suggested_cli, suggested_model, suggested_effort, based_on, listed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(row.id, row.name, row.specialty, row.instructions, row.avatar, row.created_at, row.updated_at, row.member_name, row.personality, row.scope,
        row.delivery, row.ludyn_use, row.skills, row.suggested_cli, row.suggested_model, row.suggested_effort, row.based_on, row.listed);
    const role = toRole(row);
    this.#events.publish('role.created', role.id, role);
    return role;
  }

  update(id: string, input: Record<string, unknown>): Role {
    const row = this.#requireCustom(id);
    if ('title' in input) row.name = text(input['title'], 'name', true);
    if ('specialty' in input) row.specialty = text(input['specialty'], 'specialty', false);
    if ('instructions' in input) row.instructions = text(input['instructions'], 'instructions', false);
    if ('avatar' in input) row.avatar = avatar(input['avatar']);
    if ('memberName' in input) row.member_name = text(input['memberName'] ?? '', 'memberName', false);
    if ('personality' in input) row.personality = text(input['personality'], 'personality', false);
    if ('scope' in input) row.scope = text(input['scope'], 'scope', false);
    if ('delivery' in input) row.delivery = text(input['delivery'], 'delivery', false);
    if ('ludynUse' in input) row.ludyn_use = text(input['ludynUse'], 'ludynUse', false);
    if ('skills' in input) row.skills = JSON.stringify(skillsInput(input['skills']));
    if ('suggested' in input) {
      const suggested = suggestedInput(input['suggested']);
      row.suggested_cli = suggested.cli;
      row.suggested_model = suggested.model;
      row.suggested_effort = suggested.effort;
    }
    if ('listed' in input) row.listed = input['listed'] === true ? 1 : 0;
    row.updated_at = new Date().toISOString();
    this.#db
      .prepare(
        `UPDATE custom_roles SET name = ?, specialty = ?, instructions = ?, avatar = ?, updated_at = ?, member_name = ?, personality = ?, scope = ?,
           delivery = ?, ludyn_use = ?, skills = ?, suggested_cli = ?, suggested_model = ?, suggested_effort = ?, listed = ? WHERE id = ?`,
      )
      .run(row.name, row.specialty, row.instructions, row.avatar, row.updated_at, row.member_name, row.personality, row.scope,
        row.delivery, row.ludyn_use, row.skills, row.suggested_cli, row.suggested_model, row.suggested_effort, row.listed, id);
    const role = toRole(row);
    this.#events.publish('role.updated', role.id, role);
    return role;
  }

  remove(id: string): void {
    this.#requireCustom(id);
    const used = this.#db.prepare('SELECT COUNT(*) AS n FROM members WHERE role_id = ?').get(id) as {
      n: number;
    };
    if (used.n > 0) {
      throw conflict('role_in_use', 'Members still use this role. Remove or change them first.');
    }
    this.#db.prepare('DELETE FROM custom_roles WHERE id = ?').run(id);
    this.#events.publish('role.removed', id, { id });
  }

  #row(id: string): CustomRoleRow | undefined {
    return this.#db.prepare('SELECT * FROM custom_roles WHERE id = ?').get(id) as
      | CustomRoleRow
      | undefined;
  }

  #requireCustom(id: string): CustomRoleRow {
    if (id in chinese.roles) {
      throw new ApiError(403, 'role_is_builtin', 'Built-in roles cannot be changed or removed.');
    }
    const row = this.#row(id);
    if (!row) throw notFound('role_not_found', 'No role has this ID.');
    return row;
  }
}

export function parseLanguage(input: string | null | undefined): Language {
  return input === 'en' ? 'en' : 'zh-TW';
}

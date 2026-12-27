import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';

// Check recipes (驗法). Each is a command the user typed in LUDYN, with the folder it runs in, a timeout the user
// chose (no default, at most 1800 s for now) and what counts as success.
// - It runs only once the user looked at its full text and approved it; any change to any field takes the approval
//   away until the user looks again (the hash of the full text is what was approved).
// - LUDYN never picks a command from the project's files, never changes a word of one after approval, never adds an
//   argument; it is kept only on this computer (never in the team data).

export const MAX_TIMEOUT_S = 1800;
const MAX_COMMAND = 4000;
const MAX_NAME = 80;

export type SuccessKind = 'exit0' | 'exit0_and_text';

interface RecipeRow {
  id: string;
  project_id: string;
  name: string;
  command: string;
  folder: string;
  timeout_s: number;
  success_kind: SuccessKind;
  success_text: string;
  approved_hash: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CheckRecipe {
  id: string;
  projectId: string;
  name: string;
  command: string;
  folder: string;
  timeoutSeconds: number;
  success: { kind: SuccessKind; text: string };
  /** The hash of the full text now: what an approval has to name. */
  hash: string;
  approved: boolean;
  approvedAt: string | null;
}

export interface CheckRecipesOptions {
  db: DatabaseSync;
  events: EventHub;
  projectFolder(projectId: string): string | undefined;
  now?: () => number;
}

/** The hash of everything that decides what runs and how it is judged. */
export function recipeHash(row: Pick<RecipeRow, 'command' | 'folder' | 'timeout_s' | 'success_kind' | 'success_text'>): string {
  return createHash('sha256').update(JSON.stringify([row.command, row.folder, row.timeout_s, row.success_kind, row.success_text])).digest('hex');
}

export class CheckRecipes {
  #o: CheckRecipesOptions;

  constructor(options: CheckRecipesOptions) {
    this.#o = options;
  }

  #now(): string {
    return new Date((this.#o.now ?? Date.now)()).toISOString();
  }

  #present(row: RecipeRow): CheckRecipe {
    const hash = recipeHash(row);
    return {
      id: row.id,
      projectId: row.project_id,
      name: row.name,
      command: row.command,
      folder: row.folder,
      timeoutSeconds: row.timeout_s,
      success: { kind: row.success_kind, text: row.success_text },
      hash,
      approved: row.approved_hash === hash,
      approvedAt: row.approved_hash === hash ? row.approved_at : null,
    };
  }

  #row(id: string): RecipeRow {
    const row = this.#o.db.prepare('SELECT * FROM check_recipes WHERE id = ?').get(id) as RecipeRow | undefined;
    if (!row) throw notFound('recipe_not_found', 'No check recipe has this ID.');
    return row;
  }

  #announce(projectId: string): void {
    this.#o.events.publish('proofs.changed', projectId, { recipes: true });
  }

  /** The fields as the user gave them, checked; every one is required (the timeout too: only the user knows it). */
  #fields(input: Record<string, unknown>): Pick<RecipeRow, 'name' | 'command' | 'folder' | 'timeout_s' | 'success_kind' | 'success_text'> {
    const name = typeof input['name'] === 'string' ? input['name'].trim() : '';
    if (!name || name.length > MAX_NAME) throw unprocessable('invalid_recipe_name', `A check recipe needs a name of 1 to ${MAX_NAME} characters.`);
    // The command is kept exactly as typed (not trimmed inside, not rewritten).
    const command = typeof input['command'] === 'string' ? input['command'] : '';
    if (!command.trim() || command.length > MAX_COMMAND || /[\r\n]/.test(command)) throw unprocessable('invalid_recipe_command', `A check recipe needs a command of one line, at most ${MAX_COMMAND} characters.`);
    const folder = typeof input['folder'] === 'string' ? input['folder'].trim().replace(/\\/g, '/') : '';
    if (path.isAbsolute(folder) || folder.split('/').includes('..') || /^[a-zA-Z]:/.test(folder)) throw unprocessable('invalid_recipe_folder', 'The folder must be inside the project folder.');
    const timeout = input['timeoutSeconds'];
    if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_S) throw unprocessable('invalid_recipe_timeout', `The timeout is required: whole seconds from 1 to ${MAX_TIMEOUT_S}.`);
    const success = (input['success'] ?? {}) as { kind?: unknown; text?: unknown };
    const kind = success.kind === 'exit0_and_text' ? 'exit0_and_text' : success.kind === 'exit0' ? 'exit0' : null;
    if (!kind) throw unprocessable('invalid_recipe_success', 'success.kind must be exit0 or exit0_and_text.');
    const text = kind === 'exit0_and_text' && typeof success.text === 'string' ? success.text : '';
    if (kind === 'exit0_and_text' && !text) throw unprocessable('invalid_recipe_success', 'exit0_and_text needs the text to look for.');
    return { name, command, folder, timeout_s: timeout, success_kind: kind, success_text: text };
  }

  list(projectId: string): CheckRecipe[] {
    return (this.#o.db.prepare('SELECT * FROM check_recipes WHERE project_id = ? ORDER BY name').all(projectId) as unknown as RecipeRow[]).map((row) => this.#present(row));
  }

  get(id: string): CheckRecipe {
    return this.#present(this.#row(id));
  }

  /** By name within a project (how a proof slip names one); undefined when there is none. */
  named(projectId: string, name: string): CheckRecipe | undefined {
    const row = this.#o.db.prepare('SELECT * FROM check_recipes WHERE project_id = ? AND name = ?').get(projectId, name) as RecipeRow | undefined;
    return row ? this.#present(row) : undefined;
  }

  /** Registered, not approved yet. */
  register(projectId: string, input: Record<string, unknown>): CheckRecipe {
    if (!this.#o.projectFolder(projectId)) throw notFound('project_not_found', 'No such project.');
    const fields = this.#fields(input);
    if (this.named(projectId, fields.name)) throw conflict('recipe_exists', 'This project already has a check recipe with this name.');
    const id = newId('rcp');
    const now = this.#now();
    this.#o.db
      .prepare('INSERT INTO check_recipes (id, project_id, name, command, folder, timeout_s, success_kind, success_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, projectId, fields.name, fields.command, fields.folder, fields.timeout_s, fields.success_kind, fields.success_text, now, now);
    this.#announce(projectId);
    return this.get(id);
  }

  /** Any change takes the approval away: the new text has to be looked at again. */
  update(id: string, input: Record<string, unknown>): CheckRecipe {
    const row = this.#row(id);
    const fields = this.#fields(input);
    const other = this.named(row.project_id, fields.name);
    if (other && other.id !== id) throw conflict('recipe_exists', 'This project already has a check recipe with this name.');
    this.#o.db
      .prepare('UPDATE check_recipes SET name = ?, command = ?, folder = ?, timeout_s = ?, success_kind = ?, success_text = ?, approved_hash = NULL, approved_at = NULL, updated_at = ? WHERE id = ?')
      .run(fields.name, fields.command, fields.folder, fields.timeout_s, fields.success_kind, fields.success_text, this.#now(), id);
    this.#announce(row.project_id);
    return this.get(id);
  }

  /** The user looked at the full text whose hash is `seen`; it is approved only if that is still the text. */
  approve(id: string, seen: string): CheckRecipe {
    const row = this.#row(id);
    if (seen !== recipeHash(row)) throw conflict('recipe_changed', 'The check recipe changed since it was shown. Look at it again.');
    this.#o.db.prepare('UPDATE check_recipes SET approved_hash = ?, approved_at = ? WHERE id = ?').run(seen, this.#now(), id);
    this.#announce(row.project_id);
    return this.get(id);
  }

  remove(id: string): void {
    const row = this.#row(id);
    this.#o.db.prepare('DELETE FROM check_recipes WHERE id = ?').run(id);
    this.#announce(row.project_id);
  }

  /**
   * Where a recipe runs: the project folder or a folder inside it, checked again each time (the project may have moved).
   * Where the folder really is counts, not how it is written: a junction or symlink inside the project that leads out of
   * it is refused, like `..`, an absolute path or a drive letter.
   */
  folderOf(recipe: CheckRecipe): string {
    const base = this.#o.projectFolder(recipe.projectId);
    if (!base) throw notFound('project_not_found', 'No such project.');
    const outside = () => unprocessable('invalid_recipe_folder', 'The folder must be inside the project folder.');
    const wanted = path.resolve(base, recipe.folder);
    const relative = path.relative(base, wanted);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw outside();
    let realBase: string;
    let realWanted: string;
    try {
      realBase = realpathSync.native(base);
      realWanted = realpathSync.native(wanted);
    } catch {
      throw outside();
    }
    const real = path.relative(realBase, realWanted);
    if (real.startsWith('..') || path.isAbsolute(real)) throw outside();
    return realWanted;
  }
}

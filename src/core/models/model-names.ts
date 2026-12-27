import type { DatabaseSync } from 'node:sqlite';
import { baseOf, familyOf, type ModelName } from '../../shared/model-catalog.ts';

// What Claude Code's model names stand for today. No command lists it, and a name moves to a newer version by itself, so
// it is learned from what a member's CLI reports when it starts.

export class ModelNames {
  #db: DatabaseSync;
  #changed: () => void;

  constructor(db: DatabaseSync, changed: () => void) {
    this.#db = db;
    this.#changed = changed;
  }

  list(): ModelName[] {
    return (this.#db.prepare('SELECT alias, name, before, at FROM model_names ORDER BY alias').all() as unknown as ModelName[]).map((one) => ({ ...one }));
  }

  /** A CLI started with `model` says which one it runs. Another family, or a name without a version, says nothing. */
  reported(model: string, name: string): void {
    const alias = baseOf(model);
    if (familyOf(alias) !== alias || !new RegExp(`^${alias} \\d`, 'i').test(name)) return;
    const known = this.#db.prepare('SELECT name, before FROM model_names WHERE alias = ?').get(alias) as { name: string; before: string | null } | undefined;
    const before = !known ? null : known.name === name ? known.before : known.name;
    this.#db.prepare('INSERT INTO model_names (alias, name, before, at) VALUES (?, ?, ?, ?) ON CONFLICT (alias) DO UPDATE SET name = excluded.name, before = excluded.before, at = excluded.at').run(alias, name, before, new Date().toISOString());
    this.#changed();
  }

  /** The user saw what is new. */
  seen(): void {
    if (this.#db.prepare('UPDATE model_names SET before = NULL WHERE before IS NOT NULL').run().changes > 0) this.#changed();
  }
}

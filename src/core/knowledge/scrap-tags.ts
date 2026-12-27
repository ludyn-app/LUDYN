import type { DatabaseSync } from 'node:sqlite';
import { unprocessable } from '../errors.ts';

// Tags on scraps.

const MAX_TAG = 12;
const MAX_TAGS = 10;
/** Six colours; the seventh tag begins again. */
export const TAG_COLORS = 6;

export interface ScrapTag {
  name: string;
  color: number;
}

export const cleanTag = (input: unknown): string => [...String(input ?? '').replace(/\s+/g, ' ').trim()].slice(0, MAX_TAG).join('').trim();

export class ScrapTags {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  #places(projectId: string): Map<string, number> {
    const rows = this.#db.prepare('SELECT name, position FROM bench_tags WHERE project_id = ? ORDER BY position').all(projectId) as Array<{ name: string; position: number }>;
    return new Map(rows.map((row) => [row.name, row.position]));
  }

  #listed(projectId: string, name: string): void {
    this.#db
      .prepare('INSERT INTO bench_tags (project_id, name, position) SELECT ?1, ?2, COALESCE(MAX(position), -1) + 1 FROM bench_tags WHERE project_id = ?1 ON CONFLICT DO NOTHING')
      .run(projectId, name);
  }

  /** A scrap's tags and the ones suggested for it (with the scraps merged into it). */
  of(projectId: string, scrapIds: string[]): { tags: ScrapTag[]; suggestedTags: ScrapTag[] } {
    const places = this.#places(projectId);
    const rows = scrapIds.flatMap((id) => this.#db.prepare('SELECT name, suggested FROM scrap_tags WHERE scrap_id = ? ORDER BY sequence').all(id) as Array<{ name: string; suggested: number }>);
    const named = (suggested: number) => [...new Set(rows.filter((row) => row.suggested === suggested).map((row) => row.name))];
    const show = (name: string) => ({ name, color: (places.get(name) ?? places.size) % TAG_COLORS });
    const kept = named(0);
    return { tags: kept.map(show), suggestedTags: named(1).filter((name) => !kept.includes(name)).map(show) };
  }

  /** The project's tags now on some scrap, in their own order. */
  inUse(projectId: string): ScrapTag[] {
    const used = new Set((this.#db.prepare('SELECT DISTINCT t.name FROM scrap_tags t JOIN scraps s ON s.id = t.scrap_id WHERE s.project_id = ? AND t.suggested = 0').all(projectId) as Array<{ name: string }>).map((row) => row.name));
    return [...this.#places(projectId)].filter(([name]) => used.has(name)).map(([name, position]) => ({ name, color: position % TAG_COLORS }));
  }

  /** Put on by the user, or a suggested one kept. */
  add(projectId: string, scrapId: string, input: unknown): void {
    const name = cleanTag(input);
    if (name === '') throw unprocessable('invalid_tag', 'A tag needs a name.');
    const count = (this.#db.prepare('SELECT COUNT(*) AS n FROM scrap_tags WHERE scrap_id = ? AND suggested = 0').get(scrapId) as { n: number }).n;
    if (count >= MAX_TAGS) throw unprocessable('too_many_tags', `A scrap can have at most ${MAX_TAGS} tags.`);
    this.#listed(projectId, name);
    this.#db.prepare('INSERT INTO scrap_tags (scrap_id, name, suggested) VALUES (?, ?, 0) ON CONFLICT (scrap_id, name) DO UPDATE SET suggested = 0').run(scrapId, name);
  }

  remove(scrapIds: string[], name: string): void {
    for (const id of scrapIds) this.#db.prepare('DELETE FROM scrap_tags WHERE scrap_id = ? AND name = ?').run(id, name);
  }

  /** A member's side seat suggests one: nothing of the scrap's changes. */
  suggest(scrapId: string, input: unknown): boolean {
    const name = cleanTag(input);
    if (name === '') return false;
    return Number(this.#db.prepare('INSERT INTO scrap_tags (scrap_id, name, suggested) VALUES (?, ?, 1) ON CONFLICT DO NOTHING').run(scrapId, name).changes) > 0;
  }

  /** Every suggested one in the project: all kept, or none. */
  settleAll(projectId: string, keep: boolean): void {
    const rows = this.#db.prepare('SELECT t.scrap_id, t.name FROM scrap_tags t JOIN scraps s ON s.id = t.scrap_id WHERE s.project_id = ? AND t.suggested = 1 ORDER BY t.sequence').all(projectId) as Array<{ scrap_id: string; name: string }>;
    for (const row of rows) {
      let kept = false;
      if (keep) {
        try {
          this.add(projectId, row.scrap_id, row.name);
          kept = true;
        } catch {
          // It has as many as it can.
        }
      }
      if (!kept) this.remove([row.scrap_id], row.name);
    }
  }
}

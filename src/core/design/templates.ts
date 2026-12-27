import type { DatabaseSync } from 'node:sqlite';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';
import { codeKinds, parseChapter, parseToc, readableText } from './format.ts';
import type { DesignStore } from './store.ts';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

// The user's own templates: chapter titles, order and numbers chapters, never the text; optionally each chapter's
// first paragraph as its hint. Kept in the profile, shared by every project (design_templates). Replacing or
// deleting one keeps the old one in the revisions table (entity 'design_template'), so it can be brought back
// ("復原").

export interface TemplateChapter {
  title: string;
  numbers: boolean;
  market?: true;
  /** The chapter's first paragraph when the user asked to keep hints; '' otherwise. */
  hint: string;
}

export interface Template {
  /** The template's own id: rename, delete and restore name it by this, never by its name. */
  id: string;
  name: string;
  chapters: TemplateChapter[];
  updatedAt: string;
}

/** The longest template name, in characters (a name is a few words in a menu). */
export const TEMPLATE_NAME_MAX = 40;

const ENTITY = 'design_template';

/** The first paragraph of a chapter's text after its title: the user's opening words (not a heading, code or comment). */
export function firstParagraph(chapterText: string): string {
  const body = parseChapter(chapterText).body;
  const lines = body.split('\n');
  const kinds = codeKinds(lines);
  const paragraph: string[] = [];
  for (const [index, line] of lines.entries()) {
    const plain = kinds[index] === null && !/^ {0,3}#{1,6}[ \t]/.test(line);
    if (line.trim() === '' || !plain) {
      if (paragraph.length > 0) break;
      continue;
    }
    paragraph.push(line.trim());
  }
  return paragraph.join('\n');
}

export class DesignTemplates {
  #db: DatabaseSync;
  #store: DesignStore;
  #clock: () => number;

  constructor(db: DatabaseSync, store: DesignStore, clock: () => number = Date.now) {
    this.#db = db;
    this.#store = store;
    this.#clock = clock;
  }

  #now(): string {
    return new Date(this.#clock()).toISOString();
  }

  /** The user's templates, the most recently changed first (they come before LUDYN's starting chapters in the menu). */
  list(): Template[] {
    // A row from before ids (migration 0037) gets one now.
    for (const row of this.#db.prepare('SELECT name FROM design_templates WHERE id IS NULL').all() as Array<{ name: string }>) {
      this.#db.prepare('UPDATE design_templates SET id = ? WHERE name = ? AND id IS NULL').run(newId('tpl'), row.name);
    }
    return (this.#db.prepare('SELECT id, name, chapters, updated_at FROM design_templates ORDER BY updated_at DESC, name').all() as Array<{ id: string; name: string; chapters: string; updated_at: string }>).map((row) => ({ id: row.id, name: row.name, chapters: JSON.parse(row.chapters) as TemplateChapter[], updatedAt: row.updated_at }));
  }

  /** By name: only for saving, where "the same name" is what the user means (replace it or pick another). */
  #named(name: string): Template | undefined {
    return this.list().find((one) => one.name === name);
  }

  #byId(id: string): Template | undefined {
    return this.list().find((one) => one.id === id);
  }

  /** Keeps a template's state in the revisions table, by its id (the name it had then is kept too). */
  #keep(id: string, action: 'replaced' | 'deleted' | 'restored', name: string, chapters: TemplateChapter[]): void {
    const last = this.#db.prepare('SELECT MAX(version) AS v FROM revisions WHERE entity = ? AND entity_id = ?').get(ENTITY, id) as { v: number | null };
    this.#db
      .prepare("INSERT INTO revisions (entity, entity_id, version, author_kind, author_id, body, reason, at) VALUES (?, ?, ?, 'user', '', ?, ?, ?)")
      .run(ENTITY, id, (last.v ?? 0) + 1, JSON.stringify({ action, name, chapters }), action, this.#now());
  }

  /**
   * "存成我的範本": the project's chapters in the contents' order, their titles and numbers flags; with `withHints`, each
   * chapter's first paragraph as its hint. A name in use is refused unless `replace`; the replaced one is kept.
   */
  save(projectId: string, input: { name: string; withHints: boolean; replace: boolean }): Template {
    const name = checkName(input.name);
    const chapters = this.#chaptersOf(projectId, input.withHints);
    const existing = this.#named(name);
    if (existing && !input.replace) throw conflict('template_exists', 'A template with this name exists; replace it or pick another name.');
    const now = this.#now();
    if (existing) {
      // Replacing keeps the template's id: it is the same template with other chapters.
      this.#keep(existing.id, 'replaced', existing.name, existing.chapters);
      this.#db.prepare('UPDATE design_templates SET chapters = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(chapters), now, existing.id);
      return { id: existing.id, name, chapters, updatedAt: now };
    }
    const id = newId('tpl');
    this.#db.prepare('INSERT INTO design_templates (id, name, chapters, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, name, JSON.stringify(chapters), now, now);
    return { id, name, chapters, updatedAt: now };
  }

  /** The doc's chapters in the contents' order (README.md), then any accepted chapter not listed there. */
  #chaptersOf(projectId: string, withHints: boolean): TemplateChapter[] {
    const all = this.#store.chapters(projectId);
    if (all.length === 0) throw unprocessable('no_chapters', 'This design doc has no chapters to save.');
    const readme = path.join(this.#store.folderPath(projectId), 'README.md');
    const order = existsSync(readme) ? parseToc(readFileSync(readme, 'utf8')).files.map((file) => file.toLowerCase()) : [];
    const rank = (file: string) => {
      const at = order.indexOf(file.toLowerCase());
      return at < 0 ? order.length : at;
    };
    return [...all]
      .sort((a, b) => rank(a.file) - rank(b.file))
      .map((one) => {
        const text = this.#store.accepted(projectId, one.chapterId)!.text;
        const parsed = parseChapter(text);
        return { title: parsed.title || one.file.replace(/\.md$/i, ''), numbers: parsed.numbers, ...(parsed.market ? { market: true as const } : {}), hint: withHints ? firstParagraph(readableText(text)) : '' };
      });
  }

  /** Renaming in the menu's "⋯". Another template's name is refused. */
  rename(id: string, newName: string): Template {
    const from = this.#byId(id);
    if (!from) throw notFound('template_not_found', 'No such template.');
    const to = checkName(newName);
    if (to === from.name) return from;
    if (this.#named(to)) throw conflict('template_exists', 'A template with this name exists; pick another name.');
    const now = this.#now();
    this.#db.prepare('UPDATE design_templates SET name = ?, updated_at = ? WHERE id = ?').run(to, now, id);
    return { ...from, name: to, updatedAt: now };
  }

  /** Deleting in the menu's "⋯": no confirmation; the deleted one is kept so it can be brought back. */
  delete(id: string): void {
    const existing = this.#byId(id);
    if (!existing) throw notFound('template_not_found', 'No such template.');
    this.#keep(id, 'deleted', existing.name, existing.chapters);
    this.#db.prepare('DELETE FROM design_templates WHERE id = ?').run(id);
  }

  /**
   * "復原": undoes the last delete or replace of this template (by its id: never another template that took its
   * name). A deleted one comes back with its id and the name it had (refused if another template has that name
   * now); a replaced one gets its old chapters back, and the chapters it had (the ones the user had just saved) are
   * kept in turn, so restoring again swaps them back (what the user just saved is not lost). A delete is undone
   * once.
   */
  restore(id: string): Template {
    const last = this.#db.prepare('SELECT body FROM revisions WHERE entity = ? AND entity_id = ? ORDER BY version DESC LIMIT 1').get(ENTITY, id) as { body: string } | undefined;
    if (!last) throw notFound('nothing_to_restore', 'There is nothing to bring back for this template.');
    const kept = JSON.parse(last.body) as { action: 'replaced' | 'deleted' | 'restored'; name: string; chapters: TemplateChapter[] };
    const existing = this.#byId(id);
    const now = this.#now();
    let name: string;
    if (kept.action === 'deleted') {
      if (existing) throw notFound('nothing_to_restore', 'There is nothing to bring back for this template.');
      const taken = this.#named(kept.name);
      if (taken) throw conflict('template_exists', 'Another template has this name now.');
      name = kept.name;
      this.#db.prepare('INSERT INTO design_templates (id, name, chapters, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, name, JSON.stringify(kept.chapters), now, now);
    } else if (kept.action === 'replaced') {
      if (!existing) throw notFound('nothing_to_restore', 'There is nothing to bring back for this template.');
      name = existing.name;
      this.#db.prepare('UPDATE design_templates SET chapters = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(kept.chapters), now, id);
      // The chapters it had are kept as the next thing to bring back.
      this.#keep(id, 'replaced', name, existing.chapters);
      return { id, name, chapters: kept.chapters, updatedAt: now };
    } else {
      throw notFound('nothing_to_restore', 'There is nothing to bring back for this template.');
    }
    // A delete is undone once: the same undo does not run twice.
    this.#keep(id, 'restored', name, kept.chapters);
    return { id, name, chapters: kept.chapters, updatedAt: now };
  }
}

/** A template name: trimmed, not empty, at most TEMPLATE_NAME_MAX characters, no line breaks. */
function checkName(raw: string): string {
  const name = raw.trim();
  if (name === '' || [...name].length > TEMPLATE_NAME_MAX || /[\r\n]/.test(name)) throw unprocessable('invalid_template_name', `A template name is 1 to ${TEMPLATE_NAME_MAX} characters on one line.`);
  return name;
}

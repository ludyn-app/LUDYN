import { parseChapter } from './format.ts';
import type { DatabaseSync } from 'node:sqlite';
import { notFound, unprocessable } from '../errors.ts';
import { insertIntoChapter, locatePassage, passageHash, type PassageState } from './passages.ts';
import { LINE_MAX } from './questions.ts';
import type { DesignRounds } from './rounds.ts';
import { QUESTION_REFUSAL } from './say.ts';
import type { DesignStore } from './store.ts';

// A scrap sent into a chapter. The scrap stays where it is; the chapter gets the passage (the user's own change,
// recorded as the accepted version); a source row keeps which scrap, at which version, and the passage with its hash.
// "把這張紙片上還沒想好的 N 個問題也帶過去": those become the user's own questions on that chapter.

export interface ScrapSource {
  scrapId: string;
  scrapVersion: number;
  chapterId: string;
  text: string;
  at: string;
  /** Where the passage stands in the chapter now (matched as a link's passage is, without a
   * heading). */
  state: PassageState;
  /** The scrap's title at the version sent, and the chapter's title now (or as it was when deleted). */
  scrapTitle: string;
  chapterTitle: string;
}

interface ScrapContent {
  body: string;
  checklist: Array<{ text: string; done: boolean }>;
  openQuestions: string[];
}

export class DesignScraps {
  #db: DatabaseSync;
  #store: DesignStore;
  #rounds: DesignRounds;
  #clock: () => number;

  constructor(db: DatabaseSync, store: DesignStore, rounds: DesignRounds, clock: () => number = Date.now) {
    this.#db = db;
    this.#store = store;
    this.#rounds = rounds;
    this.#clock = clock;
  }

  /** The scrap's current version and content, when it is this project's (another project's is not found). */
  #scrap(projectId: string, scrapId: string): { version: number; content: ScrapContent } {
    const row = this.#db.prepare('SELECT project_id, version FROM scraps WHERE id = ?').get(scrapId) as { project_id: string; version: number } | undefined;
    if (!row || row.project_id !== projectId) throw notFound('scrap_not_found', 'No such scrap in this project.');
    const body = this.#db.prepare("SELECT body FROM revisions WHERE entity = 'scrap' AND entity_id = ? AND version = ?").get(scrapId, row.version) as { body: string } | undefined;
    if (!body) throw notFound('scrap_not_found', 'No such scrap in this project.');
    const content = JSON.parse(body.body) as Partial<ScrapContent>;
    return { version: row.version, content: { body: content.body ?? '', checklist: content.checklist ?? [], openQuestions: content.openQuestions ?? [] } };
  }

  /**
   * The form's preview: the scrap's text, its checklist items as a "- " list, and how many questions it has that were
   * not thought through yet. The user can change the text before sending.
   */
  prefill(projectId: string, scrapId: string): { text: string; scrapVersion: number; openQuestions: number } {
    const { version, content } = this.#scrap(projectId, scrapId);
    const list = content.checklist.map((item) => `- ${item.text}`);
    const text = [content.body.replace(/\s+$/, ''), list.join('\n')].filter((part) => part !== '').join('\n\n');
    return { text, scrapVersion: version, openQuestions: content.openQuestions.length };
  }

  /**
   * "送進去": the passage put into the chapter, at its end or under a heading, written as the user's change (only while
   * the disk holds the accepted version; otherwise { outside: true } and nothing is written). With
   * `bringOpenQuestions`, the scrap's questions not thought through become the user's questions on the chapter.
   */
  send(projectId: string, chapterId: string, input: { scrapId: string; text: string; under: string[] | null; bringOpenQuestions: boolean }): { revision: number; questions: string[] } | { outside: true } {
    const { version, content } = this.#scrap(projectId, input.scrapId);
    const accepted = this.#store.accepted(projectId, chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'No such chapter.');
    const text = input.text.trim();
    if (text === '') throw unprocessable('empty_text', 'There is nothing to send.');
    // The questions are checked before anything is written, so a refusal leaves the chapter as it was.
    const questions = input.bringOpenQuestions ? content.openQuestions.map((one) => one.trim()).filter((one) => one !== '') : [];
    if (questions.some((one) => [...one].length > LINE_MAX)) throw unprocessable('too_long', QUESTION_REFUSAL.too_long.en);
    // Built on the file as it is on disk when it holds the accepted version (it may differ in line endings only), so
    // the disk's line endings stay; changed outside, the write below refuses anyway.
    const next = insertIntoChapter(this.#store.diskTextWhenSame(projectId, chapterId) ?? accepted.text, input.under, text);
    if (next === null) throw unprocessable('heading_not_found', 'There is no such heading in this chapter.');
    // The place is inside a code block or comment left open: refused, not put into it.
    if (next === 'open_block') throw unprocessable('open_code_block', 'That place is inside a code block or comment that is never closed; close it first.');
    const wrote = this.#store.write(projectId, chapterId, accepted.file, next, 'user', { kind: 'user', id: '' });
    if (!wrote.written) return { outside: true };
    this.#db
      .prepare('INSERT INTO design_scrap_sources (project_id, chapter_id, scrap_id, scrap_version, text, text_hash, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(projectId, chapterId, input.scrapId, version, text, passageHash(text), new Date(this.#clock()).toISOString());
    const asked = questions.map((question) => this.#rounds.addUserQuestion(projectId, chapterId, { question }));
    return { revision: wrote.revision, questions: asked };
  }

  #sources(rows: Array<Record<string, unknown>>, projectId: string): ScrapSource[] {
    return rows.map((row) => {
      const chapterId = row['chapter_id'] as string;
      const accepted = this.#store.accepted(projectId, chapterId);
      const text = row['text'] as string;
      const kept = this.#db.prepare("SELECT body FROM revisions WHERE entity = 'scrap' AND entity_id = ? AND version = ?").get(row['scrap_id'] as string, Number(row['scrap_version'])) as { body: string } | undefined;
      let scrapTitle = '';
      try {
        scrapTitle = (((kept ? (JSON.parse(kept.body) as { body?: string }).body : '') ?? '').split('\n').find((line) => line.trim() !== '') ?? '').trim().slice(0, 80);
      } catch {
        scrapTitle = '';
      }
      const chapterTitle = accepted ? parseChapter(accepted.text).title || accepted.file.replace(/\.md$/i, '') : (this.#store.deletedTitle(projectId, chapterId) ?? '');
      return {
        scrapTitle,
        chapterTitle,
        scrapId: row['scrap_id'] as string,
        scrapVersion: Number(row['scrap_version']),
        chapterId,
        text,
        at: row['at'] as string,
        state: locatePassage(accepted ? accepted.text : null, { headingPath: [], passage: text }).state,
      };
    });
  }

  /** A chapter's sources ("來自紙片〈標題〉"; one changed beyond recognition goes to the chapter's list of sources). */
  sourcesOfChapter(projectId: string, chapterId: string): ScrapSource[] {
    return this.#sources(this.#db.prepare('SELECT * FROM design_scrap_sources WHERE project_id = ? AND chapter_id = ? ORDER BY at, rowid').all(projectId, chapterId) as Array<Record<string, unknown>>, projectId);
  }

  /** Every scrap sent into this project's design doc (the stamps on the workbench's cards). */
  sourcesOfProject(projectId: string): ScrapSource[] {
    return this.#sources(this.#db.prepare('SELECT * FROM design_scrap_sources WHERE project_id = ? ORDER BY at, rowid').all(projectId) as Array<Record<string, unknown>>, projectId);
  }

  /** Where a scrap was sent ("送進企劃書〈章〉" on its card). */
  sourcesOfScrap(projectId: string, scrapId: string): ScrapSource[] {
    this.#scrap(projectId, scrapId);
    return this.#sources(this.#db.prepare('SELECT * FROM design_scrap_sources WHERE project_id = ? AND scrap_id = ? ORDER BY at, rowid').all(projectId, scrapId) as Array<Record<string, unknown>>, projectId);
  }
}

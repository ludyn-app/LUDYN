import type { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { unprocessable } from '../errors.ts';
import type { Embeddings } from './embeddings.ts';
import { lessonUses, searchWeight } from './lesson-uses.ts';
import { anyWordQuery, matchQuery, searchTokens } from './text.ts';

// Search over knowledge: full text with synonyms now; the meaning-based half comes from an
// Embedder once a model is checked and agreed to. The two halves are joined by reciprocal rank
// fusion, so adding the second one later changes no caller.

/** Turns text into vectors. The first version has none. */
export interface Embedder {
  readonly ready: boolean;
  /** Why there is no meaning-based search, when there is none (shown on the page). */
  readonly reason: string;
  /** One L2-normalized vector per text; `query` adds the model's task line. */
  embed(texts: string[], options?: { query?: boolean }): Promise<Float32Array[]>;
}

export const noEmbedder: Embedder = {
  ready: false,
  reason: 'no-model',
  embed: async () => [],
};

export interface Hit {
  entity: string;
  entityId: string;
  score: number;
}

const FTS_TOP = 50;
const RRF_K = 60;
/**
 * A question longer than this (characters, spaces counted) is no phrase any lesson contains: next to the vectors its
 * full-text half matches any word instead of whole phrases (measured).
 */
export const LONG_QUESTION = 40;

export class KnowledgeSearch {
  #db: DatabaseSync;
  #embedder: Embedder;
  /** Common-ground terms of a project, as extra synonym groups (people.ts gives them). */
  #extraSynonyms: (projectId: string) => string[][];
  /** Vectors: set once core has made them. */
  #embeddings: Embeddings | null = null;

  constructor(db: DatabaseSync, embedder: Embedder = noEmbedder, extraSynonyms: (projectId: string) => string[][] = () => []) {
    this.#db = db;
    this.#embedder = embedder;
    this.#extraSynonyms = extraSynonyms;
  }

  /** `waiting`: objects still queued for vectors ("building the meaning index: N left"). */
  get meaningSearch(): { ready: boolean; reason: string; waiting: number } {
    if (this.#embeddings) return { ready: this.#embeddings.ready, reason: this.#embeddings.ready ? '' : this.#embedder.reason, waiting: this.#embeddings.ready ? this.#embeddings.waiting : 0 };
    return { ready: this.#embedder.ready, reason: this.#embedder.reason, waiting: 0 };
  }

  useEmbeddings(embeddings: Embeddings, embedder: Embedder): void {
    this.#embeddings = embeddings;
    this.#embedder = embedder;
  }

  /** Puts (or replaces) the searchable text of one object. */
  index(entity: string, entityId: string, projectId: string, text: string): void {
    this.#db.prepare('DELETE FROM search_index WHERE entity = ? AND entity_id = ?').run(entity, entityId);
    this.#db.prepare('INSERT INTO search_index (entity, entity_id, project_id, tokens) VALUES (?, ?, ?, ?)').run(entity, entityId, projectId, searchTokens(text).join(' '));
    this.#embeddings?.enqueue(entity, entityId, projectId, text);
  }

  remove(entity: string, entityId: string): void {
    this.#db.prepare('DELETE FROM search_index WHERE entity = ? AND entity_id = ?').run(entity, entityId);
    this.#embeddings?.remove(entity, entityId);
  }

  // ---- synonyms --------------------------------------------------------------------------------

  synonyms(projectId: string): Array<{ id: string; words: string[] }> {
    const rows = this.#db.prepare('SELECT id, words FROM synonyms WHERE project_id = ? ORDER BY rowid').all(projectId) as Array<{ id: string; words: string }>;
    return rows.map((row) => ({ id: row.id, words: JSON.parse(row.words) as string[] }));
  }

  setSynonyms(projectId: string, words: unknown, id?: string): { id: string; words: string[] } {
    if (!Array.isArray(words)) throw unprocessable('invalid_synonyms', 'words must be a list.');
    const list = [...new Set(words.map((word) => String(word).trim()).filter((word) => word !== ''))];
    if (list.length < 2 || list.some((word) => [...word].length > 40)) throw unprocessable('invalid_synonyms', 'A group needs 2 or more words of at most 40 characters.');
    const groupId = id ?? `syn_${randomBytes(6).toString('hex')}`;
    this.#db.prepare('DELETE FROM synonyms WHERE id = ?').run(groupId);
    this.#db.prepare('INSERT INTO synonyms (id, project_id, words) VALUES (?, ?, ?)').run(groupId, projectId, JSON.stringify(list));
    return { id: groupId, words: list };
  }

  removeSynonyms(id: string): void {
    this.#db.prepare('DELETE FROM synonyms WHERE id = ?').run(id);
  }

  /** The query and every phrase that means the same, by the synonym groups it touches. */
  expand(projectId: string, query: string, alsoPhrasedAs: string[] = []): string[] {
    const phrases = new Set([query, ...alsoPhrasedAs].map((phrase) => phrase.trim()).filter(Boolean));
    const groups = [...this.synonyms(projectId).map((group) => group.words), ...this.#extraSynonyms(projectId)];
    const lower = (text: string) => text.normalize('NFKC').toLowerCase();
    for (const phrase of [...phrases]) {
      for (const group of groups) {
        if (group.some((word) => lower(phrase).includes(lower(word)))) for (const word of group) phrases.add(word);
      }
    }
    return [...phrases];
  }

  /** Full text and, when there is a model, meaning (top 50 each), joined by reciprocal rank fusion. */
  async searchHybrid(
    projectId: string,
    query: string,
    options: {
      entity?: string;
      alsoPhrasedAs?: string[];
      limit?: number;
      /**
       * For measuring only (scripts/long-question-measure.ts, lesson-catalog-measure.ts): another length in place of
       * LONG_QUESTION, or another way of matching: phrases only, any word only, any word only when phrases find nothing
       * ("fallback"), the same at half weight ("half").
       */
      longOver?: number;
      fullText?: 'phrases' | 'anyWord' | 'fallback' | 'half';
    } = {},
  ): Promise<Hit[]> {
    if (!this.#embeddings?.ready || query.trim() === '') return this.search(projectId, query, options);
    // With meaning, the full-text half is the strict one (whole phrases): an "any word" list put next to the vectors
    // pushed right answers out of the top 3 (40 questions: 92.5% with phrases, 77.5% with any word). A long question (a
    // whole quest pasted in, several sentences) is no phrase of any lesson: whole phrases found nothing for it, so the
    // full-text half was empty and only meaning was left (2026-12-18, found by the catalog measurement). Measured
    // again: "any word only when phrases find nothing" and the same at half weight both did worse on short questions,
    // which whole phrases seldom match either.
    const { fullText, longOver, ...rest } = options;
    const long = [...query.trim()].length > (longOver ?? LONG_QUESTION);
    let anyWord = fullText === 'anyWord' || (fullText === undefined && long);
    let phrases: Hit[] = [];
    if (!anyWord) {
      phrases = this.search(projectId, query, { ...rest, limit: FTS_TOP, phrasesOnly: true });
      anyWord = phrases.length === 0 && (fullText === 'fallback' || fullText === 'half');
    }
    const text = anyWord ? this.search(projectId, query, { ...rest, limit: FTS_TOP, unranked: true }) : phrases;
    // Half weight: each any-word hit adds half what a hit of the same rank adds from meaning.
    const textWeight = anyWord && fullText === 'half' ? 0.5 : 1;
    const meaning = await this.#embeddings.nearest(projectId, query, { entity: options.entity, limit: FTS_TOP });
    const fused = new Map<string, Hit>();
    for (const [list, weight] of [[text, textWeight], [meaning, 1]] as const) {
      list.forEach((row, rank) => {
        const key = `${row.entity}/${row.entityId}`;
        const hit = fused.get(key) ?? { entity: row.entity, entityId: row.entityId, score: 0 };
        hit.score += weight / (RRF_K + rank + 1);
        fused.set(key, hit);
      });
    }
    return this.#ranked(projectId, [...fused.values()]).slice(0, options.limit ?? 20);
  }

  /**
   * The lessons a catalog shows for a quest: the quest's whole text is the query, so the full-text half matches any
   * word (a whole quest is never one phrase in a lesson), and each half reaches as far as the catalog is long, joined
   * as searchHybrid joins them.
   */
  async narrow(projectId: string, query: string, options: { entity?: string; limit: number }): Promise<Hit[]> {
    if (query.trim() === '') return [];
    const text = this.search(projectId, query, { entity: options.entity, limit: options.limit, top: options.limit, unranked: true });
    const meaning = this.#embeddings?.ready ? await this.#embeddings.nearest(projectId, query, { entity: options.entity, limit: options.limit }) : [];
    const fused = new Map<string, Hit>();
    for (const list of [text, meaning]) {
      list.forEach((row, rank) => {
        const key = `${row.entity}/${row.entityId}`;
        const hit = fused.get(key) ?? { entity: row.entity, entityId: row.entityId, score: 0 };
        hit.score += 1 / (RRF_K + rank + 1);
        fused.set(key, hit);
      });
    }
    return this.#ranked(projectId, [...fused.values()]).slice(0, options.limit);
  }

  /** Best first, what came of a lesson's quests moving it a little (priority 10). */
  #ranked(projectId: string, hits: Hit[]): Hit[] {
    const uses = hits.some((hit) => hit.entity === 'lesson') ? lessonUses(this.#db, projectId) : new Map();
    return hits.map((hit) => (hit.entity === 'lesson' ? { ...hit, score: hit.score * searchWeight(uses.get(hit.entityId)) } : hit)).sort((a, b) => b.score - a.score);
  }

  /** Full text with synonyms only, ranked by bm25 (the first half of searchHybrid). */
  search(projectId: string, query: string, options: { entity?: string; alsoPhrasedAs?: string[]; limit?: number; phrasesOnly?: boolean; top?: number; unranked?: boolean } = {}): Hit[] {
    const phrases = this.expand(projectId, query, options.alsoPhrasedAs);
    // On its own (no model yet, or still building), any word with phrases first: whole phrases alone found 0 of the 40
    // questions asked in other words. Next to the vectors, whole phrases only (see searchHybrid).
    const match = options.phrasesOnly ? matchQuery(phrases) : anyWordQuery(phrases);
    if (match === '') return [];
    const rows = this.#db
      .prepare(
        `SELECT entity, entity_id FROM search_index WHERE search_index MATCH ? AND project_id = ? ${options.entity ? 'AND entity = ?' : ''} ORDER BY bm25(search_index) LIMIT ${Math.max(1, Math.floor(options.top ?? FTS_TOP))}`,
      )
      .all(...([match, projectId, ...(options.entity ? [options.entity] : [])] as string[])) as Array<{ entity: string; entity_id: string }>;
    // Only the full-text list exists in the first version; the fusion is already the one used later.
    const fused = new Map<string, Hit>();
    rows.forEach((row, rank) => {
      const key = `${row.entity}/${row.entity_id}`;
      const hit = fused.get(key) ?? { entity: row.entity, entityId: row.entity_id, score: 0 };
      hit.score += 1 / (RRF_K + rank + 1);
      fused.set(key, hit);
    });
    // Next to the vectors the order is still to be joined with theirs, and weighed then.
    return (options.phrasesOnly || options.unranked ? [...fused.values()] : this.#ranked(projectId, [...fused.values()])).slice(0, options.limit ?? 20);
  }
}

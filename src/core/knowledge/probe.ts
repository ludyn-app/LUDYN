import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../db/migrate.ts';
import { migrations } from '../db/migrations/index.ts';
import { cosine, Embeddings, loadVectorIndex } from './embeddings.ts';
import { DUPLICATE_PAIRS, PROBE_LESSONS, PROBE_QUESTIONS, type ProbeKind } from './probe-set.ts';
import { searchTokens } from './text.ts';
import { KnowledgeSearch, type Embedder } from './search.ts';

// Runs the built-in 40-question test in a database of its own, in memory: the same tables and the same search
// code, none of the user's data, nothing left behind. It measures the top-3 hit rate of full text alone and of
// hybrid search, and, for the duplicate check, how close a lesson is to the same thing said in other words
// versus to other lessons.

const PROBE = 'probe';
const ENTITY = 'lesson';

export interface ProbeResult {
  questions: number;
  fullText: { hits: number; rate: number };
  hybrid: { hits: number; rate: number } | null;
  byKind: Record<ProbeKind, { questions: number; fullText: number; hybrid: number | null }>;
  crossLanguage: { questions: number; fullText: number; hybrid: number | null };
  misses: Array<{ query: string; lesson: string; fullText: string[]; hybrid: string[] | null }>;
  /** Cosine between a question (embedded as a passage) and its own lesson, and its best other lesson. */
  similarity: { same: number[]; other: number[] } | null;
  /** Diagnostic only: full text matching any word of the question, ranked by bm25, instead of the whole phrase. */
  fullTextAnyWord: { hits: number; rate: number };
  /** The duplicate check's data: a lesson vs. the same thing written again, and every pair of different lessons. */
  duplicates: { same: number[]; different: number[] } | null;
  embedMsPerChunk: number | null;
  meaningReady: boolean;
}

export async function runProbe(embedder: Embedder): Promise<ProbeResult> {
  const db = new DatabaseSync(':memory:', { allowExtension: true });
  try {
    migrate(db, migrations);
    const search = new KnowledgeSearch(db);
    const embeddings = new Embeddings({ db, embedder, vectorIndex: loadVectorIndex(db) });
    search.useEmbeddings(embeddings, embedder);
    for (const lesson of PROBE_LESSONS) search.index(ENTITY, lesson.id, PROBE, lesson.text);
    let embedMsPerChunk: number | null = null;
    if (embedder.ready) {
      const started = Date.now();
      await embeddings.drain();
      embedMsPerChunk = (Date.now() - started) / PROBE_LESSONS.length;
    }
    const meaningReady = embedder.ready;
    const byKind = Object.fromEntries((['zh', 'en', 'mixed', 'terms'] as ProbeKind[]).map((kind) => [kind, { questions: 0, fullText: 0, hybrid: meaningReady ? 0 : null }])) as ProbeResult['byKind'];
    const crossLanguage = { questions: 0, fullText: 0, hybrid: meaningReady ? (0 as number) : null };
    const misses: ProbeResult['misses'] = [];
    let fullTextHits = 0;
    let hybridHits = 0;
    let anyWordHits = 0;
    const anyWord = db.prepare(`SELECT entity_id FROM search_index WHERE search_index MATCH ? AND project_id = ? ORDER BY bm25(search_index) LIMIT 3`);
    for (const question of PROBE_QUESTIONS) {
      const fullText = search.search(PROBE, question.query, { entity: ENTITY, limit: 3 }).map((hit) => hit.entityId);
      const hybrid = meaningReady ? (await search.searchHybrid(PROBE, question.query, { entity: ENTITY, limit: 3 })).map((hit) => hit.entityId) : null;
      const words = [...new Set(searchTokens(question.query))].map((token) => `"${token.replace(/"/g, '""')}"`).join(' OR ');
      if (words && (anyWord.all(words, PROBE) as Array<{ entity_id: string }>).some((row) => row.entity_id === question.lesson)) anyWordHits++;
      const textHit = fullText.includes(question.lesson);
      const bothHit = hybrid ? hybrid.includes(question.lesson) : false;
      byKind[question.kind].questions++;
      if (textHit) {
        fullTextHits++;
        byKind[question.kind].fullText++;
      }
      if (hybrid && bothHit) {
        hybridHits++;
        byKind[question.kind].hybrid = (byKind[question.kind].hybrid ?? 0) + 1;
      }
      if (question.crossLanguage) {
        crossLanguage.questions++;
        if (textHit) crossLanguage.fullText++;
        if (hybrid && bothHit) crossLanguage.hybrid = (crossLanguage.hybrid ?? 0) + 1;
      }
      if (!(hybrid ? bothHit : textHit)) misses.push({ query: question.query, lesson: question.lesson, fullText, hybrid });
    }
    // The duplicate check compares a new lesson with old ones, both as passages: embed each question that way.
    let similarity: ProbeResult['similarity'] = null;
    if (meaningReady) {
      const lessonVectors = await embedder.embed(PROBE_LESSONS.map((lesson) => lesson.text));
      const questionVectors = await embedder.embed(PROBE_QUESTIONS.map((question) => question.query));
      similarity = { same: [], other: [] };
      PROBE_QUESTIONS.forEach((question, index) => {
        const scores = PROBE_LESSONS.map((lesson, at) => ({ id: lesson.id, score: cosine(questionVectors[index]!, lessonVectors[at]!) }));
        similarity!.same.push(scores.find((entry) => entry.id === question.lesson)!.score);
        similarity!.other.push(Math.max(...scores.filter((entry) => entry.id !== question.lesson).map((entry) => entry.score)));
      });
    }
    let duplicates: ProbeResult['duplicates'] = null;
    if (meaningReady) {
      const lessonVectors = await embedder.embed(PROBE_LESSONS.map((lesson) => lesson.text));
      const againVectors = await embedder.embed(DUPLICATE_PAIRS.map((pair) => pair.again));
      const index = new Map(PROBE_LESSONS.map((lesson, at) => [lesson.id, at]));
      duplicates = {
        same: DUPLICATE_PAIRS.map((pair, at) => cosine(againVectors[at]!, lessonVectors[index.get(pair.lesson)!]!)),
        different: [],
      };
      for (let a = 0; a < lessonVectors.length; a++) for (let b = a + 1; b < lessonVectors.length; b++) duplicates.different.push(cosine(lessonVectors[a]!, lessonVectors[b]!));
    }
    const total = PROBE_QUESTIONS.length;
    embeddings.stop();
    return {
      questions: total,
      fullText: { hits: fullTextHits, rate: fullTextHits / total },
      hybrid: meaningReady ? { hits: hybridHits, rate: hybridHits / total } : null,
      byKind,
      crossLanguage,
      misses,
      similarity,
      fullTextAnyWord: { hits: anyWordHits, rate: anyWordHits / total },
      duplicates,
      embedMsPerChunk,
      meaningReady,
    };
  } finally {
    db.close();
  }
}

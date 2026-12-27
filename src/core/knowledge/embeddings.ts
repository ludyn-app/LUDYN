import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import type { Embedder } from './search.ts';

// Vectors for knowledge. Text is cut into chunks of about 1,200 characters by paragraph; each
// chunk gets one vector in the current "space" (model, quantization, dimensions, how the vector is
// taken). A change of space queues everything again. The raw vectors are kept for whole-table work
// (the graph); a sqlite-vec index answers nearest-neighbour queries when the extension loads, and
// plain cosine otherwise.

export const SPACE = 'qwen3-embedding-0.6b|int8|1024|last-token-l2';
export const DIMENSIONS = 1024;
export const CHUNK_CHARS = 1200;
const VECTOR_TOP = 50;

/** Paragraph by paragraph up to about 1,200 characters; a longer paragraph is cut at sentence ends. */
export function chunkText(text: string, max = CHUNK_CHARS): string[] {
  const pieces: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean)) {
    if ([...paragraph].length <= max) {
      pieces.push(paragraph);
      continue;
    }
    let rest = [...paragraph];
    while (rest.length > max) {
      const window = rest.slice(0, max).join('');
      const cut = Math.max(...['。', '！', '？', '.', '!', '?', '\n'].map((mark) => window.lastIndexOf(mark)));
      const end = cut >= max / 2 ? [...window.slice(0, cut + 1)].length : max;
      pieces.push(rest.slice(0, end).join('').trim());
      rest = rest.slice(end);
    }
    if (rest.join('').trim()) pieces.push(rest.join('').trim());
  }
  const chunks: string[] = [];
  for (const piece of pieces) {
    const last = chunks.at(-1);
    if (last !== undefined && [...last].length + 2 + [...piece].length <= max) chunks[chunks.length - 1] = `${last}\n\n${piece}`;
    else chunks.push(piece);
  }
  return chunks;
}

export const hashText = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
export const toBlob = (vector: Float32Array) => new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
export const fromBlob = (blob: Uint8Array) => new Float32Array(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength));

export function normalize(vector: Float32Array): Float32Array {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const length = Math.sqrt(sum) || 1;
  return vector.map((value) => value / length);
}

/** Both vectors are L2-normalized, so cosine is the dot product. */
export function cosine(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < a.length; index++) sum += a[index]! * b[index]!;
  return sum;
}

/** Why sqlite-vec did not load, if it did not (shown by GET /knowledge/vectors). */
export let vectorIndexProblem = '';

/** Loads sqlite-vec into the database; false when the extension is not there (raw cosine is used then). */
export function loadVectorIndex(db: DatabaseSync): boolean {
  try {
    const sqliteVec = createRequire(import.meta.url)('sqlite-vec') as { getLoadablePath(): string };
    // In the packaged app the path points into app.asar, which only Electron's own fs can read;
    // SQLite loads the DLL by itself, so it must be the real file in app.asar.unpacked.
    const file = sqliteVec.getLoadablePath().replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
    db.loadExtension(file);
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS vec_embeddings USING vec0(embedding float[${DIMENSIONS}] distance_metric=cosine)`);
    vectorIndexProblem = '';
    return true;
  } catch (error) {
    vectorIndexProblem = error instanceof Error ? error.message : String(error);
    return false;
  }
}

export interface EmbeddingsOptions {
  db: DatabaseSync;
  embedder: Embedder;
  /** sqlite-vec is loaded (loadVectorIndex returned true). */
  vectorIndex: boolean;
  /** This LUDYN has no search by meaning: vectors another one made in this profile are not used. */
  off?: boolean;
  now?: () => number;
  /** A batch was written: the graph and the search see new vectors. */
  onWritten?(projectIds: string[]): void;
}

export class Embeddings {
  #o: EmbeddingsOptions;
  #db: DatabaseSync;
  #pumping: Promise<void> | null = null;
  #stopped = false;

  constructor(options: EmbeddingsOptions) {
    this.#o = options;
    this.#db = options.db;
    this.#requeueOtherSpaces();
  }

  get ready(): boolean {
    return this.#o.embedder.ready;
  }

  get vectorIndex(): boolean {
    return this.#o.vectorIndex;
  }

  /** Vectors from another space (another model) are thrown away and their objects queued again. */
  #requeueOtherSpaces(): void {
    const stale = this.#db.prepare('SELECT entity, entity_id, project_id, text FROM embeddings WHERE space <> ? ORDER BY entity, entity_id, chunk').all(SPACE) as Array<{ entity: string; entity_id: string; project_id: string; text: string }>;
    if (stale.length === 0) return;
    const texts = new Map<string, { entity: string; entityId: string; projectId: string; parts: string[] }>();
    for (const row of stale) {
      const key = `${row.entity}/${row.entity_id}`;
      const entry = texts.get(key) ?? { entity: row.entity, entityId: row.entity_id, projectId: row.project_id, parts: [] };
      entry.parts.push(row.text);
      texts.set(key, entry);
    }
    this.#drop('space <> ?', [SPACE]);
    for (const entry of texts.values()) this.enqueue(entry.entity, entry.entityId, entry.projectId, entry.parts.join('\n\n'));
  }

  #drop(where: string, values: string[]): void {
    const ids = this.#db.prepare(`SELECT id FROM embeddings WHERE ${where}`).all(...values) as Array<{ id: number }>;
    if (this.#o.vectorIndex) for (const { id } of ids) this.#db.prepare('DELETE FROM vec_embeddings WHERE rowid = ?').run(BigInt(id));
    this.#db.prepare(`DELETE FROM embeddings WHERE ${where}`).run(...values);
  }

  /** Text of one object changed: queue it unless its vectors already match this text in this space. */
  enqueue(entity: string, entityId: string, projectId: string, text: string): void {
    const hash = hashText(text);
    const current = this.#db.prepare('SELECT text_hash FROM embeddings WHERE entity = ? AND entity_id = ? AND space = ? LIMIT 1').get(entity, entityId, SPACE) as { text_hash: string } | undefined;
    if (current?.text_hash === hash) {
      this.#db.prepare('DELETE FROM embedding_queue WHERE entity = ? AND entity_id = ?').run(entity, entityId);
      return;
    }
    this.#db
      .prepare('INSERT INTO embedding_queue (entity, entity_id, project_id, text, text_hash, queued_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (entity, entity_id) DO UPDATE SET text = excluded.text, text_hash = excluded.text_hash, project_id = excluded.project_id, queued_at = excluded.queued_at')
      .run(entity, entityId, projectId, text, hash, new Date(this.#o.now?.() ?? Date.now()).toISOString());
    this.kick();
  }

  remove(entity: string, entityId: string): void {
    this.#db.prepare('DELETE FROM embedding_queue WHERE entity = ? AND entity_id = ?').run(entity, entityId);
    this.#drop('entity = ? AND entity_id = ?', [entity, entityId]);
  }

  /** How many objects still wait for vectors. */
  get waiting(): number {
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM embedding_queue').get() as { n: number }).n;
  }

  /** Starts working through the queue if there is a model and nobody is at it. */
  kick(): Promise<void> {
    if (!this.#o.embedder.ready || this.#stopped) return Promise.resolve();
    this.#pumping ??= this.#pump().finally(() => {
      this.#pumping = null;
    });
    return this.#pumping;
  }

  /** Resolves when the queue is empty (tests, and "re-embed everything"). */
  async drain(): Promise<void> {
    while (this.waiting > 0 && this.#o.embedder.ready && !this.#stopped) await this.kick();
  }

  stop(): void {
    this.#stopped = true;
  }

  async #pump(): Promise<void> {
    for (;;) {
      if (this.#stopped) return;
      const rows = this.#db.prepare('SELECT * FROM embedding_queue ORDER BY queued_at LIMIT 8').all() as Array<{ entity: string; entity_id: string; project_id: string; text: string; text_hash: string }>;
      if (rows.length === 0) return;
      const projects = new Set<string>();
      for (const row of rows) {
        const chunks = chunkText(row.text);
        const vectors = chunks.length ? await this.#o.embedder.embed(chunks) : [];
        // The text may have changed while the worker was at it: only write what is still wanted.
        const still = this.#db.prepare('SELECT text_hash FROM embedding_queue WHERE entity = ? AND entity_id = ?').get(row.entity, row.entity_id) as { text_hash: string } | undefined;
        if (!still || still.text_hash !== row.text_hash) continue;
        this.#drop('entity = ? AND entity_id = ?', [row.entity, row.entity_id]);
        vectors.forEach((vector, chunk) => {
          const result = this.#db
            .prepare('INSERT INTO embeddings (entity, entity_id, project_id, chunk, text, text_hash, space, vector) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(row.entity, row.entity_id, row.project_id, chunk, chunks[chunk]!, row.text_hash, SPACE, toBlob(vector));
          if (this.#o.vectorIndex) this.#db.prepare('INSERT INTO vec_embeddings (rowid, embedding) VALUES (?, ?)').run(BigInt(result.lastInsertRowid), toBlob(vector));
        });
        this.#db.prepare('DELETE FROM embedding_queue WHERE entity = ? AND entity_id = ? AND text_hash = ?').run(row.entity, row.entity_id, row.text_hash);
        projects.add(row.project_id);
      }
      if (projects.size) this.#o.onWritten?.([...projects]);
    }
  }

  /** The objects nearest to a query, best chunk per object, best first. */
  async nearest(projectId: string, query: string, options: { entity?: string; limit?: number } = {}): Promise<Array<{ entity: string; entityId: string; score: number }>> {
    if (!this.#o.embedder.ready) return [];
    const [vector] = await this.#o.embedder.embed([query], { query: true });
    if (!vector) return [];
    return this.nearestTo(projectId, vector, options);
  }

  nearestTo(projectId: string, vector: Float32Array, options: { entity?: string; limit?: number } = {}): Array<{ entity: string; entityId: string; score: number }> {
    const limit = options.limit ?? VECTOR_TOP;
    let scored: Array<{ entity: string; entity_id: string; score: number }>;
    if (this.#o.vectorIndex) {
      // Ask the index for more than needed: other projects and entities share it.
      const rows = this.#db.prepare('SELECT rowid, distance FROM vec_embeddings WHERE embedding MATCH ? AND k = ?').all(toBlob(vector), limit * 8) as Array<{ rowid: number | bigint; distance: number }>;
      const meta = this.#db.prepare('SELECT entity, entity_id, project_id FROM embeddings WHERE id = ?');
      scored = rows
        .map((row) => ({ ...(meta.get(Number(row.rowid)) as { entity: string; entity_id: string; project_id: string }), score: 1 - row.distance }))
        .filter((row) => row.project_id === projectId && (!options.entity || row.entity === options.entity));
    } else {
      const rows = this.#db.prepare(`SELECT entity, entity_id, vector FROM embeddings WHERE project_id = ? AND space = ? ${options.entity ? 'AND entity = ?' : ''}`).all(...([projectId, SPACE, ...(options.entity ? [options.entity] : [])] as string[])) as Array<{ entity: string; entity_id: string; vector: Uint8Array }>;
      scored = rows.map((row) => ({ entity: row.entity, entity_id: row.entity_id, score: cosine(vector, fromBlob(row.vector)) }));
    }
    const best = new Map<string, { entity: string; entityId: string; score: number }>();
    for (const row of scored) {
      const key = `${row.entity}/${row.entity_id}`;
      if ((best.get(key)?.score ?? -2) < row.score) best.set(key, { entity: row.entity, entityId: row.entity_id, score: row.score });
    }
    return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /** One vector per object (the mean of its chunks, normalized), for the graph's "close in meaning". */
  vectorsOf(projectId: string, entities: string[]): Map<string, Float32Array> {
    if (this.#o.off) return new Map();
    const rows = this.#db.prepare(`SELECT entity, entity_id, vector FROM embeddings WHERE project_id = ? AND space = ? AND entity IN (${entities.map(() => '?').join(',')}) ORDER BY entity, entity_id, chunk`).all(projectId, SPACE, ...entities) as Array<{ entity: string; entity_id: string; vector: Uint8Array }>;
    const sums = new Map<string, Float32Array>();
    for (const row of rows) {
      const key = `${row.entity}:${row.entity_id}`;
      const vector = fromBlob(row.vector);
      const sum = sums.get(key);
      if (!sum) sums.set(key, vector);
      else for (let index = 0; index < sum.length; index++) sum[index]! += vector[index]!;
    }
    for (const [key, sum] of sums) sums.set(key, normalize(sum));
    return sums;
  }
}

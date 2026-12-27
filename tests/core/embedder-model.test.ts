import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { workerEmbedder } from '../../src/core/knowledge/embedder.ts';
import { cosine, Embeddings, loadVectorIndex, SPACE } from '../../src/core/knowledge/embeddings.ts';
import { MEANING_MIN, nearestPairs } from '../../src/core/knowledge/graph.ts';
import { modelFiles } from '../../src/core/knowledge/model-files.ts';
import { PROBE_LESSONS } from '../../src/core/knowledge/probe-set.ts';
import { DUPLICATE_MEANING } from '../../src/core/knowledge/shelf.ts';

// The real embedding model. Runs only when LUDYN_EMBED_MODEL_DIR points at the model's folder (it is outside
// the repo); without it every test here is skipped, so the usual `npm test` does not need the 600 MB model.

const dir = process.env['LUDYN_EMBED_MODEL_DIR'];
const skip = !dir || !modelFiles(dir) ? 'LUDYN_EMBED_MODEL_DIR is not set to a folder with the model' : false;

describe('the real embedding model', { skip, timeout: 600_000 }, () => {
  let embedder: ReturnType<typeof workerEmbedder>;
  before(() => {
    embedder = workerEmbedder(dir!);
  });
  after(async () => {
    await embedder?.close();
  });

  test('inference: 1024 numbers, unit length; a question is closer to its answer than to an unrelated text', async () => {
    const [question] = await embedder.embed(['為什麼按儲存的時候遊戲會頓一下'], { query: true });
    const [answer, unrelated] = await embedder.embed(['存檔要在背景執行緒序列化，不然存檔時畫面會卡住半秒。', '主選單的按鈕要支援手把，用十字鍵上下移動、A 鍵確認。']);
    assert.equal(question!.length, 1024);
    const length = Math.sqrt([...question!].reduce((sum, value) => sum + value * value, 0));
    assert.ok(Math.abs(length - 1) < 1e-3, `length ${length}`);
    assert.ok(cosine(question!, answer!) > cosine(question!, unrelated!));
  });

  test('vector space mark: vectors of another space are thrown away and made again with this model', async () => {
    const db = openDatabase(path.join(mkdtempSync(path.join(os.tmpdir(), 'ludyn-model-')), 'studio.sqlite'));
    const vectorIndex = loadVectorIndex(db);
    const embeddings = new Embeddings({ db, embedder, vectorIndex });
    embeddings.enqueue('lesson', 'l1', 'p1', PROBE_LESSONS[0]!.text);
    embeddings.enqueue('lesson', 'l2', 'p1', PROBE_LESSONS[1]!.text);
    await embeddings.drain();
    const before = db.prepare("SELECT vector FROM embeddings WHERE entity_id = 'l2'").get() as { vector: Uint8Array };
    db.prepare("UPDATE embeddings SET space = 'old-model|fp32|768|mean' WHERE entity_id = 'l2'").run();
    const again = new Embeddings({ db, embedder, vectorIndex });
    assert.equal(again.waiting, 1, 'the vector from the other space is queued again');
    await again.drain();
    const rows = db.prepare('SELECT entity_id, space, vector FROM embeddings ORDER BY entity_id').all() as Array<{ entity_id: string; space: string; vector: Uint8Array }>;
    assert.deepEqual(rows.map((row) => [row.entity_id, row.space]), [['l1', SPACE], ['l2', SPACE]]);
    assert.deepEqual(Buffer.from(rows[1]!.vector), Buffer.from(before.vector), 'the same model makes the same vector again');
    db.close();
  });

  test('"close in meaning" edges with real vectors: each at cosine >= 0.55 and among the best 2 of one end', async () => {
    const vectors = new Map((await embedder.embed(PROBE_LESSONS.map((lesson) => lesson.text))).map((vector, at) => [PROBE_LESSONS[at]!.id, vector]));
    const pairs = nearestPairs(vectors);
    assert.ok(pairs.length > 0);
    for (const pair of pairs) {
      assert.ok(pair.score >= MEANING_MIN, JSON.stringify(pair));
      const rank = (id: string, other: string) =>
        [...vectors].filter(([key]) => key !== id).map(([key, vector]) => ({ key, score: cosine(vectors.get(id)!, vector) })).sort((a, b) => b.score - a.score).findIndex((entry) => entry.key === other);
      assert.ok(rank(pair.from, pair.to) < 2 || rank(pair.to, pair.from) < 2, JSON.stringify(pair));
    }
    // Every node's best 2 at or above the line are connected.
    for (const [id, vector] of vectors) {
      const best = [...vectors].filter(([key]) => key !== id).map(([key, other]) => ({ key, score: cosine(vector, other) })).filter((entry) => entry.score >= MEANING_MIN).sort((a, b) => b.score - a.score).slice(0, 2);
      for (const { key } of best) assert.ok(pairs.some((pair) => (pair.from === id && pair.to === key) || (pair.from === key && pair.to === id)), `${id}-${key}`);
    }
  });

  test('duplicate check line (0.60): a lesson said again is above it, two different lessons are below it', async () => {
    const [lesson, again, other] = await embedder.embed([PROBE_LESSONS[0]!.text, '存檔不要在主執行緒做序列化，畫面會頓一下。', PROBE_LESSONS[2]!.text]);
    assert.ok(cosine(lesson!, again!) >= DUPLICATE_MEANING, `same: ${cosine(lesson!, again!)}`);
    assert.ok(cosine(lesson!, other!) < DUPLICATE_MEANING, `different: ${cosine(lesson!, other!)}`);
  });
});

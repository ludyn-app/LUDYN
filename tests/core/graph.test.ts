import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { chunkText, cosine, DIMENSIONS, Embeddings, normalize, SPACE } from '../../src/core/knowledge/embeddings.ts';
import { Graph, layout3d, MEANING_MIN, nearestPairs, type GraphSources } from '../../src/core/knowledge/graph.ts';
import type { Embedder } from '../../src/core/knowledge/search.ts';
import { KnowledgeSearch, LONG_QUESTION } from '../../src/core/knowledge/search.ts';

// Vectors and the knowledge graph without the real model. The real model is checked in
// tests/core/embedder-model.test.ts when LUDYN_EMBED_MODEL_DIR points at it.

/** A stand-in model: a vector from the characters of the text, so similar texts are close. */
function standIn(): Embedder & { calls: number } {
  const embedder = {
    ready: true,
    reason: '',
    calls: 0,
    embed: async (texts: string[]) => {
      embedder.calls += texts.length;
      return texts.map((text) => {
        const vector = new Float32Array(DIMENSIONS);
        for (const char of text.replace(/^Instruct:.*\nQuery: /s, '')) vector[char.codePointAt(0)! % DIMENSIONS]! += 1;
        return normalize(vector);
      });
    },
  };
  return embedder;
}

function database() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-graph-'));
  const db = openDatabase(path.join(dir, 'studio.sqlite'));
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p1', 'p', ?, ?, '2026-11-17', '2026-11-17')").run(dir, dir);
  return db;
}

describe('chunks', () => {
  test('paragraphs are put together up to 1,200 characters; a long one is cut at a sentence end', () => {
    assert.deepEqual(chunkText('一\n\n二\n\n三'), ['一\n\n二\n\n三']);
    const long = '這是一句話。'.repeat(300); // 1,800 characters
    const chunks = chunkText(`開頭\n\n${long}`);
    assert.ok(chunks.every((chunk) => [...chunk].length <= 1200), chunks.map((chunk) => [...chunk].length).join());
    assert.ok(chunks[1]!.endsWith('。'), 'cut after a full stop');
    assert.equal(chunks.join('').replace(/\s/g, ''), `開頭${long}`, 'nothing lost');
  });
});

describe('vectors', () => {
  test('queued text gets one vector per chunk; the same text is not embedded twice; another space is embedded again', async () => {
    const db = database();
    const model = standIn();
    const embeddings = new Embeddings({ db, embedder: model, vectorIndex: false });
    embeddings.enqueue('lesson', 'l1', 'p1', '存檔要在主執行緒外序列化');
    embeddings.enqueue('lesson', 'l2', 'p1', 'UI 按鈕一律用圓角');
    await embeddings.drain();
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM embeddings').get() as { n: number }).n, 2);
    assert.equal(embeddings.waiting, 0);
    const calls = model.calls;
    embeddings.enqueue('lesson', 'l1', 'p1', '存檔要在主執行緒外序列化');
    await embeddings.drain();
    assert.equal(model.calls, calls, 'unchanged text is not embedded again');
    // A vector from another model: thrown away and embedded again from its stored text.
    db.prepare("UPDATE embeddings SET space = 'old-model|fp32|768|mean' WHERE entity_id = 'l2'").run();
    const again = new Embeddings({ db, embedder: model, vectorIndex: false });
    await again.drain();
    const rows = db.prepare('SELECT entity_id, space, text FROM embeddings ORDER BY entity_id').all() as Array<{ entity_id: string; space: string; text: string }>;
    assert.deepEqual(rows.map((row) => [row.entity_id, row.space]), [['l1', SPACE], ['l2', SPACE]]);
    assert.equal(rows[1]!.text, 'UI 按鈕一律用圓角');
    db.close();
  });

  test('hybrid search puts full text and meaning together; with no model it is full text only', async () => {
    const db = database();
    const model = standIn();
    const search = new KnowledgeSearch(db);
    const embeddings = new Embeddings({ db, embedder: model, vectorIndex: false });
    search.useEmbeddings(embeddings, model);
    search.index('lesson', 'l1', 'p1', '存檔要在主執行緒外序列化');
    search.index('lesson', 'l2', 'p1', 'UI 按鈕一律用圓角');
    await embeddings.drain();
    // No word in common with l1, but the same characters in another order: only meaning finds it.
    const hits = await search.searchHybrid('p1', '序列化存檔', { entity: 'lesson' });
    assert.equal(hits[0]?.entityId, 'l1');
    assert.equal(search.meaningSearch.ready, true);
    const plain = new KnowledgeSearch(db);
    assert.equal(plain.meaningSearch.ready, false);
    db.close();
  });

  test('a catalog narrowed by a whole quest reaches as far as the catalog is long, with any word', async () => {
    const db = database();
    const model = standIn();
    const search = new KnowledgeSearch(db);
    const embeddings = new Embeddings({ db, embedder: model, vectorIndex: false });
    search.useEmbeddings(embeddings, model);
    for (let index = 0; index < 90; index++) search.index('lesson', `l${index}`, 'p1', `第 ${index} 則：存檔 ${index % 3 === 0 ? '卡頓' : '格式'} 的心得`);
    search.index('lesson', 'save-hitch', 'p1', '存檔卡頓：序列化放到背景執行緒');
    await embeddings.drain();
    const quest = '存檔時畫面會頓一下\n玩家按下存檔的時候畫面停住半秒，請找出卡頓的原因並修掉。';
    // The whole quest is no phrase in any lesson; the catalog reaches past the 50 each half of searchHybrid stops at.
    assert.equal(search.search('p1', quest, { entity: 'lesson', phrasesOnly: true }).length, 0);
    const narrowed = await search.narrow('p1', quest, { entity: 'lesson', limit: 80 });
    assert.equal(narrowed.length, 80);
    assert.ok(narrowed.slice(0, 30).some((hit) => hit.entityId === 'save-hitch'));
    assert.equal((await search.narrow('p1', quest, { entity: 'lesson', limit: 30 })).length, 30);
    db.close();
  });

  test('a long question is matched by any word next to the vectors; a short one still by whole phrases', async () => {
    const db = database();
    // A model that tells nothing apart: what is found is what full text finds.
    const flat: Embedder = { ready: true, reason: '', embed: async (texts) => texts.map(() => normalize(new Float32Array(DIMENSIONS).fill(1))) };
    const search = new KnowledgeSearch(db);
    const embeddings = new Embeddings({ db, embedder: flat, vectorIndex: false });
    search.useEmbeddings(embeddings, flat);
    for (let index = 0; index < 12; index++) search.index('lesson', `sky${index}`, 'p1', `第 ${index} 則：天空的顏色跟著時間變`);
    search.index('lesson', 'save-hitch', 'p1', '存檔卡頓：序列化放到背景執行緒');
    await embeddings.drain();
    const ids = async (query: string, more: { longOver?: number; fullText?: 'phrases' | 'anyWord' } = {}) => (await search.searchHybrid('p1', query, { entity: 'lesson', ...more })).map((hit) => hit.entityId);
    const long = '存檔時畫面會頓一下。玩家按下存檔的時候畫面停住半秒，後期存檔越大越明顯，請找出卡頓的原因並修掉。';
    assert.ok([...long].length > LONG_QUESTION);
    assert.equal((await ids(long))[0], 'save-hitch');
    assert.deepEqual(await ids(long), await ids(long, { fullText: 'anyWord' }));
    // A short question: whole phrases only, as before.
    const short = '卡頓的存檔怎麼辦';
    assert.ok([...short].length <= LONG_QUESTION);
    assert.equal(search.search('p1', short, { entity: 'lesson', phrasesOnly: true }).length, 0);
    assert.deepEqual(await ids(short), await ids(short, { fullText: 'phrases' }));
    // The threshold can be moved for measuring only.
    assert.deepEqual(await ids(long, { longOver: 1000 }), await ids(long, { fullText: 'phrases' }));
    db.close();
  });
});

describe('the knowledge graph', () => {
  test('"close in meaning" only for each node\'s best 2 at cosine >= 0.55, checked one by one', () => {
    // Fixed vectors with known cosines.
    const unit = (...values: number[]) => normalize(Float32Array.from(values));
    const vectors = new Map<string, Float32Array>([
      ['a', unit(1, 0, 0, 0)],
      ['b', unit(0.9, 0.436, 0, 0)], // cos(a,b) = 0.9
      ['c', unit(0.8, 0, 0.6, 0)], // cos(a,c) = 0.8
      ['d', unit(0.7, 0, 0, 0.714)], // cos(a,d) = 0.7: third for a
      ['e', unit(0, 0, 0, 1)], // far from a
    ]);
    const pairs = nearestPairs(vectors);
    const has = (x: string, y: string) => pairs.some((pair) => (pair.from === x && pair.to === y) || (pair.from === y && pair.to === x));
    // Every pair listed is >= 0.55 and in the top 2 of at least one of its ends.
    for (const pair of pairs) {
      const score = cosine(vectors.get(pair.from)!, vectors.get(pair.to)!);
      assert.ok(score >= MEANING_MIN, `${pair.from}-${pair.to} ${score}`);
      const top2 = (id: string) => [...vectors].filter(([other]) => other !== id).map(([other, vector]) => ({ other, score: cosine(vectors.get(id)!, vector) })).filter((item) => item.score >= MEANING_MIN).sort((x, y) => y.score - x.score).slice(0, 2).map((item) => item.other);
      assert.ok(top2(pair.from).includes(pair.to) || top2(pair.to).includes(pair.from), `${pair.from}-${pair.to} is nobody's top 2`);
    }
    assert.ok(has('a', 'b') && has('a', 'c'));
    assert.ok(!has('a', 'e') && !has('b', 'e') && !has('c', 'e'), 'no edge under 0.55');
    // And every node's own top 2 are there.
    for (const id of vectors.keys()) {
      const mine = [...vectors].filter(([other]) => other !== id).map(([other, vector]) => ({ other, score: cosine(vectors.get(id)!, vector) })).filter((item) => item.score >= MEANING_MIN).sort((x, y) => y.score - x.score).slice(0, 2);
      for (const item of mine) assert.ok(has(id, item.other), `${id}'s top 2 includes ${item.other}`);
    }
  });

  test('positions are laid out once and kept; a new node settles without moving the old ones', () => {
    const db = database();
    const topics = [{ id: 't1', name: '存檔' }];
    let lessons = [
      { id: 'l1', claim: '存檔要在主執行緒外序列化', detail: '', topicId: 't1', relatesTo: ['l2'] },
      { id: 'l2', claim: '存檔檔名帶版本號', detail: '', topicId: 't1', relatesTo: [] },
      { id: 'l3', claim: 'UI 按鈕一律用圓角', detail: '', topicId: null, relatesTo: [] },
    ];
    const sources: GraphSources = {
      lessons: () => lessons,
      wikiPages: () => [],
      mapNodes: () => [{ id: 'n1', label: 'SaveSystem', note: '', mapName: '程式結構', topicId: 't1' }, { id: 'n2', label: 'SaveFile', note: '', mapName: '程式結構', topicId: null }],
      mapEdges: () => [{ from: 'n1', to: 'n2' }],
      topics: () => topics,
      scraps: () => [{ id: 's1', title: '存檔加密', body: '存檔加密', topics: ['存檔'] }],
      launches: () => new Map([['q1', ['s1']]]),
      quests: (ids) => new Map(ids.filter((id) => id === 'q1').map((id) => [id, '存檔改版'])),
    };
    const graph = new Graph({ db, sources, embeddings: null });
    graph.recordUse('q1', 'p1', 'lesson', 'l1');
    graph.recordUse('q1', 'p1', 'lesson', 'l2');
    // A quest that is gone, and one whose lesson is: neither is on the graph.
    graph.recordUse('q2', 'p1', 'lesson', 'l1');
    const first = graph.graph('p1');
    const kinds = (kind: string) => first.edges.filter((edge) => edge.kind === kind).map((edge) => [edge.from, edge.to].sort().join(' '));
    assert.deepEqual(kinds('topic').sort(), ['lesson:l1 topic:t1', 'lesson:l2 topic:t1', 'mapnode:n1 topic:t1', 'scrap:s1 topic:t1'].sort());
    assert.deepEqual(kinds('explicit').sort(), ['lesson:l1 lesson:l2', 'mapnode:n1 mapnode:n2'].sort());
    // 5-2: the quest is a node of its own, with a line to each thing it used and to the scrap it began from.
    assert.deepEqual(kinds('work').sort(), ['lesson:l1 quest:q1', 'lesson:l2 quest:q1', 'quest:q1 scrap:s1']);
    assert.deepEqual(first.nodes.filter((node) => node.kind === 'quest').map((node) => [node.id, node.label]), [['quest:q1', '存檔改版']]);
    const again = new Graph({ db, sources, embeddings: null }).graph('p1');
    assert.deepEqual(again.nodes.map((node) => [node.id, node.x, node.y, node.z]), first.nodes.map((node) => [node.id, node.x, node.y, node.z]), 'the same places when opened again');
    lessons = [...lessons, { id: 'l4', claim: '存檔每 5 分鐘自動一次', detail: '', topicId: 't1', relatesTo: [] }];
    const grown = graph.graph('p1');
    for (const node of first.nodes) {
      const now = grown.nodes.find((other) => other.id === node.id)!;
      assert.deepEqual([now.x, now.y, now.z], [node.x, node.y, node.z], `${node.id} did not move`);
    }
    const added = grown.nodes.find((node) => node.id === 'lesson:l4')!;
    assert.ok(Number.isFinite(added.x + added.y + added.z));
    db.close();
  });

  test('speed: a 300-node layout spreads out (no two nodes on top of each other) in reasonable time', () => {
    const ids = Array.from({ length: 300 }, (_, index) => `lesson:${index}`);
    const edges = ids.slice(1).map((id, index) => ({ from: ids[Math.floor(index / 3)]!, to: id }));
    const started = performance.now();
    const points = layout3d(ids, edges, new Map(), new Set());
    const ms = performance.now() - started;
    const list = [...points.values()];
    let closest = Infinity;
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) closest = Math.min(closest, Math.hypot(list[a]!.x - list[b]!.x, list[a]!.y - list[b]!.y, list[a]!.z - list[b]!.z));
    assert.ok(closest > 1, `closest pair ${closest}`);
    assert.ok(ms < 20_000, `${Math.round(ms)} ms`);
    console.log(`  300-node layout: ${Math.round(ms)} ms, closest pair ${closest.toFixed(1)}`);
  });
});

describe('places', () => {
  test('the sphere radius is max(140, ∛N × 70); a Fibonacci sphere puts points on it, evenly', async () => {
    const { sphereRadius, fibonacciSphere } = await import('../../src/core/knowledge/graph.ts');
    assert.equal(sphereRadius(1), 140);
    assert.equal(sphereRadius(1000), 700);
    const points = Array.from({ length: 200 }, (_, index) => fibonacciSphere(index, 200, 300));
    for (const point of points) assert.ok(Math.abs(Math.hypot(point.x, point.y, point.z) - 300) < 1e-6);
    // Evenly: every octant gets roughly an eighth.
    const octants = new Map<string, number>();
    for (const point of points) {
      const key = `${point.x > 0}${point.y > 0}${point.z > 0}`;
      octants.set(key, (octants.get(key) ?? 0) + 1);
    }
    assert.equal(octants.size, 8);
    for (const count of octants.values()) assert.ok(count > 15 && count < 35, String(count));
  });

  test('nodes with vectors are placed by them (three principal axes) and do not move', async () => {
    const { vectorPlaces, layout3d, sphereRadius } = await import('../../src/core/knowledge/graph.ts');
    const unit = (...values: number[]) => normalize(Float32Array.from(values));
    const vectors = new Map([
      ['lesson:a', unit(1, 0, 0, 0)],
      ['lesson:b', unit(0.9, 0.1, 0, 0)],
      ['lesson:c', unit(0, 1, 0, 0)],
      ['lesson:d', unit(0, 0, 1, 0)],
      ['lesson:e', unit(0, 0, 0, 1)],
    ]);
    const places = vectorPlaces(vectors, sphereRadius(6));
    const distance = (x: string, y: string) => Math.hypot(places.get(x)!.x - places.get(y)!.x, places.get(x)!.y - places.get(y)!.y, places.get(x)!.z - places.get(y)!.z);
    assert.ok(distance('lesson:a', 'lesson:b') < distance('lesson:a', 'lesson:c'), 'close in meaning, close in place');
    const ids = [...vectors.keys(), 'topic:t'];
    const laid = layout3d(ids, [{ from: 'topic:t', to: 'lesson:a' }], places, new Set(vectors.keys()));
    for (const id of vectors.keys()) assert.deepEqual(laid.get(id), places.get(id), `${id} stayed`);
  });
});

test('no two new nodes lie over one another as the graph opens; kept ones stay; the same every time', async () => {
  const { APART, pushApart } = await import('../../src/core/knowledge/graph.ts');
  const { FIRST_VIEW } = await import('../../src/shared/graph.ts');
  const make = () => new Map(Array.from({ length: 60 }, (_, n) => ['n' + n, { x: (n % 3) * 4, y: (n % 5) * 3, z: n }]));
  const points = make();
  const fresh = new Set([...points.keys()].slice(1));
  pushApart(points, fresh);
  const [cy, sy, cp, sp] = [Math.cos(FIRST_VIEW.yaw), Math.sin(FIRST_VIEW.yaw), Math.cos(FIRST_VIEW.pitch), Math.sin(FIRST_VIEW.pitch)];
  const flat = [...points.values()].map((p) => ({ u: p.x * cy - p.z * sy, v: p.y * cp - (p.x * sy + p.z * cy) * sp }));
  for (let a = 0; a < flat.length; a++) for (let b = 0; b < a; b++) assert.ok(Math.hypot(flat[a]!.u - flat[b]!.u, flat[a]!.v - flat[b]!.v) >= APART - 2, a + ' ' + b);
  assert.deepEqual(points.get('n0'), make().get('n0'));
  const again = make();
  pushApart(again, fresh);
  assert.deepEqual([...again], [...points]);
});

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DIMENSIONS, Embeddings, normalize, SPACE, toBlob } from '../../src/core/knowledge/embeddings.ts';
import { meaningLayout, MeaningMap } from '../../src/core/knowledge/meaning-map.ts';

// The lesson map by meaning.

/** A vector near one of a few directions: group g, a little off by n. */
function vector(g: number, n: number): Float32Array {
  const out = new Float32Array(DIMENSIONS);
  out[g] = 1;
  out[100 + g * 40 + (n % 40)] = 0.35;
  return normalize(out);
}
const groups = (count: number, each: number) => new Map<string, Float32Array>(Array.from({ length: count * each }, (_, i) => [`l${String(i).padStart(3, '0')}`, vector(i % count, i)] as const));

test('laid out: lessons close in meaning are closer than others; none on top of another; the same every time', () => {
  const vectors = groups(4, 12);
  const places = meaningLayout(vectors, new Map());
  assert.deepEqual([...meaningLayout(vectors, new Map())], [...places]);
  const ids = [...vectors.keys()];
  const far = (a: string, b: string) => Math.hypot(places.get(a)!.x - places.get(b)!.x, places.get(a)!.y - places.get(b)!.y);
  const mean = (same: boolean) => {
    let sum = 0;
    let n = 0;
    ids.forEach((a, i) => ids.forEach((b, j) => i < j && (i % 4 === j % 4) === same && ((sum += far(a, b)), n++)));
    return sum / n;
  };
  assert.ok(mean(true) * 1.5 < mean(false), `${mean(true)} ${mean(false)}`);
  ids.forEach((a, i) => ids.slice(i + 1).forEach((b) => assert.ok(far(a, b) > 10, `${a} ${b} ${far(a, b)}`)));
});

test('a new one goes beside what it is closest to, and nothing that was there moves', () => {
  const vectors = groups(3, 10);
  const before = meaningLayout(vectors, new Map());
  vectors.set('new', vector(1, 77));
  const after = meaningLayout(vectors, before);
  for (const [id, point] of before) assert.deepEqual(after.get(id), point);
  const centre = (g: number) => {
    const own = [...before].filter(([id]) => Number(id.slice(1)) % 3 === g).map(([, point]) => point);
    return { x: own.reduce((sum, p) => sum + p.x, 0) / own.length, y: own.reduce((sum, p) => sum + p.y, 0) / own.length };
  };
  const far = (g: number) => Math.hypot(after.get('new')!.x - centre(g).x, after.get('new')!.y - centre(g).y);
  assert.ok(far(1) < far(0) && far(1) < far(2));
});

function make() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-meaning-'));
  const db = openDatabase(path.join(dir, 'studio.sqlite'));
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p1', 'p', ?, ?, 't', 't')").run(dir, dir);
  let ready = false;
  const embeddings = new Embeddings({ db, embedder: { get ready() { return ready; }, reason: '', embed: async () => [] }, vectorIndex: false });
  const lessons: string[] = [];
  const map = new MeaningMap({ db, embeddings, lessons: () => lessons.map((id) => ({ id })) });
  const put = (id: string, v: Float32Array, space = SPACE) => db.prepare("INSERT INTO embeddings (entity, entity_id, project_id, chunk, text, text_hash, space, vector) VALUES ('lesson', ?, 'p1', 0, '', '', ?, ?)").run(id, space, toBlob(v));
  return { db, map, lessons, put, model: (on: boolean) => (ready = on) };
}

test('no model and no vectors: not ready; a lesson without a vector has no place, and is counted', () => {
  const { map, lessons, put, model } = make();
  lessons.push('a', 'b', 'c', 'd', 'e', 'f');
  assert.deepEqual(map.data('p1'), { ready: false, waiting: 0, points: {} });
  model(true);
  assert.deepEqual(map.data('p1'), { ready: true, waiting: 6, points: {} });
  ['a', 'b', 'c', 'd', 'e'].forEach((id, n) => put(id, vector(n % 2, n)));
  const half = map.data('p1');
  assert.deepEqual([half.waiting, Object.keys(half.points).sort()], [1, ['a', 'b', 'c', 'd', 'e']]);
  put('f', vector(0, 9));
  const whole = map.data('p1');
  assert.equal(whole.waiting, 0);
  // Kept from here on: one more moves none of them.
  lessons.push('g');
  put('g', vector(1, 11));
  const more = map.data('p1').points;
  for (const id of Object.keys(whole.points)) assert.deepEqual(more[id], whole.points[id]);
});

test('another model: laid out anew, once', () => {
  const { db, map, lessons, put } = make();
  for (let n = 0; n < 8; n++) {
    lessons.push(`l${n}`);
    put(`l${n}`, vector(n % 2, n));
  }
  const before = map.data('p1').points;
  assert.deepEqual(map.data('p1').points, before);
  // As if these places came from another model's vectors.
  db.prepare("UPDATE lesson_map_places SET key = 'another model' WHERE kind = 'meaning-space'").run();
  db.prepare("UPDATE lesson_map_places SET x = 9999 WHERE kind = 'meaning'").run();
  assert.deepEqual(map.data('p1').points, before);
});

test('the closest are by the vectors, not by the plane', () => {
  const { db, map, lessons, put } = make();
  for (let n = 0; n < 12; n++) {
    lessons.push(`l${n}`);
    put(`l${n}`, vector(n % 2, n));
  }
  map.data('p1');
  // Put the plane wrong on purpose.
  db.prepare("UPDATE lesson_map_places SET x = 9999 WHERE kind = 'meaning' AND key = 'l2'").run();
  const near = map.nearest('p1', 'l0');
  assert.equal(near.length, 8);
  assert.deepEqual(new Set(near.slice(0, 5).map((one) => one.id)), new Set(['l2', 'l4', 'l6', 'l8', 'l10']));
  for (let n = 1; n < near.length; n++) assert.ok(near[n - 1]!.score >= near[n]!.score);
  assert.deepEqual(map.nearest('p1', 'nobody'), []);
});

test('a LUDYN without search by meaning does not use vectors another one made in the same profile', () => {
  const db = openDatabase(path.join(mkdtempSync(path.join(os.tmpdir(), 'ludyn-meaning-off-')), 'studio.sqlite'));
  try {
    db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p', 'p', 'f', 'f', 't', 't')").run();
    db.prepare('INSERT INTO embeddings (entity, entity_id, project_id, chunk, text, text_hash, space, vector) VALUES (?, ?, ?, 0, ?, ?, ?, ?)').run('lesson', 'a', 'p', '', '', SPACE, toBlob(vector(0, 0)));
    const none = { ready: false, reason: 'no-model', embed: async () => [] };
    const lessons = () => [{ id: 'a' }];
    const on = new Embeddings({ db, embedder: none, vectorIndex: false });
    assert.equal(new MeaningMap({ db, embeddings: on, lessons }).data('p').ready, true);
    const off = new Embeddings({ db, embedder: none, vectorIndex: false, off: true });
    assert.deepEqual([off.vectorsOf('p', ['lesson']).size, new MeaningMap({ db, embeddings: off, lessons }).data('p').ready], [0, false]);
  } finally {
    db.close();
  }
});

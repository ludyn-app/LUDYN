import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { runProbe } from '../../src/core/knowledge/probe.ts';
import { PROBE_LESSONS, PROBE_QUESTIONS } from '../../src/core/knowledge/probe-set.ts';
import { KnowledgeSearch, noEmbedder } from '../../src/core/knowledge/search.ts';
import { anyWordQuery } from '../../src/core/knowledge/text.ts';

// The 40-question test and the full text it falls back on.

test('the probe set: 40 lessons, 40 questions, ten of each kind, cross-language ones included', () => {
  assert.equal(PROBE_LESSONS.length, 40);
  assert.equal(PROBE_QUESTIONS.length, 40);
  for (const kind of ['zh', 'en', 'mixed', 'terms']) assert.equal(PROBE_QUESTIONS.filter((question) => question.kind === kind).length, 10, kind);
  assert.ok(PROBE_QUESTIONS.filter((question) => question.crossLanguage).length >= 10);
  for (const question of PROBE_QUESTIONS) assert.ok(PROBE_LESSONS.some((lesson) => lesson.id === question.lesson), question.lesson);
});

test('without a model, full text alone finds well over 0 of the 40 (it was 0 with whole-phrase matching)', async () => {
  const result = await runProbe(noEmbedder);
  assert.equal(result.meaningReady, false);
  assert.equal(result.hybrid, null);
  assert.ok(result.fullText.hits >= 15, `full text ${result.fullText.hits}/40`);
  // The diagnostic "any word" figure and the shipped full text are now the same kind of match.
  assert.ok(result.fullText.hits >= result.fullTextAnyWord.hits - 2, `${result.fullText.hits} vs any word ${result.fullTextAnyWord.hits}`);
});

test('a whole phrase still comes first; a lesson with only some of the words is still found', () => {
  const db = openDatabase(path.join(mkdtempSync(path.join(os.tmpdir(), 'search-questions-')), 'studio.sqlite'));
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p1', 'p', 'x', 'x', '2026-11-21', '2026-11-21')").run();
  const search = new KnowledgeSearch(db);
  search.index('lesson', 'some', 'p1', '存檔的格式要帶版本號');
  search.index('lesson', 'whole', 'p1', '存檔要在主執行緒外序列化，不然會卡');
  search.index('lesson', 'none', 'p1', '貼圖檔名一律 T_ 開頭');
  const hits = search.search('p1', '存檔要在主執行緒外序列化').map((hit) => hit.entityId);
  assert.equal(hits[0], 'whole');
  assert.ok(hits.includes('some'), 'shares the word 存檔');
  assert.ok(!hits.includes('none'));
  assert.equal(anyWordQuery(['A b']), '"a b" OR "a" OR "b"');
  db.close();
});

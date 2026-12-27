import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// 點子 entry, option A, checked from the files; the window run is scripts/smoke-ideas.mjs.
const root = path.resolve(import.meta.dirname, '..', '..');
const read = (file: string) => readFileSync(path.join(root, 'src', 'renderer', file), 'utf8');
const zh = JSON.parse(read('locales/zh-TW.json')) as Record<string, string>;
const en = JSON.parse(read('locales/en.json')) as Record<string, string>;

test('the rail and page are 點子 (Bench in English, kept); and so do the boxes', () => {
  assert.deepEqual([zh['name.bench'], en['name.bench']], ['點子', 'Bench']);
  assert.deepEqual([zh['name.bench.newScrap'], en['name.bench.newScrap']], ['寫下一個點子（第一行是標題）', 'Write a scrap (the first line is its title)']);
  assert.deepEqual([zh['do.bench.search'], en['do.bench.search']], ['搜尋點子', 'Search scraps']);
  assert.match(read('Rail.tsx'), /\{ page: 'bench', shape: 'ideaScrap', label: 'name.bench', testId: 'open-bench' \}/, 'the rail item has the bulb scrap');
});

test('no 構思, 構思板 or 還沒分堆 in the Chinese; no idea / ideas (any case) and no Not sorted yet in the English', () => {
  for (const [key, value] of Object.entries(zh)) assert.ok(!/構思|還沒分堆/.test(value), `${key}: ${value}`);
  for (const [key, value] of Object.entries(en)) {
    assert.ok(!/idea/i.test(value), `${key}: ${value}`);
    assert.ok(!/not sorted yet/i.test(value), `${key}: ${value}`);
  }
  assert.ok(!Object.values(zh).some((value) => value.includes('工作台')), 'the old name is gone from the Chinese words');
});

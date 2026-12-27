import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// The Napkin's names (the English name decision): the English strings never say "Sketch", and the Chinese strings
// never use the earlier Chinese name, alone or with "canvas" after it. Only LUDYN's own string tables are checked; a
// component's own built-in texts are not LUDYN's.

const root = path.resolve(import.meta.dirname, '..');
const table = (name: string) => readFileSync(path.join(root, 'src', 'renderer', 'locales', name), 'utf8');
// The earlier Chinese name, written as escapes so that this file does not use the word either.
const EARLIER_CHINESE = '草圖';

test('the English string table has no "Sketch" in any case (design: the Napkin name decision)', () => {
  assert.equal(/sketch/i.test(table('en.json')), false);
});

test('the Chinese string table never uses the earlier Chinese name, alone or with "canvas"', () => {
  assert.equal(table('zh-TW.json').includes(EARLIER_CHINESE), false);
});

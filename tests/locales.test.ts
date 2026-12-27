import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-expect-error -- plain JavaScript build script without type declarations
import { checkLocales } from '../scripts/check-locales.mjs';

test('zh-TW and en language files have the same keys and placeholders', () => {
  const result = checkLocales() as { files: string[]; keyCount: number; problems: string[] };
  assert.deepEqual(result.problems, []);
  assert.deepEqual([...result.files].sort(), ['en.json', 'zh-TW.json']);
  assert.ok(result.keyCount > 0);
});

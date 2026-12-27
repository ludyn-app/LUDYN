import assert from 'node:assert/strict';
import { test } from 'node:test';
import { typableInAgy } from '../../src/core/adapters/agy-typing.ts';

test('the signs agy drops from its box are written so that it takes them; words and full-width punctuation stay', () => {
  assert.equal(typableInAgy('[LUDYN quest qst_1 "銀色風鈴" · assigned to you · from 使用者]\n標題是「…」'), '[LUDYN quest qst_1 "銀色風鈴" - assigned to you - from 使用者]\n標題是「...」');
  assert.equal(typableInAgy('① 3×4 → “ok” — 90° ≥ 80%'), '(1) 3x4 -> "ok" -- 90 deg >= 80%');
  const kept = '企劃、程式。（一）：ア가éЖα～Ⅱ ABC 123 !?';
  assert.equal(typableInAgy(kept), kept);
});

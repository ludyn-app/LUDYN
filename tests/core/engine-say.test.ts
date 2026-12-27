import assert from 'node:assert/strict';
import { test } from 'node:test';
import { say } from '../../src/core/engine/say.ts';

// A member's own C# can delete too, so no sentence may promise that a deletion always asks: only deletions through
// LUDYN's tools do.
test('the Unity brief promises to ask only for what goes through LUDYN\'s tools', () => {
  const line = (text: string, word: string) => text.split('\n').filter((one) => one.includes(word));
  assert.deepEqual(line(say('brief', 'zh-TW'), '刪除'), ['- 經過 LUDYN 的工具刪除、覆蓋或改專案設定時，會先問⟦user⟧。']);
  assert.deepEqual(line(say('brief', 'en'), 'eleting'), ["- Deleting, overwriting or changing project settings through LUDYN's tools asks the person you work for first."]);
});

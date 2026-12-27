import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sentDifferences } from '../../src/renderer/commit-message-sent.ts';

// #30: the page points out when what was sent is not what it showed before the button.

const file = (path: string, withheld: null | 'secret-name' = null) => ({ path, added: 1, removed: 0, withheld });

test('the same files sent the same way: nothing to point out', () => {
  assert.deepEqual(sentDifferences({ files: [file('a.md')], sentBytes: 10 }, { files: [file('a.md')], sentBytes: 10, tooLarge: false }), []);
});

test('a file added, one gone, one now sent by name only: each is pointed out', () => {
  const shown = { files: [file('a.md'), file('b.md')], sentBytes: 20 };
  const sent = { files: [file('a.md', 'secret-name'), file('c.md')], sentBytes: 5, tooLarge: false };
  assert.deepEqual(sentDifferences(shown, sent), ['~ a.md', '+ c.md', '- b.md']);
});

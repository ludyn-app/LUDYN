import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findEntries, PER_GROUP, type PaletteEntry } from '../../src/renderer/palette/find.ts';
import { SETTINGS, shortcutRefusal } from '../../src/shared/settings.ts';

// The command palette's finding.

const entry = (kind: PaletteEntry['kind'], text: string): PaletteEntry => ({ id: `${kind}:${text}`, kind, text, run: () => undefined });
const texts = (found: ReturnType<typeof findEntries>) => ({ go: found.go.map((one) => one.text), act: found.act.map((one) => one.text) });

test('by name, in two groups, the ones that begin with it first; every word counts; full width and case do not', () => {
  const all = [entry('page', '我的企劃'), entry('page', '企劃室'), entry('quest', 'Fix the Boss Fight'), entry('action', '請人進來'), entry('lesson', '企劃書的章名不要用數字開頭')];
  assert.deepEqual(texts(findEntries(all, '企劃')), { go: ['企劃室', '企劃書的章名不要用數字開頭', '我的企劃'], act: [] });
  assert.deepEqual(texts(findEntries(all, '請')), { go: [], act: ['請人進來'] });
  assert.deepEqual(texts(findEntries(all, 'boss fix')).go, ['Fix the Boss Fight']);
  assert.deepEqual(texts(findEntries(all, 'ＢＯＳＳ')).go, ['Fix the Boss Fight']);
  assert.deepEqual(texts(findEntries(all, '沒有這個')), { go: [], act: [] });
});

test('at most 8 in each group; with nothing written, the first of each', () => {
  const many = [...Array.from({ length: 20 }, (_, index) => entry('quest', `差事 ${index}`)), ...Array.from({ length: 20 }, (_, index) => entry('action', `動作 ${index}`))];
  const found = findEntries(many, '');
  assert.deepEqual([found.go.length, found.act.length, PER_GROUP], [8, 8, 8]);
  assert.equal(found.go[0]!.text, '差事 0');
});

test('Ctrl+K may be its key, since it is never taken in a terminal; the keys that are stay refused', () => {
  assert.equal(SETTINGS['palette.key'].default, 'Ctrl+K');
  assert.equal(shortcutRefusal(SETTINGS['palette.key'], 'Ctrl+K'), null);
  assert.equal(shortcutRefusal(SETTINGS['rollCall.key'], 'Ctrl+K'), 'terminal');
  assert.equal(shortcutRefusal(SETTINGS['palette.key'], 'Alt+F4'), 'windows');
  assert.equal(shortcutRefusal(SETTINGS['palette.key'], 'K'), 'types');
});

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { bodyOfDiff, differingLines, diskTextOf, shownSides } from '../../src/renderer/design/outside-view.ts';

// What the doc page shows of a chapter changed outside or with a git conflict.

const BOM = String.fromCharCode(0xfeff);
const same = (line: string) => ({ op: 'same' as const, line });
const add = (line: string) => ({ op: 'add' as const, line });
const del = (line: string) => ({ op: 'del' as const, line });

describe('the outside diff', () => {
  test('an unchanged front matter is left out; a changed one stays; a file without one is as it is', () => {
    assert.deepEqual(bodyOfDiff([same('---'), same('chapter: a'), same('---'), same('# 章'), del('舊'), add('新')]), [same('# 章'), del('舊'), add('新')]);
    const touched = [same('---'), del('ready: no'), add('ready: yes'), same('---'), same('# 章')];
    assert.deepEqual(bodyOfDiff(touched), touched);
    assert.deepEqual(bodyOfDiff([same(`${BOM}---`), same('---'), same('x')]), [same('x')], 'a BOM before the front matter');
    assert.deepEqual(bodyOfDiff([same('# 章')]), [same('# 章')]);
    assert.deepEqual(bodyOfDiff([same('---'), same('沒有收尾')]), [same('---'), same('沒有收尾')], 'an unclosed block is left alone');
  });

  test('the disk text is LUDYN\'s lines that stayed and the disk\'s own', () => {
    assert.equal(diskTextOf([same('a'), del('b'), add('c'), add('<<<<<<< HEAD'), same('d')]), 'a\nc\n<<<<<<< HEAD\nd');
  });
});

describe('the two sides of a conflict', () => {
  test('the lines that differ from the other side, line by line; the same lines are not marked', () => {
    const ours = ['# 章', '', '升到第 5 級要 150 個。', '最高 8 級。', '尾'];
    const theirs = ['# 章', '', '升到第 5 級要 120 個。', '尾'];
    assert.deepEqual([...differingLines(ours, theirs)], [2, 3]);
    assert.deepEqual([...differingLines(theirs, ours)], [2]);
    assert.deepEqual([...differingLines([], ['a'])], []);
    assert.deepEqual([...differingLines(['a'], [])], [0]);
  });

  test('the sides are shown without their front matter (CRLF and a BOM taken out) while the two front matters agree', () => {
    assert.deepEqual(shownSides(`${BOM}---\r\nchapter: a\r\n---\r\n# 章\r\n我的`, '---\nchapter: a\n---\n# 章\n他的'), { ours: ['# 章', '我的'], theirs: ['# 章', '他的'] });
    assert.deepEqual(shownSides('# 章\n內容', '# 章\n內容'), { ours: ['# 章', '內容'], theirs: ['# 章', '內容'] });
  });

  test('a conflict in the first lines: the front matters differ, so they stay on both sides to be compared', () => {
    assert.deepEqual(shownSides('---\nchapter: a\n---\n# 章', '---\nchapter: b\n---\n# 章'), { ours: ['---', 'chapter: a', '---', '# 章'], theirs: ['---', 'chapter: b', '---', '# 章'] });
    assert.deepEqual(shownSides('---\nchapter: a\n---\n# 章', '# 章'), { ours: ['---', 'chapter: a', '---', '# 章'], theirs: ['# 章'] }, 'one side has none');
  });
});

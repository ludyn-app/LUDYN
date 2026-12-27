import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  chapterState, editFrontMatter, editToc, fileNameFor, readableText, hasConflictMarkers, isEmptyChapter, mayMarkReady, newChapterId, notListed, parseChapter, parseToc,
  serializeChapter, serializeToc, styled, styleOf, writeAtomically,
} from '../../src/core/design/format.ts';

// The game design doc on disk. Core only.

describe('a chapter file', () => {
  test('front matter, title and body round-trip; the body has no LUDYN marks', () => {
    const text = serializeChapter({ id: 'k7m2q9', ready: false, numbers: true, title: '進度與數值', body: '玩家每通過一關拿到 1 顆星。\n\n## 失敗時\n\n重來。' });
    assert.equal(text, '---\nchapter: k7m2q9\nready: no\nnumbers: yes\n---\n# 進度與數值\n\n玩家每通過一關拿到 1 顆星。\n\n## 失敗時\n\n重來。\n');
    assert.deepEqual(parseChapter(text), { id: 'k7m2q9', ready: false, numbers: true, title: '進度與數值', body: '玩家每通過一關拿到 1 顆星。\n\n## 失敗時\n\n重來。\n' });
  });

  test('an existing file without front matter reads with no id (it needs the user\'s confirmation first, 2.6)', () => {
    assert.deepEqual(parseChapter('# 核心循環\n\n採集、合成、賣。'), { id: null, ready: false, numbers: false, title: '核心循環', body: '採集、合成、賣。' });
  });

  test('CRLF and a BOM are read, and kept when written back', () => {
    const raw = '﻿---\r\nchapter: abc123\r\nready: yes\r\nnumbers: no\r\n---\r\n# 經濟\r\n\r\n金幣。\r\n';
    const chapter = parseChapter(raw);
    assert.equal(chapter.title, '經濟');
    assert.equal(chapter.ready, true);
    const style = styleOf(raw);
    assert.deepEqual(style, { newline: '\r\n', bom: true });
    assert.equal(styled(serializeChapter({ ...chapter, id: chapter.id! }), style), raw);
    assert.deepEqual(styleOf('# a\nb'), { newline: '\n', bom: false });
  });

  test('state: not written, draft, questions open (before ready), ready; empty chapters cannot be marked ready', () => {
    assert.equal(chapterState({ body: '  \n', ready: true }, 0), 'not_written');
    assert.equal(chapterState({ body: 'x', ready: false }, 0), 'draft');
    assert.equal(chapterState({ body: 'x', ready: true }, 2), 'questions_open');
    assert.equal(chapterState({ body: 'x', ready: true }, 0), 'ready');
    assert.equal(isEmptyChapter({ body: '\n\n' }), true);
    assert.equal(mayMarkReady({ body: '' }, 0), false);
    assert.equal(mayMarkReady({ body: 'x' }, 1), false);
    assert.equal(mayMarkReady({ body: 'x' }, 0), true);
  });

  test('git conflict markers are seen only when all three are there (8.3)', () => {
    assert.equal(hasConflictMarkers('a\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> branch\n'), true);
    assert.equal(hasConflictMarkers('a\r\n<<<<<<< HEAD\r\nx\r\n=======\r\ny\r\n>>>>>>> b\r\n'), true);
    assert.equal(hasConflictMarkers('a heading underline\n=======\n'), false);
  });

  test('chapter ids are 6 characters of the id alphabet', () => {
    for (let i = 0; i < 50; i += 1) assert.match(newChapterId(), /^[0-9a-hjkmnp-tv-z]{6}$/);
  });
});

describe('the table of contents, README.md', () => {
  test('only list items linking to .md files in the folder count, in their order; the rest is ignored', () => {
    const raw = [
      '---', 'title: 星塵小鎮', 'target_play_time: 一局 15 分鐘；主線全破約 6 小時', '---', '# 星塵小鎮 企劃書', '', '章節照這張清單的順序讀。', '',
      '1. [一句話與賣點](一句話與賣點.md)',
      '2. [核心循環](<核心 循環.md>)',
      '- [外部連結](https://example.com/x.md)',
      '* [子資料夾](sub/a.md)',
      '3. [進度](%E9%80%B2%E5%BA%A6.md)',
      '4. [重複](一句話與賣點.md)',
      '一般文字 [不是清單](x.md)',
    ].join('\n');
    assert.deepEqual(parseToc(raw), { title: '星塵小鎮', targetPlayTime: '一局 15 分鐘；主線全破約 6 小時', files: ['一句話與賣點.md', '核心 循環.md', '進度.md'] });
  });

  test('an empty target play time reads as null; written back it round-trips', () => {
    const toc = { title: '小鎮', targetPlayTime: null, files: ['核心 循環.md', '經濟.md'] };
    const text = serializeToc(toc, new Map([['核心 循環.md', '核心循環']]), '章節照這張清單的順序讀。');
    assert.equal(text, '---\ntitle: 小鎮\ntarget_play_time: \n---\n# 小鎮\n\n章節照這張清單的順序讀。\n\n1. [核心循環](<核心 循環.md>)\n2. [經濟](經濟.md)\n');
    assert.deepEqual(parseToc(text), toc);
  });

  test('files in the folder that the list does not name', () => {
    assert.deepEqual(notListed({ title: '', targetPlayTime: null, files: ['a.md'] }, ['README.md', 'a.md', 'b.md', 'notes.txt']), ['b.md']);
  });
});

describe('file names', () => {
  test('Windows-forbidden and control characters go; at most 60 characters; taken names get -2, -3 (without case)', () => {
    assert.equal(fileNameFor('核心循環', []), '核心循環.md');
    assert.equal(fileNameFor('a<b>c:d"e/f\\g|h?i*j\u0001', []), 'abcdefghij.md');
    assert.equal(fileNameFor('字'.repeat(80), []), `${'字'.repeat(60)}.md`);
    assert.equal(fileNameFor('Economy', ['economy.md']), 'Economy-2.md');
    assert.equal(fileNameFor('Economy', ['Economy.md', 'Economy-2.md']), 'Economy-3.md');
    assert.equal(fileNameFor('結尾點. ', []), '結尾點.md');
  });

  test('a title with nothing left, or a reserved device name, still gets a usable name', () => {
    assert.equal(fileNameFor('???', []), 'chapter.md');
    assert.equal(fileNameFor('CON', []), 'CON-chapter.md');
  });
});

describe('writing', () => {
  test('write-then-rename leaves the whole new text and no temporary file', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-'));
    try {
      const file = path.join(dir, '核心循環.md');
      writeFileSync(file, 'old');
      writeAtomically(file, 'new text');
      assert.equal(readFileSync(file, 'utf8'), 'new text');
      assert.deepEqual(readdirSync(dir), ['核心循環.md']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('editing README.md keeps the user\'s list style', () => {
  const toc = (raw: string, files: string[]) => editToc(raw, { ...parseToc(raw), files }, new Map());
  test('"-", "*" and "+" lists stay that way, with their indent; numbered lists keep "." or ")"', () => {
    assert.equal(toc('# 書\n\n- [甲](甲.md)\n- [乙](乙.md)\n', ['乙.md', '甲.md', '丙.md']), '# 書\n\n- [乙](乙.md)\n- [甲](甲.md)\n- [丙](丙.md)\n');
    assert.equal(toc('# 書\n\n  * [甲](甲.md)\n', ['甲.md', '乙.md']), '# 書\n\n  * [甲](甲.md)\n  * [乙](乙.md)\n');
    assert.equal(toc('# 書\n\n+ [甲](甲.md)\n', ['甲.md', '乙.md']), '# 書\n\n+ [甲](甲.md)\n+ [乙](乙.md)\n');
    assert.equal(toc('# 書\n\n1) [甲](甲.md)\n', ['甲.md', '乙.md']), '# 書\n\n1) [甲](甲.md)\n2) [乙](乙.md)\n');
    assert.equal(toc('# 書\n\n1. [甲](甲.md)\n', ['乙.md', '甲.md']), '# 書\n\n1. [乙](乙.md)\n2. [甲](甲.md)\n');
  });

  test('with no list yet, a numbered list is added at the end', () => {
    assert.equal(toc('# 書\n\n說明。\n', ['甲.md']), '# 書\n\n說明。\n\n1. [甲](甲.md)\n');
  });
});

describe('front-matter keys written with spaces around the colon', () => {
  test('"key: value" gets its value changed in place, no second line is added', () => {
    assert.equal(editFrontMatter('---\nready : no\nnumbers:no\n---\n# 章\n', [['ready', 'yes'], ['numbers', 'yes']]), '---\nready: yes\nnumbers: yes\n---\n# 章\n');
  });

  test('the same value leaves the file byte for byte as it was, however the line is spaced', () => {
    const raw = '---\r\nchapter :  abc123\r\nready:no\r\nnumbers :yes\r\n---\r\n# 章\r\n';
    assert.equal(editFrontMatter(raw, [['chapter', 'abc123'], ['ready', 'no'], ['numbers', 'yes']]), raw);
  });
});

describe('what a member reads', () => {
  test('everything apart from the front matter, text before the title line included', () => {
    assert.equal(readableText('﻿---\r\nchapter: abc123\r\n---\r\n前言。\r\n\r\n# 章\r\n\r\n內文。\r\n'), '前言。\n\n# 章\n\n內文。\n');
    assert.equal(readableText('沒有開頭幾行。\n'), '沒有開頭幾行。\n');
  });
});

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { comparable, headingPathOf, locatePassage, passageHash, pathList, SHORT_PASSAGE } from '../../src/core/design/passages.ts';

// Finding a passage again by its text, its heading path and the chapter (no marks in the text).

const FENCE = '`'.repeat(3);
const BOM = String.fromCharCode(0xfeff);
/** An unclean chapter file: BOM, CRLF, a user's own front-matter key, text before the title, a heading in a code block. */
const crlf = (lines: string[]) => BOM + lines.join('\r\n') + '\r\n';
const CHAPTER = crlf([
  '---',
  'chapter: abc123',
  'owner: 小華',
  'ready: no',
  'numbers: no',
  '---',
  '寫在標題前面的話。',
  '# 核心循環',
  '',
  '採集、合成、賣。',
  '',
  '## 失敗時',
  '',
  '玩家失敗時掉一半金幣，',
  '回到最近的營火。',
  '',
  '### 例外',
  '',
  '新手村不掉金幣。',
  '',
  '## 範例',
  '',
  FENCE,
  '## 失敗時',
  FENCE,
]);
const LINK = { headingPath: ['核心循環', '失敗時'], passage: '玩家失敗時掉一半金幣，\n回到最近的營火。' };

describe('1. the same text: unchanged', () => {
  test('as it was; re-wrapped and re-spaced (full-width space, other line breaks); moved under another heading', () => {
    assert.deepEqual(locatePassage(CHAPTER, LINK), { state: 'unchanged' });
    assert.deepEqual(locatePassage(CHAPTER.replace('玩家失敗時掉一半金幣，\r\n回到最近的營火。', '玩家失敗時　掉一半金幣，回到\n最近的  營火。'), LINK), { state: 'unchanged' });
    const moved = CHAPTER.replace('玩家失敗時掉一半金幣，\r\n回到最近的營火。\r\n', '').replace('新手村不掉金幣。', '新手村不掉金幣。\r\n\r\n玩家失敗時掉一半金幣，回到最近的營火。');
    assert.deepEqual(locatePassage(moved, LINK), { state: 'unchanged' }, 'moved under 例外: found by step 1');
  });

  test('the hash does not change with white space; comparable takes every white space out', () => {
    assert.equal(passageHash('玩家失敗時 掉一半\n金幣'), passageHash('玩家失敗時掉一半金幣'));
    assert.equal(comparable(' a\tb\r\nc　d '), 'abcd');
  });
});

describe('2. not there, the heading path is: changed, with what is under that heading now', () => {
  test('the passage edited: now is the section under 失敗時, its sub-headings included, up to the next ##', () => {
    const edited = CHAPTER.replace('掉一半金幣', '掉三成金幣');
    const found = locatePassage(edited, LINK);
    assert.equal(found.state, 'changed');
    assert.equal(found.now, '玩家失敗時掉三成金幣，\n回到最近的營火。\n\n### 例外\n\n新手村不掉金幣。');
  });

  test('the chapter renamed as well: the title is not compared, so it is still "changed"', () => {
    const renamed = CHAPTER.replace('# 核心循環', '# 核心玩法').replace('掉一半金幣', '掉三成金幣');
    assert.equal(locatePassage(renamed, LINK).state, 'changed');
  });

  test('a heading inside a code block is not a heading', () => {
    const onlyInCode = CHAPTER.replace('## 失敗時\r\n', '## 輸了\r\n').replace('掉一半金幣', '掉三成金幣');
    assert.equal(locatePassage(onlyInCode, LINK).state, 'not_found', 'the "## 失敗時" left is in a code block');
  });
});

describe('3 and 4. neither: not found; the chapter deleted', () => {
  test('rewritten and the heading renamed: not found (no guessing)', () => {
    const rewritten = CHAPTER.replace('## 失敗時', '## 輸了的時候').replace('玩家失敗時掉一半金幣，\r\n回到最近的營火。', '輸了就重來。');
    assert.deepEqual(locatePassage(rewritten, LINK), { state: 'not_found' });
  });

  test('a passage that was not under a heading and is gone: not found; a deleted chapter: chapter_deleted', () => {
    assert.deepEqual(locatePassage(CHAPTER, { headingPath: [], passage: '不存在的一段' }), { state: 'not_found' });
    assert.deepEqual(locatePassage(null, LINK), { state: 'chapter_deleted' });
  });
});

describe('the same text twice, one character changed (spec: unclean files)', () => {
  const twice = CHAPTER.replace('新手村不掉金幣。', '新手村不掉金幣。\r\n\r\n玩家失敗時掉一半金幣，回到最近的營火。');

  test('one character changed in the passage: changed', () => {
    assert.equal(locatePassage(CHAPTER.replace('營火', '營地'), LINK).state, 'changed');
  });

  test('the text twice: the first place gives the heading path; one copy changed still finds the other (text matching, in the record)', () => {
    assert.deepEqual(headingPathOf(twice, '玩家失敗時掉一半金幣，回到最近的營火。'), ['核心循環', '失敗時']);
    assert.equal(locatePassage(twice.replace('掉一半金幣，\r\n', '掉三成金幣，\r\n'), LINK).state, 'unchanged', 'the copy under 例外 is still word for word');
    assert.equal(locatePassage(twice.replace(/掉一半金幣/g, '掉三成金幣'), LINK).state, 'changed', 'both changed');
  });
});

describe('the heading path of a passage (for making a link)', () => {
  test('under 失敗時; under 例外; before the title; a passage spanning lines; not there', () => {
    assert.deepEqual(headingPathOf(CHAPTER, '回到最近的營火。'), ['核心循環', '失敗時']);
    assert.deepEqual(headingPathOf(CHAPTER, '新手村不掉金幣。'), ['核心循環', '失敗時', '例外']);
    assert.deepEqual(headingPathOf(CHAPTER, '寫在標題前面的話。'), []);
    assert.deepEqual(headingPathOf(CHAPTER, '玩家失敗時掉一半金幣， 回到最近的營火。'), ['核心循環', '失敗時']);
    assert.deepEqual(headingPathOf(CHAPTER, '採集、合成、賣。'), ['核心循環']);
    assert.deepEqual(headingPathOf(CHAPTER, '沒有這段'), []);
  });
});

describe('a passage that begins in the middle of a line', () => {
  test('its heading path is the nearest heading above the line it begins on; edited later, it is "changed", not "not found"', () => {
    const midLine = '回到最近的營火。';
    assert.deepEqual(headingPathOf(CHAPTER, midLine), ['核心循環', '失敗時']);
    const fromMiddle = '掉一半金幣，回到最近的營火。';
    const path = headingPathOf(CHAPTER, fromMiddle);
    assert.deepEqual(path, ['核心循環', '失敗時'], 'begins after "玩家失敗時" on its line');
    const found = locatePassage(CHAPTER.replace('營火', '營地'), { headingPath: path, passage: fromMiddle });
    assert.equal(found.state, 'changed');
    assert.ok(found.now?.includes('營地'));
  });
});

describe('paths as lists; short passages', () => {
  const ARROW = String.fromCharCode(0x203a);
  const withMark = ['# 核心循環', '', `## 失敗 ${ARROW} 重來`, '', '玩家失敗時掉一半金幣，回到最近的營火。', '', '## 失敗', '', '別的內容。', ''].join('\n');

  test('a heading whose own text has the mark in it is one part; it is not confused with a deeper path', () => {
    const path = headingPathOf(withMark, '回到最近的營火。');
    assert.deepEqual(path, ['核心循環', `失敗 ${ARROW} 重來`]);
    const found = locatePassage(withMark.replace('營火', '營地'), { headingPath: path, passage: '玩家失敗時掉一半金幣，回到最近的營火。' });
    assert.equal(found.state, 'changed');
    assert.ok(found.now?.includes('營地'), 'the section under the heading with the mark, not under "失敗"');
    assert.deepEqual(pathList(`核心循環 ${ARROW} 失敗時`), ['核心循環', '失敗時'], 'a path kept as one string by an older build is still read');
  });

  test(`a passage shorter than ${SHORT_PASSAGE} characters counts as unchanged only under its own heading`, () => {
    const doc = ['# 章', '', '## 商店', '', '每天換貨。', '', '## 任務', '', '每天換貨。（不同意思）', ''].join('\n');
    const link = { headingPath: ['章', '商店'], passage: '每天換貨。' };
    assert.equal(locatePassage(doc, link).state, 'unchanged');
    const edited = doc.replace('## 商店\n\n每天換貨。', '## 商店\n\n每週換貨。');
    const found = locatePassage(edited, link);
    assert.equal(found.state, 'changed', 'the same short words under 任務 do not count');
    assert.equal(found.now, '每週換貨。');
    const headingGone = edited.replace('## 商店', '## 店');
    assert.equal(locatePassage(headingGone, link).state, 'not_found');
  });

  test(`at ${SHORT_PASSAGE} characters and over, found anywhere is unchanged (moved under another heading)`, () => {
    const long = '這一段剛好有二十個字以上，用來確認長段落的規則。';
    assert.ok(comparable(long).length >= SHORT_PASSAGE);
    const doc = ['# 章', '', '## 甲', '', '別的。', '', '## 乙', '', long, ''].join('\n');
    assert.equal(locatePassage(doc, { headingPath: ['章', '甲'], passage: long }).state, 'unchanged');
  });
});

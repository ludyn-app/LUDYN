import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { DELETED_CHAPTER, DOC_CHANGED, EDIT_REFUSAL, LINK_QUEST_NOTE, EDIT_REFUSAL_MORE, OPEN_REFUSAL, README_LINE, OTHER, QUESTION_REFUSAL, QUEST_TEXT, TERMINAL, fill, questText } from '../../src/core/design/say.ts';
import { reviewed, reviewedRows } from './reviewed-wording.ts';

// The design doc tool's sentences are the reviewed ones, word for word: tests/fixtures/reviewed-wording.md.
const section = ['quest text', 'lines typed into the terminal', 'refusals: open_design_doc', 'refusals: question_design_doc', 'refusals: propose_design_edit', 'other sentences'].map(reviewed).join('\n');

test('every sentence in the code is a row of the reviewed table, Chinese and English side by side, word for word', () => {
  assert.ok(section.length > 1000, 'the reviewed table is found');
  const groups = { QUEST_TEXT, TERMINAL, OPEN_REFUSAL, QUESTION_REFUSAL, EDIT_REFUSAL, OTHER };
  let count = 0;
  for (const [group, entries] of Object.entries(groups)) {
    for (const [key, pair] of Object.entries(entries as Record<string, { 'zh-TW': string; en: string }>)) {
      assert.ok(section.includes(`| ${pair['zh-TW']} | ${pair.en} |`), `${group}.${key} is not word for word in the reviewed list`);
      count += 1;
    }
  }
  assert.equal(count, 40, '40 pairs (78 different sentences: not_in_round is the same in two tools)');
});

test('the refusal codes are the ones in the table', () => {
  const codes = (name: string) => reviewedRows(`refusals: ${name}`).map((row) => row[0]!.replaceAll('`', '')).sort();
  assert.deepEqual(Object.keys(OPEN_REFUSAL).sort(), codes('open_design_doc'));
  assert.deepEqual(Object.keys(QUESTION_REFUSAL).sort(), codes('question_design_doc'));
  assert.deepEqual(Object.keys(EDIT_REFUSAL).sort(), codes('propose_design_edit'));
});

test('filling values; the quest text uses the "not filled in" line when there is no target', () => {
  assert.equal(fill(TERMINAL.answersReady['zh-TW'], { chapter: '核心循環', n: 3, folder: 'design-doc' }), '企劃書〈核心循環〉的 3 題回答好了。用 `open_design_doc` 帶 `round_id` 讀，再用 `propose_design_edit` 交改稿。不要直接改 `design-doc` 資料夾裡的檔。');
  assert.equal(fill(OTHER.deskNothingToAsk['zh-TW'], { member: '阿明', chapter: '經濟', reason: '寫得很清楚' }), '阿明讀完〈經濟〉，沒有要問的：寫得很清楚');
  assert.equal(fill(OTHER.deskQuestions.en, { n: 4, chapter: 'Economy' }), '4 questions on the design-doc chapter "Economy"');
  const without = questText('zh-TW', { chapters: '經濟', round: 'rnd_1', target: null, folder: 'design-doc' });
  assert.ok(without.includes(QUEST_TEXT.targetMissing['zh-TW']));
  assert.ok(!without.includes('對照目標遊玩時長'));
  const withTarget = questText('en', { chapters: 'Economy', round: 'rnd_1', target: 'one run in 15 minutes', folder: 'design-doc' });
  assert.ok(withTarget.includes('checked against the target play time: one run in 15 minutes.'));
  assert.ok(withTarget.includes('Do not edit the files in the `design-doc` folder directly.'));
  assert.ok(withTarget.includes('do not mark any option as recommended'), 'rule 2: the view is a paragraph, no option is marked');
});

test('the two refusals added later are the reviewed ones, word for word', () => {
  assert.deepEqual(Object.entries(EDIT_REFUSAL_MORE).map(([code, pair]) => [`\`${code}\``, pair['zh-TW'], pair.en]).sort(), reviewedRows('two more refusals').sort());
});

test('the README.md line is word for word the reviewed one', () => {
  assert.ok(reviewed('design-doc README').includes(`| ${README_LINE['zh-TW']} | ${README_LINE.en} |`));
});

test('the deleted-chapter sentence is word for word the reviewed one', () => {
  assert.ok(reviewed('chapter deleted meanwhile').includes(`| \`chapter_not_found\` | ${DELETED_CHAPTER['zh-TW']} | ${DELETED_CHAPTER.en} |`));
});

test('the common instructions carry the reviewed design doc sentence word for word', () => {
  for (const [file, language] of [['roles.zh-TW.json', 'zh-TW'], ['roles.en.json', 'en']] as const) {
    const common = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', '..', 'src', 'core', 'roles', 'data', file), 'utf8')).common as string[];
    assert.ok(common.includes(OTHER.commonInstruction[language]), file);
  }
});

test('the "tell the member the doc changed" line is the reviewed one, word for word, brackets too', () => {
  assert.deepEqual(reviewedRows('the doc changed since'), [
    ['still there', DOC_CHANGED.changed['zh-TW'], DOC_CHANGED.changed.en],
    ['gone', DOC_CHANGED.gone['zh-TW'], DOC_CHANGED.gone.en],
  ]);
  assert.equal(DOC_CHANGED.gone['zh-TW'], DOC_CHANGED.changed['zh-TW'].replace('現在是：〈{now}〉', '這段現在找不到了'));
  assert.equal(DOC_CHANGED.gone.en, DOC_CHANGED.changed.en.replace('now: {now}', 'this part is gone now'));
});

test('the note of a quest made from a passage is the reviewed one, word for word: no 〈〉 on the folder, the file or the passage id', () => {
  assert.deepEqual(reviewedRows('quest made from a passage'), [['note', LINK_QUEST_NOTE['zh-TW'], LINK_QUEST_NOTE.en]]);
  assert.ok(!/[〈〉]/.test(LINK_QUEST_NOTE['zh-TW']), 'a path a member reads as it stands');
  const filled = fill(LINK_QUEST_NOTE['zh-TW'], { folder: 'design-doc', file: '核心循環.md', link: 'lnk_1' });
  assert.ok(filled.includes('design-doc/核心循環.md；段落代號 lnk_1。'));
});

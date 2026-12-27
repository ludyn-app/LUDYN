import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { Worksheet } from '../../src/core/worksheet/worksheet.ts';
import { buildInstructions, CREW_PICK } from '../../src/core/roles/instructions.ts';
import { crewPickOf, shownAnswer, shownLabel } from '../../src/shared/crew-pick.ts';

const options = (...labels: string[]) => ({ options: labels.map((label) => ({ label, description: '' })) });

describe('crew pick', () => {
  test('an option ending in （建議） or (Recommended) is the crew pick, shown without the ending', () => {
    assert.equal(crewPickOf(options('存檔', '存記憶體（建議）', '不存')), 1);
    assert.equal(crewPickOf(options('Keep it (Recommended)', 'Drop it')), 0);
    assert.equal(shownLabel('存記憶體（建議）'), '存記憶體');
    assert.equal(shownLabel('Keep it (Recommended)'), 'Keep it');
    assert.equal(shownLabel('Keep it (Recommended)  '), 'Keep it');
  });

  test('more than one marked option: the question has no crew pick (not sent back)', () => {
    assert.equal(crewPickOf(options('甲（建議）', '乙 (Recommended)', '丙')), null);
    assert.equal(crewPickOf(options('甲（建議）', '乙（建議）')), null);
  });

  test('no other wording counts: （推薦）, (recommended), 建議 without brackets, or the ending alone', () => {
    assert.equal(crewPickOf(options('甲（推薦）', '乙')), null);
    assert.equal(crewPickOf(options('Keep (recommended)', 'Drop')), null);
    assert.equal(crewPickOf(options('甲建議', '乙')), null);
    assert.equal(crewPickOf(options('（建議）', '乙')), null);
    assert.equal(crewPickOf(options('（建議）在前面', '乙')), null);
    assert.equal(shownLabel('甲（推薦）'), '甲（推薦）');
  });

  test('an answer is shown without the endings of the labels it names; the user\'s own words are left alone', () => {
    assert.equal(shownAnswer('存記憶體（建議）'), '存記憶體');
    assert.equal(shownAnswer('Keep it (Recommended), A, also log it'), 'Keep it, A, also log it');
    assert.equal(shownAnswer('照舊'), '照舊');
  });

  test('the answer that goes back to the CLI is the option\'s own label, ending and all', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-crew-pick-'));
    const db = openDatabase(path.join(dir, 'studio.sqlite'));
    try {
      const sheet = new Worksheet(db, new EventHub());
      const question = { question: '快取放哪？', header: '快取', options: [{ label: '存檔', description: '' }, { label: '存記憶體（建議）', description: '' }], multiSelect: false };
      const { itemId, output } = sheet.ask('ses_1', 'mbr_x', 'claude-code', 'question', { tool_name: 'AskUserQuestion', tool_input: { questions: [question] } });
      sheet.answer(itemId, { answers: { '快取放哪？': '存記憶體（建議）' } });
      sheet.sendNow(itemId);
      const got = (await output) as { hookSpecificOutput: { updatedInput: { answers: Record<string, string> } } };
      assert.deepEqual(got.hookSpecificOutput.updatedInput.answers, { '快取放哪？': '存記憶體（建議）' });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('YM1 is in every opening brief, in the member\'s language, and does not mention YOLO', () => {
    const role = { id: 'r', name: 'r', instructions: '', scope: '', delivery: '', ludynUse: '' } as never;
    for (const language of ['zh-TW', 'en'] as const) {
      for (const outside of [false, true]) {
        const text = buildInstructions({ language, role, personality: null, memberName: '小薰', extraInstructions: '', outside });
        assert.ok(text.includes(CREW_PICK[language]), `${language} outside=${outside}`);
      }
      assert.doesNotMatch(CREW_PICK[language], /YOLO/i);
    }
    assert.match(CREW_PICK['zh-TW'], /（建議）/);
    assert.match(CREW_PICK.en, /"\(Recommended\)"/);
  });
});

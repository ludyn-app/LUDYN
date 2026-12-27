import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { DesignRounds, type RoundTeamwork } from '../../src/core/design/rounds.ts';
import { DesignStore } from '../../src/core/design/store.ts';

// The question cards a chapter shows (cards), taking a mark back ({ open: true }). Core only.

let dir: string;
let db: ReturnType<typeof openDatabase>;
let rounds: DesignRounds;
let loop: string;
let other: string;
let order = 0;
const teamwork: RoundTeamwork = {
  assign: () => ({ id: 'qst_1' }),
  get: () => ({ holderMemberId: 'mbr_des', acceptedAt: null }),
  handOver: () => ({ result: '', reason: '' }),
  desk: () => [],
  reply: () => ({}),
};

const put = (id: string, fields: Partial<Record<string, string | null>>) => {
  const row: Record<string, string | null> = { id, project_id: 'prj_a', chapter_id: loop, round_id: 'rnd_1', kind: 'unclear', question: `問題 ${id}`, answer_type: 'choice', asked_by: 'mbr_des', state: 'open', created_at: `2026-11-29T00:00:${String(order++).padStart(2, '0')}Z`, ...fields };
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO design_questions (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((key) => row[key] ?? null));
};

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-cards-'));
  const project = path.join(dir, 'game');
  mkdirSync(project);
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run('x');
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', 'x', 'x');
  const store = new DesignStore(db, () => project);
  const made = new DesignDocs(store, path.join(dir, 'trash')).create('prj_a', { title: '書', targetPlayTime: null, chapters: [{ title: '核心循環', numbers: false }, { title: '經濟', numbers: true }], readingLine: '（一句）' });
  loop = made.chapters[0]!.chapterId;
  other = made.chapters[1]!.chapterId;
  order = 0;
  rounds = new DesignRounds(db, store, { teamwork, languageOf: () => 'zh-TW', nameOf: (id) => (id === 'mbr_des' ? '霧莉' : '？'), targetOf: () => null, membersOf: () => [] });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('cards', () => {
  test('open, left open, and answered or skipped but not sent; never closed, sent, built differently, or another chapter; oldest first', () => {
    put('dq_open', {});
    put('dq_left', { state: 'left_open' });
    put('dq_ans', { state: 'answered', answer: '甲' });
    put('dq_sent', { state: 'answered', answer: '乙', sent_at: 'x' });
    put('dq_skip', { state: 'skipped', reason: '不重要' });
    put('dq_closed', { state: 'closed' });
    put('dq_built', { kind: 'built_differently' });
    put('dq_elsewhere', { chapter_id: other });
    put('dq_other_project', { project_id: 'prj_a', chapter_id: 'nope00' });
    assert.deepEqual(rounds.cards('prj_a', loop).map((card) => [card.id, card.state]), [['dq_open', 'open'], ['dq_left', 'left_open'], ['dq_ans', 'answered'], ['dq_skip', 'skipped']]);
    assert.equal(rounds.cards('prj_a', loop).find((card) => card.id === 'dq_skip')!.reason, '不重要');
  });

  test('what a card shows: options in both spellings, the other quote, the math, the member name; the user and LUDYN have no name', () => {
    put('dq_full', {
      quote: '在礦坑採星塵',
      other_quote: JSON.stringify({ chapter: '經濟', quote: '星塵只能換建材' }),
      player_moment: '第一次回鎮',
      options: JSON.stringify([{ answer: '只能換建材', for_the_player: '鎮長得比較快' }, { answer: '也能換金幣', forThePlayer: '蓋鎮變成可選的' }, { answer: 7 }]),
      view: '我傾向第一個',
      math: JSON.stringify({ target: '一輪 20 分鐘', formula: 'a*b' }),
    });
    put('dq_user', { asked_by: 'user', kind: 'user', answer_type: 'free', round_id: null });
    put('dq_ludyn', { asked_by: 'ludyn' });
    const [full, user, ludyn] = rounds.cards('prj_a', loop);
    assert.deepEqual(full!.options, [{ answer: '只能換建材', forThePlayer: '鎮長得比較快' }, { answer: '也能換金幣', forThePlayer: '蓋鎮變成可選的' }, { answer: '7', forThePlayer: '' }]);
    assert.deepEqual(full!.otherQuote, { chapter: '經濟', quote: '星塵只能換建材' });
    assert.deepEqual(full!.math, { target: '一輪 20 分鐘', formula: 'a*b' });
    assert.deepEqual([full!.roundId, full!.playerMoment, full!.view, full!.askedByName], ['rnd_1', '第一次回鎮', '我傾向第一個', '霧莉']);
    assert.deepEqual([user!.roundId, user!.askedByName, ludyn!.askedByName], [null, '', '']);
  });

  test('unclean JSON in options, other quote and math does not break the column: empty values instead', () => {
    put('dq_bad', { options: '[{"answer":', other_quote: 'not json', math: '{' });
    put('dq_empty', { options: '', other_quote: '', math: '' });
    const [bad, empty] = rounds.cards('prj_a', loop);
    assert.deepEqual([bad!.options, bad!.otherQuote, bad!.math], [[], null, null]);
    assert.deepEqual([empty!.options, empty!.otherQuote, empty!.math], [[], null, null]);
  });
});

describe('taking a mark back', () => {
  test('{ open: true } turns a left-open, skipped or answered question back to open with nothing kept or to send', () => {
    put('dq_a', { state: 'skipped', reason: '不重要', answered_at: 'x' });
    put('dq_b', { state: 'left_open', answered_at: 'x' });
    put('dq_c', { state: 'answered', answer: '甲', answered_at: 'x', sent_at: 'y' });
    for (const id of ['dq_a', 'dq_b', 'dq_c']) rounds.answer(id, { open: true });
    const rows = db.prepare('SELECT id, state, answer, reason, answered_at, sent_at FROM design_questions ORDER BY id').all() as Array<Record<string, unknown>>;
    assert.deepEqual(rows.map((row) => ({ ...row })), ['dq_a', 'dq_b', 'dq_c'].map((id) => ({ id, state: 'open', answer: null, reason: null, answered_at: null, sent_at: null })));
    assert.throws(() => rounds.sendAnswers('rnd_1'), (error: unknown) => ['round_not_found', 'nothing_answered'].includes((error as { code?: string }).code ?? ''));
  });

  test('a closed question or a built-differently item cannot be opened this way; an unknown id is not found', () => {
    put('dq_closed', { state: 'closed' });
    put('dq_built', { kind: 'built_differently' });
    assert.throws(() => rounds.answer('dq_closed', { open: true }), (error: unknown) => (error as { code?: string }).code === 'question_closed');
    assert.throws(() => rounds.answer('dq_built', { open: true }), (error: unknown) => (error as { code?: string }).code === 'invalid_answer');
    assert.throws(() => rounds.answer('dq_none', { open: true }), (error: unknown) => (error as { code?: string }).code === 'question_not_found');
  });
});

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { DesignRedrafts } from '../../src/core/design/redrafts.ts';
import { DesignStore } from '../../src/core/design/store.ts';

// What the redraft page reads besides the texts (view) and which redraft waits on a chapter (waitingFor). Not
// clean on purpose: a front matter with a key of the user's own, CRLF and LF mixed. Core only.

const UNCLEAN = '---\r\nchapter: loop01\r\nready : no\r\nnumbers:no\r\nowner: 小華\r\n---\r\n# 核心循環\n\n## 採集\r\n\r\n採集木頭，\r\n合成工具。\r\n\r\n## 販賣\n\n賣給商人。\n';

let dir: string;
let project: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
let redrafts: DesignRedrafts;
const quest = { holderMemberId: 'mbr_x' as string | null, acceptedAt: null as string | null };
const at = '2026-11-29T00:00:00.000Z';

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-redraft-view-'));
  project = path.join(dir, 'game');
  mkdirSync(path.join(project, 'design-doc'), { recursive: true });
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_b', 'other', path.join(dir, 'other'), 'k2', at, at);
  store = new DesignStore(db, () => project);
  writeFileSync(path.join(project, 'design-doc', 'README.md'), '# 書\n\n1. [核心循環](核心循環.md)\n');
  writeFileSync(path.join(project, 'design-doc', '核心循環.md'), UNCLEAN);
  new DesignDocs(store, path.join(dir, 'trash')).confirmExisting('prj_a');
  db.prepare("INSERT INTO design_rounds (id, project_id, kind, member_id, quest_id, chapters, created_at) VALUES ('rnd_1', 'prj_a', 'question', 'mbr_x', 'qst_1', ?, ?)").run(JSON.stringify([{ chapter: 'loop01', revision: 1 }]), at);
  // The round's questions on this chapter, in the order they came: dq_2 is the second.
  const question = (id: string, project: string, round: string | null, state: string, answer: string | null, order: number) =>
    db.prepare("INSERT INTO design_questions (id, project_id, chapter_id, round_id, kind, question, answer_type, asked_by, state, answer, created_at) VALUES (?, ?, 'loop01', ?, 'unclear', ?, 'free', 'mbr_x', ?, ?, ?)").run(id, project, round, `問 ${id}`, state, answer, `2026-11-29T00:00:0${order}.000Z`);
  question('dq_1', 'prj_a', 'rnd_1', 'answered', '先', 1);
  question('dq_2', 'prj_a', 'rnd_1', 'answered', '石頭也要採，而且每一種材料都要有自己的採集手感，才不會覺得重複又無聊。', 2);
  question('dq_3', 'prj_a', 'rnd_1', 'open', null, 3);
  question('dq_elsewhere', 'prj_b', 'rnd_1', 'answered', '別的專案', 4);
  quest.holderMemberId = 'mbr_x';
  redrafts = new DesignRedrafts(db, store, { languageOf: () => 'zh-TW', questOf: () => quest, nameOf: (id) => (id === 'mbr_x' ? '霧莉' : id) });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const propose = (more: Record<string, unknown> = {}) =>
  redrafts.propose('mbr_x', { round_id: 'rnd_1', chapter: 'loop01', base_revision: 1, changes: [{ find: '採集木頭，', replace: '採集木頭與石頭，' }, { under_heading: '販賣', add: '價格看季節。' }], why: '依回答改', based_on: ['dq_2', 'dq_nope', 7, 'dq_elsewhere'], ...more }).proposal_id;

describe('which redraft waits on a chapter', () => {
  test('none, then the member\'s with the name, then none again once it is not taken', () => {
    assert.equal(redrafts.waitingFor('prj_a', 'loop01'), null);
    const id = propose();
    assert.deepEqual(redrafts.waitingFor('prj_a', 'loop01'), { redraftId: id, memberId: 'mbr_x', memberName: '霧莉' });
    assert.equal(redrafts.waitingFor('prj_a', 'other1'), null);
    redrafts.notTaken(id);
    assert.equal(redrafts.waitingFor('prj_a', 'loop01'), null);
  });
});

describe('what the redraft page reads', () => {
  test('the diff leaves out the front matter; the changes in order; the basis with its number in the round, unknown and other projects\' ids left out', () => {
    const view = redrafts.view(propose());
    assert.deepEqual([view.chapterId, view.memberId, view.memberName, view.state, view.why, view.math], ['loop01', 'mbr_x', '霧莉', 'waiting', '依回答改', null]);
    assert.ok(view.diff && !view.diff.some((line) => line.line.startsWith('owner:') || line.line === '---'), 'no front matter lines');
    assert.deepEqual(view.diff.filter((line) => line.op !== 'same'), [
      { op: 'del', line: '採集木頭，' },
      { op: 'add', line: '採集木頭與石頭，' },
      { op: 'add', line: '價格看季節。' },
      { op: 'add', line: '' },
    ]);
    assert.deepEqual(view.changes, [{ kind: 'replace', heading: null }, { kind: 'add', heading: '販賣' }]);
    assert.deepEqual(view.basedOn.map((one) => [one.questionId, one.number, one.state, one.answer?.slice(0, 4)]), [['dq_2', 2, 'answered', '石頭也要']]);
    assert.equal(view.threeWayShown, null);
  });

  test('when the chapter changed after the redraft was written: no diff; the three texts without front matter, and the lines of now and of the redraft that differ from the base', () => {
    const id = propose();
    const accepted = store.accepted('prj_a', 'loop01')!;
    store.write('prj_a', 'loop01', accepted.file, accepted.text.replace('賣給商人。', '賣給商人與旅人。'), 'user', { kind: 'user', id: '' });
    const view = redrafts.view(id);
    assert.equal(view.diff, null);
    const shown = view.threeWayShown!;
    for (const text of [shown.base, shown.current, shown.redraft]) assert.ok(text.startsWith('# 核心循環') && !text.includes('owner:') && !text.includes('\r'), text.slice(0, 40));
    const lines = (text: string) => text.split('\n');
    assert.deepEqual(shown.changedInCurrent.map((index) => lines(shown.current)[index]), ['賣給商人與旅人。']);
    assert.deepEqual(shown.changedInRedraft.map((index) => lines(shown.redraft)[index]), ['採集木頭與石頭，', '價格看季節。', '']);
    assert.ok(redrafts.threeWay(id)!.current.includes('owner: 小華'), 'threeWay keeps the whole file');
  });

  test('unclean records (cut JSON, not a list, nulls) give empty values instead of breaking the page; an unknown id is not found', () => {
    const id = propose();
    db.prepare("UPDATE design_redrafts SET changes = '[{\"find\":', based_on = '{\"a\":1}', math = 'null', why = '' WHERE id = ?").run(id);
    const view = redrafts.view(id);
    assert.deepEqual([view.changes, view.basedOn, view.math, view.why], [[], [], null, '']);
    db.prepare("UPDATE design_redrafts SET changes = '[null, 3, {\"under_heading\": 5, \"add\": \"x\"}]' WHERE id = ?").run(id);
    assert.deepEqual(redrafts.view(id).changes, [{ kind: 'replace', heading: null }, { kind: 'replace', heading: null }, { kind: 'add', heading: '5' }]);
    assert.throws(() => redrafts.view('rd_nope'), (error: unknown) => (error as { code?: string }).code === 'redraft_not_found');
  });
});

describe('the window hears of a redraft', () => {
  test('taking a redraft publishes design.redraft with the project, chapter and redraft; a refused one publishes nothing', () => {
    const heard: Array<[string, string, unknown]> = [];
    const told = new DesignRedrafts(db, store, { languageOf: () => 'zh-TW', questOf: () => quest, publish: (topic, id, data) => heard.push([topic, id, data]) });
    assert.throws(() => told.propose('mbr_x', { round_id: 'rnd_1', chapter: 'loop01', base_revision: 1, changes: [{ find: '沒有這句', replace: 'x' }] }));
    assert.equal(heard.length, 0);
    const id = told.propose('mbr_x', { round_id: 'rnd_1', chapter: 'loop01', base_revision: 1, changes: [{ find: '賣給商人。', replace: '賣給旅人。' }] }).proposal_id;
    assert.deepEqual(heard, [['design.redraft', 'prj_a', { projectId: 'prj_a', chapterId: 'loop01', redraftId: id }]]);
  });
});

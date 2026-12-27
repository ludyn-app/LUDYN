import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { DesignLinks } from '../../src/core/design/links.ts';
import { DesignRounds, type RoundTeamwork } from '../../src/core/design/rounds.ts';
import { DesignStore } from '../../src/core/design/store.ts';

// Start links. Core only, quests are stand-ins.

let dir: string;
let project: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
let docs: DesignDocs;
let links: DesignLinks;
let rounds: DesignRounds;
let loop: string;
let file: string;
const quests = new Map<string, { holderMemberId: string | null; acceptedAt: string | null; projectId?: string }>();
const USER = { kind: 'user' as const, id: '' };

const teamwork: RoundTeamwork = {
  assign: () => ({ id: 'qst_x' }),
  get: (questId) => quests.get(questId)!,
  handOver: () => ({ result: 'on_boss_desk', reason: '' }),
  desk: () => [],
  reply: () => ({}),
};

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-links-'));
  project = path.join(dir, 'game');
  mkdirSync(project);
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-11-28T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
  store = new DesignStore(db, () => project);
  docs = new DesignDocs(store, path.join(dir, 'trash'));
  loop = docs.create('prj_a', { title: '書', targetPlayTime: null, chapters: [{ title: '核心循環', numbers: false }], readingLine: '（一句）' }).chapters[0]!.chapterId;
  file = path.join(project, 'design-doc', '核心循環.md');
  // An unclean chapter: text before the title, CRLF.
  const text = readFileSync(file, 'utf8').replace('# 核心循環\n', '前言。\r\n# 核心循環\r\n\r\n## 失敗時\r\n\r\n玩家失敗時掉一半金幣，\r\n回到最近的營火。\r\n\r\n## 商店\r\n\r\n每天換貨。\r\n');
  store.write('prj_a', loop, '核心循環.md', text, 'user', USER);
  quests.clear();
  // A drawer note of this project (links check it is), and one of another project.
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_b', 'other', ?, 'k2', 'x', 'x')").run(path.join(dir, 'other'));
  db.prepare("INSERT INTO drawer_notes (id, text, project_id, source, created_at, kept_at) VALUES ('nte_1', '先記著', 'prj_a', 'boss', 'x', 'x'), ('nte_b', '別的專案', 'prj_b', 'boss', 'x', 'x')").run();
  quests.set('qst_1', { holderMemberId: 'mbr_a', acceptedAt: null });
  links = new DesignLinks(db, store, { questOf: (questId) => { const quest = quests.get(questId); if (!quest) throw new Error('no such quest'); return { projectId: 'prj_a', ...quest }; } });
  rounds = new DesignRounds(db, store, { teamwork, languageOf: () => 'zh-TW', nameOf: () => '阿明', targetOf: () => null, builtDifferently: (link, note, memberId) => links.builtDifferently(link, note, memberId) });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const edit = (from: string, to: string) => {
  const accepted = store.accepted('prj_a', loop)!;
  store.write('prj_a', loop, accepted.file, accepted.text.replace(from, to), 'user', USER);
};

describe('6.1: a link keeps the heading path and the passage; where it stands now', () => {
  test('made from the passage: heading path found, revision kept; unchanged, changed, not found, chapter deleted, restored', () => {
    const link = links.create('prj_a', loop, '玩家失敗時掉一半金幣，回到最近的營火。', { questId: 'qst_1' });
    const made = links.where(link);
    assert.deepEqual([made.headingPath, made.state, made.revision], [['核心循環', '失敗時'], 'unchanged', store.accepted('prj_a', loop)!.revision]);

    edit('掉一半金幣', '掉三成金幣');
    assert.deepEqual([links.where(link).state, links.where(link).now], ['changed', '玩家失敗時掉三成金幣，\n回到最近的營火。']);
    assert.equal(links.where(link).passage, '玩家失敗時掉一半金幣，回到最近的營火。', 'the passage at the start is kept');

    edit('## 失敗時', '## 輸了');
    assert.equal(links.where(link).state, 'not_found');

    docs.remove('prj_a', loop, '（一句）');
    assert.equal(links.where(link).state, 'chapter_deleted');
    docs.restore('prj_a', loop, '（一句）');
    assert.equal(links.where(link).state, 'not_found', 'back with the same id: the link works again');
  });

  test('an unknown link is not found; a link to a chapter that is not there cannot be made', () => {
    assert.throws(() => links.where('dl_nope'), (error: unknown) => (error as { code?: string }).code === 'link_not_found');
    assert.throws(() => links.create('prj_a', 'zzzzzz', 'x', { questId: 'qst_1' }), (error: unknown) => (error as { code?: string }).code === 'chapter_not_found');
  });
});

describe('6.4: built differently', () => {
  test('a "differs" report leaves an item on the chapter (questions open), by the member who said it; as_written does not', () => {
    const link = links.create('prj_a', loop, '每天換貨。', { questId: 'qst_1' });
    assert.equal(rounds.openItems('prj_a', loop), 0);
    assert.equal(rounds.report('qst_1', [{ link, outcome: 'as_written' }], 'mbr_a'), 1);
    assert.equal(rounds.openItems('prj_a', loop), 0);
    assert.equal(rounds.report('qst_1', [{ link, outcome: 'differs', note: '改成每週換貨，每天太頻繁。' }], 'mbr_a'), 1);
    const items = rounds.openQuestions('prj_a', loop);
    assert.deepEqual(items.map((one) => [one.kind, one.quote, one.question, one.askedBy]), [['built_differently', '每天換貨。', '改成每週換貨，每天太頻繁。', 'mbr_a']]);
    assert.equal(rounds.openItems('prj_a', loop), 1, 'the chapter shows questions open');
    assert.equal(readFileSync(file, 'utf8').includes('改成每週'), false, 'the chapter file is not changed');
  });

  test('the hand-in slip and the card (extras): what the member said, the user\'s own note, and the open items with who to ask', () => {
    const link = links.create('prj_a', loop, '每天換貨。', { questId: 'qst_1' });
    quests.set('qst_1', { holderMemberId: 'mbr_a', acceptedAt: null, title: '商店換貨' } as never);
    assert.deepEqual(links.ofQuest('qst_1').map((one) => [one.report, one.noted]), [[null, null]], 'nothing said: not taken as the same');
    rounds.report('qst_1', [{ link, outcome: 'as_written' }], 'mbr_a');
    assert.deepEqual(links.ofQuest('qst_1')[0]!.report, { outcome: 'as_written', note: '' });
    rounds.report('qst_1', [{ link, outcome: 'differs', note: '改成每週。' }], 'mbr_a');
    assert.deepEqual(links.ofQuest('qst_1')[0]!.report, { outcome: 'differs', note: '改成每週。' }, 'the latest');
    const own = links.builtDifferently(link, '價格也不一樣。', 'user');
    assert.equal(links.ofQuest('qst_1')[0]!.noted, '價格也不一樣。');
    const items = links.openBuiltDifferently('prj_a', loop);
    assert.deepEqual(items.map((one) => [one.by, one.note, one.questTitle, one.memberId]), [['mbr_a', '改成每週。', '商店換貨', 'mbr_a'], ['user', '價格也不一樣。', '商店換貨', 'mbr_a']], 'the user\'s own note asks the quest\'s member');
    assert.equal(items[0]!.passageNow, '每天換貨。', 'unchanged: the passage itself');
    edit('每天換貨。', '每週換貨。');
    assert.equal(links.openBuiltDifferently('prj_a', loop)[0]!.passageNow, '每週換貨。', 'changed: what is under the heading now');
    links.closeBuiltDifferently(own, 'doc_fixed');
    assert.equal(links.ofQuest('qst_1')[0]!.noted, null, 'closed: no longer noted');
    assert.equal(links.openBuiltDifferently('prj_a', loop).length, 1);
  });

  test('handed in and waiting on the user\'s desk (no holder): the member who handed it in last, for the stamp and 請〈隊員〉…', () => {
    const link = links.create('prj_a', loop, '每天換貨。', { questId: 'qst_1' });
    assert.equal(links.ofChapter('prj_a', loop)[0]!.turnedInBy, null, 'in a member\'s hands: not handed in');
    quests.set('qst_1', { holderMemberId: null, acceptedAt: null, title: '商店換貨' } as never);
    db.exec('PRAGMA foreign_keys = OFF');
    const stamp = db.prepare("INSERT INTO stamps (quest_id, at, kind, actor, actor_name, via) VALUES ('qst_1', ?, ?, ?, ?, 'tool')");
    stamp.run('2026-11-28T01:00:00.000Z', 'turned-in', 'mbr_b', '阿澈');
    stamp.run('2026-11-28T02:00:00.000Z', 'turned-in', 'mbr_a', '阿明');
    stamp.run('2026-11-28T03:00:00.000Z', 'returned', 'boss', '老闆');
    db.exec('PRAGMA foreign_keys = ON');
    assert.equal(links.ofChapter('prj_a', loop)[0]!.turnedInBy, 'mbr_a', 'the last one who handed it in');
    links.builtDifferently(link, '價格也不一樣。', 'user');
    assert.equal(links.openBuiltDifferently('prj_a', loop)[0]!.memberId, 'mbr_a', '請〈隊員〉… asks who handed it in');
    quests.set('qst_1', { holderMemberId: null, acceptedAt: '2026-11-28T04:00:00.000Z', title: '商店換貨' } as never);
    assert.equal(links.ofChapter('prj_a', loop)[0]!.turnedInBy, null, 'accepted: finished, not waiting');
  });

  test('the user notes it from the slip; closed as doc_fixed, or doc_is_right with a reason; closed twice is refused', () => {
    const link = links.create('prj_a', loop, '每天換貨。', { questId: 'qst_1' });
    const other = links.create('prj_a', loop, '玩家失敗時掉一半金幣，回到最近的營火。', { questId: 'qst_1' });
    assert.throws(() => links.builtDifferently(link, '  ', 'user'), (error: unknown) => (error as { code?: string }).code === 'empty_note');
    const first = links.builtDifferently(link, '其實做成每週。', 'user');
    const second = links.builtDifferently(other, '價格也不一樣。', 'user');
    assert.equal(rounds.openQuestions('prj_a', loop)[0]!.askedBy, 'user');
    assert.throws(() => links.closeBuiltDifferently(second, 'doc_is_right'), (error: unknown) => (error as { code?: string }).code === 'empty_reason');
    links.closeBuiltDifferently(first, 'doc_fixed');
    links.closeBuiltDifferently(second, 'doc_is_right', '價格之後才定。');
    assert.equal(rounds.openItems('prj_a', loop), 0);
    assert.deepEqual({ ...db.prepare('SELECT state, answer, reason FROM design_questions WHERE id = ?').get(second) }, { state: 'closed', answer: 'doc_is_right', reason: '價格之後才定。' });
    assert.throws(() => links.closeBuiltDifferently(first, 'doc_fixed'), (error: unknown) => (error as { code?: string }).code === 'question_closed');
  });

  test('only built-differently items close this way', () => {
    db.prepare("INSERT INTO design_questions (id, project_id, chapter_id, kind, question, answer_type, asked_by, state, created_at) VALUES ('dq_other', 'prj_a', ?, 'unclear', '?', 'free', 'mbr_a', 'open', 'x')").run(loop);
    assert.throws(() => links.closeBuiltDifferently('dq_other', 'doc_fixed'), (error: unknown) => (error as { code?: string }).code === 'question_not_found');
  });
});

describe('6.5: changed since the start', () => {
  test('listed only when the chapter moved on and the passage is not as it was, for quests not accepted yet', () => {
    const shop = links.create('prj_a', loop, '每天換貨。', { questId: 'qst_1' });
    const fail = links.create('prj_a', loop, '玩家失敗時掉一半金幣，回到最近的營火。', { questId: 'qst_1' });
    quests.set('qst_2', { holderMemberId: 'mbr_b', acceptedAt: '2026-11-28T01:00:00.000Z' });
    const done = links.create('prj_a', loop, '每天換貨。', { questId: 'qst_2' });
    links.create('prj_a', loop, '每天換貨。', { drawerNoteId: 'nte_1' });
    assert.deepEqual(links.changedSinceStart('prj_a'), [], 'nothing changed');

    edit('前言。', '前言，改過。');
    assert.deepEqual(links.changedSinceStart('prj_a'), [], 'another part changed: not detected (said in the record)');

    edit('每天換貨。', '每週換貨。');
    const changed = links.changedSinceStart('prj_a');
    assert.deepEqual(changed.map((one) => [one.linkId, one.state, one.now]), [[shop, 'changed', '每週換貨。']]);
    assert.equal(changed.some((one) => one.linkId === done), false, 'an accepted quest is not listed');
    assert.equal(changed.some((one) => one.linkId === fail), false);

    docs.remove('prj_a', loop, '（一句）');
    assert.deepEqual(links.changedSinceStart('prj_a').map((one) => one.state), ['chapter_deleted', 'chapter_deleted']);
  });

  test('a quest that is gone is skipped, not an error (a link cannot be made to it, so it went away afterwards)', () => {
    quests.set('qst_gone', { holderMemberId: 'mbr_a', acceptedAt: null });
    links.create('prj_a', loop, '每天換貨。', { questId: 'qst_gone' });
    quests.delete('qst_gone');
    assert.throws(() => links.create('prj_a', loop, '每天換貨。', { questId: 'qst_gone' }), (error: unknown) => (error as { code?: string }).code === 'quest_not_found');
    edit('每天換貨。', '每週換貨。');
    assert.deepEqual(links.changedSinceStart('prj_a'), []);
  });
});

describe('(b) closing only its own ways, (c) one open item per link, tell the member', () => {
  test('(b) the ordinary answer route refuses a built-differently item: answering, skipping, "not yet" all refused; it stays open', () => {
    const link = links.create('prj_a', loop, '每天換貨。', { questId: 'qst_1' });
    const item = links.builtDifferently(link, '改成每週。', 'mbr_a');
    for (const input of [{ answer: '好' }, { skip: true as const }, { skip: true as const, reason: '算了' }, { leftOpen: true as const }]) {
      assert.throws(() => rounds.answer(item, input), (error: unknown) => (error as { code?: string }).code === 'invalid_answer', JSON.stringify(input));
    }
    assert.equal(rounds.openItems('prj_a', loop), 1);
  });

  test('(c) the same quest reporting differs twice on one link keeps one open item, with the newer words; once closed, a new one opens', () => {
    const link = links.create('prj_a', loop, '每天換貨。', { questId: 'qst_1' });
    rounds.report('qst_1', [{ link, outcome: 'differs', note: '改成每週。' }], 'mbr_a');
    rounds.report('qst_1', [{ link, outcome: 'differs', note: '改成每週，週一換。' }], 'mbr_a');
    assert.deepEqual(rounds.openQuestions('prj_a', loop).map((one) => one.question), ['改成每週，週一換。']);
    const user = links.builtDifferently(link, '價格也不一樣。', 'user');
    assert.equal(rounds.openItems('prj_a', loop), 2, 'the user\'s own note stays apart from the member\'s');
    links.closeBuiltDifferently(rounds.openQuestions('prj_a', loop)[0]!.id, 'doc_fixed');
    links.closeBuiltDifferently(user, 'doc_fixed');
    rounds.report('qst_1', [{ link, outcome: 'differs', note: '又不一樣了。' }], 'mbr_a');
    assert.deepEqual(rounds.openQuestions('prj_a', loop).map((one) => one.question), ['又不一樣了。']);
  });

  test('tell the member: the chosen line, filled, to the holder; refused while unchanged, for an accepted quest, or none', () => {
    const said: string[] = [];
    const told = new DesignLinks(db, store, { questOf: (questId) => ({ projectId: 'prj_a', ...quests.get(questId)!, title: '做商店' }), languageOf: () => 'zh-TW', notice: (memberId, text) => said.push(`${memberId} ${text}`) });
    const link = told.create('prj_a', loop, '玩家失敗時掉一半金幣，回到最近的營火。', { questId: 'qst_1' });
    assert.throws(() => told.tellMember(link), (error: unknown) => (error as { code?: string }).code === 'passage_unchanged');
    edit('掉一半金幣', '掉三成金幣');
    told.tellMember(link);
    assert.deepEqual(said, ['mbr_a [LUDYN] 企劃書〈核心循環〉在你開工之後改過（差事〈做商店〉）。開工時這段是：〈玩家失敗時掉一半金幣，回到最近的營火。〉；現在是：〈玩家失敗時掉三成金幣，\n回到最近的營火。〉。']);
    edit('## 失敗時', '## 輸了');
    told.tellMember(link);
    assert.equal(said[1], 'mbr_a [LUDYN] 企劃書〈核心循環〉在你開工之後改過（差事〈做商店〉）。開工時這段是：〈玩家失敗時掉一半金幣，回到最近的營火。〉；這段現在找不到了。');
    quests.set('qst_1', { holderMemberId: 'mbr_a', acceptedAt: '2026-11-28T02:00:00.000Z' });
    assert.throws(() => told.tellMember(link), (error: unknown) => (error as { code?: string }).code === 'not_held_by_member');
    const drawer = told.create('prj_a', loop, '每天換貨。', { drawerNoteId: 'nte_1' });
    assert.throws(() => told.tellMember(drawer), (error: unknown) => (error as { code?: string }).code === 'not_held_by_member');
  });
});

describe('tell once per version; quests of this project only', () => {
  const said: string[] = [];
  const telling = () => new DesignLinks(db, store, { questOf: (questId) => ({ projectId: 'prj_a', ...quests.get(questId)!, title: '做商店' }), languageOf: () => 'zh-TW', notice: (memberId, text) => said.push(`${memberId} ${text}`) });

  test('the same link and chapter version is told once (already_sent); after the chapter moves on, again; deleted and restored, again', () => {
    said.length = 0;
    const told = telling();
    const link = told.create('prj_a', loop, '每天換貨。', { questId: 'qst_1' });
    edit('每天換貨。', '每週換貨。');
    told.tellMember(link);
    assert.throws(() => told.tellMember(link), (error: unknown) => (error as { code?: string }).code === 'already_sent');
    assert.equal(said.length, 1);
    edit('每週換貨。', '每月換貨。');
    told.tellMember(link);
    assert.equal(said.length, 2, 'a new version: told again');
    docs.remove('prj_a', loop, '（一句）');
    told.tellMember(link);
    assert.throws(() => told.tellMember(link), (error: unknown) => (error as { code?: string }).code === 'already_sent');
    docs.restore('prj_a', loop, '（一句）');
    told.tellMember(link);
    assert.equal(said.length, 4);
  });

  test('another project\'s quest: the link is refused (quest_not_found) and nothing reaches any terminal; one that moved projects later is not told', () => {
    said.length = 0;
    quests.set('qst_other', { holderMemberId: 'mbr_other', acceptedAt: null, projectId: 'prj_b' });
    const told = telling();
    assert.throws(() => told.create('prj_a', loop, '每天換貨。', { questId: 'qst_other' }), (error: unknown) => (error as { code?: string }).code === 'quest_not_found');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM design_links').get()!['n'], 0);
    // A link made while the quest was this project's, the quest then reported as another project's: checked again before sending.
    quests.set('qst_moved', { holderMemberId: 'mbr_a', acceptedAt: null });
    const link = told.create('prj_a', loop, '每天換貨。', { questId: 'qst_moved' });
    quests.set('qst_moved', { holderMemberId: 'mbr_other', acceptedAt: null, projectId: 'prj_b' });
    edit('每天換貨。', '每週換貨。');
    assert.throws(() => told.tellMember(link), (error: unknown) => (error as { code?: string }).code === 'not_held_by_member');
    assert.deepEqual(said, []);
  });
});

describe('"told already" is per member and version', () => {
  test('the quest passes to another member: the new holder is told about the same version once; back to the first, not again', () => {
    const said: string[] = [];
    const told = new DesignLinks(db, store, { questOf: (questId) => ({ projectId: 'prj_a', ...quests.get(questId)!, title: '做商店' }), languageOf: () => 'zh-TW', notice: (memberId) => said.push(memberId) });
    const link = told.create('prj_a', loop, '每天換貨。', { questId: 'qst_1' });
    edit('每天換貨。', '每週換貨。');
    told.tellMember(link);
    assert.throws(() => told.tellMember(link), (error: unknown) => (error as { code?: string }).code === 'already_sent');
    quests.set('qst_1', { holderMemberId: 'mbr_b', acceptedAt: null });
    told.tellMember(link);
    assert.throws(() => told.tellMember(link), (error: unknown) => (error as { code?: string }).code === 'already_sent');
    quests.set('qst_1', { holderMemberId: 'mbr_a', acceptedAt: null });
    assert.throws(() => told.tellMember(link), (error: unknown) => (error as { code?: string }).code === 'already_sent', 'mbr_a was told about this version already');
    assert.deepEqual(said, ['mbr_a', 'mbr_b']);
    edit('每週換貨。', '每月換貨。');
    told.tellMember(link);
    assert.deepEqual(said, ['mbr_a', 'mbr_b', 'mbr_a'], 'a new version: the holder is told again');
  });
});

describe('making a link first, attaching the work once', () => {
  test('made with no work yet; attached to a quest of this project once; another project\'s quest or note refused', () => {
    const link = links.create('prj_a', loop, '每天換貨。', {});
    assert.equal(links.where(link).questId, null);
    assert.throws(() => links.attach(link, {}), (error: unknown) => (error as { code?: string }).code === 'invalid_attach');
    assert.throws(() => links.attach(link, { questId: 'qst_1', drawerNoteId: 'nte_1' }), (error: unknown) => (error as { code?: string }).code === 'invalid_attach');
    quests.set('qst_b', { holderMemberId: 'mbr_b', acceptedAt: null, projectId: 'prj_b' });
    assert.throws(() => links.attach(link, { questId: 'qst_b' }), (error: unknown) => (error as { code?: string }).code === 'quest_not_found');
    assert.throws(() => links.attach(link, { drawerNoteId: 'nte_b' }), (error: unknown) => (error as { code?: string }).code === 'note_not_found');
    assert.throws(() => links.attach(link, { drawerNoteId: 'nte_none' }), (error: unknown) => (error as { code?: string }).code === 'note_not_found');
    links.attach(link, { questId: 'qst_1' });
    assert.equal(links.where(link).questId, 'qst_1');
    assert.throws(() => links.attach(link, { drawerNoteId: 'nte_1' }), (error: unknown) => (error as { code?: string }).code === 'link_attached');
    const toNote = links.create('prj_a', loop, '每天換貨。', {});
    links.attach(toNote, { drawerNoteId: 'nte_1' });
  });

  test('the passage must be in the chapter (white space aside); another project\'s note refused at creation too', () => {
    assert.throws(() => links.create('prj_a', loop, '沒有這段', {}), (error: unknown) => (error as { code?: string }).code === 'quote_not_found');
    assert.throws(() => links.create('prj_a', loop, '   ', {}), (error: unknown) => (error as { code?: string }).code === 'quote_not_found');
    assert.doesNotThrow(() => links.create('prj_a', loop, '玩家失敗時 掉一半金幣，\n回到最近的營火。', {}));
    assert.throws(() => links.create('prj_a', loop, '每天換貨。', { drawerNoteId: 'nte_b' }), (error: unknown) => (error as { code?: string }).code === 'note_not_found');
  });
});

describe('a finished quest takes no link', () => {
  test('attaching to a quest already accepted is refused with teamwork\'s quest_finished', () => {
    quests.set('qst_done', { holderMemberId: 'mbr_a', acceptedAt: '2026-11-28T03:00:00.000Z' });
    const link = links.create('prj_a', loop, '每天換貨。', {});
    assert.throws(() => links.attach(link, { questId: 'qst_done' }), (error: unknown) => (error as { code?: string }).code === 'quest_finished');
    assert.equal(links.where(link).questId, null);
  });
});

describe('6.2: the stamps under a chapter\'s passages', () => {
  test('only links with work attached; who holds it (quest or drawer), finished, told for this version only', () => {
    db.prepare("INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES ('mbr_d', 'prj_a', 'engineer', 'claude-code', '小禾', 0, 'x', 'x')").run();
    db.prepare("UPDATE drawer_notes SET target_member_id = 'mbr_d' WHERE id = 'nte_1'").run();
    quests.set('qst_done', { holderMemberId: 'mbr_b', acceptedAt: '2026-11-28T01:00:00.000Z' });
    const working = links.create('prj_a', loop, '玩家失敗時掉一半金幣，回到最近的營火。', { questId: 'qst_1' });
    const inDrawer = links.create('prj_a', loop, '每天換貨。', { drawerNoteId: 'nte_1' });
    const finished = links.create('prj_a', loop, '每天換貨。', { questId: 'qst_done' });
    links.create('prj_a', loop, '每天換貨。', {});
    const shown = links.ofChapter('prj_a', loop);
    assert.deepEqual(shown.map((one) => [one.linkId, one.holderMemberId, one.finished, one.drawerNoteId, one.told]), [
      [working, 'mbr_a', false, null, false],
      [inDrawer, 'mbr_d', false, 'nte_1', false],
      [finished, null, true, null, false],
    ]);
    edit('掉一半金幣', '掉三成金幣');
    links.tellMember(working);
    assert.equal(links.ofChapter('prj_a', loop)[0]!.told, true, 'told about this version');
    edit('每天換貨。', '每週換貨。');
    assert.equal(links.ofChapter('prj_a', loop)[0]!.told, false, 'the chapter changed again: may be told again');
    assert.deepEqual(links.ofChapter('prj_b', loop), [], 'another project sees none');
  });
});

describe('6.2: a quest\'s 出處', () => {
  test('the links it was started from, with the chapter title now, and as it was once the chapter is deleted', () => {
    const link = links.create('prj_a', loop, '每天換貨。', { questId: 'qst_1' });
    links.create('prj_a', loop, '每天換貨。', {});
    assert.deepEqual(links.ofQuest('qst_1').map((one) => [one.linkId, one.chapterTitle, one.headingPath, one.holderMemberId, one.state]), [[link, '核心循環', ['核心循環', '商店'], 'mbr_a', 'unchanged']]);
    assert.deepEqual(links.ofQuest('qst_none'), []);
    docs.remove('prj_a', loop, '（一句）');
    assert.deepEqual(links.ofQuest('qst_1').map((one) => [one.chapterTitle, one.state]), [['核心循環', 'chapter_deleted']]);
  });
});

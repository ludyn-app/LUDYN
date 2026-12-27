import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { migrate } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { openDatabase } from '../../src/core/db/database.ts';
import { ApiError } from '../../src/core/errors.ts';
import { EventHub } from '../../src/core/events.ts';
import { Progress } from '../../src/core/progress/progress.ts';
import { PARTS_LIMIT, WorkBoard } from '../../src/core/progress/work-board.ts';
import { askWords, workTools } from '../../src/core/progress/work-tools.ts';
import { Drawer } from '../../src/core/teamwork/drawer.ts';
import { Teamwork, type TeamMember } from '../../src/core/teamwork/teamwork.ts';
import type { WorkColumn, WorkRow } from '../../src/shared/work-list.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { removeFolder } from './helpers.ts';

// The work board.

const STAMP = '2026-12-20T00:00:00.000Z';

describe('the work board', () => {
  const members: TeamMember[] = [
    { id: 'm_code', project_id: 'prj_a', name: '程式', role_id: 'engineer' },
    { id: 'm_art', project_id: 'prj_a', name: '美術', role_id: 'artist' },
    { id: 'm_test', project_id: 'prj_a', name: '測試', role_id: 'tester' },
  ];
  const asked: Array<{ memberId: string; id: string }> = [];
  let dir: string;
  let file: string;
  let db: DatabaseSync;
  let team: Teamwork;
  let drawer: Drawer;
  let board: WorkBoard;
  let progress: Progress;
  let terminal: Record<string, string[]>;
  let at: number;
  let noTools: string | null;

  /** Everything built again on the file, as after LUDYN was closed and opened. */
  const open = () => {
    db = openDatabase(file);
    const events = new EventHub();
    const clock = () => (at += 1000);
    team = new Teamwork({
      db,
      events,
      clock,
      member: (id) => members.find((member) => member.id === id),
      membersOf: () => members,
      membersNamed: (name) => members.filter((member) => member.name === name),
      roleTitle: (roleId) => roleId,
      canReceive: () => true,
      deliver: (id, text) => void terminal[id]!.push(text),
      defaultStaminaMs: () => null,
      pictures: { profileFolder: path.join(dir, 'profile'), projectFolder: () => dir, languageOf: () => 'zh-TW' },
      questEnded: () => {},
    });
    drawer = new Drawer({ db, events, clock, member: (id) => members.find((one) => one.id === id), projectExists: () => true, memberNamed: () => undefined, projectNamed: () => undefined });
    progress = new Progress({ db, doc: () => ({ hasDoc: true, problem: null, chapters: [{ chapterId: 'c_shop', title: '商店', state: 'ready', openItems: 0, redraftWaiting: false }] }), deletedTitle: () => undefined, asking: () => [], connected: () => false });
    board = new WorkBoard({
      db,
      clock,
      quests: (projectId) => progress.quests(projectId),
      chapters: () => ({ quests: new Map(), notes: new Map() }),
      member: (id) => members.find((one) => one.id === id),
      membersOf: () => members,
      connected: () => false,
      teamwork: team,
      takeNote: (id) => drawer.toBoard(id),
      noteBecame: (noteId, questId) => drawer.cardBecame(noteId, questId),
      toolsMissing: () => noTools,
      ask: (memberId, work) => void asked.push({ memberId, id: work.id }),
      suggest: (_projectId, title) => (title.includes('圖') ? { memberId: 'm_art', missing: null } : { memberId: null, missing: '音效師' }),
      publish: () => {},
    });
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-board-'));
    file = path.join(dir, 'studio.sqlite');
    at = Date.parse(STAMP);
    noTools = null;
    asked.length = 0;
    terminal = { m_code: [], m_art: [], m_test: [] };
    open();
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'a', dir, dir, STAMP, STAMP);
    members.forEach((member, position) =>
      db.prepare('INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(member.id, member.project_id, member.role_id, 'claude-code', member.name, position, STAMP, STAMP),
    );
    makePicture(dir, 'proof.png');
  });
  afterEach(() => {
    db.close();
    removeFolder(dir);
  });

  const add = (title: string, over: Record<string, unknown> = {}) => board.add('prj_a', { titles: [title], ...over }).ids[0]!;
  const row = (id: string): WorkRow => board.rows('prj_a').find((one) => one.id === id)!;
  const titles = (column: WorkColumn) => board.rows('prj_a').filter((one) => one.column === column && one.parentId === null).map((one) => one.title);
  const give = (id: string, memberId = 'm_code', over: Record<string, unknown> = {}) => board.handOut('prj_a', { items: [{ id, memberId, ...over }] });
  const turnIn = (id: string) => assert.equal((team.handOver(row(id).quest!.by!.memberId!, { quest_id: row(id).quest!.questId, kind: 'done', note: '做好了', files: ['proof.png'] }) as { result: string }).result, 'on_boss_desk');
  const accept = (id: string) => team.accept(row(id).quest!.deskItemId!);
  const refused = (work: () => unknown, code: string) => assert.throws(work, (error: unknown) => error instanceof ApiError && error.code === code);

  test('1, 10: written, lined up, handed out, turned in, taken in: one card all the way, and the same after opening again', () => {
    const id = add('門會開', { about: '按 E 打開。' });
    assert.deepEqual([row(id).column, row(id).state], ['wanted', 'ready']);
    board.change(id, { place: 'linedUp', mine: false });
    assert.equal(row(id).column, 'linedUp');
    give(id, 'm_code', { title: '門會開', text: '按 E 打開。慢一點。' });
    assert.equal(terminal['m_code']!.length, 1);
    assert.match(terminal['m_code']![0]!, /慢一點/);
    assert.deepEqual([row(id).column, row(id).state, row(id).quest!.holder!.name], ['underWay', 'inHand', '程式']);
    turnIn(id);
    assert.deepEqual([row(id).column, row(id).state, row(id).quest!.by!.name], ['toCheck', 'yours', '程式']);
    team.sendBack(row(id).quest!.deskItemId!, { text: '太慢' });
    assert.deepEqual([row(id).column, row(id).state, row(id).quest!.sentBackNote], ['underWay', 'inHand', '太慢'], 'with nothing else in hand it is being done again at once');
    turnIn(id);
    accept(id);
    assert.deepEqual([row(id).column, row(id).quest!.by!.name], ['done', '程式']);
    assert.equal(board.rows('prj_a').length, 1);
    const before = board.of('prj_a');
    db.close();
    open();
    assert.deepEqual(board.of('prj_a'), before);
  });

  test('2, 6: nothing starts by a change of the card, and a member\'s card is not done by the user\'s word', () => {
    const id = add('門會開');
    board.change(id, { memberId: 'm_code' });
    board.change(id, { place: 'linedUp' });
    assert.deepEqual(terminal, { m_code: [], m_art: [], m_test: [] });
    assert.equal(progress.of('prj_a').counted.total, 0);
    give(id);
    refused(() => board.change(id, { done: true }), 'work_done_by_member');
    refused(() => board.change(id, { place: 'wanted' }), 'work_handed_out');
    refused(() => board.change(id, { mine: true }), 'work_handed_out');
    refused(() => board.remove(id), 'work_is_quest');
    refused(() => give(id, 'm_art'), 'work_handed_out');
    assert.equal(row(id).column, 'underWay');
  });

  test('the user does one themselves: under way, done, and back again', () => {
    const id = add('想名字');
    board.change(id, { mine: true });
    assert.deepEqual([row(id).column, row(id).state], ['underWay', 'mine']);
    board.change(id, { done: true });
    assert.equal(row(id).column, 'done');
    board.change(id, { mine: true });
    assert.equal(row(id).column, 'underWay');
    board.change(id, { place: 'wanted', mine: false });
    assert.deepEqual([row(id).column, row(id).state], ['wanted', 'ready']);
  });

  test('3: one waits for another until that one is taken in; then it is in what to do next', () => {
    const a = add('存檔格式'), b = add('三個存檔欄位'), c = add('存檔檢查');
    board.setWaits(b, { on: [a] });
    board.setWaits(c, { on: [b] });
    assert.deepEqual([row(b).state, row(b).waitsOpen.map((one) => one.title), row(a).holdsUp.map((one) => one.title)], ['heldUp', ['存檔格式'], ['三個存檔欄位', '存檔檢查']]);
    assert.deepEqual(board.freed('prj_a'), []);
    give(a);
    turnIn(a);
    assert.equal(row(b).state, 'heldUp');
    accept(a);
    assert.equal(row(b).state, 'ready');
    assert.deepEqual(board.freed('prj_a').map((one) => one.id), [b]);
    assert.deepEqual(row(a).holdsUp, []);
    // Held up is said, not locked.
    give(c);
    assert.equal(row(c).column, 'underWay');
  });

  test('4: a circle is refused with the cards it goes through, also through the parts of a card', () => {
    const a = add('甲'), b = add('乙'), c = add('丙');
    board.setWaits(a, { on: [b] });
    board.setWaits(b, { on: [c] });
    assert.throws(
      () => board.setWaits(c, { on: [a] }),
      (error: unknown) => error instanceof ApiError && error.code === 'work_wait_circle' && error.details!['steps'] === '丙 → 甲 → 乙 → 丙',
    );
    board.setWaits(a, { on: [] });
    board.setWaits(b, { on: [a] });
    const part = add('甲的小項', { parentId: a });
    assert.throws(
      () => board.setWaits(part, { on: [b] }),
      (error: unknown) => error instanceof ApiError && error.code === 'work_wait_circle' && error.details!['steps'] === '甲的小項 → 乙 → 甲 → 甲的小項',
    );
    refused(() => board.setWaits(a, { on: [part] }), 'work_wait_own');
    refused(() => board.setWaits(part, { on: [a] }), 'work_wait_own');
    refused(() => board.setWaits(a, { on: [a] }), 'work_wait_own');
    // Put under another card later, it is looked at as well.
    const d = add('丁');
    board.setWaits(d, { on: [b] });
    refused(() => board.change(d, { parentId: a }), 'work_wait_circle');
    refused(() => board.add('prj_a', { titles: ['更小'], parentId: part }), 'work_two_levels');
    assert.equal(row(d).parentId, null);
  });

  test('5: a card with three parts for three members is done once all three are taken in', () => {
    const whole = add('商店能買東西');
    const { ids } = board.add('prj_a', { titles: ['價錢', '圖示', '流程'], parentId: whole });
    board.handOut('prj_a', { items: ids.map((id, index) => ({ id, memberId: members[index]!.id })) });
    assert.deepEqual(row(whole).children.map((one) => [one.title, one.quest!.holder!.name]), [['價錢', '程式'], ['圖示', '美術'], ['流程', '測試']]);
    assert.equal(row(whole).column, 'underWay');
    for (const id of ids) {
      assert.notEqual(row(whole).column, 'done');
      turnIn(id);
      accept(id);
    }
    assert.deepEqual([row(whole).column, row(whole).childrenDone], ['done', 3]);
    // One more to do opens it again.
    add('音效', { parentId: whole });
    assert.equal(row(whole).column, 'underWay');
  });

  test('in line behind what the member has: which place each has, and "do this first" goes before them', () => {
    const [a, b, c, d] = [add('甲'), add('乙'), add('丙'), add('丁')];
    for (const id of [a, b, c]) give(id);
    assert.deepEqual([a, b, c].map((id) => [row(id).state, row(id).quest!.nth]), [['inHand', undefined], ['inLine', 1], ['inLine', 2]]);
    give(d, 'm_code', { first: true });
    assert.deepEqual([d, b, c].map((id) => row(id).quest!.nth), [1, 2, 3]);
    assert.ok(!terminal['m_code']!.join('\n').includes('丁'), 'what is in hand is not broken off');
    // Sent back it goes before them all, and takes no place in the count.
    turnIn(a);
    team.sendBack(row(a).quest!.deskItemId!, { text: '再改' });
    assert.deepEqual([row(a).state, row(a).quest!.sentBackNote, row(d).quest!.nth, row(b).quest!.nth], ['inHand', '再改', 1, 2], 'his hands were empty: it is being done again');
    // With something else in hand it waits, first of all, and only then is it "sent back".
    turnIn(a);
    team.pump('m_code');
    assert.equal(row(d).state, 'inHand');
    team.sendBack(row(a).quest!.deskItemId!, { text: '還是不對' });
    assert.deepEqual([row(a).state, row(a).quest!.nth, row(b).quest!.nth, row(d).quest!.sentBackNote], ['sentBack', undefined, 1, null]);
  });

  test('a quest moved to somebody with "do this first" goes before what already waits there', () => {
    const [a, b, c] = [add('甲'), add('乙'), add('丙')];
    give(c, 'm_art');
    for (const id of [a, b]) give(id);
    team.move(row(c).quest!.questId, { memberId: 'm_code', first: true });
    assert.deepEqual([row(c).quest!.nth, row(b).quest!.nth], [1, 2]);
  });

  test('several at once: all are looked at before the first is sent', () => {
    const a = add('甲'), b = add('乙');
    give(b);
    const before = terminal['m_art']!.length;
    refused(() => board.handOut('prj_a', { items: [{ id: a, memberId: 'm_art' }, { id: b, memberId: 'm_art' }] }), 'work_handed_out');
    assert.equal(terminal['m_art']!.length, before);
    refused(() => board.handOut('prj_a', { items: [{ id: a, memberId: 'boss' }] }), 'member_not_found');
    assert.equal(row(a).quest, null);
  });

  test('7: a proposal changes nothing until it is put in, and nothing is sent by that either', () => {
    const whole = add('商店能買東西');
    const tools = workTools({ board, dispatch: null!, projectOf: () => 'prj_a' });
    const propose = (args: Record<string, unknown>, memberId = 'm_code') => tools[1]!.run(memberId, args);
    refused(() => propose({ parts: [{ title: '價錢' }] }), 'work_not_asked');
    noTools = 'off';
    refused(() => board.askProposal(whole, { memberId: 'm_code' }), 'work_cannot_propose');
    noTools = null;
    board.askProposal(whole, { memberId: 'm_code' });
    assert.deepEqual(asked, [{ memberId: 'm_code', id: whole }]);
    assert.equal(board.of('prj_a').proposals[0]!.state, 'working');
    refused(() => propose({ parts: [{ title: '價錢' }] }, 'm_art'), 'work_not_asked');
    for (const parts of [[], [{ title: '' }], [{ title: '甲', waits_for: [1] }], [{ title: '甲', waits_for: [3] }], [{ title: '甲', waits_for: [2] }, { title: '乙', waits_for: [1] }], Array.from({ length: PARTS_LIMIT + 1 }, () => ({ title: '甲' }))]) {
      assert.throws(() => propose({ parts }), ApiError);
    }
    propose({ work_id: whole, parts: [{ title: '價錢', member: '測試' }, { title: '商品的圖', member: '不在的人', waits_for: [1] }, { title: '買東西的聲音', waits_for: [2, 1] }] });
    const proposal = board.of('prj_a').proposals[0]!;
    assert.deepEqual(proposal.parts.map((one) => [one.title, one.memberId, one.missing, one.waits]), [['價錢', 'm_test', null, []], ['商品的圖', 'm_art', null, ['p1']], ['買東西的聲音', null, '音效師', ['p2', 'p1']]]);
    assert.equal(board.rows('prj_a').length, 1);
    refused(() => propose({ parts: [{ title: '再一次' }] }), 'work_not_asked');

    // The user takes one out and names another: what waited for it waits no more.
    board.changeProposal(proposal.id, { parts: [{ ...proposal.parts[0]!, title: '價錢表' }, { ...proposal.parts[2]!, memberId: 'm_code' }] });
    board.putIn(proposal.id);
    assert.deepEqual(row(whole).children.map((one) => [one.title, one.memberId, one.waitsOn.map((each) => each.title)]), [['價錢表', 'm_test', []], ['買東西的聲音', 'm_code', ['價錢表']]]);
    assert.deepEqual(board.of('prj_a').proposals, []);
    assert.deepEqual(terminal, { m_code: [], m_art: [], m_test: [] });

    board.askProposal(whole, { memberId: 'm_art' });
    board.dropProposal(board.of('prj_a').proposals[0]!.id);
    assert.deepEqual(board.of('prj_a').proposals, []);
  });

  test('8: what a member splits up is in its card, also when that card is a part itself', () => {
    team.setLine('m_code', 'm_art', 'direct');
    team.setLine('m_code', 'm_test', 'direct');
    const whole = add('城門'), part = add('門', { parentId: whole });
    give(part);
    const split = team.splitUp('m_code', { quest_id: row(part).quest!.questId, parts: [{ to: '美術', title: '門的圖', note: '畫門' }, { to: '測試', title: '走一遍', note: '走走看' }] });
    assert.ok('parts' in split, JSON.stringify(split));
    assert.deepEqual(row(part).children.map((one) => one.title), ['門的圖', '走一遍']);
    assert.deepEqual([row(whole).column, row(whole).children.length], ['underWay', 1]);
    const inner = row(part).children[0]!.id;
    refused(() => board.takeBack(inner, { place: 'linedUp' }), 'work_bound');
    refused(() => board.change(inner, { parentId: whole }), 'work_bound');
    refused(() => board.takeBack(part, { place: 'linedUp' }), 'work_handed_out');
  });

  test('taken back: the quest ends, the member is told, and the same card stands in front with its waits', () => {
    const a = add('甲', { about: '原本的說明' }), b = add('乙');
    board.setWaits(b, { on: [a] });
    give(a);
    const questId = row(a).quest!.questId;
    board.takeBack(a, { place: 'linedUp', reason: '先做別的' });
    assert.match(terminal['m_code']!.at(-1)!, /不做了.*先做別的/s);
    assert.ok(team.get(questId).droppedAt);
    assert.deepEqual([row(a).column, row(a).quest, row(a).memberId, row(a).about, row(b).waitsOpen.map((one) => one.id)], ['linedUp', null, 'm_code', '原本的說明', [a]]);
    assert.equal(titles('linedUp')[0], '甲');
    refused(() => board.takeBack(a, { place: 'wanted' }), 'work_handed_out');

    // A quest that was never written here keeps its card as well, and can go out again.
    const other = team.assign('m_art', { title: '丙', text: '畫圖' }).id;
    board.takeBack(other, { place: 'wanted' });
    assert.deepEqual([row(other).column, row(other).title, row(other).about, row(other).memberId], ['wanted', '丙', '畫圖', 'm_art']);
    give(other, 'm_test');
    assert.deepEqual([row(other).quest!.holder!.name, board.rows('prj_a').length], ['測試', 3]);
  });

  test('a quest dropped in the quest log leaves the board, and what waited for it is free', () => {
    const b = add('乙');
    const quest = team.assign('m_code', { title: '甲', text: '' }).id;
    board.setWaits(b, { on: [quest] });
    assert.equal(row(b).state, 'heldUp');
    team.drop(quest, {});
    assert.deepEqual([board.rows('prj_a').length, row(b).state], [1, 'ready']);
  });

  test('a quest nobody has stands in lined up, and goes out with what the user wrote for it', () => {
    const quest = team.keepForUser('prj_a', '自己的差事', '看一下').id;
    assert.deepEqual([row(quest).column, row(quest).state], ['linedUp', 'ready']);
    board.change(quest, { mine: true });
    assert.equal(row(quest).state, 'mine');
    give(quest, 'm_code', { title: '給程式的差事', text: '照這樣看' });
    assert.match(terminal['m_code']![0]!, /照這樣看/);
    assert.deepEqual([row(quest).title, row(quest).state], ['給程式的差事', 'inHand']);
  });

  test('the user\'s order is kept; what comes into a column is on top of it', () => {
    const { ids } = board.add('prj_a', { titles: ['一', '二', '三'] });
    board.change(ids[2]!, { before: ids[0] });
    assert.deepEqual(titles('wanted'), ['三', '一', '二']);
    const quests = ['甲', '乙', '丙'].map((title) => team.assign('m_code', { title, text: '' }).id);
    assert.deepEqual(titles('underWay'), ['丙', '乙', '甲']);
    board.change(quests[0]!, { before: quests[2] });
    assert.deepEqual(titles('underWay'), ['甲', '丙', '乙']);
    give(ids[1]!);
    assert.deepEqual(titles('underWay'), ['二', '甲', '丙', '乙']);
    assert.deepEqual(titles('wanted'), ['三', '一']);
    turnIn(quests[1]!);
    turnIn(quests[0]!);
    assert.deepEqual(titles('toCheck'), ['甲', '乙']);
    add('四');
    assert.deepEqual(titles('wanted'), ['四', '三', '一']);
    // Ticking a part does not move it among the others.
    const parts = board.add('prj_a', { titles: ['子一', '子二', '子三'], parentId: ids[0] }).ids;
    board.change(parts[1]!, { done: true });
    assert.deepEqual(row(ids[0]!).children.map((one) => one.title), ['子一', '子二', '子三']);
  });

  test('removed: what waited for it is free and its parts stay', () => {
    const a = add('甲'), b = add('乙'), part = add('小項', { parentId: a });
    board.setWaits(b, { on: [a] });
    board.remove(a);
    assert.deepEqual([row(b).state, row(part).parentId, board.rows('prj_a').length], ['ready', null, 2]);
    refused(() => board.remove(a), 'work_not_found');
  });

  test('a note from the drawer: out of the drawer, its chapter counts it, and then the quest', () => {
    const note = drawer.dropByUser({ text: '商店\n要能買東西', projectId: 'prj_a' });
    db.prepare("INSERT INTO design_links (id, project_id, chapter_id, passage, passage_hash, revision, drawer_note_id, created_at) VALUES ('dl_1', 'prj_a', 'c_shop', '', '', 1, ?, ?)").run(note.id, STAMP);
    const shop = () => progress.of('prj_a').chapters[0]!;
    assert.deepEqual([shop().inDrawer, shop().onBoard], [1, 0]);
    const id = add('商店', { about: note.text, noteId: note.id });
    assert.deepEqual([drawer.list().length, shop().inDrawer, shop().onBoard], [0, 0, 1]);
    refused(() => add('商店', { noteId: note.id }), 'note_not_found');
    give(id);
    assert.deepEqual([shop().quests.map((one) => one.title), shop().onBoard], [['商店'], 0]);
  });

  test('12: an earlier database keeps every quest and the same numbers', () => {
    const older = path.join(dir, 'older.sqlite');
    const before = openDatabase(older, migrations.filter((one) => one.version < 123));
    before.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'a', dir, dir, STAMP, STAMP);
    const put = before.prepare('INSERT INTO quests (id, project_id, title, origin, held_since, created_at, accepted_at, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (let n = 0; n < 12; n += 1) put.run(`qst_${n}`, 'prj_a', `差事 ${n}`, 'assigned', STAMP, STAMP, n % 3 === 0 ? STAMP : null, n);
    const quests = before.prepare('SELECT * FROM quests ORDER BY sequence').all();
    migrate(before, migrations);
    assert.deepEqual(before.prepare('SELECT * FROM quests ORDER BY sequence').all(), quests);
    for (const table of ['work_items', 'work_waits', 'work_proposals']) assert.equal((before.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, 0);
    before.close();
  });

  test('what a member reads: the open cards first, at most 100, and who has them', () => {
    const a = add('甲', { memberId: 'm_art' }), b = add('乙');
    board.setWaits(a, { on: [b] });
    give(b);
    const read = workTools({ board, dispatch: null!, projectOf: () => 'prj_a' })[0]!.run('m_code', {}) as ReturnType<WorkBoard['forMember']>;
    assert.deepEqual((read.items as Array<Record<string, unknown>>).map(({ title, column, who, meant_for, waits_for, holds_up }) => ({ title, column, who, meant_for, waits_for, holds_up })), [
      { title: '乙', column: 'under_way', who: '程式', meant_for: undefined, waits_for: undefined, holds_up: 1 },
      { title: '甲', column: 'wanted', who: undefined, meant_for: '美術', waits_for: ['乙'], holds_up: undefined },
    ]);
    board.add('prj_a', { titles: Array.from({ length: 100 }, (_, n) => `第 ${n} 件`) });
    const many = board.forMember('prj_a');
    assert.deepEqual([many.items.length, many.left_out, many.items[0]!.title], [100, 2, '乙']);
    refused(() => workTools({ board, dispatch: null!, projectOf: () => undefined })[0]!.run('m_code', {}), 'project_not_found');
  });

  test('the asking names the card and what is there already', () => {
    const words = askWords('zh-TW', { id: 'wrk_1', title: '商店 $& 能買', about: '', parts: ['價錢', '圖示'] });
    assert.match(words, /「商店 \$& 能買」（work_id：wrk_1）/);
    assert.match(words, /價錢、圖示/);
    assert.doesNotMatch(words, /說明：/);
  });

  test('speed: 11: 200 cards and 50 waits are read in well under a second', () => {
    const { ids } = board.add('prj_a', { titles: Array.from({ length: 100 }, (_, n) => `項目 ${n}`) });
    board.add('prj_a', { titles: Array.from({ length: 40 }, (_, n) => `小項 ${n}`), parentId: ids[0] });
    for (let n = 0; n < 60; n += 1) team.assign(members[n % 3]!.id, { title: `差事 ${n}`, text: '做' });
    for (let n = 1; n <= 50; n += 1) board.setWaits(ids[n]!, { on: [ids[n + 1]!] });
    board.change(ids[60]!, { before: ids[70] });
    const start = performance.now();
    const list = board.of('prj_a');
    const took = performance.now() - start;
    console.log(`200 cards read in ${took.toFixed(1)} ms`);
    assert.deepEqual([list.records.length, list.waits.length], [200, 50]);
    assert.ok(took < 300, `${took} ms`);
  });
});

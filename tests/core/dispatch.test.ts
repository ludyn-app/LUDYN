import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { migrate } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { openDatabase } from '../../src/core/db/database.ts';
import { Dispatch, folderOf, overlap, REACH_MS } from '../../src/core/dispatch/dispatch.ts';
import { ApiError } from '../../src/core/errors.ts';
import { EventHub } from '../../src/core/events.ts';
import { Progress } from '../../src/core/progress/progress.ts';
import { WorkBoard } from '../../src/core/progress/work-board.ts';
import { Teamwork, type TeamMember } from '../../src/core/teamwork/teamwork.ts';
import { runNeeds, type RunDid, type WorkRow, type WorkRun, type WorkRunItem } from '../../src/shared/work-list.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { removeFolder } from './helpers.ts';

// Work handed out by role on its own: the plan, who gets what, tests, and everything that stops it.

const STAMP = '2026-12-23T00:00:00.000Z';
const ROLES = ['producer', 'designer', 'engineer', 'artist', 'balancer', 'tester', 'assistant', 'custom'];
const TITLES: Record<string, string> = { producer: '製作', designer: '企劃', engineer: '程式', artist: '美術', balancer: '數值', tester: '測試', assistant: '助理', custom: '自訂' };

describe('work handed out by role', () => {
  let members: TeamMember[];
  let dir: string;
  let file: string;
  let db: DatabaseSync;
  let team: Teamwork;
  let board: WorkBoard;
  let dispatch: Dispatch;
  let terminal: Record<string, string[]>;
  let at: number;
  let settings: Record<string, string>;
  let running: Set<string>;
  let inTurn: Set<string>;
  let ended: Record<string, string>;
  let settled: string[];
  let started: string[];
  let told: RunDid[];
  let asking: string[];
  let theirs: Array<{ paths: string[]; exclusive: boolean }>;
  let reaches: boolean;
  let cannot: Set<string>;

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
      roleTitle: (roleId) => TITLES[roleId] ?? roleId,
      canReceive: () => reaches,
      deliver: (id, text) => void (terminal[id] ??= []).push(text),
      defaultStaminaMs: () => null,
      pictures: { profileFolder: path.join(dir, 'profile'), projectFolder: () => dir, languageOf: () => 'zh-TW' },
      questEnded: () => {},
    });
    const progress = new Progress({ db, doc: () => ({ hasDoc: true, problem: null, chapters: [] }), deletedTitle: () => undefined, asking: () => [], connected: () => false });
    board = new WorkBoard({
      db,
      clock,
      quests: (projectId) => progress.quests(projectId),
      chapters: () => ({ quests: new Map(), notes: new Map() }),
      member: (id) => members.find((one) => one.id === id),
      membersOf: () => members,
      connected: () => false,
      teamwork: team,
      takeNote: () => {},
      noteBecame: () => {},
      toolsMissing: (id) => (cannot.has(id) ? 'off' : null),
      ask: () => {},
      suggest: () => ({ memberId: null, missing: null }),
      publish: () => {},
    });
    dispatch = new Dispatch({
      db,
      board,
      teamwork: team,
      clock,
      membersOf: () => members as Array<TeamMember & { project_id: string }>,
      canTakeParts: (id) => !cannot.has(id),
      presetOf: (roleId) => (roleId === 'rol_mine' ? 'engineer' : ROLES.includes(roleId) ? roleId : null),
      roles: () => ROLES.map((id) => ({ id, titles: { 'zh-TW': TITLES[id]!, en: id } })),
      languageOf: () => 'zh-TW',
      language: () => 'zh-TW',
      setting: (key) => settings[key]!,
      running: (id) => running.has(id),
      inTurn: (id) => inTurn.has(id),
      turnEndedAt: (id) => ended[id] ?? null,
      start: (id) => void (started.push(id), running.add(id)),
      asking: () => asking.map((memberId) => ({ memberId })),
      teammatesOn: () => theirs,
      changed: () => {},
      settled: (_projectId, runId) => void settled.push(runId),
      tell: (_projectId, run) => void told.push(run.what),
    });
  };
  const person = (id: string, name: string, role_id: string) => {
    members.push({ id, project_id: 'prj_a', name, role_id });
    db.prepare('INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, 'prj_a', role_id, 'claude-code', name, members.length, STAMP, STAMP);
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-dispatch-'));
    file = path.join(dir, 'studio.sqlite');
    at = Date.parse(STAMP);
    members = [];
    settings = { 'dispatch.mode': 'plan', 'dispatch.atOnce': '3', 'dispatch.minutesEach': '30' };
    running = new Set();
    [inTurn, ended, settled] = [new Set(), {}, []];
    [terminal, started, told, asking, theirs, reaches, cannot] = [{}, [], [], [], [], true, new Set()];
    const first = openDatabase(file);
    migrate(first, migrations);
    first.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(STAMP);
    first.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'a', dir, dir, STAMP, STAMP);
    first.close();
    open();
    person('m_prod', '朔真', 'producer');
    person('m_plan', '企一', 'designer');
    person('m_code', '栩行', 'engineer');
    person('m_test', '千螢', 'tester');
    makePicture(dir, 'proof.png');
  });
  afterEach(() => {
    db.close();
    removeFolder(dir);
  });

  const big = (title = '商店') => board.add('prj_a', { titles: [title], about: '玩家可以買道具。' }).ids[0]!;
  const run = (workId?: string): WorkRun => {
    const all = dispatch.runs('prj_a');
    return workId ? all.find((one) => one.workId === workId)! : all[0]!;
  };
  const row = (id: string): WorkRow => board.rows('prj_a').find((one) => one.id === id)!;
  const idOf = (title: string) => board.rows('prj_a').find((one) => one.title === title)!.id;
  const item = (title: string): WorkRunItem => run().items.find((one) => one.workId === idOf(title))!;
  const states = () => Object.fromEntries(run().items.map((one) => [row(one.workId)?.title ?? '(gone)', one.state]));
  const did = () => run().log.map((one) => one.what);
  const refused = (work: () => unknown, code: string) => assert.throws(work, (error: unknown) => error instanceof ApiError && error.code === code);
  const last = (memberId: string) => terminal[memberId]!.at(-1)!;

  const PARTS = [
    { title: '寫商店規則', role: 'designer', accept: '規則寫明價格怎麼算。' },
    { title: '做商店', role: 'engineer', accept: '按 E 開商店，買了會扣錢。', folders: ['src/shop'], waits_for: [1] },
    { title: '調價格', role: 'balancer', accept: '前十分鐘買得起一把劍。', waits_for: [2] },
  ];
  const TWO = PARTS.slice(0, 2);
  const begin = (parts: unknown[] = TWO, workId = big()) => {
    const { runId } = dispatch.begin(workId);
    board.propose('m_prod', { work_id: workId, parts });
    return runId;
  };
  const go = (parts: unknown[] = TWO) => {
    const runId = begin(parts);
    if (run().state === 'plan') dispatch.yes(runId);
    return runId;
  };
  const turnIn = (title: string, note = '做好了') => {
    const { quest } = row(idOf(title));
    const answer = team.handOver(quest!.holder!.memberId!, { quest_id: quest!.questId, kind: 'done', note, files: ['proof.png'] }) as { result: string };
    dispatch.tick();
    return answer.result;
  };
  const testResult = (result: 'passed' | 'failed', note = '照步驟操作過') => {
    const said = dispatch.testResult('m_test', { result, note });
    dispatch.tick();
    return said.result;
  };

  test('looked at once: three parts go one after another by themselves, one that fails goes back, and the report comes to the user', () => {
    const workId = big();
    dispatch.begin(workId);
    assert.deepEqual(started, ['m_prod']);
    assert.match(last('m_prod'), /商店.*work_propose/s);
    assert.match(last('m_prod'), /企劃 designer/);
    assert.equal(run().state, 'planning');
    board.propose('m_prod', { work_id: workId, parts: TWO });
    assert.equal(run().state, 'plan');
    assert.equal(runNeeds(run()), 'plan');
    assert.deepEqual(told, ['planned']);
    assert.equal(board.rows('prj_a').length, 1, 'nothing stands on the board before the yes');
    assert.deepEqual(terminal['m_plan'], undefined);

    dispatch.yes(run().id);
    assert.equal(run().limitMinutes, 60);
    assert.deepEqual(states(), { 寫商店規則: 'handed', 做商店: 'waiting' });
    assert.match(last('m_plan'), /LUDYN 依計畫交辦.*驗收條件：規則寫明價格怎麼算。/s);
    assert.equal(turnIn('寫商店規則', '價格＝等級乘十'), 'delivered');
    // The first does not need a test: taken in, and the next goes with what was said.
    assert.deepEqual(states(), { 寫商店規則: 'done', 做商店: 'handed' });
    assert.match(last('m_code'), /價格＝等級乘十/);
    assert.match(last('m_code'), /只改這些資料夾：src\/shop/);
    assert.equal(team.desk().length, 0, 'nothing came to the user');

    turnIn('做商店');
    assert.deepEqual(states(), { 寫商店規則: 'done', 做商店: 'testing', '驗收：做商店': 'handed' });
    assert.equal(row(idOf('做商店')).state, 'testing');
    assert.deepEqual(row(workId).children.map((one) => one.title), ['寫商店規則', '做商店', '驗收：做商店'], 'in the order of the plan, a test under what it tests');
    assert.match(last('m_test'), /請驗收「做商店」.*按 E 開商店/s);
    assert.equal(testResult('failed', '按 E 沒有反應'), 'sent_back');
    assert.deepEqual(states(), { 寫商店規則: 'done', 做商店: 'handed', '驗收：做商店': 'parked' });
    assert.equal(row(idOf('驗收：做商店')).state, 'waitsFix');
    assert.match(last('m_code'), /測試沒過（第 1 次）.*按 E 沒有反應/s);
    turnIn('做商店', '改好了');
    assert.match(last('m_test'), /第 2 次.*按 E 開商店/s);
    assert.equal(run().items.length, 3, 'the same check is used again');
    assert.equal(testResult('passed'), 'taken_in');

    assert.equal(run().state, 'wrapUp');
    assert.match(last('m_prod'), /「寫商店規則」（企一）：有交件和圖，由 LUDYN 收下\n- 「做商店」（栩行）：測試通過後由 LUDYN 收下，退回過 1 次/);
    assert.equal(turnIn('總結：商店'), 'on_boss_desk');
    const waived = (db.prepare("SELECT actor, actor_name, note FROM stamps WHERE kind = 'picture-waived'").all() as Array<Record<string, string>>).map((one) => [one['actor'], one['actor_name'], one['note']]);
    assert.deepEqual(waived, [['system', 'LUDYN', '總結是文字，沒有圖']], 'the report needs no picture: LUDYN let it, not the user');
    assert.equal(run().state, 'toCheck');
    assert.equal(runNeeds(run()), 'check');
    team.accept(team.desk()[0]!.id);
    dispatch.tick();
    assert.equal(run().state, 'done');
    assert.equal(row(workId).state, 'done');
    assert.deepEqual(did(), ['planned', 'started', 'handed', 'handedIn', 'taken', 'handed', 'handedIn', 'handed', 'failed', 'returned', 'handedIn', 'handed', 'tested', 'taken', 'handed', 'taken', 'done']);
    const handed = run().log.filter((one) => one.what === 'handed')[1]!;
    assert.deepEqual({ name: handed.memberName, ...handed.why }, { name: '栩行', role: 'engineer', only: true, hands: 0, after: ['寫商店規則'] });
  });

  test('while the plan is made: the producer that asks, or whose turn ended without a plan, is said to; at work again, no more', () => {
    ended['m_prod'] = STAMP;
    const workId = big();
    reaches = false;
    dispatch.begin(workId);
    assert.equal(run().producerHalt, null, 'the turn before does not count, and the ask has not gone in yet');
    reaches = true;
    team.pumpAll();
    assert.equal(run().producerHalt, null);
    inTurn.add('m_prod');
    asking = ['m_prod'];
    assert.equal(run().producerHalt, 'asking');
    asking = [];
    assert.equal(run().producerHalt, null);
    inTurn.clear();
    ended['m_prod'] = new Date(at + 1000).toISOString();
    assert.equal(run().producerHalt, 'stopped');
    inTurn.add('m_prod');
    assert.equal(run().producerHalt, null);
    board.propose('m_prod', { work_id: workId, parts: TWO });
    inTurn.clear();
    assert.equal(run().producerHalt, null, 'only while there is no plan');
  });

  test('what the user was told is over once they agreed, put it away or went on', () => {
    const first = begin();
    assert.deepEqual([told, settled], [['planned'], []]);
    dispatch.yes(first);
    assert.deepEqual(settled, [first]);
    dispatch.pause(first);
    dispatch.goOn(first);
    assert.deepEqual(settled, [first, first]);
    dispatch.stop(first);
    assert.equal(settled.length, 3);
  });

  test('the trail never says the user handed it out or took it in', () => {
    go();
    const { questId } = row(idOf('寫商店規則')).quest!;
    turnIn('寫商店規則');
    const actors = (db.prepare("SELECT kind, actor, via FROM stamps WHERE quest_id = ? AND kind IN ('assigned', 'accepted') ORDER BY sequence").all(questId) as Array<{ kind: string; actor: string }>).map((one) => `${one.kind} ${one.actor}`);
    assert.deepEqual(actors, ['assigned system', 'accepted system']);
  });

  test('straight on: starts without asking; what the producer brings from a talk is still looked at', () => {
    settings['dispatch.mode'] = 'auto';
    begin();
    assert.equal(run().state, 'running');
    assert.deepEqual(told, []);
    assert.equal(states()['寫商店規則'], 'handed');
    assert.deepEqual(dispatch.fromTalk('m_prod', { title: '結局', about: '做兩個結局', parts: [PARTS[0]] }), { parts: 1 });
    const other = run(idOf('結局'));
    assert.deepEqual([other.state, other.fromTalk], ['plan', true]);
    refused(() => dispatch.fromTalk('m_code', { title: '偷開', parts: [PARTS[0]] }), 'work_not_asked');
    // One that is refused leaves no card behind.
    refused(() => dispatch.fromTalk('m_prod', { title: '壞的', parts: [{ title: 'x', role: 'nobody', accept: 'y' }] }), 'invalid_parts');
    assert.equal(board.rows('prj_a').some((one) => one.title === '壞的'), false);
  });

  test('a role nobody has: the user is asked, the others go on, and it goes on once somebody came', () => {
    go([PARTS[0], { title: '訂初值', role: 'balancer', accept: '有表。' }]);
    assert.deepEqual(states(), { 寫商店規則: 'handed', 訂初值: 'noRole' });
    assert.equal(runNeeds(run()), 'items');
    assert.deepEqual(told, ['planned', 'noRole']);
    dispatch.tick();
    assert.deepEqual(told, ['planned', 'noRole'], 'told once');
    person('m_num', '秤月', 'balancer');
    dispatch.tick();
    assert.equal(states()['訂初值'], 'handed');
  });

  test('nobody tests here: the user looks at it themselves', () => {
    members = members.filter((one) => one.id !== 'm_test');
    go([PARTS[1]].map((one) => ({ ...one, waits_for: [] })));
    turnIn('做商店');
    assert.deepEqual(states(), { 做商店: 'testing', '驗收：做商店': 'noRole' });
    dispatch.testMyself(idOf('做商店'));
    assert.deepEqual(states(), { 做商店: 'handed' });
    assert.equal(team.desk().length, 1);
    team.accept(team.desk()[0]!.id);
    dispatch.tick();
    assert.equal(run().state, 'wrapUp');
    assert.equal(item('做商店').takenHow, 'user');
  });

  test('stop all: nothing more is handed out, not even once it is let go, until the user goes on', () => {
    const runId = go();
    team.setHoldAll(true);
    dispatch.holdAll();
    turnIn('寫商店規則');
    assert.equal(run().paused, 'hold');
    assert.equal(states()['做商店'], 'waiting');
    refused(() => dispatch.goOn(runId), 'hold_all_on');
    team.setHoldAll(false);
    dispatch.tick();
    assert.equal(states()['做商店'], 'waiting');
    dispatch.goOn(runId);
    assert.equal(states()['做商店'], 'handed');
  });

  test('LUDYN closed and opened: paused, and nothing is given twice', () => {
    const runId = go();
    turnIn('寫商店規則');
    db.close();
    open();
    dispatch.tick();
    assert.equal(run().paused, 'restart');
    turnIn('做商店');
    assert.deepEqual(states(), { 寫商店規則: 'done', 做商店: 'testing', '驗收：做商店': 'waiting' });
    dispatch.goOn(runId);
    for (let n = 0; n < 5; n++) dispatch.tick();
    assert.equal(states()['驗收：做商店'], 'handed');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM quests').get()!['n'], 3);
  });

  test('the third time it does not pass, the user is asked; giving it out again starts the count anew', () => {
    go([{ ...PARTS[1], waits_for: [] }]);
    for (const said of ['sent_back', 'sent_back', 'boss_asked']) {
      turnIn('做商店');
      assert.equal(testResult('failed'), said);
    }
    assert.deepEqual([item('做商店').state, item('做商店').stuck], ['stuck', 'failed']);
    assert.equal(team.desk().length, 1, 'the turn-in is on the desk after all');
    assert.equal(told.at(-1), 'stuck');
    person('m_two', '另一位', 'engineer');
    dispatch.again(idOf('做商店'), { memberId: 'm_two' });
    assert.deepEqual([item('做商店').state, item('做商店').memberId, item('做商店').returns], ['handed', 'm_two', 0]);
    turnIn('做商店');
    assert.equal(testResult('passed'), 'taken_in');
  });

  test('a stuck one the user takes in from the desk counts as done', () => {
    go([{ ...PARTS[1], waits_for: [] }]);
    for (let n = 0; n < 3; n++) (turnIn('做商店'), testResult('failed'));
    team.accept(team.desk()[0]!.id);
    dispatch.tick();
    assert.deepEqual([item('做商店').state, item('做商店').takenHow], ['done', 'user']);
    assert.equal(run().state, 'wrapUp');
  });

  test('at most three at once, and one that waits for the user does not count', () => {
    for (const n of [2, 3, 4]) person(`m_d${n}`, `企${n}`, 'designer');
    go([1, 2, 3, 4].map((n) => ({ title: `規則${n}`, role: 'designer', accept: '寫好。' })));
    assert.deepEqual(Object.values(states()), ['handed', 'handed', 'handed', 'waiting']);
    assert.equal(item('規則4').held, 'limit');
    asking = ['m_plan'];
    dispatch.tick();
    assert.equal(item('規則1').asking, true);
    assert.deepEqual(Object.values(states()), ['handed', 'handed', 'handed', 'handed']);
  });

  test('several of one role: the emptiest gets it, equal goes by the order; nobody gets two', () => {
    person('m_d2', '企二', 'designer');
    team.assign('m_plan', { title: '別的事', text: '' });
    go([1, 2, 3].map((n) => ({ title: `規則${n}`, role: '企劃', accept: '寫好。' })));
    assert.equal(item('規則1').memberId, 'm_d2');
    assert.equal(item('規則2').memberId, 'm_plan');
    assert.equal(item('規則3').held, 'busy');
  });

  test('a custom role counts as the one it was adjusted from; without LUDYN tools nobody is handed anything', () => {
    members.find((one) => one.id === 'm_code')!.role_id = 'rol_mine';
    go([{ ...PARTS[1], waits_for: [] }]);
    assert.equal(item('做商店').memberId, 'm_code');
    dispatch.stop(run().id);
    cannot.add('m_plan');
    const other = big('劇情');
    dispatch.yes(begin([PARTS[0]], other));
    assert.equal(run(other).items[0]!.state, 'noRole');
  });

  test('one folder, one at a time: also while it is tested, and where a teammate works', () => {
    person('m_c2', '程二', 'engineer');
    const part = (title: string, folders?: string[]) => ({ title, role: 'engineer', accept: '能跑。', ...(folders ? { folders } : {}) });
    go([part('一', ['src/shop']), part('二', ['./SRC\\shop\\ui']), part('三', ['src/map'])]);
    assert.deepEqual(Object.values(states()), ['handed', 'waiting', 'handed']);
    assert.equal(item('二').held, 'folder');
    turnIn('一');
    assert.equal(states()['二'], 'waiting');
    testResult('passed');
    assert.equal(states()['二'], 'handed');
    dispatch.stop(run().id);

    theirs = [{ paths: ['src'], exclusive: false }];
    const other = big('地圖');
    dispatch.yes(begin([part('四', ['src/map2'])], other));
    assert.equal(run(other).items[0]!.held, 'folder');
  });

  test('folders: the whole project, and names that only begin alike', () => {
    assert.equal(folderOf('.\\Src\\Shop\\'), 'src/shop');
    assert.equal(overlap(['src/shop'], ['src/shopping']), false);
    assert.equal(overlap([''], ['src/shop']), true);
    assert.equal(overlap([], ['src/shop']), false);
  });

  test('minutes: told at 80%, stopped at 100% until the user gives more', () => {
    const runId = go();
    const use = (minutes: number) => db.prepare('UPDATE quests SET stamina_used_ms = ? WHERE id = ?').run(minutes * 60_000, row(idOf('寫商店規則')).quest!.questId);
    use(48);
    dispatch.tick();
    assert.deepEqual([told.at(-1), run().paused], ['near', null]);
    use(60);
    dispatch.tick();
    assert.equal(run().paused, 'usage');
    turnIn('寫商店規則');
    assert.equal(states()['做商店'], 'waiting');
    refused(() => dispatch.goOn(runId), 'work_run_limit');
    dispatch.goOn(runId, { limitMinutes: 90 });
    assert.equal(states()['做商店'], 'handed');
  });

  test('a member that is not reached in ten minutes, one that left, and one the user took back', () => {
    reaches = false;
    go([PARTS[0]]);
    at += REACH_MS + 1000;
    dispatch.tick();
    assert.deepEqual([item('寫商店規則').state, item('寫商店規則').stuck], ['stuck', 'notReached']);
    reaches = true;
    team.pumpAll();
    dispatch.tick();
    assert.equal(states()['寫商店規則'], 'handed', 'it came after all');
    board.takeBack(idOf('寫商店規則'), { place: 'linedUp', reason: '' });
    dispatch.tick();
    assert.equal(item('寫商店規則').stuck, 'takenBack');
    dispatch.again(idOf('寫商店規則'));
    assert.equal(states()['寫商店規則'], 'handed');
    team.memberLeaving('m_plan');
    members = members.filter((one) => one.id !== 'm_plan');
    db.prepare("DELETE FROM members WHERE id = 'm_plan'").run();
    dispatch.tick();
    assert.equal(item('寫商店規則').stuck, 'gone');
  });

  test('the plan can be changed before the yes: roles, order, one left out in the middle', () => {
    const runId = begin(PARTS);
    const proposal = board.proposalOf(run().workId)!;
    const [rules, shop, price] = proposal.parts;
    assert.deepEqual(shop!.plan, { role: 'engineer', accept: '按 E 開商店，買了會扣錢。', folders: ['src/shop'], testedBy: 'tester' });
    refused(() => board.putIn(proposal.id), 'work_run_plan');
    refused(() => board.changeProposal(proposal.id, { parts: [{ ...rules, waits: ['p2'] }, shop] }), 'invalid_parts');
    board.changeProposal(proposal.id, { parts: [{ ...price, plan: { ...price!.plan, role: 'designer' } }, rules] });
    assert.deepEqual(board.proposalOf(run().workId)!.parts.map((one) => [one.title, one.plan!.role, one.waits]), [['調價格', 'designer', ['p1']], ['寫商店規則', 'designer', []]]);
    dispatch.yes(runId, { limitMinutes: 45 });
    assert.equal(run().limitMinutes, 45);
    assert.deepEqual(states(), { 調價格: 'waiting', 寫商店規則: 'handed' });
  });

  test('left out while it runs: what waited for it waits for what it waited for', () => {
    go([PARTS[0], { ...PARTS[1], waits_for: [1] }, { title: '寫教學', role: 'designer', accept: '看得懂。', waits_for: [2] }]);
    dispatch.leaveOut(idOf('做商店'));
    assert.deepEqual(states(), { 寫商店規則: 'handed', 寫教學: 'waiting' });
    turnIn('寫商店規則');
    assert.equal(states()['寫教學'], 'handed');
  });

  test('a yes that covers file changes: only for who holds a part, only while the run goes, and only when it was ticked', () => {
    const covered = (memberId: string, title: string) => dispatch.editsOf(memberId, row(idOf(title)).quest!.questId);
    const only = [{ ...PARTS[1], waits_for: [] }];
    // Not ticked, and "start directly", which nobody said yes to.
    let runId = begin(only);
    dispatch.yes(runId);
    assert.equal(run().editsAllowed, false);
    assert.equal(covered('m_code', '做商店'), null);
    dispatch.stop(runId);
    team.drop(row(idOf('做商店')).quest!.questId, { reason: '' });
    settings['dispatch.mode'] = 'auto';
    const direct = begin([{ ...only[0], title: '直接開始的' }]);
    assert.equal(run().editsAllowed, false);
    dispatch.stop(direct);
    team.drop(row(idOf('直接開始的')).quest!.questId, { reason: '' });
    settings['dispatch.mode'] = 'plan';

    runId = begin([{ ...only[0], title: '有勾的' }], big('第三件'));
    dispatch.yes(runId, { edits: true });
    const now = () => covered('m_code', '有勾的');
    assert.deepEqual(now(), { title: '第三件', folders: ['src/shop'] });
    assert.equal(covered('m_plan', '有勾的'), null, 'somebody else');
    assert.equal(dispatch.editsOf('m_code', 'qst_other'), null, 'another quest of the same member');
    dispatch.pause(runId);
    assert.equal(now(), null, 'paused');
    dispatch.goOn(runId);
    assert.notEqual(now(), null);
    team.setHoldAll(true);
    assert.equal(now(), null, 'everything on hold');
    team.setHoldAll(false);
    dispatch.tick();
    if (run().paused) dispatch.goOn(runId);
    assert.notEqual(now(), null);
    // LUDYN closed and opened again: paused until the user goes on.
    db.close();
    open();
    assert.equal(run(idOf('第三件')).paused, 'restart');
    assert.equal(now(), null, 'after a restart');
    dispatch.goOn(runId);
    db.prepare('UPDATE work_runs SET limit_ms = 0 WHERE id = ?').run(runId);
    assert.equal(now(), null, 'the limit is used up');
    db.prepare('UPDATE work_runs SET limit_ms = 6000000 WHERE id = ?').run(runId);
    turnIn('有勾的');
    assert.equal(now(), null, 'turned in');
    testResult('failed', '沒過');
    assert.notEqual(now(), null, 'sent back: it is in their hands again');
    dispatch.stop(runId);
    assert.equal(now(), null, 'stopped');
  });

  test('stopped: nothing more goes, and what is being tested comes to the desk', () => {
    const runId = go();
    turnIn('寫商店規則');
    turnIn('做商店');
    dispatch.stop(runId);
    assert.equal(run().state, 'stopped');
    assert.equal(team.desk().length, 1);
    assert.equal(row(idOf('做商店')).state, 'yours');
    assert.equal(board.rows('prj_a').some((one) => one.title === '驗收：做商店'), false);
    dispatch.tick();
    refused(() => dispatch.testResult('m_test', { result: 'passed', note: 'x' }), 'nothing_to_test');
  });

  test('a plan put away, a card already begun, nobody to plan it, and a second go at the same card', () => {
    const workId = big();
    dispatch.begin(workId);
    refused(() => dispatch.begin(workId), 'work_run_already');
    refused(() => board.askProposal(workId, { memberId: 'm_code' }), 'work_run_already');
    refused(() => board.handOut('prj_a', { items: [{ id: workId, memberId: 'm_code' }] }), 'work_run_already');
    refused(() => board.change(workId, { done: true }), 'work_run_already');
    board.propose('m_prod', { work_id: workId, parts: TWO });
    board.dropProposal(board.proposalOf(workId)!.id);
    assert.equal(run().state, 'stopped');
    dispatch.begin(workId);
    dispatch.stop(run().id);
    members = members.filter((one) => one.id !== 'm_prod');
    refused(() => dispatch.begin(workId), 'work_no_producer');
  });

  test('a tester does not turn a check in, and nobody gives a test result on what is not theirs', () => {
    go([{ ...PARTS[1], waits_for: [] }]);
    turnIn('做商店');
    const { quest } = row(idOf('驗收：做商店'));
    assert.match((team.handOver('m_test', { quest_id: quest!.questId, kind: 'done', note: 'ok', files: ['proof.png'] }) as { reason: string }).reason, /test_result/);
    refused(() => dispatch.testResult('m_code', { result: 'passed', note: 'x' }), 'nothing_to_test');
    refused(() => dispatch.testResult('m_test', { result: 'failed', note: ' ' }), 'invalid_note');
    refused(() => dispatch.testResult('m_test', { result: 'maybe', note: 'x' }), 'invalid_result');
  });

  test('a card without a plan splits as before', () => {
    const workId = big();
    board.askProposal(workId, { memberId: 'm_code' });
    board.propose('m_code', { work_id: workId, parts: [{ title: '一' }] });
    const proposal = board.proposalOf(workId)!;
    assert.equal(proposal.parts[0]!.plan, undefined);
    board.putIn(proposal.id);
    dispatch.tick();
    assert.equal(row(idOf('一')).state, 'ready');
  });

  test('the user did a part themselves, and took the big card off the board', () => {
    go();
    const second = idOf('做商店');
    board.change(second, { mine: true });
    turnIn('寫商店規則');
    assert.equal(states()['做商店'], 'waiting', 'the user is on it');
    board.change(second, { done: true });
    dispatch.tick();
    assert.equal(run().state, 'wrapUp');
    const other = big('地圖');
    dispatch.begin(other);
    board.remove(other);
    dispatch.tick();
    assert.equal(dispatch.runs('prj_a').find((one) => one.workId === other)!.state, 'stopped');
  });
});

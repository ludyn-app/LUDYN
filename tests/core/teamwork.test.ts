import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { Teamwork, type TeamMember } from '../../src/core/teamwork/teamwork.ts';
import { makePicture } from '../fixtures/picture.mjs';

// The rules of teamwork, checked on the rules themselves: a real database, but no terminals.
// Who "can receive" and what was "put into a terminal" are plain lists here.

describe('teamwork: a quest is in one pair of hands, and only moves along lines the user opened', () => {
  let dir: string;
  let db: ReturnType<typeof openDatabase>;
  let team: Teamwork;
  let now: number;
  let busy: Set<string>;
  let terminal: { m_plan: string[]; m_code: string[]; m_test: string[]; m_prod: string[]; m_else: string[] };
  let defaultStamina: number | null;
  // Every turn-in carries a picture: a 64×64 PNG written into each project's folder.
  const picture = 'proof.png';
  const members: TeamMember[] = [
    { id: 'm_plan', project_id: 'prj_a', name: '企劃', role_id: 'planner' },
    { id: 'm_code', project_id: 'prj_a', name: '程式', role_id: 'engineer' },
    { id: 'm_test', project_id: 'prj_a', name: '測試', role_id: 'tester' },
    { id: 'm_else', project_id: 'prj_b', name: '美術', role_id: 'artist' },
  ];

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-team-'));
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    const stamp = '2026-11-15T00:00:00.000Z';
    db.prepare("INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING").run(stamp);
    for (const id of ['prj_a', 'prj_b']) {
      db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, `C:\\${id}`, `c:\\${id}`, stamp, stamp);
    }
    members.forEach((member, position) =>
      db
        .prepare('INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(member.id, member.project_id, member.role_id, 'claude-code', member.name, position, stamp, stamp),
    );
    now = Date.parse('2026-11-15T08:00:00.000Z');
    busy = new Set();
    terminal = { m_plan: [], m_code: [], m_test: [], m_prod: [], m_else: [] };
    defaultStamina = 30 * 60_000;
    team = new Teamwork({
      db,
      events: new EventHub(),
      member: (id) => members.find((member) => member.id === id),
      membersOf: (projectId) => members.filter((member) => member.project_id === projectId),
      membersNamed: (name) => members.filter((member) => member.name.toLowerCase() === name.toLowerCase()),
      roleTitle: (roleId) => roleId,
      onlyReports: (roleId) => roleId === 'producer',
      canReceive: (id) => !busy.has(id),
      deliver: (id, text) => void terminal[id as keyof typeof terminal].push(text),
      defaultStaminaMs: () => defaultStamina,
      pictures: { profileFolder: path.join(dir, 'profile'), projectFolder: (projectId) => path.join(dir, projectId), languageOf: () => 'en' },
      clock: () => now,
    });
    for (const id of ['prj_a', 'prj_b']) makePicture(path.join(dir, id), picture);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const holder = (questId: string) => team.get(questId).holderMemberId;
  const kinds = (questId: string) => team.trail(questId).map((stamp) => stamp.kind);
  const assign = (memberId = 'm_plan', title = '存檔系統') => team.assign(memberId, { title, text: '做存檔系統的規格' }).id;
  const pass = (from: string, questId: string, to: string, note = '規格在 docs/save.md，請照做') => team.handOver(from, { quest_id: questId, to, kind: 'pass', note });

  describe('the producer reports to ⟦user⟧ and hands out nothing', () => {
    beforeEach(() => void members.push({ id: 'm_prod', project_id: 'prj_a', name: '製作', role_id: 'producer' }));
    afterEach(() => void members.pop());

    test('passing on, returning and splitting are refused and the quest stays; asking ⟦user⟧ and turning in go through', () => {
      db.prepare("INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES ('m_prod', 'prj_a', 'producer', 'claude-code', '製作', 9, '', '')").run();
      team.setLine('m_prod', 'm_code', 'direct');
      const quest = assign('m_prod', '現在做到哪');
      for (const kind of ['pass', 'return'] as const) {
        const result = team.handOver('m_prod', { quest_id: quest, to: '程式', kind, note: '請做存檔' });
        assert.deepEqual([result.result, result.reason], ['refused', 'The producer reports to ⟦user⟧ only. Set `to` to "user" and say which role you suggest.']);
      }
      const split = team.splitUp('m_prod', { quest_id: quest, parts: [{ to: '程式', title: '存檔', note: '請做存檔' }] }) as { result: string };
      assert.equal(split.result, 'refused');
      assert.equal(holder(quest), 'm_prod');
      assert.deepEqual(kinds(quest).slice(-3), ['refused', 'refused', 'refused']);
      assert.deepEqual(terminal.m_code, []);
      // Without a quest, nothing is left behind either.
      const before = (db.prepare('SELECT COUNT(*) AS n FROM quests').get() as { n: number }).n;
      assert.equal(team.handOver('m_prod', { to: '程式', kind: 'pass', note: '請做存檔' }).result, 'refused');
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM quests').get() as { n: number }).n, before);
      assert.equal(team.handOver('m_prod', { quest_id: quest, to: 'boss', kind: 'ask', note: '存檔還沒有人做，建議找程式' }).result, 'on_boss_desk');
      const report = assign('m_prod', '這週的進度');
      assert.equal(team.handOver('m_prod', { quest_id: report, to: 'boss', kind: 'done', note: '做完 3 件', files: [picture] }).result, 'on_boss_desk');
    });
  });

  describe('quests stand in line: one in hand at a time', () => {
    const sent = (memberId: 'm_plan' | 'm_code' | 'm_test' = 'm_plan') => terminal[memberId].filter((text) => /assigned to you|sent back|handed to you|a part of|gave this to you|answered/.test(text)).map((text) => text.match(/"([^"]+)"/)![1]);
    const turnIn = (memberId: string, questId: string) => team.handOver(memberId, { quest_id: questId, kind: 'done', note: '做好了', files: [picture] });
    const inLine = (memberId = 'm_plan') => team.list('prj_a').filter((quest) => quest.holderMemberId === memberId && quest.upNext).map((quest) => quest.title);

    test('the next one goes only when the one in hand was turned in or taken away, not at the end of a turn; in the order given', () => {
      const [one, two, three] = [assign('m_plan', '一'), assign('m_plan', '二'), assign('m_plan', '三')];
      assert.deepEqual([sent(), inLine()], [['一'], ['二', '三']]);
      for (let turn = 0; turn < 3; turn += 1) {
        team.turnEnded('m_plan', 1000);
        team.pumpAll();
      }
      assert.deepEqual(sent(), ['一'], 'a turn that ends brings nothing');
      turnIn('m_plan', one!);
      team.pumpAll();
      assert.deepEqual(sent(), ['一', '二']);
      team.move(two!, { memberId: 'm_test' });
      team.pumpAll();
      assert.deepEqual([sent(), team.get(three!).upNext], [['一', '二', '三'], false]);
    });

    test('「先做這件」 goes before everything in line and does not touch the one in hand', () => {
      assign('m_plan', '一');
      assign('m_plan', '二');
      const first = team.assign('m_plan', { title: '急件', text: '先做', first: true }).id;
      assert.deepEqual([sent(), inLine()], [['一'], ['急件', '二']]);
      assert.equal(team.get(first).upNext, true);
    });

    test('the order dragged in the quest log is the order they go in', () => {
      const [one, two, three] = [assign('m_plan', '一'), assign('m_plan', '二'), assign('m_plan', '三')];
      team.place(three!, { before: two! });
      assert.deepEqual(inLine(), ['三', '二']);
      turnIn('m_plan', one!);
      team.pumpAll();
      assert.deepEqual(sent(), ['一', '三']);
    });

    test('sent back or answered: first in line, with why', () => {
      const one = assign('m_plan', '一');
      const two = assign('m_plan', '二');
      assign('m_plan', '三');
      turnIn('m_plan', one);
      team.pumpAll();
      team.sendBack(team.turnInOf(one)!, { text: '角色卡在門框上' });
      assert.deepEqual([sent(), inLine(), team.get(one).returned], [['一', '二'], ['一', '三'], '角色卡在門框上']);
      turnIn('m_plan', two);
      team.pumpAll();
      assert.deepEqual([sent(), inLine()], [['一', '二', '一'], ['三']]);
      turnIn('m_plan', one);
      assert.equal(team.get(one).returned, undefined, 'turned in again');
    });

    test('waiting for its parts is doing it: the line waits, and the part goes in when it comes back', () => {
      team.setLine('m_plan', 'm_code', 'direct');
      const main = assign('m_plan', '大件');
      assign('m_plan', '下一件');
      const part = (team.splitUp('m_plan', { quest_id: main, parts: [{ to: '程式', title: '分件', note: '做一半' }] }) as { parts: Array<{ part_id: string }> }).parts[0]!.part_id;
      team.pumpAll();
      assert.deepEqual([sent(), sent('m_code')], [['大件'], ['分件']]);
      turnIn('m_code', part);
      team.pumpAll();
      team.pumpAll();
      assert.ok(terminal.m_plan.some((text) => text.includes('the part "分件" is back')), 'it did not stand in line');
      assert.ok(terminal.m_plan.some((text) => text.includes('All parts are back')));
      assert.deepEqual(inLine(), ['下一件']);
    });

    test('what a teammate hands over stands in the same line, behind what is there', () => {
      team.setLine('m_plan', 'm_code', 'direct');
      const old = assign('m_plan', '規格');
      const mine = assign('m_code', '一');
      assign('m_code', '二');
      assert.deepEqual([pass('m_plan', old, '程式').result, inLine('m_code')], ['queued', ['二', '規格']]);
      turnIn('m_code', mine);
      team.pumpAll();
      assert.deepEqual([sent('m_code').at(-1), inLine('m_code')], ['二', ['規格']]);
    });

    test('several in hand from before: none is taken back, and the next goes only when all are gone', () => {
      const [one, two] = [assign('m_plan', '一'), assign('m_plan', '二')];
      db.prepare("DELETE FROM deliveries WHERE quest_id = ?").run(two!);
      db.prepare('UPDATE quests SET delivered_at = held_since WHERE id = ?').run(two!);
      assign('m_plan', '三');
      turnIn('m_plan', one!);
      team.pumpAll();
      assert.deepEqual([holder(two!), inLine()], ['m_plan', ['三']]);
      turnIn('m_plan', two!);
      team.pumpAll();
      assert.deepEqual([sent(), inLine()], [['一', '三'], []]);
    });

    test('a CLI that starts with what waits for it gets one quest along, and none while one is in hand; what is said to it always goes', () => {
      busy.add('m_plan');
      const one = assign('m_plan', '一');
      assign('m_plan', '二');
      team.notice('m_plan', '一句話');
      const along = team.waitingWords('m_plan', true)!;
      assert.ok(along.text.includes('"一"') && along.text.includes('一句話') && !along.text.includes('"二"'), along.text);
      along.given();
      assert.equal(team.get(one).upNext, false);
      assert.equal(team.waitingWords('m_plan', true), null);
      busy.delete('m_plan');
      team.pumpAll();
      assert.deepEqual(inLine(), ['二']);
    });

    test('several given in one transaction', () => {
      assign('m_plan', '一');
      db.exec('BEGIN');
      team.assign('m_plan', { title: '二', text: '' });
      team.assign('m_plan', { title: '三', text: '', first: true });
      db.exec('COMMIT');
      assert.deepEqual(inLine(), ['三', '二']);
    });
  });

  describe('ability one: passing a quest on', () => {
    test('1.1 no line yet: nothing reaches the receiver, the desk gets an item, the tool says on_boss_desk', () => {
      const quest = assign();
      const result = pass('m_plan', quest, '程式');
      assert.equal(result.result, 'on_boss_desk');
      assert.deepEqual(terminal.m_code, []);
      assert.equal(holder(quest), null, 'it is in the user\'s hands now');
      const desk = team.desk();
      assert.equal(desk.length, 1);
      assert.deepEqual([desk[0]!.kind, desk[0]!.reason, desk[0]!.targetMemberId, desk[0]!.snapshot], ['gate', 'no-line', 'm_code', '規格在 docs/save.md，請照做']);
    });

    test('1.2 "let through & open line", then the same hand-over again: the note arrives as written, the desk gets nothing new', () => {
      const first = assign();
      pass('m_plan', first, '程式');
      team.letThrough(team.desk()[0]!.id, { openLine: true });
      assert.equal(holder(first), 'm_code');
      assert.equal(team.desk().length, 0);
      assert.deepEqual(team.lines('prj_a').map((line) => [line.fromMemberId, line.toMemberId, line.mode]), [['m_plan', 'm_code', 'direct']]);

      team.drop(first, { reason: '' });
      const second = assign('m_plan', '第二件');
      const result = pass('m_plan', second, '程式', '第一行\n第二行');
      assert.equal(result.result, 'delivered');
      assert.equal(team.desk().length, 0);
      const received = terminal.m_code.at(-1)!;
      assert.ok(received.includes('第一行\n第二行'), 'the note is in the terminal word for word');
      assert.ok(received.includes(second), 'and so is the quest\'s number, so it can be handed on');
      assert.equal(team.trail(second).at(-1)!.route, 'direct');
    });

    test('1.3 the receiver is in a turn: "queued", up next; it goes in when the turn is over', () => {
      team.setLine('m_plan', 'm_code', 'direct');
      const quest = assign();
      busy.add('m_code');
      assert.equal(pass('m_plan', quest, '程式').result, 'queued');
      assert.equal(holder(quest), 'm_code', 'it changed hands at once');
      assert.equal(team.get(quest).upNext, true);
      assert.deepEqual(team.counts('m_code'), { inHand: 0, upNext: 1 });
      assert.deepEqual(terminal.m_code, []);
      team.pumpAll();
      assert.deepEqual(terminal.m_code, []);
      busy.delete('m_code');
      team.pumpAll();
      assert.equal(terminal.m_code.length, 1);
      assert.equal(team.get(quest).upNext, false);
      assert.deepEqual(team.counts('m_code'), { inHand: 1, upNext: 0 });
    });

    test('1.4 stamina used up: an open direct line does not carry it; "refill" does', () => {
      defaultStamina = 60_000;
      team.setLine('m_plan', 'm_code', 'direct');
      const quest = assign();
      team.turnEnded('m_plan', 61_000);
      assert.deepEqual(team.get(quest).stamina, { limitMs: 60_000, usedMs: 61_000 });
      assert.equal(pass('m_plan', quest, '程式').result, 'on_boss_desk');
      assert.equal(team.desk()[0]!.reason, 'stamina');
      assert.deepEqual(terminal.m_code, []);
      team.letThrough(team.desk()[0]!.id, { refill: true });
      assert.equal(terminal.m_code.length, 1);
      assert.equal(team.get(quest).stamina.usedMs, 0);
      assert.ok(kinds(quest).includes('refilled'));
    });

    test('1.5 "hold all": hand-overs along direct lines land on the desk; nothing is interrupted', () => {
      team.setLine('m_plan', 'm_code', 'direct');
      team.setHoldAll(true);
      const quest = assign();
      assert.equal(pass('m_plan', quest, '程式').result, 'on_boss_desk');
      assert.equal(team.desk()[0]!.reason, 'hold-all');
      // Letting it through is the user's own act, so the hold does not stop that.
      team.letThrough(team.desk()[0]!.id, {});
      assert.equal(holder(quest), 'm_code');
      team.setHoldAll(false);
      assert.equal(team.holdAll(), false);
    });

    test('1.6 someone who does not hold the quest: refused, the holder stays, the trail gets a grey stamp', () => {
      const quest = assign();
      const result = pass('m_code', quest, '測試');
      assert.equal(result.result, 'refused');
      assert.equal(holder(quest), 'm_plan');
      const last = team.trail(quest).at(-1)!;
      assert.deepEqual([last.kind, last.actor], ['refused', 'm_code']);
      assert.equal(pass('m_plan', quest, '企劃').result, 'refused', 'nor to oneself');
    });

    test('1.7 a quest is in exactly one place; moved by the user it changes place, whatever the lines say', () => {
      const quest = assign();
      const places = () => {
        const all = team.list('prj_a');
        return { desk: all.filter((item) => item.holderMemberId === null).length, held: all.filter((item) => item.holderMemberId !== null).length };
      };
      assert.deepEqual(places(), { desk: 0, held: 1 });
      pass('m_plan', quest, '程式');
      assert.deepEqual(places(), { desk: 1, held: 0 });
      team.move(quest, { memberId: 'm_test' });
      assert.deepEqual(places(), { desk: 0, held: 1 });
      assert.equal(holder(quest), 'm_test');
      assert.equal(team.desk().length, 0, 'what was on the desk about it is closed');
      assert.equal(terminal.m_test.length, 1);
      assert.equal(team.trail(quest).at(-1)!.kind, 'moved');
    });

    test('routing details: via-me, another project, an unknown name, a note that is too long, no quest yet', () => {
      team.setLine('m_plan', 'm_code', 'via-me');
      const quest = assign();
      assert.equal(pass('m_plan', quest, '程式').result, 'on_boss_desk');
      assert.equal(team.desk().at(-1)!.reason, 'via-me');

      const other = assign('m_plan', '跨專案');
      assert.equal(pass('m_plan', other, '美術').result, 'on_boss_desk');
      assert.equal(team.desk().at(-1)!.reason, 'cross-project');

      const third = assign('m_plan', '找不到人');
      const unknown = pass('m_plan', third, '音效');
      assert.equal(unknown.result, 'refused');
      assert.match(unknown.reason, /程式, 測試/);
      assert.equal(pass('m_plan', third, '程式', 'x'.repeat(2001)).result, 'refused');
      assert.equal(holder(third), 'm_plan');

      // Handing on something that was never recorded makes the quest on the spot.
      team.setLine('m_code', 'm_test', 'direct');
      const made = team.handOver('m_code', { to: '測試', kind: 'pass', note: '修好了登入，請測\n細節在 PR' });
      assert.equal(made.result, 'delivered');
      assert.equal(team.get(made.quest_id!).title, '修好了登入，請測');
      assert.equal(team.get(made.quest_id!).origin, 'handover');
    });

    test('a member who leaves: what they held and what waited for them comes to the desk', () => {
      team.setLine('m_plan', 'm_code', 'direct');
      const quest = assign();
      busy.add('m_code');
      pass('m_plan', quest, '程式');
      team.memberLeaving('m_code');
      assert.equal(holder(quest), null);
      assert.deepEqual([team.desk()[0]!.kind, team.desk()[0]!.reason], ['gate', 'member-gone']);
      team.letThrough(team.desk()[0]!.id, { to: 'm_test' });
      assert.equal(holder(quest), 'm_test');
    });
  });

  describe('ability two (the part that needs no terminal): asking the user, turning in', () => {
    test('2.4 hand_over(kind=ask): a reply item; answering puts the quest back in the asker\'s hands', () => {
      const quest = assign();
      const result = team.handOver('m_plan', { quest_id: quest, to: 'boss', kind: 'ask', note: '存檔要不要加密？' });
      assert.equal(result.result, 'on_boss_desk');
      assert.deepEqual([team.desk()[0]!.kind, team.desk()[0]!.snapshot], ['reply', '存檔要不要加密？']);
      team.reply(team.desk()[0]!.id, { text: '要，用系統的金鑰庫' });
      assert.equal(holder(quest), 'm_plan');
      assert.ok(terminal.m_plan.at(-1)!.includes('要，用系統的金鑰庫'));
      assert.equal(team.desk().length, 0);
    });

    test('turned in: accepted (finished), or sent back with a line saying why; a second answer is told "already handled"', () => {
      const quest = assign();
      team.handOver('m_plan', { quest_id: quest, kind: 'done', files: [picture], note: '做完了' });
      const item = team.desk()[0]!;
      assert.equal(item.kind, 'turned-in');
      team.sendBack(item.id, { text: '少了錯誤處理' });
      assert.equal(holder(quest), 'm_plan');
      assert.throws(() => team.accept(item.id), /already been dealt with/);
      team.handOver('m_plan', { quest_id: quest, kind: 'done', files: [picture], note: '補上了' });
      team.accept(team.desk()[0]!.id);
      assert.notEqual(team.get(quest).acceptedAt, null);
      assert.equal(pass('m_plan', quest, '程式').result, 'refused', 'a finished quest goes nowhere');
    });
  });

  describe('ability four: splitting up', () => {
    const split = (questId: string, from = 'm_plan') =>
      team.splitUp(from, {
        quest_id: questId,
        parts: [
          { to: '程式', title: '存檔的程式', note: '照規格做' },
          { to: '測試', title: '存檔的測試', note: '寫測試案例' },
        ],
      }) as { parts: Array<{ part_id: string | null; result: string }> };

    test('4.1 two parts, one line open and one not: one arrives, one is on the desk, and the results say so', () => {
      team.setLine('m_plan', 'm_code', 'direct');
      const quest = assign();
      const { parts } = split(quest);
      assert.deepEqual(parts.map((part) => part.result), ['delivered', 'on_boss_desk']);
      assert.equal(terminal.m_code.length, 1);
      assert.deepEqual(terminal.m_test, []);
      assert.deepEqual(team.get(quest).parts, { out: 2, back: 0 });
      assert.equal(holder(quest), 'm_plan', 'the main quest stays where it is');
    });

    test('4.2 a part cannot be split again; 4.3 nor passed to a third member', () => {
      team.setLine('m_plan', 'm_code', 'direct');
      team.setLine('m_code', 'm_test', 'direct');
      const quest = assign();
      const part = split(quest).parts[0]!.part_id!;
      const again = team.splitUp('m_code', { quest_id: part, parts: [{ to: '測試', title: 'x', note: 'y' }] });
      assert.equal((again as { result: string }).result, 'refused');
      assert.equal(pass('m_code', part, '測試').result, 'refused');
      assert.equal(holder(part), 'm_code');
    });

    test('4.4 parts share the main quest\'s stamina: the second one back finds it used up', () => {
      defaultStamina = 2 * 60_000;
      team.setLine('m_plan', 'm_code', 'direct');
      team.setLine('m_plan', 'm_test', 'direct');
      const quest = assign();
      const [code, check] = split(quest).parts.map((part) => part.part_id!);
      team.turnEnded('m_code', 65_000);
      assert.equal(team.handOver('m_code', { quest_id: code, kind: 'done', files: [picture], note: '程式好了' }).result, 'delivered');
      team.turnEnded('m_test', 65_000);
      assert.equal(team.get(quest).stamina.usedMs, 130_000);
      const second = team.handOver('m_test', { quest_id: check, kind: 'done', files: [picture], note: '測試好了' });
      assert.equal(second.result, 'on_boss_desk');
      assert.equal(team.desk().at(-1)!.reason, 'stamina');
    });

    test('4.5 the main quest cannot be turned in while a part is out; 4.6 when all are back its holder is told', () => {
      team.setLine('m_plan', 'm_code', 'direct');
      team.setLine('m_plan', 'm_test', 'direct');
      const quest = assign();
      const [code, check] = split(quest).parts.map((part) => part.part_id!);
      const early = team.handOver('m_plan', { quest_id: quest, kind: 'done', files: [picture], note: '好了' });
      assert.equal(early.result, 'refused');
      assert.match(early.reason, /^2 part/);

      team.handOver('m_code', { quest_id: code, kind: 'done', files: [picture], note: '程式好了' });
      assert.match(team.handOver('m_plan', { quest_id: quest, kind: 'done', files: [picture], note: '好了' }).reason, /^1 part/);
      team.handOver('m_test', { quest_id: check, kind: 'done', files: [picture], note: '測試好了' });
      team.pumpAll();
      team.pumpAll();
      assert.ok(terminal.m_plan.some((text) => text.includes('程式好了')));
      assert.ok(terminal.m_plan.some((text) => text.includes('All parts are back')));
      assert.deepEqual(team.get(quest).parts, { out: 2, back: 2 });
      assert.equal(team.handOver('m_plan', { quest_id: quest, kind: 'done', files: [picture], note: '全部好了' }).result, 'on_boss_desk');
    });

    test('4.7 splitting never changes who is on the team; a part for someone who is not there is refused', () => {
      const quest = assign();
      const result = team.splitUp('m_plan', { quest_id: quest, parts: [{ to: '音效', title: '配樂', note: '做配樂' }] }) as { parts: Array<{ result: string }> };
      assert.equal(result.parts[0]!.result, 'refused');
      assert.equal(members.length, 4);
      assert.deepEqual(team.get(quest).parts, { out: 0, back: 0 });
    });
  });

  describe('ability five: the trail', () => {
    test('5.1 assign → hand over → let through → return → turn in → accept leaves exactly those six stamps, in order', () => {
      const quest = assign();
      pass('m_plan', quest, '程式');
      now += 1000;
      team.letThrough(team.desk()[0]!.id, { openLine: true });
      now += 1000;
      team.setLine('m_code', 'm_plan', 'direct');
      team.handOver('m_code', { quest_id: quest, to: '企劃', kind: 'return', note: '規格少了錯誤碼' });
      now += 1000;
      team.handOver('m_plan', { quest_id: quest, kind: 'done', files: [picture], note: '補好了' });
      now += 1000;
      team.accept(team.desk()[0]!.id);
      assert.deepEqual(kinds(quest), ['assigned', 'handed', 'let-through', 'returned', 'turned-in', 'accepted']);
      const times = team.trail(quest).map((stamp) => stamp.at);
      assert.deepEqual(times, [...times].sort());
    });

    test('5.3 "went direct" and "let through by me" are told apart; 5.6 a member reads the same trail', () => {
      team.setLine('m_plan', 'm_code', 'direct');
      const direct = assign();
      pass('m_plan', direct, '程式');
      const gated = assign('m_test', '另一件');
      pass('m_test', gated, '程式');
      team.letThrough(team.desk()[0]!.id, {});
      assert.equal(team.trail(direct).find((stamp) => stamp.kind === 'handed')!.route, 'direct');
      assert.equal(team.trail(gated).find((stamp) => stamp.kind === 'handed')!.route, null);
      assert.equal(team.trail(gated).find((stamp) => stamp.kind === 'let-through')!.route, 'desk');
      assert.equal(team.read('m_code', direct).trail.length, team.trail(direct).length);
      assert.throws(() => team.read('m_else', direct), /No such quest/);
    });

    test('what members see: their own quests with the latest note, and the team with the lines from where they stand', () => {
      team.setLine('m_plan', 'm_code', 'direct');
      const quest = assign();
      pass('m_plan', quest, '程式', '請照規格做');
      assert.deepEqual(team.mine('m_code'), [{ quest_id: quest, title: '存檔系統', place: 'in_hand', is_part: false, latest_note: '請照規格做' }]);
      assert.deepEqual(team.mine('m_plan'), []);
      assert.deepEqual(
        team.team('m_plan').map((member) => [member.name, member.line, member.has_quest_in_hand, member.is_you]),
        [
          ['企劃', 'none', false, true],
          ['程式', 'direct', true, false],
          ['測試', 'none', false, false],
        ],
      );
    });
  });
  describe('the quest order', () => {
    const order = (projectId = 'prj_a') => team.list(projectId).filter((quest) => quest.acceptedAt === null).map((quest) => quest.title);

    test('new quests go last in their project, whoever made them; each project has its own order', () => {
      assign('m_plan', '一');
      assign('m_code', '二');
      team.open('m_test', { title: '三', text: '隊員自己開的' });
      assign('m_else', '別的專案');
      assert.deepEqual(order(), ['一', '二', '三']);
      assert.deepEqual(order('prj_b'), ['別的專案']);
    });

    test('the user puts a quest before or after another; the list follows it', () => {
      const one = assign('m_plan', '一');
      const two = assign('m_code', '二');
      const three = assign('m_test', '三');
      team.place(three, { before: one });
      assert.deepEqual(order(), ['三', '一', '二']);
      team.place(three, { after: two });
      assert.deepEqual(order(), ['一', '二', '三']);
      team.place(one, { after: two });
      assert.deepEqual(order(), ['二', '一', '三']);
      assert.ok(team.get(two).position < team.get(one).position);
    });

    test('a quest made after a reorder still goes last', () => {
      const one = assign('m_plan', '一');
      const two = assign('m_code', '二');
      team.place(two, { before: one });
      assign('m_test', '三');
      assert.deepEqual(order(), ['二', '一', '三']);
    });

    test('what members do with quests does not change the order (only the user changes it)', () => {
      team.setLine('m_plan', 'm_code', 'direct');
      const one = assign('m_plan', '一');
      const two = assign('m_plan', '二');
      team.place(two, { before: one });
      pass('m_plan', one, '程式');
      team.handOver('m_code', { quest_id: one, to: 'boss', kind: 'ask', note: '要加密嗎？' });
      assert.deepEqual(order(), ['二', '一']);
    });

    test('no ordering across projects, none with finished quests, and exactly one of before / after', () => {
      const one = assign('m_plan', '一');
      const other = assign('m_else', '別的專案');
      assert.throws(() => team.place(one, { before: other }), /stays in its project/);
      assert.throws(() => team.place(one, {}), /either before or after/);
      const two = assign('m_code', '二');
      assert.throws(() => team.place(one, { before: two, after: two }), /either before or after/);
      team.handOver('m_code', { quest_id: two, kind: 'done', files: [picture], note: '做完了' });
      const item = team.desk().find((candidate) => candidate.questId === two)!;
      team.accept(item.id);
      assert.throws(() => team.place(one, { before: two }), /finished/);
      assert.throws(() => team.place(two, { before: one }), /finished/);
    });

    test('the quest a member is working on is the newest one delivered to them', () => {
      assert.equal(team.currentQuestOf('m_plan'), null);
      const one = assign('m_plan', '一');
      assert.equal(team.currentQuestOf('m_plan')?.id, one);
      now += 1000;
      const two = team.open('m_plan', { title: '二' }).id;
      assert.equal(team.currentQuestOf('m_plan')?.id, two);
    });
  });
});

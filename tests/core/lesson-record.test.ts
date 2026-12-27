import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { catalogWeight, CATALOG_SHARE, FLOPPED_AFTER } from '../../src/core/knowledge/lesson-record.ts';
import { KnowledgeSearch } from '../../src/core/knowledge/search.ts';
import { Shelf } from '../../src/core/knowledge/shelf.ts';
import { lessonReportReminder } from '../../src/core/teamwork/tools.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, startTestCore } from './helpers.ts';

// The record of each time a lesson was put in front of a member, and the result score. Stand-ins only: no CLI.

const folders: string[] = [];
const opened: Array<{ close(): void }> = [];
after(() => {
  for (const db of opened) db.close();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

function fresh() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-lesson-record-'));
  folders.push(dir);
  const db = openDatabase(path.join(dir, 'studio.sqlite'));
  opened.push(db);
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p1', '城堡', ?, ?, 't', 't')").run(dir, dir);
  const on = { quest: null as string | null, texts: [] as string[] };
  const shelf = new Shelf({
    db,
    events: new EventHub(),
    search: new KnowledgeSearch(db),
    projectExists: () => true,
    projectFolder: () => dir,
    member: (id) => ({ id, name: id === 'm1' ? '栩行' : '安娜', project_id: 'p1', role_id: 'engineer', cli: 'claude-code' }),
    roleTitle: () => '程式',
    commonGround: () => [],
    noticeFolders: () => [],
    questsOf: () => on.texts,
    questOf: () => on.quest,
    promote: () => {},
  });
  let quests = 0;
  /** A quest that is over: accepted, sent back, or (open) not over yet. */
  const quest = (how: 'accepted' | 'sent-back' | 'open') => {
    const id = `q${++quests}`;
    db.prepare("INSERT INTO quests (id, project_id, title, origin, held_since, created_at, accepted_at) VALUES (?, 'p1', ?, 'assigned', 't', 't', ?)").run(id, `差事 ${quests}`, how === 'accepted' ? 't' : null);
    if (how === 'sent-back') db.prepare("INSERT INTO stamps (quest_id, at, kind, actor, actor_name, note, via) VALUES (?, 't', 'sent-back', 'boss', '老闆', '顏色不對', 'desktop')").run(id);
    return id;
  };
  return { db, shelf, on, quest };
}

const said = [{ kind: 'user_said', ref: '老闆說的' }];
async function lesson(shelf: Shelf, title: string, kind: 'method' | 'rule' = 'method') {
  const put = await shelf.put('p1', { claim: `${title}的主張內容`, title: kind === 'rule' ? title : `${title}，這件事要記得`, kind, situation: '做存檔的時候', sources: said }, { kind: 'user', id: '' });
  return (put as { lessonId: string }).lessonId;
}
const order = (brief: string, ids: string[]) => ids.map((id) => brief.indexOf(`[lesson:${id}]`));

describe('the result score', () => {
  test('X followed in 6 quests all accepted comes before Y followed in 6 all sent back; the scores are in the debug field', async () => {
    const { shelf, on, quest } = fresh();
    // Y is older: without results it would come first.
    const y = await lesson(shelf, '存檔要分批寫入磁碟');
    const x = await lesson(shelf, '存檔要分批寫進硬碟');
    on.texts = ['上一件差事'];
    const [firstY, firstX] = order(shelf.brief('m1', false), [y, x]);
    assert.ok(firstY! > 0 && firstY! < firstX!, 'Y first before any result');
    // The next quest's brief is worked out anew (the same quest keeps its catalog: opening-catalog.test.ts).
    on.texts = ['下一件差事'];
    for (let index = 0; index < 6; index++) {
      on.quest = quest('accepted');
      shelf.recordSeen('m1', 'pull', [x]);
      assert.deepEqual(shelf.reportUses('m1', on.quest, [{ ref: `lesson:${x}`, outcome: 'followed' }]), []);
      on.quest = quest('sent-back');
      shelf.recordSeen('m1', 'pull', [y]);
      assert.deepEqual(shelf.reportUses('m1', on.quest, [{ ref: `lesson:${y}`, outcome: 'followed' }]), []);
    }
    const [atX, atY] = order(shelf.brief('m1', false), [x, y]);
    assert.ok(atX! > 0 && atX! < atY!, 'X before Y');
    const scores = Object.fromEntries(shelf.briefScores('m1').map((one) => [one.ref, one]));
    assert.deepEqual({ ...scores[`lesson:${x}`] }, { ref: `lesson:${x}`, section: 'catalog', fits: 0, followed: 6, accepted: 6, score: 7 / 8, weight: 1 + (7 / 8 - 0.5) * 2 * CATALOG_SHARE });
    assert.equal(scores[`lesson:${y}`]!.score, 1 / 8);
    assert.equal(scores[`lesson:${y}`]!.weight, catalogWeight({ followed: 6, accepted: 0, score: 1 / 8 }));
  });

  test('Y not used in its 6 quests keeps 0.5; the order is by fit and age alone', async () => {
    const { shelf, on, quest } = fresh();
    const y = await lesson(shelf, '存檔要分批寫入磁碟');
    const x = await lesson(shelf, '存檔要分批寫進硬碟');
    for (let index = 0; index < 6; index++) {
      on.quest = quest('sent-back');
      shelf.recordSeen('m1', 'pull', [y]);
      shelf.reportUses('m1', on.quest, [{ ref: `lesson:${y}`, outcome: 'unused' }]);
      // Deviated, or only seen in the catalog: not counted either.
      on.quest = quest('sent-back');
      shelf.recordSeen('m1', 'pull', [x]);
      shelf.reportUses('m1', on.quest, [{ ref: `lesson:${x}`, outcome: 'deviated', note: '這次的檔案很小，不用分批' }]);
    }
    const scores = Object.fromEntries(shelf.briefScores('m1').map((one) => [one.ref, one]));
    assert.equal(scores[`lesson:${y}`]!.score, 0.5);
    assert.equal(scores[`lesson:${x}`]!.score, 0.5);
    const [atY, atX] = order(shelf.brief('m1', false), [y, x]);
    assert.ok(atY! > 0 && atY! < atX!, 'the older first');
  });

  test('a quest not over yet does not count; a part counts by its whole quest', async () => {
    const { db, shelf, on, quest } = fresh();
    const x = await lesson(shelf, '存檔要分批寫進硬碟');
    on.quest = quest('open');
    shelf.recordSeen('m1', 'pull', [x]);
    shelf.reportUses('m1', on.quest, [{ ref: `lesson:${x}`, outcome: 'followed' }]);
    assert.equal(shelf.lesson(x).results.followed, 0);
    // A part of an accepted quest.
    const whole = quest('accepted');
    db.prepare("INSERT INTO quests (id, project_id, title, origin, held_since, created_at, parent_id) VALUES ('part', 'p1', '分支', 'assigned', 't', 't', ?)").run(whole);
    on.quest = 'part';
    shelf.recordSeen('m1', 'pull', [x]);
    shelf.reportUses('m1', 'part', [{ ref: `lesson:${x}`, outcome: 'followed' }]);
    assert.deepEqual(shelf.lesson(x).results, { followed: 1, accepted: 1, score: 2 / 3 });
  });

  test(`followed ${FLOPPED_AFTER} times, accepted never: a desk line; the lesson is not changed or retired`, async () => {
    const { shelf, on, quest } = fresh();
    const x = await lesson(shelf, '存檔要分批寫進硬碟');
    const before = shelf.lesson(x);
    for (let index = 0; index < FLOPPED_AFTER; index++) {
      if (index === FLOPPED_AFTER - 1) assert.ok(!shelf.deskLines().some((line) => line.kind === 'flopped'), 'not before the 4th');
      on.quest = quest('sent-back');
      shelf.recordSeen('m1', 'pull', [x]);
      shelf.reportUses('m1', on.quest, [{ ref: `lesson:${x}`, outcome: 'followed' }]);
    }
    assert.deepEqual(shelf.deskLines().filter((line) => line.kind === 'flopped'), [{ kind: 'flopped', projectId: 'p1', count: 1 }]);
    const now = shelf.lesson(x);
    assert.equal(now.flopped, true);
    assert.deepEqual([now.version, now.trust, now.state, now.claim], [before.version, before.trust, before.state, before.claim]);
  });
});

describe('the record', () => {
  test('the brief records the rules in full and every catalog line, once per member and quest', async () => {
    const { db, shelf, on, quest } = fresh();
    const rule = await lesson(shelf, 'commit 前一律先跑 lint', 'rule');
    const x = await lesson(shelf, '存檔要分批寫進硬碟');
    on.quest = quest('open');
    shelf.brief('m1');
    shelf.brief('m1');
    shelf.brief('m1', false);
    const rows = db.prepare('SELECT lesson_id, member_id, quest_id, way FROM lesson_uses ORDER BY id').all().map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { lesson_id: rule, member_id: 'm1', quest_id: on.quest, way: 'rule' },
      { lesson_id: x, member_id: 'm1', quest_id: on.quest, way: 'catalog' },
    ]);
  });

  test('a pulled lesson or a given rule the turn-in says nothing about is kept as not reported, and the refs come back', async () => {
    const { db, shelf, on, quest } = fresh();
    const rule = await lesson(shelf, 'commit 前一律先跑 lint', 'rule');
    const x = await lesson(shelf, '存檔要分批寫進硬碟');
    const z = await lesson(shelf, '讀檔前先檢查版本');
    on.quest = quest('open');
    shelf.brief('m1');
    shelf.recordSeen('m1', 'pull', [x]);
    shelf.recordSeen('m1', 'pull', [z]);
    const missing = shelf.reportUses('m1', on.quest, [{ ref: `lesson:${z}`, outcome: 'deviated', note: '這次的檔案很小' }, { ref: 'lesson:lsn_nothere', outcome: 'followed' }]);
    assert.deepEqual(missing.sort(), [`lesson:${rule}`, `lesson:${x}`].sort());
    const reports = db.prepare("SELECT lesson_id, report, reason FROM lesson_uses WHERE way = 'report' ORDER BY lesson_id").all().map((row) => ({ ...row }));
    assert.deepEqual(
      reports,
      [
        { lesson_id: rule, report: 'none', reason: '' },
        { lesson_id: x, report: 'none', reason: '' },
        { lesson_id: z, report: 'deviated', reason: '這次的檔案很小' },
      ].sort((a, b) => (a.lesson_id < b.lesson_id ? -1 : 1)),
    );
    assert.match(lessonReportReminder(missing), /lesson_report/);
  });

  test('only a lesson pulled or given as a rule in this quest is taken, never one the member wrote itself', async () => {
    const { db, shelf, on, quest } = fresh();
    const x = await lesson(shelf, '存檔要分批寫進硬碟');
    const elsewhere = await lesson(shelf, '讀檔前先檢查版本');
    const never = await lesson(shelf, '存檔失敗要留下紀錄');
    const own = ((await shelf.put('p1', { claim: '存檔檔名要帶上版本號碼的主張內容', title: '存檔檔名要帶上版本號碼，這件事要記得', kind: 'method', situation: '做存檔的時候', trigger: '取存檔檔名的時候', sources: said }, { kind: 'member', id: 'm1' })) as { lessonId: string }).lessonId;
    // Pulled, but in another quest.
    on.quest = quest('open');
    shelf.recordSeen('m1', 'pull', [elsewhere]);
    on.quest = quest('accepted');
    shelf.recordSeen('m1', 'pull', [x, own]);
    const missing = shelf.reportUses('m1', on.quest, [x, elsewhere, never, own].map((id) => ({ ref: `lesson:${id}`, outcome: 'followed' })));
    assert.deepEqual(missing, [], 'its own lesson is not expected either');
    const reports = db.prepare("SELECT lesson_id, report FROM lesson_uses WHERE way = 'report' AND quest_id = ?").all(on.quest).map((row) => ({ ...row }));
    assert.deepEqual(reports, [{ lesson_id: x, report: 'followed' }]);
    assert.equal(shelf.lesson(x).results.followed, 1);
    for (const id of [elsewhere, never, own]) assert.equal(shelf.lesson(id).results.followed, 0, id);
  });
});

describe('in core', () => {
  test('seen in ask_shelf is a search row, not a use; a turn-in that leaves out a pulled lesson is taken with a reminder; the lesson lists every row', async () => {
    const core = await startTestCore();
    try {
      const folder = core.makeFolder('castle');
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
      const member = await addMember(core, project, { name: '程式' });
      const tool = async (name: string, body: Record<string, unknown>) => (await call(core, `/members/${member}/tools/${name}`, { method: 'POST', body })).body;
      const put = async (claim: string) =>
        (await call(core, `/projects/${project}/lessons`, { method: 'POST', body: { claim, title: `${claim}的做法與原因`, kind: 'method', situation: '做存檔的時候', sources: [{ kind: 'user_said', ref: '老闆說的' }] } })).body;
      const z = (await put('存檔要分批寫進硬碟')).lessonId as string;
      const x = (await put('讀檔前先檢查存檔的版本')).lessonId as string;
      const quest = (await call(core, `/members/${member}/quests`, { method: 'POST', body: { title: '修存檔', text: '存檔會卡' } })).body.id as string;
      const asked = await tool('ask_shelf', { question: '存檔要分批寫進硬碟' });
      assert.ok(JSON.stringify(asked).includes(`lesson:${z}`), JSON.stringify(asked));
      let uses = (await call(core, `/lessons/${z}/uses`)).body.items as Array<{ way: string; questTitle: string; memberName: string }>;
      assert.deepEqual(uses.map((use) => [use.way, use.questTitle, use.memberName]), [['search', '修存檔', '程式']]);
      // Pulled, then the turn-in says nothing about it.
      await tool('pull_from_shelf', { ref: `lesson:${x}` });
      const done = await tool('hand_over', { quest_id: quest, kind: 'done', files: [makePicture(folder)], note: '好了', learned: '沒有' });
      assert.equal(done.result.result, 'on_boss_desk');
      assert.equal(done.result.lesson_report_reminder, lessonReportReminder([`lesson:${x}`]));
      uses = ((await call(core, `/lessons/${x}/uses`)).body.items as typeof uses).filter((use) => use.way !== 'search');
      assert.deepEqual(uses.map((use) => [use.way, (use as unknown as { report: string | null }).report]), [['report', 'none'], ['pull', null]]);
      // Sent back: every row of the quest says so, with the boss's reason.
      const item = ((await call(core, '/desk')).body.items as Array<{ id: string; questId: string }>).find((one) => one.questId === quest)!;
      assert.ok((await call(core, `/desk/${item.id}/send-back`, { method: 'POST', body: { text: '還是會卡' } })).status < 300);
      const after = ((await call(core, `/lessons/${x}/uses`)).body.items as Array<{ way: string; outcome: string; outcomeReason: string }>).filter((use) => use.way !== 'search');
      assert.deepEqual(after.map((use) => [use.outcome, use.outcomeReason]), [['sent-back', '還是會卡'], ['sent-back', '還是會卡']]);
      // As many rows as the database has for it.
      const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'), { readOnly: true });
      for (const id of [x, z]) {
        const listed = ((await call(core, `/lessons/${id}/uses`)).body.items as unknown[]).length;
        assert.equal(listed, (db.prepare('SELECT COUNT(*) AS n FROM lesson_uses WHERE lesson_id = ?').get(id) as { n: number }).n);
      }
      db.close();
      // The debug field of the opening brief.
      const brief = (await call(core, `/members/${member}/opening-brief`)).body;
      assert.ok(Array.isArray(brief.debug) && brief.debug.length === 2, JSON.stringify(brief.debug));
    } finally {
      await core.stop();
    }
  });
});

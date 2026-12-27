import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { SHAPE_CLAIM_FIXED } from '../../src/core/knowledge/shelf.ts';
import { estimateShapeSentence, findingWords, playNoteShapeSentence, shapeAskSentence } from '../../src/core/knowledge/lessons-from-work.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// What the work teaches: one test for each thing asked of it. Stand-ins only: no CLI.

type Body = Record<string, any>;
const ok = async (core: TestCore, pathname: string, options: { method?: string; body?: unknown } = {}): Promise<Body> => {
  const response = await call(core, pathname, options);
  assert.ok(response.status < 300, `${options.method ?? 'GET'} ${pathname} -> ${response.status} ${JSON.stringify(response.body)}`);
  return response.body as Body;
};

/** A project in a new folder, with its engine set ('' leaves it unknown) and members. */
async function project(core: TestCore, name: string, engine = '', memberNames = ['程式']) {
  const folder = core.makeFolder(name);
  const id = (await ok(core, '/projects', { method: 'POST', body: { folderPath: folder } })).id as string;
  if (engine !== '') await ok(core, `/projects/${id}`, { method: 'PATCH', body: { engine } });
  const members: string[] = [];
  for (const memberName of memberNames) members.push(await addMember(core, id, { name: memberName }));
  return { id, folder, members };
}

const tool = async (core: TestCore, member: string, name: string, body: Record<string, unknown>) => (await call(core, `/members/${member}/tools/${name}`, { method: 'POST', body })).body as Body;
const lesson = async (core: TestCore, projectId: string, claim: string, fields: Record<string, unknown> = {}) =>
  (await ok(core, `/projects/${projectId}/lessons`, { method: 'POST', body: { claim, title: `${claim}的做法與原因`, kind: 'method', situation: '做存檔的時候', sources: [{ kind: 'user_said', ref: '老闆說的' }], ...fields } })).lessonId as string;
const quest = async (core: TestCore, member: string, title: string) => (await ok(core, `/members/${member}/quests`, { method: 'POST', body: { title, text: title } })).id as string;
/** The member turns the quest in, with a picture; extra fields go along. */
const turnIn = async (core: TestCore, member: string, questId: string, folder: string, extra: Record<string, unknown> = {}) =>
  (await tool(core, member, 'hand_over', { quest_id: questId, kind: 'done', files: [makePicture(folder)], note: '好了', learned: '沒有', ...extra })).result as Body;
const deskItem = async (core: TestCore, questId: string) => ((await ok(core, '/desk')).items as Array<{ id: string; questId: string }>).find((one) => one.questId === questId)!;
const openDb = (core: TestCore) => new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'), { readOnly: true });

describe('send-backs kept as lessons', () => {
  test('items 1, 2, 4 and 7: the reason word for word as a confirmed pitfall; only the member asked fills it in, once, never the claim', async () => {
    const core = await startTestCore();
    try {
      const p = await project(core, 'castle', '', ['程式', '美術']);
      const [coder, artist] = p.members as [string, string];
      const q = await quest(core, coder, '修存檔');
      assert.equal((await turnIn(core, coder, q, p.folder)).result, 'on_boss_desk');
      const item = await deskItem(core, q);
      // Two characters is short (the window hints); it is sent back and kept all the same.
      const sent = await ok(core, `/desk/${item.id}/send-back`, { method: 'POST', body: { text: '重做', remember: 'pitfall' } });
      const lessonId = sent.keptLesson as string;
      assert.ok(lessonId, JSON.stringify(sent));
      const kept = await ok(core, `/lessons/${lessonId}`);
      assert.equal(kept.claim, '重做');
      assert.equal(kept.kind, 'pitfall');
      assert.equal(kept.trust, 'confirmed');
      const sequence = (((await ok(core, `/quests/${q}`)).trail ?? (await ok(core, `/quests/${q}/trail`)).items) as Array<{ number: number; kind: string }>).findLast((stamp) => stamp.kind === 'sent-back')!.number;
      assert.deepEqual(kept.sources, [{ kind: 'user_said', ref: `quest:${q}#${sequence}` }]);
      assert.deepEqual(kept.shapeAsk && { name: kept.shapeAsk.memberName, done: kept.shapeAsk.doneAt }, { name: '程式', done: null });

      // Another member may not.
      const stranger = await call(core, `/members/${artist}/tools/shape_lesson`, { method: 'POST', body: { ref: `lesson:${lessonId}`, title: '存檔前要先確認版本號才寫入', situation: '改存檔格式的時候', trigger: '要寫入存檔之前' } });
      assert.equal(JSON.stringify(stranger.body).includes('not_asked'), true, JSON.stringify(stranger.body));
      // The claim is the boss's.
      const withClaim = await tool(core, coder, 'shape_lesson', { ref: `lesson:${lessonId}`, claim: '改掉', title: '存檔前要先確認版本號才寫入', situation: '改存檔格式的時候', trigger: '要寫入存檔之前' });
      assert.ok(JSON.stringify(withClaim).includes(SHAPE_CLAIM_FIXED.replace(/'/g, '')) || JSON.stringify(withClaim).includes('claim_fixed'), JSON.stringify(withClaim));
      const shaped = await tool(core, coder, 'shape_lesson', { ref: `lesson:${lessonId}`, title: '存檔前要先確認版本號才寫入', situation: '改存檔格式的時候', trigger: '要寫入存檔之前' });
      assert.ok(JSON.stringify(shaped).includes('存檔前要先確認版本號才寫入'), JSON.stringify(shaped));
      const after = await ok(core, `/lessons/${lessonId}`);
      assert.equal(after.title, '存檔前要先確認版本號才寫入');
      assert.equal(after.claim, '重做', 'the claim is not changed');
      assert.equal(after.kind, 'pitfall', 'nor the kind');
      assert.ok(after.shapeAsk.doneAt);
      // Filling it in is not writing a new lesson: the turn-in's "this time" count stays 0.
      assert.equal((await ok(core, `/members/${coder}/written?since=2000-01-01`)).lessons, 0);
      // Once.
      const again = await tool(core, coder, 'shape_lesson', { ref: `lesson:${lessonId}`, title: '存檔前要先確認版本號再寫入', situation: '改存檔格式的時候', trigger: '要寫入存檔之前' });
      assert.ok(JSON.stringify(again).includes('already_shaped'), JSON.stringify(again));
    } finally {
      await core.stop();
    }
  });

  test('a rule kept from a send-back is in force at once; a bad remember or blame sends nothing back', async () => {
    const core = await startTestCore();
    try {
      const p = await project(core, 'castle');
      const coder = p.members[0]!;
      const q = await quest(core, coder, '修存檔');
      await turnIn(core, coder, q, p.folder);
      const item = await deskItem(core, q);
      assert.equal((await call(core, `/desk/${item.id}/send-back`, { method: 'POST', body: { text: '不對', remember: 'method' } })).status, 422);
      assert.equal((await call(core, `/desk/${item.id}/send-back`, { method: 'POST', body: { text: '不對', blame: ['lst_nothere'] } })).status, 422);
      assert.ok(await deskItem(core, q), 'still on the desk');
      const sent = await ok(core, `/desk/${item.id}/send-back`, { method: 'POST', body: { text: '所有存檔都要先備份再覆寫', remember: 'rule' } });
      const rule = await ok(core, `/lessons/${sent.keptLesson}`);
      assert.equal(rule.kind, 'rule');
      assert.equal(rule.state, 'active');
      assert.equal(rule.trust, 'confirmed');
    } finally {
      await core.stop();
    }
  });

  test('items 3 and 5: the lessons used are the pulled ones; the one the boss names gets a doubt by the boss, a use row and counts twice', async () => {
    const core = await startTestCore();
    try {
      const p = await project(core, 'castle');
      const coder = p.members[0]!;
      const pulled = await lesson(core, p.id, '讀檔前先檢查存檔的版本');
      const onlySeen = await lesson(core, p.id, '存檔要分批寫進硬碟');
      const q = await quest(core, coder, '修存檔');
      // Nothing pulled yet, nothing listed.
      assert.deepEqual((await ok(core, `/quests/${q}/used-lessons`)).items, []);
      await tool(core, coder, 'ask_shelf', { question: '存檔要分批寫進硬碟' });
      await tool(core, coder, 'pull_from_shelf', { ref: `lesson:${pulled}` });
      assert.deepEqual(((await ok(core, `/quests/${q}/used-lessons`)).items as Body[]).map((one) => one.lessonId), [pulled], 'a search result is not used');
      await turnIn(core, coder, q, p.folder, { lesson_report: [{ ref: `lesson:${pulled}`, outcome: 'followed' }] });
      const item = await deskItem(core, q);
      assert.equal((await call(core, `/desk/${item.id}/send-back`, { method: 'POST', body: { text: '還是會卡', blame: [onlySeen] } })).status, 422, 'only a used lesson');
      await ok(core, `/desk/${item.id}/send-back`, { method: 'POST', body: { text: '還是會卡', blame: [`lesson:${pulled}`] } });
      const blamed = await ok(core, `/lessons/${pulled}`);
      assert.deepEqual(blamed.doubts.map((doubt: Body) => [doubt.by, doubt.reason]), [['boss', '還是會卡']]);
      // Followed once, in a quest sent back and named: it counts twice (7-E A).
      assert.deepEqual(blamed.results, { followed: 2, accepted: 0, score: 1 / 4 });
      const uses = (await ok(core, `/lessons/${pulled}/uses`)).items as Body[];
      assert.ok(uses.some((use) => use.way === 'blame' && use.memberId === 'boss'), JSON.stringify(uses));
      assert.equal((await ok(core, `/lessons/${onlySeen}`)).doubts.length, 0);
    } finally {
      await core.stop();
    }
  });

  test('item 6: a studio lesson named stops reaching this project only; the original is not touched', async () => {
    const core = await startTestCore();
    try {
      const a = await project(core, '城堡遊戲', 'unity-6');
      const b = await project(core, '太空射擊', 'unity-6');
      const original = await lesson(core, a.id, 'Input System 要先在 Player Settings 切換', { kind: 'pitfall', reach: 'engine' });
      const placed = await ok(core, `/lessons/${original}/studio`, { method: 'POST', body: { reach: 'engine' } });
      const studioId = placed.id as string;
      const coder = b.members[0]!;
      const q = await quest(core, coder, '做輸入');
      await tool(core, coder, 'pull_from_shelf', { ref: `lesson:${studioId}` });
      assert.deepEqual(((await ok(core, `/quests/${q}/used-lessons`)).items as Body[]).map((one) => [one.lessonId, one.studio]), [[studioId, true]]);
      await turnIn(core, coder, q, b.folder);
      const item = await deskItem(core, q);
      await ok(core, `/desk/${item.id}/send-back`, { method: 'POST', body: { text: '照那則做反而讀不到輸入', blame: [studioId] } });
      const db = openDb(core);
      const doubts = db.prepare('SELECT project_id, member_id FROM studio_doubts WHERE studio_lesson_id = ?').all(studioId).map((row) => ({ ...row }));
      db.close();
      assert.deepEqual(doubts, [{ project_id: b.id, member_id: 'boss' }]);
      assert.deepEqual(await ok(core, `/projects/${b.id}/studio-line`), { count: 0, seen: false });
      assert.equal((await ok(core, `/lessons/${original}`)).doubts.length, 0, 'the original is not doubted');
      assert.equal((await ok(core, `/studio-lessons/${studioId}`)).state, 'active');
    } finally {
      await core.stop();
    }
  });
});

describe('findings and play notes', () => {
  test('item 1: three findings, the second kept on taking it: one lesson, its words assembled, written by the member', async () => {
    const core = await startTestCore();
    try {
      const p = await project(core, 'castle', '', ['測試']);
      const tester = p.members[0]!;
      const q = await quest(core, tester, '試玩第一關');
      const findings = [
        { what: '跳躍鍵按住不放會連跳' },
        { what: '第一關的門打不開', steps: '1. 拿鑰匙\n2. 走到門前按 E', expected: '門打開', actual: '沒有反應' },
        { what: '背景音樂第二次播放時沒有聲音', actual: '靜音' },
      ];
      assert.equal((await turnIn(core, tester, q, p.folder, { findings })).result, 'on_boss_desk');
      const listed = (await ok(core, `/quests/${q}/findings`)).items as Body[];
      assert.deepEqual(listed.map((one) => [one.number, one.what]), findings.map((one, index) => [index + 1, one.what]));
      const item = await deskItem(core, q);
      const accepted = await ok(core, `/desk/${item.id}/accept`, { method: 'POST', body: { keep_findings: [{ number: 2 }] } });
      assert.equal(accepted.keptLessons.length, 1);
      const kept = await ok(core, `/lessons/${accepted.keptLessons[0]}`);
      assert.equal(kept.claim, '第一關的門打不開（預期：門打開；實際：沒有反應）');
      assert.equal(kept.claim, findingWords({ what: findings[1]!.what, steps: '', expected: '門打開', actual: '沒有反應' }).claim);
      assert.equal(kept.detail, '1. 拿鑰匙\n2. 走到門前按 E');
      assert.equal(kept.kind, 'result');
      assert.equal(kept.trust, 'confirmed');
      assert.equal(kept.authorKind ?? kept.author_kind ?? kept.versions[0].authorKind, 'member');
      assert.equal(kept.versions[0].authorId, tester);
      assert.equal(kept.sources[0].kind, 'test');
      assert.equal(findingWords({ what: '只有一句', steps: '', expected: '', actual: '' }).claim, '只有一句');
    } finally {
      await core.stop();
    }
  });

  test('items 3 and 4: findings ticked but sent back keep nothing; a finding as a rule refuses and takes nothing', async () => {
    const core = await startTestCore();
    try {
      const p = await project(core, 'castle', '', ['測試']);
      const tester = p.members[0]!;
      const q = await quest(core, tester, '試玩第一關');
      await turnIn(core, tester, q, p.folder, { findings: [{ what: '第一關的門打不開' }] });
      const item = await deskItem(core, q);
      const before = ((await ok(core, `/projects/${p.id}/shelf`)).items as unknown[]).length;
      // Item 4.
      const asRule = await call(core, `/desk/${item.id}/accept`, { method: 'POST', body: { keep_findings: [{ number: 1, kind: 'rule' }] } });
      assert.equal(asRule.status, 422);
      assert.equal((asRule.body as Body).code, 'invalid_kind');
      assert.ok(await deskItem(core, q), 'not taken');
      assert.equal((await ok(core, `/quests/${q}`)).acceptedAt ?? null, null);
      // Item 3.
      await ok(core, `/desk/${item.id}/send-back`, { method: 'POST', body: { text: '再試一次', keep_findings: [{ number: 1 }] } });
      assert.equal(((await ok(core, `/projects/${p.id}/shelf`)).items as unknown[]).length, before);
      // Too many findings refuse the turn-in itself; nothing is handed over.
      const many = await tool(core, tester, 'hand_over', { quest_id: q, kind: 'done', files: [makePicture(p.folder)], note: '好了', findings: Array.from({ length: 11 }, (_, index) => ({ what: `第 ${index + 1} 個` })) });
      assert.ok(JSON.stringify(many).includes('invalid_findings'), JSON.stringify(many));
    } finally {
      await core.stop();
    }
  });

  test('item 2: a play note on a quest is a confirmed result, with a lesson-noted stamp; the holder is asked to fill it in', async () => {
    const core = await startTestCore();
    try {
      const p = await project(core, 'castle', '', ['企劃']);
      const planner = p.members[0]!;
      const q = await quest(core, planner, '調第一關的節奏');
      const noted = await ok(core, `/projects/${p.id}/play-notes`, { method: 'POST', body: { text: '第一關太長，玩到一半就想關掉', questId: q } });
      const kept = await ok(core, `/lessons/${noted.lessonId}`);
      assert.equal(kept.kind, 'result');
      assert.equal(kept.trust, 'confirmed');
      assert.equal(kept.claim, '第一關太長，玩到一半就想關掉');
      assert.equal(kept.shapeAsk.memberName, '企劃');
      const db = openDb(core);
      const stamp = db.prepare("SELECT note FROM stamps WHERE quest_id = ? AND kind = 'lesson-noted'").get(q) as { note: string };
      db.close();
      assert.equal(stamp.note, `lesson:${noted.lessonId}`);
      // On no quest: nobody is asked.
      const loose = await ok(core, `/projects/${p.id}/play-notes`, { method: 'POST', body: { text: '跳躍的手感太滑' } });
      assert.equal((await ok(core, `/lessons/${loose.lessonId}`)).shapeAsk, null);
      for (const sentence of [shapeAskSentence, estimateShapeSentence, playNoteShapeSentence]) assert.ok(sentence('lst_x').includes('lesson:lst_x') && sentence('lst_x').includes('shape_lesson'));
    } finally {
      await core.stop();
    }
  });
});

describe('estimates against the actual', () => {
  test('items 1 to 3: an estimate shows on its quest; an actual 25% off asks once, 記住 keeps both numbers; 17% off does not ask', async () => {
    const core = await startTestCore();
    try {
      const p = await project(core, 'castle', '', ['數值', '測試']);
      const [numbers, tester] = p.members as [string, string];
      const plan = await quest(core, numbers, '定第一關長度');
      const done = await turnIn(core, numbers, plan, p.folder, { estimates: [{ what: '第一關通關時間', value: 3, unit: '分鐘' }, { what: '第二關通關時間', value: 4, unit: '分鐘' }] });
      assert.equal(done.estimates.length, 2);
      const [first, second] = done.estimates as [string, string];
      // Item 1.
      const shown = (await ok(core, `/quests/${plan}/estimates`)).items as Body[];
      assert.deepEqual(shown.map((one) => [one.what, one.value, one.unit, one.actual]), [['第一關通關時間', 3, '分鐘', null], ['第二關通關時間', 4, '分鐘', null]]);
      await ok(core, `/desk/${(await deskItem(core, plan)).id}/accept`, { method: 'POST', body: {} });
      // The tester finds the ids with quest_read.
      const read = await tool(core, tester, 'quest_read', { quest_id: plan });
      assert.ok(JSON.stringify(read).includes(first), JSON.stringify(read));
      const check = await quest(core, tester, '量第一關');
      const measured = await turnIn(core, tester, check, p.folder, { measured: [{ estimate: first, value: 7, how: '三個人各玩一次取平均' }, { estimate: second, value: 3.5 }] });
      assert.equal(measured.measured_refused, undefined, JSON.stringify(measured));
      // 3 against 7 asks; 4 against 3.5 (12.5%) does not.
      const gaps = (await ok(core, '/estimate-gaps')).items as Body[];
      assert.deepEqual(gaps.map((gap) => gap.id), [first]);
      const kept = await ok(core, `/estimate-gaps/${first}/keep`, { method: 'POST', body: {} });
      assert.equal(kept.claim, '第一關通關時間：預估 3 分鐘，實際 7 分鐘（+133%）');
      const lessonView = await ok(core, `/lessons/${kept.lessonId}`);
      assert.equal(lessonView.kind, 'result');
      assert.equal(lessonView.shapeAsk.memberName, '數值');
      assert.deepEqual((await ok(core, '/estimate-gaps')).items, [], 'asked once');
      const both = (await ok(core, `/quests/${plan}/estimates`)).items as Body[];
      assert.deepEqual(both.map((one) => [one.value, one.actual.value]), [[3, 7], [4, 3.5]]);
      // The estimate's member may write the detail too.
      const shaped = await tool(core, numbers, 'shape_lesson', { ref: `lesson:${kept.lessonId}`, title: '第一關通關時間估得太短了', situation: '估關卡長度的時候', trigger: '定關卡長度之前', detail: '估的時候沒算到第一次玩要看教學' });
      assert.ok(JSON.stringify(shaped).includes('第一關通關時間估得太短了'), JSON.stringify(shaped));
      assert.equal((await ok(core, `/lessons/${kept.lessonId}`)).detail, '估的時候沒算到第一次玩要看教學');
      // A later actual far off again asks again; 不用 answers it.
      await ok(core, `/estimates/${first}/actuals`, { method: 'POST', body: { value: 9 } });
      assert.deepEqual(((await ok(core, '/estimate-gaps')).items as Body[]).map((gap) => gap.id), [first]);
      assert.equal((await call(core, `/estimate-gaps/${first}/dismiss`, { method: 'POST', body: {} })).status, 204);
      assert.deepEqual((await ok(core, '/estimate-gaps')).items, []);
      assert.equal((await call(core, `/estimate-gaps/${first}/keep`, { method: 'POST', body: {} })).status, 409);
    } finally {
      await core.stop();
    }
  });

  test('item 4: a measured value against another project\'s estimate is refused alone; the turn-in goes through', async () => {
    const core = await startTestCore();
    try {
      const a = await project(core, 'castle', '', ['數值']);
      const b = await project(core, 'space', '', ['測試']);
      const plan = await quest(core, a.members[0]!, '定第一關長度');
      const [elsewhere] = (await turnIn(core, a.members[0]!, plan, a.folder, { estimates: [{ what: '第一關通關時間', value: 3, unit: '分鐘' }] })).estimates as [string];
      const check = await quest(core, b.members[0]!, '量第一關');
      const done = await turnIn(core, b.members[0]!, check, b.folder, { measured: [{ estimate: elsewhere, value: 7 }] });
      assert.equal(done.result, 'on_boss_desk');
      assert.deepEqual(done.measured_refused.map((one: Body) => one.estimate), [elsewhere]);
      assert.equal(((await ok(core, `/quests/${plan}/estimates`)).items as Body[])[0]!.actual, null);
    } finally {
      await core.stop();
    }
  });
});

describe('removing a project', () => {
  for (const how of ['archived', 'deleted'] as const) {
    test(`removed and ${how}: no row of the four new tables is left behind`, async () => {
      const core = await startTestCore();
      try {
        const p = await project(core, 'castle', '', ['數值', '測試']);
        const [numbers, tester] = p.members as [string, string];
        const plan = await quest(core, numbers, '定第一關長度');
        const [estimate] = (await turnIn(core, numbers, plan, p.folder, { estimates: [{ what: '第一關通關時間', value: 3, unit: '分鐘' }], findings: [{ what: '第一關的門打不開' }] })).estimates as [string];
        await ok(core, `/desk/${(await deskItem(core, plan)).id}/send-back`, { method: 'POST', body: { text: '時間估得太短', remember: 'pitfall' } });
        await ok(core, `/estimates/${estimate}/actuals`, { method: 'POST', body: { value: 7 } });
        const check = await quest(core, tester, '量第一關');
        await turnIn(core, tester, check, p.folder, { measured: [{ estimate, value: 8 }] });
        const count = () => {
          const db = openDb(core);
          const counts = Object.fromEntries(['lesson_shape_asks', 'quest_findings', 'quest_estimates', 'estimate_actuals'].map((table) => [table, (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n]));
          db.close();
          return counts;
        };
        assert.deepEqual(count(), { lesson_shape_asks: 1, quest_findings: 1, quest_estimates: 1, estimate_actuals: 2 });
        const removed = await call(core, `/projects/${p.id}${how === 'deleted' ? '?knowledge=delete' : ''}`, { method: 'DELETE' });
        assert.ok(removed.status < 300, JSON.stringify(removed.body));
        assert.deepEqual(count(), { lesson_shape_asks: 0, quest_findings: 0, quest_estimates: 0, estimate_actuals: 0 });
      } finally {
        await core.stop();
      }
    });
  }
});

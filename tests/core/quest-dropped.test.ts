import assert from 'node:assert/strict';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { API_REVISION, REVISION_HEADER, type Quest } from '../../src/shared/api-types.ts';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { LessonRecord } from '../../src/core/knowledge/lesson-record.ts';
import { lessonUses } from '../../src/core/knowledge/lesson-uses.ts';
import { teamTools } from '../../src/core/teamwork/tools.ts';
import type { Drawer } from '../../src/core/teamwork/drawer.ts';
import { Teamwork, type TeamMember } from '../../src/core/teamwork/teamwork.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// 「不做了」: over like one taken in, and counted nowhere as taken in.

const STAMP = '2026-12-19T00:00:00.000Z';

describe('dropping a quest, wherever it stands', () => {
  const members: TeamMember[] = [
    { id: 'm_code', project_id: 'prj_a', name: '程式', role_id: 'engineer' },
    { id: 'm_art', project_id: 'prj_a', name: '美術', role_id: 'artist' },
  ];
  let dir: string;
  let db: DatabaseSync;
  let team: Teamwork;
  let free: boolean;
  let terminal: Record<string, string[]>;
  let ended: string[];

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-dropped-'));
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'a', dir, dir, STAMP, STAMP);
    members.forEach((member, position) =>
      db.prepare('INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(member.id, member.project_id, member.role_id, 'claude-code', member.name, position, STAMP, STAMP),
    );
    db.prepare("INSERT INTO service_members (id, project_id, name, role, server_id, call_tool, cost_mode, terms_agreed_at, out_folder, position, created_at) VALUES ('svc_a', 'prj_a', '立體工坊', '3D 模型', 'srv', 'make', 'own', ?, 'out', 0, ?)").run(STAMP, STAMP);
    makePicture(dir, 'proof.png');
    free = true;
    terminal = { m_code: [], m_art: [] };
    ended = [];
    team = new Teamwork({
      db,
      events: new EventHub(),
      member: (id) => members.find((member) => member.id === id),
      membersOf: () => members,
      membersNamed: (name) => members.filter((member) => member.name === name),
      roleTitle: (roleId) => roleId,
      canReceive: () => free,
      deliver: (id, text) => void terminal[id]!.push(text),
      defaultStaminaMs: () => null,
      pictures: { profileFolder: path.join(dir, 'profile'), projectFolder: () => dir, languageOf: (id) => (id === 'm_code' ? 'zh-TW' : 'en') },
      questEnded: (questId) => void ended.push(questId),
    });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const give = (title = '跳躍') => team.assign('m_code', { title, text: title }).id;
  const code = (run: () => unknown): string => {
    try {
      run();
    } catch (error) {
      return (error as { code: string }).code;
    }
    return 'no error';
  };
  const waiting = () => (db.prepare('SELECT COUNT(*) AS n FROM deliveries').get() as { n: number }).n;
  const over = (quest: Quest) => {
    assert.ok(quest.droppedAt !== null && quest.acceptedAt === quest.droppedAt, 'over, at the same time');
    assert.equal(quest.holder.kind, 'boss');
  };

  test('in a member\'s hands: it is told once, in its language, with the reason; nobody is asked to write a skill card', () => {
    const quest = give();
    let written = 0;
    team.onAccepted = () => void (written += 1);
    over(team.drop(quest, { reason: '  改用別的玩法 ' }));
    assert.deepEqual(terminal['m_code']!.slice(1), [`[LUDYN 差事 ${quest}「跳躍」] ⟦user⟧決定這件不做了，請停下來，不用交。改用別的玩法`]);
    const last = team.trail(quest).at(-1)!;
    assert.deepEqual([last.kind, last.actor, last.fromName, last.to, last.note], ['dropped', 'boss', '程式', null, '改用別的玩法']);
    assert.deepEqual([ended, written], [[quest], 0]);
    assert.deepEqual([team.mine('m_code'), team.counts('m_code'), team.currentQuestOf('m_code')], [[], { inHand: 0, upNext: 0 }, null]);
    const answer = team.handOver('m_code', { quest_id: quest, to: 'boss', kind: 'done', note: '好了', files: ['proof.png'] });
    assert.deepEqual([answer.result, /decided not to do/.test(answer.reason)], ['refused', true]);
    assert.equal(code(() => team.drop(quest, {})), 'quest_finished');
    assert.equal(code(() => team.move(quest, { memberId: 'm_art' })), 'quest_finished');
  });

  test('not delivered yet: the member never hears of it', () => {
    free = false;
    const quest = give();
    over(team.drop(quest, {}));
    assert.deepEqual([waiting(), terminal['m_code']], [0, []]);
  });

  test('on the user\'s desk: the item is gone; one who asked and waits is told, one who turned it in is not', () => {
    const asked = give('問一下');
    team.handOver('m_code', { quest_id: asked, to: 'boss', kind: 'ask', note: '要幾格？' });
    const done = give('做完了');
    team.handOver('m_code', { quest_id: done, to: 'boss', kind: 'done', note: '好了', files: ['proof.png'] });
    terminal['m_code'] = [];
    for (const quest of [asked, done]) over(team.drop(quest, {}));
    assert.equal(team.desk().length, 0);
    assert.deepEqual(terminal['m_code']!.map((text) => text.includes(asked)), [true]);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM desk_items WHERE handled_how = 'dropped'").get() as { n: number }).n, 2);
  });

  test('a member stopped on a question in its terminal stays on the desk: it is still stopped', () => {
    const quest = give();
    team.putStopped('m_code', '要覆寫嗎？', 'confirm');
    team.drop(quest, {});
    assert.deepEqual(team.desk().map((item) => [item.kind, item.memberId]), [['stopped', 'm_code']]);
  });

  test('in a service member\'s hands, and in the user\'s own', () => {
    over(team.drop(team.assignService('svc_a', { title: '守衛', text: '守衛' }).id, {}));
    over(team.drop(team.keepForUser('prj_a', '買素材', '').id, {}));
    assert.deepEqual(terminal, { m_code: [], m_art: [] });
  });

  test('parts still out go with it and their holders are told; one that came back stays as it is; a part alone cannot', () => {
    team.setLine('m_code', 'm_art', 'direct');
    const quest = give('城門');
    team.splitUp('m_code', { quest_id: quest, parts: [{ to: '美術', title: '貼圖', note: '貼圖' }, { to: '美術', title: '模型', note: '模型' }] });
    const [first, second] = team.list().filter((one) => one.parentId === quest).map((one) => one.id);
    team.handOver('m_art', { quest_id: first!, to: 'boss', kind: 'done', note: '好了', files: ['proof.png'] });
    assert.equal(code(() => team.drop(second!, {})), 'not_droppable');
    // The second part went in once the first was out of its hands.
    team.pumpAll();
    assert.equal(team.get(second!).upNext, false);
    terminal['m_art'] = [];
    team.drop(quest, {});
    over(team.get(second!));
    assert.equal(team.get(first!).droppedAt, null);
    assert.deepEqual(terminal['m_art'], [`[LUDYN quest ${second} "模型"] ⟦User⟧ decided not to do this one. Stop working on it; there is nothing to hand in.`]);
    assert.deepEqual(team.get(quest).parts, { out: 1, back: 1 }, 'a dropped part is neither out nor back');
    assert.deepEqual([team.desk().length, [...ended].sort()], [0, [first, second, quest].sort()]);
  });

  test('one that prepares something for LUDYN cannot be dropped, and says so', () => {
    const quest = give('追問');
    db.prepare("INSERT INTO design_rounds (id, project_id, kind, member_id, quest_id, chapters, created_at) VALUES ('rnd_1', 'prj_a', 'question', 'm_code', ?, '[]', ?)").run(quest, STAMP);
    assert.deepEqual([team.get(quest).preparing, code(() => team.drop(quest, {})), team.get(quest).acceptedAt], [true, 'not_droppable', null]);
    assert.equal('preparing' in team.get(give()), false);
    assert.equal(code(() => team.drop(give(), { reason: 'x'.repeat(2001) })), 'reason_too_long');
  });

  test('what a member reads of it, and what it says of the lessons used in it: nothing', () => {
    const quest = give();
    const reader = teamTools(team, {} as Drawer).find((tool) => tool.name === 'quest_read')!;
    const read = () => reader.run('m_code', { quest_id: quest }) as { finished: boolean; dropped?: boolean };
    assert.deepEqual([read().finished, 'dropped' in read()], [false, false]);
    db.prepare("INSERT INTO knowledge_uses (quest_id, project_id, entity, entity_id, at) VALUES (?, 'prj_a', 'lesson', 'lsn_1', ?)").run(quest, STAMP);
    db.prepare("INSERT INTO lesson_uses (project_id, lesson_id, member_id, quest_id, way, report, at) VALUES ('prj_a', 'lsn_1', 'm_code', ?, 'report', 'followed', ?)").run(quest, STAMP);
    const record = new LessonRecord(db);
    team.handOver('m_code', { quest_id: quest, to: 'boss', kind: 'done', note: '好了', files: ['proof.png'] });
    team.sendBack(team.desk()[0]!.id, { text: '再來' });
    assert.deepEqual([lessonUses(db, 'prj_a').get('lsn_1'), record.uses('lsn_1')[0]!.outcome], [{ used: 1, accepted: 0 }, 'sent-back']);
    team.drop(quest, {});
    assert.deepEqual([read().finished, read().dropped], [true, true]);
    assert.deepEqual([lessonUses(db, 'prj_a').get('lsn_1'), record.uses('lsn_1')[0]!.outcome], [undefined, null]);
  });
});

describe('what the pages say after one was dropped', () => {
  let core: TestCore;
  beforeEach(async () => void (core = await startTestCore()));
  afterEach(() => core.stop());
  const api = async (pathname: string, method = 'GET', body?: unknown) => {
    const answer = await call(core, pathname, body === undefined ? { method } : { method, body });
    assert.ok(answer.status < 300, `${method} ${pathname}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };

  test('progress, the milestone, the next steps, the design doc and the idea; from the window only; the same after a restart', async () => {
    const folder = core.makeFolder('castle');
    const projectId = (await api('/projects', 'POST', { folderPath: folder })).id;
    const member = await addMember(core, projectId, { roleId: 'engineer', name: '程式' });
    const doc = await api(`/projects/${projectId}/design-doc`, 'POST', { inProject: true, title: '城堡', chapters: [{ title: '核心循環' }, { title: '關卡' }] });
    const [loop, stage] = doc.chapters as Array<{ chapterId: string; file: string }>;
    for (const chapter of [loop!, stage!]) {
      const url = `/projects/${projectId}/design-doc/chapters/${chapter.chapterId}`;
      await api(`${url}/text`, 'PUT', { text: `${readFileSync(path.join(folder, 'design-doc', chapter.file), 'utf8')}\n第一段要做的事。\n` });
      await api(`${url}/flags`, 'PATCH', { ready: true });
    }
    const startFrom = async (chapterId: string, title: string): Promise<string> => {
      const link = await api(`/projects/${projectId}/design-links`, 'POST', { chapterId, passage: '第一段要做的事。' });
      const quest = await api(`/members/${member}/quests`, 'POST', { title, text: title });
      await api(`/design-links/${link.linkId}/attach`, 'POST', { questId: quest.id });
      return quest.id;
    };
    const finish = async (questId: string) => {
      await api(`/members/${member}/tools/hand_over`, 'POST', { quest_id: questId, to: 'boss', kind: 'done', note: '好了', files: [makePicture(folder)] });
      await api(`/desk/${(await api('/desk')).items.find((one: { questId: string }) => one.questId === questId).id}/accept`, 'POST', {});
    };
    await api(`/projects/${projectId}/piles`, 'POST', { name: '這週' });
    const board = await api(`/projects/${projectId}/bench`);
    const scrap = await api(`/projects/${projectId}/scraps`, 'POST', { body: '二段跳', pileId: board.piles[0].id });
    const launched = await api(`/projects/${projectId}/launches`, 'POST', { scrapIds: [scrap.id], memberId: member, title: '二段跳', text: '' });
    const made = await startFrom(loop!.chapterId, '跳躍');
    const unwanted = await startFrom(stage!.chapterId, '迷宮');
    await api(`/projects/${projectId}/milestones`, 'POST', { name: '可玩', chapterIds: [loop!.chapterId, stage!.chapterId] });
    await api(`/projects/${projectId}/milestones`, 'POST', { name: '只有迷宮', chapterIds: [stage!.chapterId] });
    await finish(made);

    const drop = `/quests/${unwanted}/drop`;
    assert.equal((await call(core, drop, { method: 'POST', body: {}, headers: { [REVISION_HEADER]: String(API_REVISION) } })).body.code, 'window_only');
    assert.equal((await api(drop, 'POST', { reason: '太大' })).droppedAt !== null, true);
    await api(`/quests/${launched.questId}/drop`, 'POST', {});

    const look = async () => {
      const progress = await api(`/projects/${projectId}/progress`);
      const links = (await api(`/quests/${unwanted}/design-links`)).links as Array<{ questId: string; finished: boolean; dropped: boolean }>;
      const idea = (await api(`/projects/${projectId}/bench`)).piles.flatMap((pile: { scraps: unknown[] }) => pile.scraps).find((one: { id: string }) => one.id === scrap.id);
      const steps = (await api(`/projects/${projectId}/next-steps`)).items as Array<{ rule: string }>;
      return {
        counted: [progress.counted.byStanding.accepted, progress.counted.total, progress.counted.percent],
        chapters: progress.chapters.map((one: { quests: unknown[]; dropped: number }) => [one.quests.length, one.dropped]),
        elsewhere: [progress.unlinked.length, progress.stuck.length],
        milestones: progress.milestones.map((one: { reachedAt: string | null; chaptersLeft: string[] }) => [one.reachedAt !== null, one.chaptersLeft.length]),
        askedForAQuest: steps.some((step) => step.rule === 'chapter_without_quest'),
        link: links.filter((one) => one.questId === unwanted).map((one) => [one.finished, one.dropped]),
        idea: idea.stamps.map((stamp: { state: string }) => stamp.state),
      };
    };
    const expected = { counted: [1, 1, 100], chapters: [[1, 0], [0, 1]], elsewhere: [0, 0], milestones: [[true, 0], [false, 0]], askedForAQuest: false, link: [[true, true]], idea: ['dropped'] };
    assert.deepEqual(await look(), expected);
    await core.restart();
    assert.deepEqual(await look(), expected);
  });
});

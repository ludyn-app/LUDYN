import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// Through a real core: a quest accepted takes back its window passes granted "until the quest ends". Other quests',
// other members' and timed passes stay. The passes are put in the database as a member's play_open and the user's
// answer leave them (the play window itself is not built yet).

let core: TestCore;
let projectId: string;
let folder: string;
const api = (pathname: string, method = 'GET', body?: unknown) => call(core, pathname, body === undefined ? { method } : { method, body });
const db = () => new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
const grantedPass = (id: string, memberId: string, questId: string | null, expires: 'quest_end' | '30m') => {
  const handle = db();
  try {
    const expiresAt = expires === 'quest_end' ? null : new Date(Date.now() + 30 * 60_000).toISOString();
    handle
      .prepare("INSERT INTO window_passes (id, project_id, member_id, quest_id, sites, level_asked, level_granted, expires, expires_at, state, asked_at, answered_at) VALUES (?, ?, ?, ?, '[\"https://商店.example\"]', 'operate', 'operate', ?, ?, 'granted', ?, ?)")
      .run(id, projectId, memberId, questId, expires, expiresAt, new Date().toISOString(), new Date().toISOString());
  } finally {
    handle.close();
  }
};
const stateOf = (id: string) => {
  const handle = db();
  try {
    return { ...(handle.prepare('SELECT state, ended_why FROM window_passes WHERE id = ?').get(id) as { state: string; ended_why: string | null }) };
  } finally {
    handle.close();
  }
};

before(async () => {
  core = await startTestCore();
  folder = core.makeFolder('castle');
  projectId = (await api('/projects', 'POST', { folderPath: folder })).body.id;
});
after(() => core.stop());

test('a quest accepted: its "until the quest ends" passes are taken back; a timed one, another quest\'s and another member\'s stay', async () => {
  const member = await addMember(core, projectId, { name: '程式' });
  const other = await addMember(core, projectId, { name: '美術' });
  const quest = (await api(`/members/${member}/quests`, 'POST', { title: '商店頁', text: '做商店頁' })).body.id as string;
  const otherQuest = (await api(`/members/${other}/quests`, 'POST', { title: '圖示', text: '畫圖示' })).body.id as string;
  grantedPass('wps_end1', member, quest, 'quest_end');
  grantedPass('wps_timed', member, quest, '30m');
  grantedPass('wps_otherq', other, otherQuest, 'quest_end');
  grantedPass('wps_noquest', member, null, 'quest_end');

  const done = await api(`/members/${member}/tools/hand_over`, 'POST', { quest_id: quest, kind: 'done', files: [makePicture(folder)], note: '好了' });
  assert.equal(done.body.ok, true, JSON.stringify(done.body));
  assert.deepEqual(stateOf('wps_end1'), { state: 'granted', ended_why: null }, 'turned in, not yet accepted: still granted');
  const item = (await api('/desk')).body.items.find((candidate: { questId: string }) => candidate.questId === quest);
  await api(`/desk/${item.id}/accept`, 'POST', {});

  assert.deepEqual(stateOf('wps_end1'), { state: 'revoked', ended_why: 'quest_end' });
  assert.deepEqual(stateOf('wps_timed'), { state: 'granted', ended_why: null }, 'a timed pass keeps its own time');
  assert.deepEqual(stateOf('wps_otherq'), { state: 'granted', ended_why: null }, 'another member, another quest');
  assert.deepEqual(stateOf('wps_noquest'), { state: 'granted', ended_why: null }, 'asked with no quest');
});

test('a part that comes back (the part is accepted as it returns): its passes end too, the main quest\'s stay', async () => {
  const lead = await addMember(core, projectId, { name: '企劃' });
  const helper = await addMember(core, projectId, { name: '測試' });
  // Lines both ways, so the part goes out and comes back without stopping on the desk.
  await api('/lines', 'PUT', { fromMemberId: lead, toMemberId: helper, mode: 'direct' });
  await api('/lines', 'PUT', { fromMemberId: helper, toMemberId: lead, mode: 'direct' });
  const main = (await api(`/members/${lead}/quests`, 'POST', { title: '關卡', text: '做關卡' })).body.id as string;
  const split = await api(`/members/${lead}/tools/split_up`, 'POST', { quest_id: main, parts: [{ to: '測試', title: '測關卡', note: '測一下' }] });
  assert.equal(split.body.ok, true, JSON.stringify(split.body));
  const part = (split.body.result.parts as Array<{ part_id: string }>)[0]!.part_id;
  assert.ok(part, JSON.stringify(split.body.result));
  grantedPass('wps_part', helper, part, 'quest_end');
  grantedPass('wps_main', lead, main, 'quest_end');
  const back = await api(`/members/${helper}/tools/hand_over`, 'POST', { quest_id: part, kind: 'done', files: [makePicture(folder, 'part.png')], note: '測好了' });
  assert.equal(back.body.ok, true, JSON.stringify(back.body));
  assert.deepEqual(stateOf('wps_part'), { state: 'revoked', ended_why: 'quest_end' });
  assert.deepEqual(stateOf('wps_main'), { state: 'granted', ended_why: null });
});

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// Through a real core: a skill card proposal, a note dropped in the drawer and a lesson put on the shelf, made in a
// turn that read external sites in the play window, keep those sites. The turn and the reads are put in the database
// as the worksheet and the play window's log leave them.

let core: TestCore;
let projectId: string;
let folder: string;
const api = (pathname: string, method = 'GET', body?: unknown) => call(core, pathname, body === undefined ? { method } : { method, body });
const sql = (text: string, ...values: Array<string | null>) => {
  const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
  try {
    db.prepare(text).run(...values);
  } finally {
    db.close();
  }
};
const tool = async (memberId: string, name: string, args: Record<string, unknown>) => {
  const answer = await api(`/members/${memberId}/tools/${name}`, 'POST', args);
  assert.equal(answer.body.ok, true, JSON.stringify(answer.body));
  return answer.body.result;
};

before(async () => {
  core = await startTestCore();
  folder = core.makeFolder('game');
  writeFileSync(path.join(folder, '存檔.cs'), 'class Save {}\n');
  projectId = (await api('/projects', 'POST', { folderPath: folder })).body.id;
});
after(() => core.stop());

describe('what a member makes in a turn that read external sites', () => {
  test('a proposal, a note and a lesson keep the sites read so far, in the order first read; an ended turn\'s reads do not count', async () => {
    const member = await addMember(core, projectId, { name: '讀網頁的' });
    const now = Date.now();
    const at = (s: number) => new Date(now - 60_000 + s * 1000).toISOString();
    sql("INSERT INTO sheet_turns (id, session_id, member_id, cli, started_at, ended_at) VALUES ('trn_old', 'ses_m', ?, 'claude-code', ?, ?)", member, at(0), at(5));
    sql("INSERT INTO sheet_turns (id, session_id, member_id, cli, started_at) VALUES ('trn_now', 'ses_m', ?, 'claude-code', ?)", member, at(10));
    const taint = (turn: string, origin: string, s: number) => sql('INSERT INTO play_taints (project_id, member_id, turn_id, origin, first_at) VALUES (?, ?, ?, ?, ?)', projectId, member, turn, origin, at(s));
    taint('trn_old', 'https://old.example', 1);
    taint('trn_now', 'https://b.example', 12);
    taint('trn_now', new URL('https://商店.example').origin, 11);

    const expected = [new URL('https://商店.example').origin, 'https://b.example'];
    const proposal = await tool(member, 'propose_skill_card', { name: '存檔卡', when_to_use: '要改存檔時', card_text: '先備份。' });
    const proposals = (await api(`/projects/${projectId}/skill-proposals`)).body.items as Array<{ id: string; taint?: string[] }>;
    assert.deepEqual(proposals.find((one) => one.id === proposal.proposal_id)!.taint, expected);

    const dropped = await tool(member, 'drawer_drop', { text: '商店頁的價格和企劃書不一樣。' });
    const notes = (await api('/drawer')).body.items as Array<{ id: string; taint?: string[] }>;
    assert.deepEqual(notes.find((one) => one.id === dropped.note_id)!.taint, expected);

    await tool(member, 'put_on_shelf', { title: '這是一則給測試用的心得標題文字', kind: 'pitfall', situation: '在跑測試的時候', trigger: '在跑測試的時候', claim: '存檔類別在根目錄。', sources: [{ kind: 'file', ref: '存檔.cs' }] });
    const lessons = (await api(`/projects/${projectId}/shelf`)).body.items as Array<{ claim: string; taint?: string[] }>;
    assert.deepEqual(lessons.find((one) => one.claim === '存檔類別在根目錄。')!.taint, expected);
  });

  test('no open turn and no running conversation, or a turn that read nothing: no field at all; the user\'s own note neither', async () => {
    const quiet = await addMember(core, projectId, { name: '沒讀的' });
    // Only an ended turn, which read a site: it is not "this round".
    sql("INSERT INTO sheet_turns (id, session_id, member_id, cli, started_at, ended_at) VALUES ('trn_q_old', 'ses_q', ?, 'claude-code', ?, ?)", quiet, new Date(Date.now() - 9000).toISOString(), new Date(Date.now() - 8000).toISOString());
    sql('INSERT INTO play_taints (project_id, member_id, turn_id, origin, first_at) VALUES (?, ?, ?, ?, ?)', projectId, quiet, 'trn_q_old', 'https://ended.example', new Date(Date.now() - 8500).toISOString());
    const proposal = await tool(quiet, 'propose_skill_card', { name: '另一張', when_to_use: '何時', card_text: '內容' });
    const proposals = (await api(`/projects/${projectId}/skill-proposals`)).body.items as Array<{ id: string; taint?: string[] }>;
    assert.ok(!('taint' in proposals.find((one) => one.id === proposal.proposal_id)!));
    sql("INSERT INTO sheet_turns (id, session_id, member_id, cli, started_at) VALUES ('trn_quiet', 'ses_q', ?, 'claude-code', ?)", quiet, new Date().toISOString());
    const dropped = await tool(quiet, 'drawer_drop', { text: '沒讀網頁的留話' });
    const mine = (await api('/drawer', 'POST', { text: '使用者自己的紙條' })).body as { id: string };
    const notes = (await api('/drawer')).body.items as Array<{ id: string; taint?: string[] }>;
    assert.ok(!('taint' in notes.find((one) => one.id === dropped.note_id)!));
    assert.ok(!('taint' in notes.find((one) => one.id === mine.id)!));
  });
});

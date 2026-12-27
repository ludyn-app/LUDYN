import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { API_REVISION, REVISION_HEADER } from '../../src/shared/api-types.ts';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// Through a real core: the window passes' routes. A pass is put in the database as a member's play_open would leave
// it (the member side needs the window, not built yet).

let core: TestCore;
let projectId: string;
let otherProject: string;
const api = (pathname: string, method = 'GET', body?: unknown) => call(core, pathname, body === undefined ? { method } : { method, body });
const phone = (pathname: string, method: string, body?: unknown) => call(core, pathname, { method, body: body ?? {}, headers: { [REVISION_HEADER]: String(API_REVISION) } });
let n = 0;
const sql = (text: string, ...values: string[]) => {
  const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
  try {
    db.prepare(text).run(...values);
  } finally {
    db.close();
  }
};
const putPass = (project: string, input: { level?: 'view' | 'operate'; sites?: string[]; state?: string; askedAt?: string } = {}): string => {
  n += 1;
  const id = `wps_test${n}`;
  const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
  try {
    db.prepare('INSERT INTO window_passes (id, project_id, member_id, quest_id, turn_id, sites, level_asked, state, asked_at, taint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      id, project, 'mbr_x', null, null, JSON.stringify(input.sites ?? ['https://例子.example.com']), input.level ?? 'operate', input.state ?? 'waiting', input.askedAt ?? new Date(Date.now() - 1000 * (100 - n)).toISOString(), JSON.stringify(['https://讀過.example']),
    );
  } finally {
    db.close();
  }
  return id;
};

before(async () => {
  core = await startTestCore();
  projectId = (await api('/projects', 'POST', { folderPath: core.makeFolder('game') })).body.id;
  otherProject = (await api('/projects', 'POST', { folderPath: core.makeFolder('other') })).body.id;
});
after(() => core.stop());

describe('the window passes\' routes', () => {
  test('the list: waiting and granted ones of this project only, oldest first; ended ones and other projects\' are not in it', async () => {
    const first = putPass(projectId);
    const second = putPass(projectId, { level: 'view' });
    putPass(projectId, { state: 'refused' });
    putPass(otherProject);
    const listed = await api(`/projects/${projectId}/window-passes`);
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body.items.map((pass: { id: string }) => pass.id), [first, second]);
    assert.deepEqual(listed.body.items[0].taint, ['https://讀過.example'], 'the taint line comes with it');
    assert.equal((await api('/projects/prj_nope/window-passes')).body.code, 'project_not_found');
  });

  test('only the window: the phone is refused on every route, and nothing changes', async () => {
    const id = putPass(projectId);
    for (const [route, method] of [[`/projects/${projectId}/window-passes`, 'GET'], [`/window-passes/${id}/grant`, 'POST'], [`/window-passes/${id}/refuse`, 'POST'], [`/window-passes/${id}/revoke`, 'POST']] as const) {
      const refused = await phone(route, method);
      assert.deepEqual([refused.status, refused.body.code], [403, 'window_only'], route);
    }
    assert.ok((await api(`/projects/${projectId}/window-passes`)).body.items.some((pass: { id: string; state: string }) => pass.id === id && pass.state === 'waiting'));
  });

  test('grant: the level only goes down, the end is picked; wrong types are argument errors, not guesses', async () => {
    const id = putPass(projectId, { level: 'view' });
    for (const body of [{ level: 'script' }, { level: 7 }, { level: ['operate'] }, { expires: '1h' }, { expires: null }, { expires: { at: 1 } }]) {
      const refused = await api(`/window-passes/${id}/grant`, 'POST', body);
      assert.deepEqual([refused.status, refused.body.code], [422, 'invalid_argument'], JSON.stringify(body));
    }
    const stamped = await api(`/window-passes/${id}/grant`, 'POST', { level: 'operate', expires: '30m', heldMs: 800 });
    assert.equal(stamped.status, 200);
    assert.deepEqual([stamped.body.state, stamped.body.ink?.answer], ['waiting', 'grant'], 'in wet ink: not granted yet');
    const granted = (await api(`/window-passes/${id}/send-now`, 'POST', {})).body;
    assert.deepEqual([granted.state, granted.levelGranted, granted.expires, 'ink' in granted], ['granted', 'view', '30m', false], 'asked "view": granting "operate" still gives "view"');
    assert.ok(granted.expiresAt);
    const again = await api(`/window-passes/${id}/grant`, 'POST', { heldMs: 900 });
    assert.deepEqual([again.status, again.body.code], [409, 'window_pass_answered']);
    const plain = putPass(projectId);
    await api(`/window-passes/${plain}/grant`, 'POST', { heldMs: 1000 });
    const byDefault = (await api(`/window-passes/${plain}/send-now`, 'POST', {})).body;
    assert.deepEqual([byDefault.levelGranted, byDefault.expires, byDefault.expiresAt], ['operate', 'quest_end', null]);
  });

  test('item 3: a heavy item, as on the worksheet: "准" must be held 0.8 s; every answer stays in wet ink 3 s, can be taken back or sent now', async () => {
    const id = putPass(projectId);
    for (const heldMs of [undefined, 799, '900', null]) {
      const refused = await api(`/window-passes/${id}/grant`, 'POST', heldMs === undefined ? {} : { heldMs });
      assert.deepEqual([refused.status, refused.body.code], [422, 'hold_to_allow'], String(heldMs));
    }
    const stamped = (await api(`/window-passes/${id}/grant`, 'POST', { heldMs: 800 })).body;
    const left = Date.parse(stamped.ink.until) - Date.now();
    assert.ok(left > 2000 && left <= 3000, `about 3 s of wet ink (${left} ms left)`);
    assert.equal((await api(`/window-passes/${id}/refuse`, 'POST', {})).body.code, 'window_pass_answered', 'one answer at a time');
    const back = (await api(`/window-passes/${id}/withdraw`, 'POST', {})).body;
    assert.deepEqual([back.state, 'ink' in back], ['waiting', false], 'taken back: it waits again, nothing happened');
    assert.equal((await api(`/window-passes/${id}/withdraw`, 'POST', {})).body.code, 'window_pass_not_stamped');
    assert.equal((await api(`/window-passes/${id}/send-now`, 'POST', {})).body.code, 'window_pass_not_stamped');
    const refusing = (await api(`/window-passes/${id}/refuse`, 'POST', {})).body;
    assert.deepEqual([refusing.state, refusing.ink.answer], ['waiting', 'refuse'], '"不准" is in wet ink too, no hold needed');
    const tray = (await api('/sheet/waiting')).body.items as Array<{ item: { id: string }; windowPass?: { ink?: { answer: string } } }>;
    assert.equal(tray.find((card) => card.item.id === id)!.windowPass!.ink!.answer, 'refuse', 'the tray shows the wet answer');
    await new Promise((resolve) => setTimeout(resolve, 3300));
    const dried = (await api(`/projects/${projectId}/window-passes`)).body.items as Array<{ id: string }>;
    assert.ok(!dried.some((pass) => pass.id === id), 'dry: refused, gone from the list');
    for (const route of ['withdraw', 'send-now']) {
      const phoneTry = await phone(`/window-passes/${id}/${route}`, 'POST');
      assert.deepEqual([phoneTry.status, phoneTry.body.code], [403, 'window_only']);
    }
  });

  test('refuse and revoke: a refused pass cannot be granted; only a granted one can be taken back; an unknown id is not found', async () => {
    const id = putPass(projectId);
    assert.equal((await api(`/window-passes/${id}/revoke`, 'POST', {})).body.code, 'window_pass_not_granted');
    await api(`/window-passes/${id}/refuse`, 'POST', {});
    const refused = await api(`/window-passes/${id}/send-now`, 'POST', {});
    assert.deepEqual([refused.body.state, refused.body.endedWhy], ['refused', 'user']);
    assert.equal((await api(`/window-passes/${id}/grant`, 'POST', { heldMs: 800 })).body.code, 'window_pass_answered');
    const other = putPass(projectId);
    await api(`/window-passes/${other}/grant`, 'POST', { heldMs: 800 });
    assert.equal((await api(`/window-passes/${other}/revoke`, 'POST', {})).body.code, 'window_pass_not_granted', 'still in wet ink: not granted yet');
    await api(`/window-passes/${other}/send-now`, 'POST', {});
    const revoked = await api(`/window-passes/${other}/revoke`, 'POST', {});
    assert.deepEqual([revoked.body.state, revoked.body.endedWhy], ['revoked', 'user']);
    assert.ok(!(await api(`/projects/${projectId}/window-passes`)).body.items.some((pass: { id: string }) => pass.id === other), 'gone from the list');
    for (const route of ['refuse', 'revoke', 'withdraw', 'send-now']) assert.equal((await api(`/window-passes/wps_nope/${route}`, 'POST', {})).body.code, 'window_pass_not_found');
    assert.equal((await api('/window-passes/wps_nope/grant', 'POST', { heldMs: 800 })).body.code, 'window_pass_not_found');
  });

  test('item 2: waiting passes are cards of the waiting tray, in the same list (the window orders it by the quest order); answered ones leave it', async () => {
    const before = (await api('/sheet/waiting')).body.items as Array<{ item: { id: string } }>;
    const at1 = new Date(Date.now() - 120_000).toISOString();
    const at2 = new Date(Date.now() - 60_000).toISOString();
    const older = putPass(projectId, { askedAt: at1, sites: ['https://a.example', 'https://*.b.example'] });
    const newer = putPass(otherProject, { askedAt: at2, level: 'view' });
    const tray = (await api('/sheet/waiting')).body.items as Array<{ memberId: string; questId: string | null; soFar: string[]; item: { id: string; kind: string; tool: string; summary: string; state: string; createdAt: string }; windowPass?: { id: string; levelAsked: string; taint: string[] } }>;
    const mine = tray.filter((card) => card.windowPass && [older, newer].includes(card.item.id));
    assert.deepEqual(mine.map((card) => card.item.id), [older, newer], 'every project\'s, by when asked');
    assert.deepEqual(
      { kind: mine[0]!.item.kind, tool: mine[0]!.item.tool, summary: mine[0]!.item.summary, state: mine[0]!.item.state, at: mine[0]!.item.createdAt, pass: mine[0]!.windowPass!.id, member: mine[0]!.memberId, quest: mine[0]!.questId, soFar: mine[0]!.soFar },
      { kind: 'permission', tool: 'window_pass', summary: 'https://a.example https://*.b.example', state: 'waiting', at: at1, pass: older, member: 'mbr_x', quest: null, soFar: [] },
    );
    assert.deepEqual(mine[0]!.windowPass!.taint, ['https://讀過.example']);
    await api(`/window-passes/${older}/refuse`, 'POST', {});
    await api(`/window-passes/${older}/send-now`, 'POST', {});
    const after = (await api('/sheet/waiting')).body.items as Array<{ item: { id: string } }>;
    assert.ok(!after.some((card) => card.item.id === older) && after.some((card) => card.item.id === newer));
    assert.ok(before.every((card) => after.some((one) => one.item.id === card.item.id) || card.item.id.startsWith('wps_')), 'other cards untouched');
    await api(`/window-passes/${newer}/refuse`, 'POST', {});
    await api(`/window-passes/${newer}/send-now`, 'POST', {});
  });

  test('a pass unanswered for 10 minutes is refused (no answer) and leaves the list; it can no longer be granted', async () => {
    const id = putPass(projectId, { askedAt: new Date(Date.now() - 11 * 60_000).toISOString() });
    assert.ok(!(await api(`/projects/${projectId}/window-passes`)).body.items.some((pass: { id: string }) => pass.id === id));
    const late = await api(`/window-passes/${id}/grant`, 'POST', { heldMs: 800 });
    assert.equal(late.body.code, 'window_pass_answered');
  });
});

describe('item 4: the turn\'s ticket', () => {
  test('a turn carries the window passes asked in it (any state) and the sites touched; other turns and members carry none', async () => {
    const member = await addMember(core, projectId, { name: '小測' });
    const other = await addMember(core, projectId, { name: '別人' });
    const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
    const at = (s: number) => new Date(Date.now() - 300_000 + s * 1000).toISOString();
    try {
      for (const [id, who, started] of [['trn_a', member, at(0)], ['trn_b', member, at(100)], ['trn_c', other, at(50)]] as const) {
        db.prepare("INSERT INTO sheet_turns (id, session_id, member_id, cli, started_at) VALUES (?, 'ses_x', ?, 'claude-code', ?)").run(id, who, started);
      }
      const pass = (id: string, who: string, turn: string, state: string, s: number) =>
        db.prepare("INSERT INTO window_passes (id, project_id, member_id, quest_id, turn_id, sites, level_asked, state, asked_at, taint) VALUES (?, ?, ?, NULL, ?, ?, 'operate', ?, ?, '[]')").run(id, projectId, who, turn, JSON.stringify(['https://商店.example']), state, at(s));
      pass('wps_t1', member, 'trn_a', 'refused', 10);
      pass('wps_t2', member, 'trn_a', 'waiting', 20);
      pass('wps_t3', other, 'trn_a', 'waiting', 30); // another member's pass naming the same turn id: not this member's ticket
      const act = (id: string, who: string, turn: string, url: string, result: string, s: number, action = 'open') =>
        db.prepare('INSERT INTO play_actions (id, project_id, tab_id, member_id, quest_id, turn_id, at, action, url, result) VALUES (?, ?, NULL, ?, NULL, ?, ?, ?, ?, ?)').run(id, projectId, who, turn, at(s), action, url, result);
      act('pla_1', member, 'trn_a', 'https://商店.example/路徑', 'blocked', 11);
      act('pla_2', member, 'trn_a', 'http://localhost:5173/', 'ok', 12);
      act('pla_3', member, 'trn_a', 'https://商店.example/', 'ok', 21);
      act('pla_4', member, 'trn_a', 'https://x.example/', 'ok', 22, 'read'); // not an open
      act('pla_5', member, 'trn_a', 'not a url', 'blocked', 23);
    } finally {
      db.close();
    }
    const turns = (await api(`/members/${member}/sheet`)).body.items as Array<{ id: string; windowPasses?: Array<{ id: string; state: string }>; sitesTouched?: Array<{ origin: string; result: string }> }>;
    const a = turns.find((turn) => turn.id === 'trn_a')!;
    assert.deepEqual(a.windowPasses!.map((p) => [p.id, p.state]), [['wps_t1', 'refused'], ['wps_t2', 'waiting']]);
    // Blocked first, opened later: "opened"; the page that is not a URL and the read are left out.
    assert.deepEqual(a.sitesTouched, [{ origin: new URL('https://商店.example/').origin, result: 'opened' }, { origin: 'http://localhost:5173', result: 'opened' }]);
    const b = turns.find((turn) => turn.id === 'trn_b')!;
    assert.ok(!('windowPasses' in b) && !('sitesTouched' in b), 'a turn with none carries neither field');
    const theirs = (await api(`/members/${other}/sheet`)).body.items as Array<{ id: string; windowPasses?: Array<{ id: string }> }>;
    assert.deepEqual(theirs.map((turn) => [turn.id, turn.windowPasses]), [['trn_c', undefined]], 'their pass named another turn id: shown on no ticket of theirs, and not on this member\'s');
  });
});

describe('item 8: the "請老闆登入" lines', () => {
  test('listed for the desk (all, or one project), only the window takes one off; an unknown id is not found; done twice is fine', async () => {
    const put = (id: string, project: string, why: string) => sql(`INSERT INTO play_sign_ins (id, project_id, member_id, tab_id, url, why, created_at, asked_at) VALUES (?, ?, 'mbr_x', ?, 'https://登入.example/', ?, ?, ?)`, id, project, `tab_${id}`, why, new Date().toISOString(), new Date().toISOString());
    put('psi_a', projectId, 'password_field');
    put('psi_b', otherProject, 'http_auth');
    for (const route of ['/play/sign-ins', `/play/sign-ins?projectId=${projectId}`]) {
      const fromPhone = await call(core, route, { method: 'GET', headers: { [REVISION_HEADER]: String(API_REVISION) } });
      assert.deepEqual([fromPhone.status, fromPhone.body.code], [403, 'window_only'], `the list is the window's only (round 43 review): ${route}`);
    }
    const all = (await api('/play/sign-ins')).body.items as Array<{ id: string; why: string; tabId: string }>;
    assert.deepEqual(all.filter((line) => line.id.startsWith('psi_')).map((line) => [line.id, line.why, line.tabId]), [['psi_a', 'password_field', 'tab_psi_a'], ['psi_b', 'http_auth', 'tab_psi_b']]);
    assert.deepEqual(((await api(`/play/sign-ins?projectId=${projectId}`)).body.items as Array<{ id: string }>).map((line) => line.id), ['psi_a']);
    assert.equal((await api('/play/sign-ins?projectId=prj_nope')).body.code, 'project_not_found');
    const refused = await phone('/play/sign-ins/psi_a/done', 'POST');
    assert.deepEqual([refused.status, refused.body.code], [403, 'window_only']);
    assert.equal((await api('/play/sign-ins/psi_a/done', 'POST', {})).status, 204);
    assert.equal((await api('/play/sign-ins/psi_a/done', 'POST', {})).status, 204, 'twice: fine');
    assert.deepEqual(((await api('/play/sign-ins')).body.items as Array<{ id: string }>).map((line) => line.id), ['psi_b']);
    assert.equal((await api('/play/sign-ins/psi_nope/done', 'POST', {})).body.code, 'sign_in_not_found');
  });
});

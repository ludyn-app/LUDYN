import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { STORE_ITEMS } from '../../src/shared/store-items.ts';
import { call, startTestCore, type TestCore } from './helpers.ts';

// Store preparation, batch 1: the checklist and its states.

let core: TestCore;
let projectId: string;
const api = (pathname: string, method = 'GET', body?: unknown, asMember = false) => call(core, pathname, { method, body, headers: asMember ? { 'ludyn-api-revision': '1' } : {} });

before(async () => {
  core = await startTestCore();
  projectId = (await api('/projects', 'POST', { folderPath: core.makeFolder('castle') })).body.id;
});
after(async () => {
  await core?.stop();
});

test('the list: every item in order, all 還沒 except the ones still to look up; the header counts', async () => {
  const view = (await api(`/projects/${projectId}/store`)).body;
  assert.deepEqual(view.items.map((one: { id: string }) => one.id), STORE_ITEMS.map((one) => one.id));
  assert.deepEqual(view.items.filter((one: { state: string }) => one.state === 'tbc').map((one: { id: string }) => one.id), ['sysreq', 'privacy']);
  assert.ok(view.items.filter((one: { state: string }) => one.state !== 'tbc').every((one: { state: string }) => one.state === 'none'));
  assert.deepEqual(view.counts, { total: 23, done: 0, tbc: 2 });
  for (const def of STORE_ITEMS) if (!def.tbc && def.id !== 'assets') assert.ok(def.page?.startsWith('https://partner.steamgames.com/doc/') && /^\d{4}-\d\d-\d\d$/.test(def.read ?? ''), `${def.id}: official page and the day it was read`);
});

test('only the user marks an item done or back to draft; never one still to look up', async () => {
  assert.equal((await api(`/projects/${projectId}/store/name/state`, 'POST', { state: 'done' }, true)).status, 403, 'not as a member');
  const done = (await api(`/projects/${projectId}/store/name/state`, 'POST', { state: 'done' })).body;
  assert.equal(done.items.find((one: { id: string }) => one.id === 'name').state, 'done');
  assert.equal(done.counts.done, 1);
  const back = (await api(`/projects/${projectId}/store/name/state`, 'POST', { state: 'draft' })).body;
  assert.equal(back.items.find((one: { id: string }) => one.id === 'name').state, 'draft');
  assert.equal(back.counts.done, 0);
  const tbc = await api(`/projects/${projectId}/store/sysreq/state`, 'POST', { state: 'done' });
  assert.deepEqual([tbc.status, tbc.body.code ?? tbc.body.error?.code], [422, 'store_item_tbc']);
  assert.equal((await api(`/projects/${projectId}/store/nothing/state`, 'POST', { state: 'done' })).status, 404);
  assert.equal((await api(`/projects/${projectId}/store/name/state`, 'POST', { state: 'none' })).status, 422);
});

test('batch 2, screenshots: picked from play window shots or handed-in pictures, as they are; the size rule; the counts; the hint never changes the state', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { writeFileSync } = await import('node:fs');
  const path = await import('node:path');
  const { pngBytes } = await import('../fixtures/picture.mjs');
  const { addMember } = await import('./helpers.ts');
  const member = await addMember(core, projectId, { roleId: 'artist', name: '美術' });
  const quest = (await api(`/members/${member}/quests`, 'POST', { title: '截圖', text: '截圖。' })).body.id as string;
  const folder = core.makeFolder('shots');
  const file = path.join(folder, 'a.png');
  writeFileSync(file, pngBytes(8, 8));
  // This test's own database: shots as members' play_screenshot leaves them, pictures as a turn-in leaves them.
  const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
  db.exec('PRAGMA busy_timeout = 5000;');
  const sizes: Array<[number, number]> = [[1920, 1080], [2560, 1440], [3840, 2160], [1920, 1080], [1280, 720], [1920, 1200], [1920, 1080]];
  sizes.forEach(([w, h], index) => db.prepare('INSERT INTO play_shots (id, project_id, tab_id, member_id, file, sha256, width, height, url, at) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)').run(`psh_${index}`, projectId, file, 'x', w, h, '', `2026-12-06T10:0${index}:00.000Z`));
  db.prepare('INSERT INTO handover_pictures (id, quest_id, stamp_sequence, number, source, format, width, height, bytes, sha256, stored, created_at) VALUES (?, ?, 1, 1, ?, ?, 1920, 1080, 1, ?, ?, ?)').run('pic_t1', quest, 'proof.png', 'png', 'x', 'nowhere.png', '2026-12-06T11:00:00.000Z');
  db.close();
  const play = (await api(`/projects/${projectId}/store/candidates?from=play`)).body.items;
  assert.equal(play.length, 7);
  assert.deepEqual((await api(`/projects/${projectId}/store/candidates?from=turnin`)).body.items.map((one: { sourceId: string }) => one.sourceId), ['pic_t1']);
  assert.equal((await api(`/projects/${projectId}/store/shots`, 'POST', { source: 'play', sourceId: 'psh_0' }, true)).status, 403, 'not as a member');
  let view = (await api(`/projects/${projectId}/store/shots`, 'POST', { source: 'play', sourceId: 'psh_4' })).body;
  assert.equal(view.items.find((one: { id: string }) => one.id === 'shots').state, 'draft', 'picking one makes it a draft');
  view = (await api(`/projects/${projectId}/store/shots`, 'POST', { source: 'play', sourceId: 'psh_5' })).body;
  assert.deepEqual(view.shots.picked.map((one: { width: number; height: number; problem: string | null }) => [one.width, one.height, one.problem]), [[1280, 720, 'small'], [1920, 1200, 'ratio']], 'kept as they are, with what they lack');
  assert.equal((await api(`/projects/${projectId}/store/shots`, 'POST', { source: 'play', sourceId: 'psh_4' })).status, 409, 'once');
  for (const id of ['psh_0', 'psh_1', 'psh_2', 'psh_3', 'psh_6']) view = (await api(`/projects/${projectId}/store/shots`, 'POST', { source: 'play', sourceId: id })).body;
  assert.deepEqual([view.shots.usable, view.shots.allAges, view.shots.ready], [5, 0, false]);
  const usable = view.shots.picked.filter((one: { problem: string | null }) => one.problem === null);
  for (const one of usable.slice(0, 3)) view = (await api(`/projects/${projectId}/store/shots/${one.id}`, 'PATCH', { allAges: true })).body;
  assert.deepEqual([view.shots.allAges, view.shots.ready], [3, false], 'three ticked: not yet');
  const small = view.shots.picked.find((one: { problem: string | null }) => one.problem === 'small');
  view = (await api(`/projects/${projectId}/store/shots/${small.id}`, 'PATCH', { allAges: true })).body;
  assert.equal(view.shots.allAges, 3, 'a picture that is too small does not count, ticked or not');
  view = (await api(`/projects/${projectId}/store/shots/${usable[3].id}`, 'PATCH', { allAges: true })).body;
  assert.deepEqual([view.shots.usable, view.shots.allAges, view.shots.ready], [5, 4, true], 'T34: ready to mark');
  assert.equal(view.items.find((one: { id: string }) => one.id === 'shots').state, 'draft', 'the hint never changes the state (S4)');
  view = (await api(`/projects/${projectId}/store/shots/state`, 'POST', { state: 'done' })).body;
  assert.equal(view.shots.ready, false, 'marked done: no more hint');
  // The picture route (not JSON) is checked in smoke-store, where the window shows the pictures.
  view = (await api(`/projects/${projectId}/store/shots/${small.id}`, 'DELETE')).body;
  assert.equal(view.shots.picked.length, 6);
  // A picked picture is found by its source, not among the newest 200 candidates; a play shot whose file was deleted
  // answers picture_not_found.
  const picture = (source: string, id: string) => fetch(`http://127.0.0.1:${core.core.port}/projects/${projectId}/store/pictures/${source}/${id}`, { headers: { Authorization: `Bearer ${core.token}` } });
  const gone = path.join(folder, 'gone.png');
  writeFileSync(gone, pngBytes(8, 8));
  const later = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
  later.exec('PRAGMA busy_timeout = 5000;');
  for (let index = 0; index < 201; index += 1) later.prepare('INSERT INTO play_shots (id, project_id, tab_id, member_id, file, sha256, width, height, url, at) VALUES (?, ?, NULL, NULL, ?, ?, 1920, 1080, ?, ?)').run(`psh_new${index}`, projectId, file, 'x', '', `2026-12-07T10:00:00.${String(index).padStart(3, '0')}Z`);
  later.prepare('INSERT INTO play_shots (id, project_id, tab_id, member_id, file, sha256, width, height, url, at) VALUES (?, ?, NULL, NULL, ?, ?, 1920, 1080, ?, ?)').run('psh_gone', projectId, gone, 'x', '', '2026-12-07T11:00:00.000Z');
  later.close();
  assert.ok(!(await api(`/projects/${projectId}/store/candidates?from=play`)).body.items.some((one: { sourceId: string }) => one.sourceId === 'psh_1' || one.sourceId === 'psh_4'), 'psh_1 and psh_4 are older than the newest 200');
  const old = await picture('play', 'psh_1');
  assert.equal(old.status, 200, 'a picked picture older than the newest 200 still shows');
  assert.equal(old.headers.get('content-type'), 'image/png');
  view = (await api(`/projects/${projectId}/store/shots`, 'POST', { source: 'play', sourceId: 'psh_4' })).body;
  assert.equal(view.shots.picked.length, 7, 'and one older than the newest 200 can still be picked by its source');
  const { rmSync } = await import('node:fs');
  rmSync(gone);
  const missing = await picture('play', 'psh_gone');
  assert.equal(missing.status, 404);
  assert.equal(((await missing.json()) as { code?: string; error?: { code: string } }).code ?? 'x', 'picture_not_found');
  assert.equal((await picture('play', 'psh_nothing')).status, 404);
});

test('batch 3, third-party assets: the project files listed with the source recorded, art references by content, 補出處 by the user; folders that are not the game skipped', async () => {
  const { closeSync, ftruncateSync, mkdirSync, openSync, readdirSync, statSync, writeFileSync } = await import('node:fs');
  const path = await import('node:path');
  const { pngBytes } = await import('../fixtures/picture.mjs');
  const { MAX_HASHED } = await import('../../src/core/store/assets.ts');
  const folder = core.makeFolder('assets-game');
  const id = (await api('/projects', 'POST', { folderPath: folder })).body.id as string;
  const hero = pngBytes(16, 16);
  for (const [rel, bytes] of [['assets/sprites/hero.png', hero], ['assets/music/town.ogg', Buffer.from('ogg')], ['assets/fonts/pixel.ttf', Buffer.from('ttf')], ['node_modules/x/icon.png', hero], ['Temp/t.png', hero], ['Build/b.png', hero], ['Logs/l.png', hero], ['dist/d.png', hero], ['notes.txt', Buffer.from('x')]] as Array<[string, Buffer]>) {
    mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
    writeFileSync(path.join(folder, rel), bytes);
  }
  // The same picture as an art reference, marked as the user's own work.
  const outside = core.makeFolder('assets-outside');
  writeFileSync(path.join(outside, 'hero.png'), hero);
  const board = (await api(`/projects/${id}/art-boards`, 'POST', { name: '角色' })).body.id as string;
  const ref = (await api(`/art-boards/${board}/refs`, 'POST', { path: path.join(outside, 'hero.png') })).body.id as string;
  await api(`/art-refs/${ref}`, 'PATCH', { license: 'own' });
  // A file larger than 50 MB (made sparse): listed by name, not compared.
  mkdirSync(path.join(folder, 'assets', 'video'), { recursive: true });
  const big = openSync(path.join(folder, 'assets', 'video', 'intro.wav'), 'w');
  ftruncateSync(big, MAX_HASHED + 1);
  closeSync(big);
  assert.equal(MAX_HASHED, 50 * 1024 * 1024);
  // Read only: the scan writes nothing in the project.
  const tree = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? [full, ...tree(full)] : [`${full} ${statSync(full).size} ${statSync(full).mtimeMs}`];
  });
  const before = tree(folder);
  let list = (await api(`/projects/${id}/store/assets`)).body;
  assert.deepEqual(list.assets, [
    { path: 'assets/fonts/pixel.ttf', source: null },
    { path: 'assets/music/town.ogg', source: null },
    { path: 'assets/sprites/hero.png', source: { kind: 'art', board: '角色', license: 'own' } },
    { path: 'assets/video/intro.wav', source: null, tooBig: true },
  ], 'art-reference, node_modules, Temp, Build, Logs and dist skipped; not an asset: notes.txt; the big one not compared');
  assert.deepEqual(tree(folder), before, 'nothing written in the project');
  assert.equal(list.more, false);
  assert.equal((await api(`/projects/${id}/store/assets/source`, 'POST', { path: 'assets/music/town.ogg', site: 'x' }, true)).status, 403, 'not as a member');
  assert.equal((await api(`/projects/${id}/store/assets/source`, 'POST', { path: 'assets/nothing.ogg', site: 'x' })).status, 404);
  assert.equal((await api(`/projects/${id}/store/assets/source`, 'POST', { path: 'assets/music/town.ogg' })).status, 422, 'at least one field');
  list = (await api(`/projects/${id}/store/assets/source`, 'POST', { path: 'assets/music/town.ogg', url: 'https://example.org/town', site: 'Example Music', author: 'Rin', license: 'CC BY 4.0' })).body;
  assert.deepEqual(list.assets.find((one: { path: string }) => one.path === 'assets/music/town.ogg').source, { kind: 'manual', url: 'https://example.org/town', site: 'Example Music', author: 'Rin', license: 'CC BY 4.0' });
});

test('batch 3, 交給隊員 and drafts: a quest; a text item waives the picture; store_draft turns it in; the desk cannot accept it; 用這份 sets the text and leaves a draft; sent back, it is void', async () => {
  const { addMember } = await import('./helpers.ts');
  const writer = await addMember(core, projectId, { roleId: 'designer', name: '文案' });
  const other = await addMember(core, projectId, { roleId: 'engineer', name: '工程' });
  const tool = async (memberId: string, input: Record<string, unknown>) => (await api(`/members/${memberId}/tools/store_draft`, 'POST', input)).body as { ok: boolean; result: Record<string, unknown> };
  const deskItemOf = async (questId: string) => ((await api('/desk')).body.items as Array<{ id: string; kind: string; questId: string | null }>).find((one) => one.kind === 'turned-in' && one.questId === questId);
  assert.equal((await api(`/projects/${projectId}/store/give`, 'POST', { item: 'short', memberId: writer }, true)).status, 403, 'a member cannot give');
  assert.equal((await api(`/projects/${projectId}/store/give`, 'POST', { item: 'sysreq', memberId: writer })).status, 422, 'not one still to look up');
  const given = await api(`/projects/${projectId}/store/give`, 'POST', { item: 'short', memberId: writer });
  assert.equal(given.status, 201, JSON.stringify(given.body));
  const quest = (await api(`/quests/${given.body.questId}`)).body;
  assert.equal(quest.title, '上架準備：短介紹');
  assert.match(quest.about, /store_draft/);
  assert.ok(quest.trail.some((stamp: { kind: string; actor?: string; note?: string }) => stamp.actor === 'system' && stamp.kind === 'picture-waived' && stamp.note === '上架文字是文字，沒有圖'), 'waived in the same act');
  assert.equal((await api(`/projects/${projectId}/store/give`, 'POST', { item: 'short', memberId: other })).status, 409, 'one draft of an item at a time');
  assert.deepEqual((await api(`/projects/${projectId}/store/drafts/short`)).body.asked, { memberName: '文案', questId: given.body.questId });

  assert.equal((await tool(other, { item: 'short', text: '別人寫的' })).result['code'], 'no_store_draft_asked');
  assert.equal((await tool(writer, { item: 'header', text: 'x' })).result['code'], 'invalid_store_item');
  assert.equal((await tool(writer, { item: 'short', text: '   ' })).result['code'], 'invalid_store_text');
  assert.equal((await tool(writer, { item: 'short', text: '第一版\n城堡裡的小冒險。' })).ok, true);
  let read = (await api(`/projects/${projectId}/store/drafts/short`)).body;
  assert.equal(read.text, null);
  assert.equal(read.waiting.memberName, '文案');
  assert.deepEqual(read.waiting.diff.map((line: { op: string }) => line.op), ['add', 'add'], 'nothing in use yet: all of it is new');
  assert.deepEqual((await api(`/projects/${projectId}/store/drafts`)).body.waiting, [{ itemId: 'short', memberName: '文案' }], 'the list line (T9)');
  const item = await deskItemOf(given.body.questId);
  assert.ok(item, 'turned in through the existing flow');
  const fromDesk = await api(`/desk/${item!.id}/accept`, 'POST');
  assert.equal(fromDesk.status, 409);
  assert.equal(fromDesk.body.code ?? fromDesk.body.error?.code, 'store_draft_use_in_store');
  assert.deepEqual((await api(`/quests/${given.body.questId}/store-draft`)).body.draft, { projectId, itemId: 'short' }, 'the desk knows where to send the user');

  // Sent back: void, the member writes it again.
  assert.equal((await api(`/desk/${item!.id}/send-back`, 'POST', { text: '再短一點' })).status, 200);
  read = (await api(`/projects/${projectId}/store/drafts/short`)).body;
  assert.equal(read.waiting, null);
  assert.equal(read.asked.memberName, '文案');
  assert.equal((await tool(writer, { item: 'short', text: '城堡裡的小冒險。' })).ok, true);
  read = (await api(`/projects/${projectId}/store/drafts/short`)).body;
  assert.equal((await api(`/projects/${projectId}/store/drafts/${read.waiting.id}/use`, 'POST', undefined, true)).status, 403, 'a member cannot use it');
  const used = await api(`/projects/${projectId}/store/drafts/${read.waiting.id}/use`, 'POST');
  assert.equal(used.status, 200, JSON.stringify(used.body));
  assert.equal(used.body.items.find((one: { id: string }) => one.id === 'short').state, 'draft', 'T36: the state stays a draft');
  read = (await api(`/projects/${projectId}/store/drafts/short`)).body;
  assert.deepEqual([read.text, read.waiting, read.asked], ['城堡裡的小冒險。', null, null]);
  assert.equal((await api(`/quests/${given.body.questId}`)).body.acceptedAt !== null, true, 'the quest is accepted');
  assert.equal((await api(`/projects/${projectId}/store/drafts/${used.body.id ?? 'x'}/use`, 'POST')).status, 404);

  // A non-text item only opens a quest (turned in as usual, accepted on the desk).
  const header = await api(`/projects/${projectId}/store/give`, 'POST', { item: 'header', memberId: other });
  assert.equal(header.status, 201);
  const headerQuest = (await api(`/quests/${header.body.questId}`)).body;
  assert.equal(headerQuest.title, '上架準備：形象宣傳圖 920×430');
  assert.ok(!headerQuest.trail.some((stamp: { kind: string }) => stamp.kind === 'picture-waived'));
  assert.equal((await api(`/quests/${header.body.questId}/store-draft`)).body.draft, null);
});

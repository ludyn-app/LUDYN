import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach,describe, test } from 'node:test';
import { isFlat } from '../../src/core/engine/png.ts';
import { gradeOf, gradeOfCall, LINE_TOOLS } from '../../src/core/engine/unity-grades.ts';
import type { EngineView } from '../../src/shared/api-types.ts';
import { makePicture, pngBytes } from '../fixtures/picture.mjs';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, until, type TestCore } from './helpers.ts';
import { fakeUnity, unityProject, type FakeUnity } from './unity-helpers.ts';

// Members and the editor. Unity is the stand-in written from the documents: these tests show LUDYN's side only.

const MAIN = 'Assets/Scenes/Main.unity';
const scene = (isDirty: boolean) => [{ name: 'Main', path: MAIN, isLoaded: true, isDirty, isActive: true, rootCount: 2 }];
/** What saves or throws away: LUDYN itself must never send one. */
const SAVES = ['scene_save', 'editor_save_all', 'editor_quit'];

describe('grades', () => {
  test('nothing that runs any C# or carries another command is offered', () => {
    for (const tool of ['script_eval', 'script_eval_file', 'script_run', 'exec', 'editor_quit', 'job_start', 'job_batch']) {
      assert.equal(gradeOf(tool), null, tool);
      assert.ok(!LINE_TOOLS.includes(tool), tool);
    }
    for (const tool of ['capture_game_view', 'editor_set_auto_tick']) assert.equal(gradeOf(tool), null, tool);
  });
  test('confirm makes any call heavy, however it is written; without it the tool keeps its grade', () => {
    for (const args of [{ confirm: true }, { confirm: 'true' }, { Confirm: 1 }, { confirm: true, 'dry-run': true }]) assert.equal(gradeOfCall('changes', args), 'heavy', JSON.stringify(args));
    for (const args of [{}, { confirm: false }, { confirm: 'false' }, { 'dry-run': true }]) assert.equal(gradeOfCall('changes', args), 'changes', JSON.stringify(args));
  });
  test('one single colour is told from a picture; what cannot be read is not judged', () => {
    assert.equal(isFlat(pngBytes(80, 64)), false);
    assert.equal(isFlat(Buffer.from('not a png')), null);
  });
});

describe('members and the editor', () => {
  let core: TestCore | undefined;
  let unity: FakeUnity;
  let folder: string;
  let projectId: string;
  let code: string;
  let mist: string;
  let reed: string;
  const clis = makeFakeClis(['claude', 'codex']);
  afterEach(async () => {
    await core?.stop();
    core = undefined;
  });
  const api = async (method: string, route: string, body?: unknown) => call(core!, route, { method, body });

  async function setUp(options: Record<string, unknown> = {}) {
    core = await startTestCore({ unityCli: { command: '' } });
    folder = core.makeFolder('game');
    unityProject(folder);
    unity = fakeUnity(path.join(path.dirname(folder), 'unity'));
    await core.core.close();
    await core.reopen({ terminalHost: ptyHost(), env: { ...clis.env, LUDYN_TEST_TOOLS: '1' }, unityCli: unity.cli, ownToolsCheckMs: 60_000, ownToolsClearanceMs: 6000, engineShotApartMs: 20, engineWatchMs: 60_000, ...options });
    projectId = (await api('POST', '/projects', { folderPath: folder })).body.id;
    mist = await addMember(core, projectId, { roleId: 'engineer', name: '霧荊' });
    reed = await addMember(core, projectId, { roleId: 'tech-artist', name: '蘆葦' });
    const seen = ((await api('GET', `/projects/${projectId}/engine`)).body as EngineView).commandHash;
    const connected = (await api('POST', `/projects/${projectId}/engine/connect`, { seen })).body as EngineView;
    assert.equal(connected.state, 'ready', connected.detail);
    await api('PUT', `/projects/${projectId}/engine/roles`, { roles: ['engineer', 'tech-artist'] });
    code = (await api('GET', `/own-tools/${connected.serverId}`)).body.code;
  }
  const engine = async (): Promise<EngineView> => (await api('GET', `/projects/${projectId}/engine`)).body;
  /** One of LUDYN's own tools, as a member. */
  const tool = async (member: string, name: string, args: Record<string, unknown> = {}) => (await api('POST', `/members/${member}/tools/${name}`, args)).body.result;
  /** One of Unity's tools, as a member. */
  const unityTool = async (member: string, name: string, args: Record<string, unknown> = {}) => {
    const { ok, result } = (await api('POST', `/members/${member}/tools/own_${code}_${name}`, args)).body;
    return { ok, text: JSON.stringify(result) };
  };
  const quest = async (member: string, title = '會動的方塊') => (await tool(member, 'quest_open', { title })).quest_id as string;
  const withEditor = async (member: string) => {
    const id = await quest(member);
    assert.equal((await tool(member, 'engine_take')).result, 'yours');
    return id;
  };
  const turnIn = (member: string, questId: string, files: string[], more: Record<string, unknown> = {}) => tool(member, 'hand_over', { quest_id: questId, kind: 'done', note: '做好了', files, learned: '沒有', ...more });

  // ---- who sees what -----------------------------------------------------------------------------------------------

  test('only members who were given the engine have its tools; taking a role away takes them back', async () => {
    await setUp();
    const other = await addMember(core!, projectId, { roleId: 'artist', name: '美術' });
    const names = async (member: string) => ((await api('GET', `/members/${member}/own-tools`)).body.items as Array<{ tool: string }>).map((one) => one.tool);
    assert.ok((await names(mist)).includes('gameobject_create'));
    for (const hidden of ['unity-cli-status', 'capture_game_view', 'editor_set_auto_tick', 'script_eval', 'job_start']) assert.ok(!(await names(mist)).includes(hidden), hidden);
    assert.deepEqual(await names(other), []);
    assert.match(JSON.stringify(await tool(other, 'engine_take')), /There is no tool called/);
    await api('PUT', `/projects/${projectId}/engine/roles`, { roles: ['tech-artist'] });
    assert.deepEqual(await names(mist), []);
    assert.match(JSON.stringify(await tool(mist, 'engine_status')), /There is no tool called/);
    assert.deepEqual((await engine()).roles, ['tech-artist']);
  });

  test('9: an Antigravity CLI member and a temporary helper have no engine tools, whatever their role was given', async () => {
    await setUp();
    const agy = await addMember(core!, projectId, { roleId: 'engineer', cli: 'antigravity', name: '反重力' });
    const helper = await addMember(core!, projectId, { roleId: 'engineer', name: '臨時' });
    assert.ok((await api('GET', `/members/${helper}/own-tools`)).body.items.length > 0, 'before it is a helper');
    // As core keeps a helper that is working (0063-helpers.ts).
    const db = new DatabaseSync(path.join(core!.dataDir, 'state', 'studio.sqlite'));
    db.prepare("INSERT INTO helpers (id, project_id, member_id, task, note, state, helper_id, asked_at) VALUES ('hlp_test', ?, ?, 't', 'n', 'working', ?, ?)").run(projectId, mist, helper, new Date().toISOString());
    db.close();
    for (const member of [agy, helper]) {
      assert.deepEqual((await api('GET', `/members/${member}/own-tools`)).body.items, []);
      for (const name of ['engine_status', 'engine_take', 'engine_give_back', 'engine_shot']) assert.match(JSON.stringify(await tool(member, name)), /There is no tool called/, name);
      assert.equal((await unityTool(member, 'gameobject_find')).ok, false);
    }
  });

  test('a tool whose input changed waits until the user looked; a new wording does not matter', async () => {
    await setUp();
    unity.set({ changed: { gameobject_create: { inputSchema: { type: 'object', properties: { name: { type: 'string' }, force: { type: 'boolean' } } } }, gameobject_find: { description: 'Other words.' } } });
    await api('POST', `/projects/${projectId}/engine/check`);
    await until(engine, (view) => view.changedTools.length > 0, 'the changed tool');
    const { changedTools } = await engine();
    assert.deepEqual(changedTools.map((tool: { name: string }) => tool.name), ['gameobject_create']);
    assert.match((await unityTool(mist, 'gameobject_create')).text, /There is no tool called/);
    assert.equal((await unityTool(mist, 'gameobject_find')).ok, true);
    await api('POST', `/projects/${projectId}/engine/tools/looked`, { tools: changedTools });
    assert.deepEqual((await engine()).changedTools, []);
    assert.match((await unityTool(mist, 'gameobject_create', { name: 'Cube' })).text, /engine_take/);
  });

  // ---- one at a time -----------------------------------------------------------------------------------------------

  test('everybody may look; changing needs the editor, and the editor needs a quest', async () => {
    await setUp();
    assert.equal((await unityTool(mist, 'gameobject_find', { name: 'Camera' })).ok, true);
    const refused = await unityTool(mist, 'gameobject_create', { name: 'Cube' });
    assert.equal(refused.ok, false);
    assert.match(refused.text, /engine_take/);
    assert.match((await tool(mist, 'engine_take')).reason, /quest_open/);
    await withEditor(mist);
    assert.equal((await unityTool(mist, 'gameobject_create', { name: 'Cube' })).ok, true);
    assert.equal((await engine()).holder?.name, '霧荊');
    assert.deepEqual((await api('GET', '/engines/now')).body.holders, [{ projectId, memberId: mist }]);
  });

  test('4: two members ask at once: one gets it, the other one\'s change does not arrive', async () => {
    await setUp();
    await quest(mist);
    await quest(reed);
    const results = await Promise.all([tool(mist, 'engine_take'), tool(reed, 'engine_take')]);
    assert.deepEqual(results.map((one) => one.result).sort(), ['refused', 'yours']);
    const [without, with_] = results[0].result === 'yours' ? [reed, mist] : [mist, reed];
    assert.equal((await unityTool(without, 'gameobject_create', { name: 'Not mine' })).ok, false);
    assert.equal(unity.calls('gameobject_create').length, 0);
    assert.equal((await unityTool(with_, 'gameobject_create', { name: 'Mine' })).ok, true);
    assert.match((await tool(without, 'engine_take')).reason, /正在用編輯器/);
  });

  test('5: not while something is unsaved or the game is running; LUDYN saves and discards nothing; My Desk says what is waited for', async () => {
    await setUp();
    await quest(mist);
    unity.set({ scenes: scene(true) });
    assert.match((await tool(mist, 'engine_take')).reason, /還沒存檔/);
    const waits = (await api('GET', '/engines/now')).body.waits;
    assert.deepEqual(waits.map((wait: { name: string; why: string }) => [wait.name, wait.why]), [['霧荊', 'unsaved']]);
    unity.set({ scenes: scene(false), playMode: 'playing' });
    assert.match((await tool(mist, 'engine_take')).reason, /正在執行/);
    assert.equal((await api('GET', '/engines/now')).body.waits.length, 1, 'one slip for a project, whatever the reason');
    unity.set({ playMode: 'stopped' });
    assert.equal((await tool(mist, 'engine_take')).result, 'yours');
    assert.deepEqual((await api('GET', '/engines/now')).body.waits, []);
    for (const name of SAVES) assert.equal(unity.calls(name).length, 0, name);
  });

  test('giving back waits for unsaved changes and the own run; handing the quest over ends the turn', async () => {
    await setUp();
    const id = await withEditor(mist);
    await unityTool(mist, 'gameobject_create', { name: 'Cube' });
    assert.match((await tool(mist, 'engine_give_back')).reason, /Main\.unity/);
    assert.equal((await unityTool(mist, 'scene_save')).ok, true);
    assert.equal((await unityTool(mist, 'editor_playmode_start')).ok, true);
    assert.match((await tool(mist, 'engine_give_back')).reason, /停止執行/);
    assert.match((await unityTool(mist, 'gameobject_create', { name: 'Lost' })).text, /停止執行/);
    await unityTool(mist, 'editor_playmode_stop');
    assert.equal((await tool(mist, 'engine_give_back')).result, 'given_back');
    assert.equal((await engine()).holder, null);
    await tool(mist, 'engine_take');
    assert.equal((await tool(mist, 'hand_over', { quest_id: id, kind: 'ask', to: 'boss', note: '要哪個顏色？' })).result, 'on_boss_desk');
    assert.equal((await engine()).holder, null);
    assert.match((await unityTool(mist, 'gameobject_create', { name: 'Late' })).text, /engine_take/);
  });

  test('opening another scene waits for unsaved changes, unless it is opened beside', async () => {
    await setUp();
    await withEditor(mist);
    await unityTool(mist, 'gameobject_create', { name: 'Cube' });
    assert.match((await unityTool(mist, 'scene_open', { path: 'Assets/Other.unity' })).text, /scene_save/);
    assert.equal(unity.calls('scene_open').length, 0);
    assert.equal((await unityTool(mist, 'scene_open', { path: 'Assets/Other.unity', additive: true })).ok, true);
  });

  test("a run the user started is not the member's to stop", async () => {
    await setUp();
    await withEditor(mist);
    unity.set({ playMode: 'playing' });
    assert.match((await unityTool(mist, 'editor_playmode_stop')).text, /不是你開始的/);
    assert.equal(unity.calls('editor_playmode_stop').length, 0);
  });

  test('the user takes it back at once; an idle turn ends by itself, but not with unsaved changes', async () => {
    await setUp({ engineIdleMs: 150, engineWatchMs: 50 });
    await withEditor(mist);
    await until(engine, (view) => view.holder === null, 'the idle turn ends');
    await tool(mist, 'engine_take');
    await unityTool(mist, 'gameobject_create', { name: 'Cube' });
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal((await engine()).holder?.memberId, mist, 'unsaved: it stays');
    await api('POST', `/projects/${projectId}/engine/take-back`);
    assert.equal((await engine()).holder, null);
    assert.match((await tool(reed, 'quest_open', { title: '別的' })).quest_id, /^qst_/);
    assert.match((await tool(reed, 'engine_take')).reason, /還沒存檔/, 'what was left unsaved is the user\'s to settle');
    for (const name of SAVES) assert.equal(unity.calls(name).length, 0, name);
  });

  test('the editor goes when the session ends, and after LUDYN was closed', async () => {
    await setUp();
    const session = (await api('POST', `/members/${mist}/sessions`, {})).body;
    const terminal = await openTerminal(core!, session.id);
    await terminal.waitFor(/FAKE claude READY/);
    await withEditor(mist);
    assert.equal((await engine()).holder?.memberId, mist);
    await api('DELETE', `/sessions/${session.id}`);
    await terminal.close();
    await until(engine, (view) => view.holder === null, 'the turn ends with the session', 10_000);
    assert.equal((await tool(mist, 'engine_take')).result, 'yours');
    await core!.restart();
    assert.equal((await engine()).holder, null, 'LUDYN was closed in between');
  });

  test('8: five calls in a row for something that is not there do not pause the line', async () => {
    await setUp();
    await withEditor(mist);
    for (let n = 0; n < 5; n++) assert.match((await unityTool(mist, 'gameobject_set_transform', { target: 'Nobody' })).text, /Not Found/);
    assert.equal((await unityTool(mist, 'gameobject_set_transform', { target: 'Main Camera' })).ok, true);
    assert.deepEqual((await api('GET', '/own-tools/faults')).body.items, []);
  });

  test('a closed editor is told in words, and is no fault', async () => {
    await setUp();
    await withEditor(mist);
    unity.set({ open: false });
    assert.match((await unityTool(mist, 'gameobject_create', { name: 'Cube' })).text, /Unity 現在不能用（Unity 沒開）/);
    assert.match((await unityTool(mist, 'console_get')).text, /Unity 沒開/);
    assert.deepEqual((await api('GET', '/own-tools/faults')).body.items, []);
  });

  // ---- clearance ---------------------------------------------------------------------------------------------------

  const slip = async () => (await until(async () => (await api('GET', '/sheet/waiting')).body.items as Array<{ item: { id: string; heavy?: { reasons: string[] } } }>, (items) => items.length === 1, 'a slip', 10_000))[0]!.item;
  async function working() {
    await setUp();
    // The most that can be allowed beforehand: the CLI's own automatic mode.
    assert.equal((await api('PATCH', `/settings?scope=member:${mist}`, { values: { 'cli.permissionMode': 'auto' } })).status, 200);
    const session = (await api('POST', `/members/${mist}/sessions`, {})).body;
    const terminal = await openTerminal(core!, session.id);
    await terminal.waitFor(/FAKE claude READY/);
    await withEditor(mist);
    return terminal;
  }

  test('2: deleting waits for the user, for a member on automatic and with YOLO on; a no and no answer reach Unity 0 times; a yes goes once', async () => {
    const terminal = await working();
    assert.ok((await api('POST', '/yolo', { length: '1h' })).status < 300);
    const refused = unityTool(mist, 'gameobject_delete', { target: 'Main Camera' });
    const first = await slip();
    assert.deepEqual(first.heavy?.reasons, ['engine']);
    await api('POST', `/sheet-items/${first.id}/answer`, { behavior: 'deny' });
    assert.match((await refused).text, /沒有放行/);
    assert.match((await unityTool(mist, 'gameobject_delete', { target: 'Main Camera' })).text, /沒有放行/, 'nobody answered');
    assert.equal(unity.calls('gameobject_delete').length, 0);
    const allowed = unityTool(mist, 'gameobject_delete', { target: 'Main Camera' });
    await api('POST', `/sheet-items/${(await slip()).id}/answer`, { behavior: 'allow', heldMs: 900 });
    assert.equal((await allowed).ok, true);
    assert.equal(unity.calls('gameobject_delete').length, 1);
    await terminal.close();
  });

  test('3: asset_create asks nothing without confirm, and asks with it', async () => {
    const terminal = await working();
    assert.equal((await unityTool(mist, 'asset_create', { path: 'Assets/a.mat' })).ok, true);
    const asked = unityTool(mist, 'asset_create', { path: 'Assets/a.mat', confirm: true });
    await api('POST', `/sheet-items/${(await slip()).id}/answer`, { behavior: 'deny' });
    assert.equal((await asked).ok, false);
    assert.equal(unity.calls('asset_create').length, 1);
    await terminal.close();
  });

  test('allowed, but the scene changed or the editor was taken back while it waited: not sent', async () => {
    const terminal = await working();
    const changed = unityTool(mist, 'gameobject_delete', { target: 'Main Camera' });
    const first = await slip();
    unity.set({ scenes: scene(true) });
    await api('POST', `/sheet-items/${first.id}/answer`, { behavior: 'allow', heldMs: 900 });
    assert.match((await changed).text, /沒有送出/);
    const turns = (await api('GET', `/members/${mist}/sheet`)).body.items as Array<{ items: Array<{ id: string; result?: { ran?: boolean; voided?: string } }> }>;
    const { result } = turns.flatMap((turn) => turn.items).find((item) => item.id === first.id)!;
    assert.deepEqual([result?.ran, result?.voided], [false, 'scene'], 'the card says why it was not sent');
    const taken = unityTool(mist, 'gameobject_delete', { target: 'Main Camera' });
    const second = await slip();
    await api('POST', `/projects/${projectId}/engine/take-back`);
    await api('POST', `/sheet-items/${second.id}/answer`, { behavior: 'allow', heldMs: 900 });
    assert.match((await taken).text, /engine_take/);
    assert.equal(unity.calls('gameobject_delete').length, 0);
    await terminal.close();
  });

  // ---- turning in --------------------------------------------------------------------------------------------------

  test('turning in with unsaved changes is refused for the one who has the editor, for that quest only', async () => {
    await setUp();
    const id = await withEditor(mist);
    const others = await quest(reed);
    await unityTool(mist, 'gameobject_create', { name: 'Cube' });
    const picture = makePicture(folder);
    const refused = await turnIn(mist, id, [picture]);
    assert.equal(refused.result, 'refused');
    assert.match(refused.reason, /Main\.unity.*差事還在你手上/);
    const trail = (await api('GET', `/quests/${id}`)).body.trail as Array<{ kind: string; reason: string }>;
    assert.equal(trail.at(-1)!.kind, 'refused');
    // Another member, at the same moment, with the same unsaved editor: nothing is different for them.
    assert.equal((await turnIn(reed, others, [picture])).result, 'on_boss_desk');
    await unityTool(mist, 'scene_save');
    assert.equal((await turnIn(mist, id, [picture])).result, 'on_boss_desk');
    assert.equal((await engine()).holder, null);
  });

  test('a member who had the editor and gave it back is not held up by what someone else left unsaved', async () => {
    await setUp();
    const id = await withEditor(mist);
    await tool(mist, 'engine_give_back');
    unity.set({ scenes: scene(true) });
    const asked = unity.calls('editor_status').length;
    const done = await turnIn(mist, id, [makePicture(folder)]);
    assert.equal(done.result, 'on_boss_desk');
    assert.equal(unity.calls('editor_status').length, asked, 'Unity was not even asked');
    assert.equal(done.engine_reminder, undefined, 'it changed nothing, so nothing is said');
  });

  test('Unity cannot be reached at the turn-in: taken, and said so', async () => {
    await setUp();
    const id = await withEditor(mist);
    await unityTool(mist, 'gameobject_create', { name: 'Cube' });
    unity.set({ open: false });
    const done = await turnIn(mist, id, [makePicture(folder)]);
    assert.equal(done.result, 'on_boss_desk');
    assert.match(done.engine_note, /沒有查到/);
  });

  test('10: a project without an engine: the same answer, word for word, as one that has it and did not use it', async () => {
    await setUp();
    const plainFolder = core!.makeFolder('plain');
    const plain = (await api('POST', '/projects', { folderPath: plainFolder })).body.id;
    const member = await addMember(core!, plain, { roleId: 'engineer', name: '平常' });
    const answer = async (who: string, where: string) => {
      const id = await quest(who, '平常的事');
      const done = await turnIn(who, id, [makePicture(where)]);
      const { pictures } = (await api('GET', `/quests/${id}`)).body;
      assert.equal('engine' in pictures[0], false, 'no label on its picture');
      return JSON.stringify(done).replaceAll(id, 'ID');
    };
    const without = await answer(member, plainFolder);
    assert.equal(without, await answer(reed, folder));
    assert.deepEqual(Object.keys(JSON.parse(without)).sort(), ['quest_id', 'reason', 'result']);
    assert.match(JSON.stringify(await tool(member, 'engine_status')), /There is no tool called/);
  });

  // ---- pictures ----------------------------------------------------------------------------------------------------

  test('7: the picture LUDYN took is marked as such; with one byte changed it is the member\'s own', async () => {
    await setUp();
    const id = await withEditor(mist);
    await unityTool(mist, 'gameobject_create', { name: 'Cube' });
    await unityTool(mist, 'scene_save');
    unity.set({ errors: 2 });
    await unityTool(mist, 'editor_playmode_start');
    assert.equal(unity.get().autoTick, true, 'an editor without focus keeps going');
    const shot = await tool(mist, 'engine_shot');
    assert.equal(shot.result, 'kept', shot.reason);
    assert.equal(shot.files.length, 2);
    assert.ok(shot.frames[1] > shot.frames[0]);
    assert.equal(shot.scene, MAIN);
    assert.match((await turnIn(mist, id, shot.files)).reason, /還沒停止/);
    await unityTool(mist, 'editor_playmode_stop');
    await until(async () => unity.get().autoTick, (on) => on === false, 'auto tick is off again');
    const bytes = readFileSync(shot.files[1]);
    const changed = Buffer.from(bytes);
    changed[changed.length - 1]! ^= 1;
    writeFileSync(path.join(folder, 'mine.png'), changed);
    await unityTool(mist, 'gameobject_create', { name: 'Afterwards' });
    await unityTool(mist, 'scene_save');
    const done = await turnIn(mist, id, [shot.files[0], 'mine.png']);
    assert.equal(done.result, 'on_boss_desk', done.reason);
    assert.equal(done.engine_reminder, undefined);
    const pictures = (await api('GET', `/quests/${id}`)).body.pictures;
    assert.deepEqual(pictures[0].engine, { by: 'ludyn', frames: shot.frames, scene: MAIN, unsaved: false, errors: 2, changedAfter: true });
    assert.deepEqual(pictures[1].engine, { by: 'member' });
  });

  test('changed in the engine and turned in without such a picture: taken, with one reminder', async () => {
    await setUp();
    const id = await withEditor(mist);
    await unityTool(mist, 'gameobject_create', { name: 'Cube' });
    await unityTool(mist, 'scene_save');
    const done = await turnIn(mist, id, [makePicture(folder)]);
    assert.equal(done.result, 'on_boss_desk');
    assert.match(done.engine_reminder, /engine_shot/);
  });

  test('6: no picture when the game is not running, is frozen, stops, reloads, shows one colour or is another project', async () => {
    await setUp({ engineShotApartMs: 400 });
    assert.match((await tool(reed, 'engine_shot')).reason, /engine_take/);
    await withEditor(mist);
    assert.match((await tool(mist, 'engine_shot')).reason, /沒有在執行/);
    await unityTool(mist, 'editor_playmode_start');
    const refusedWith = async (pattern: RegExp, change: Record<string, unknown>, meanwhile?: Record<string, unknown>) => {
      unity.set(change);
      const asked = tool(mist, 'engine_shot');
      if (meanwhile) {
        const before = unity.calls('capture_game_view').length;
        await until(() => unity.calls('capture_game_view').length, (count) => count > before, 'the first picture');
        await new Promise((resolve) => setTimeout(resolve, 100));
        unity.set(meanwhile);
      }
      const shot = await asked;
      assert.equal(shot.result, 'refused', JSON.stringify(change));
      assert.match(shot.reason, pattern);
    };
    await refusedWith(/影格沒有往前走/, { framesPerLook: 0 });
    await refusedWith(/停止或暫停/, { framesPerLook: 40 }, { playMode: 'stopped' });
    await refusedWith(/重新載入/, { playMode: 'playing' }, { codeLoadCount: 9 });
    await refusedWith(/同一個顏色/, { flat: true });
    await refusedWith(/別的專案/, { flat: false, projectPath: 'C:/elsewhere' });
    await refusedWith(/沒有在執行/, { projectPath: null, playMode: 'paused' });
    const kept = path.join(core!.dataDir, 'engine-shots');
    assert.deepEqual(existsSync(kept) ? readdirSync(kept) : [], []);
    // And in either shape a picture may come back in.
    for (const shape of ['image', 'text']) {
      unity.set({ playMode: 'playing', shape });
      assert.equal((await tool(mist, 'engine_shot')).result, 'kept', shape);
    }
  });
});

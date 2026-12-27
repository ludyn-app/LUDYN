import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { Napkins } from '../../src/core/knowledge/napkins.ts';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// The napkin (手繪紙): saved scenes, versions a minute apart, a window behind refused, the picture; members read it as
// text and may only stick notes beside its elements (the scene's hash stays the same).

// A 1×1 PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const scene = (...elements: Array<Record<string, unknown>>) => ({ elements, appState: { viewBackgroundColor: '#ffffff' }, files: {} });
const box = (id: string) => ({ id, type: 'rectangle', x: 0, y: 0, width: 100, height: 60, boundElements: [] });
const words = (id: string, text: string, containerId: string | null = null) => ({ id, type: 'text', text, containerId, x: 0, y: 0 });
const arrow = (id: string, from: string, to: string) => ({ id, type: 'arrow', startBinding: { elementId: from }, endBinding: { elementId: to } });

describe('napkins', () => {
  let core: TestCore;
  let project: string;
  let member: string;
  const api = async (method: string, route: string, body?: unknown) => {
    const response = await call(core, route, { method, body });
    assert.ok(response.status < 400, `${method} ${route}: ${response.status} ${JSON.stringify(response.body)}`);
    return response.body;
  };
  const picture = (napkinId: string) => fetch(`${core.core.baseUrl}/napkins/${napkinId}/picture`, { headers: { Authorization: `Bearer ${core.token}` } });
  const tool = async (name: string, args: Record<string, unknown>) => (await call(core, `/members/${member}/tools/${name}`, { method: 'POST', body: args })).body;
  before(async () => {
    core = await startTestCore();
    project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('cards') } })).body.id;
    member = await addMember(core, project, { roleId: 'designer', name: '企劃' });
  });
  after(() => core.stop());

  test('saved and listed; saves close together are one version; a window behind is refused; the picture is kept', async () => {
    const made = await api('POST', `/projects/${project}/napkins`, { title: '出牌的流程' });
    assert.equal(made.revision, 0);
    assert.equal(made.version, 0);
    assert.deepEqual(made.scene.elements, []);
    let now = await api('PUT', `/napkins/${made.id}`, { base_revision: 0, scene: scene(box('a')) });
    assert.deepEqual([now.revision, now.version], [1, 1]);
    now = await api('PUT', `/napkins/${made.id}`, { base_revision: 1, scene: scene(box('a'), box('b')) });
    assert.deepEqual([now.revision, now.version], [2, 1], 'right after: the same version');
    now = await api('PUT', `/napkins/${made.id}`, { base_revision: 2, scene: scene(box('a'), box('b'), box('c')) });
    const behind = await call(core, `/napkins/${made.id}`, { method: 'PUT', body: { base_revision: 2, scene: scene() } });
    assert.equal(behind.status, 409);
    assert.equal(behind.body.code, 'revision_moved');
    assert.equal((await api('GET', `/napkins/${made.id}`)).scene.elements.length, 3, 'nothing written over');
    assert.equal((await picture(made.id)).status, 404);
    await api('PUT', `/napkins/${made.id}/picture`, { data: PNG });
    const got = await picture(made.id);
    assert.equal(got.status, 200);
    assert.equal(got.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await got.arrayBuffer()).toString('base64'), PNG);
    const notPng = await call(core, `/napkins/${made.id}/picture`, { method: 'PUT', body: { data: Buffer.from('hello').toString('base64') } });
    assert.equal(notPng.status, 422);
    const listed = (await api('GET', `/projects/${project}/napkins`)).items;
    assert.deepEqual(listed.map((one: { title: string; hasPicture: boolean }) => [one.title, one.hasPicture]), [['出牌的流程', true]]);
  });

  test('draw, rename at once, draw again: all three saves go through; the scrap in the pile shows the new name', async () => {
    const pileId = (await api('POST', `/projects/${project}/piles`, { name: '草圖' })).id as string;
    const made = await api('POST', `/projects/${project}/napkins`, { title: '舊名字', pileId });
    let now = await api('PUT', `/napkins/${made.id}`, { base_revision: made.revision, scene: scene(box('a')) });
    // A rename is a save too, with the same revision check; the page keeps the revision it gets back.
    now = await api('PUT', `/napkins/${made.id}`, { base_revision: now.revision, scene: scene(box('a')), title: '新名字' });
    assert.equal(now.title, '新名字');
    now = await api('PUT', `/napkins/${made.id}`, { base_revision: now.revision, scene: scene(box('a'), box('b')) });
    assert.deepEqual([now.revision, now.title, now.scene.elements.length], [3, '新名字', 2]);
    const empty = await call(core, `/napkins/${made.id}`, { method: 'PUT', body: { base_revision: now.revision, scene: scene(box('a'), box('b')), title: '  ' } });
    assert.equal(empty.body.title, '新名字', 'an empty name keeps the one it has');
    const piles = (await api('GET', `/projects/${project}/bench`)).piles as Array<{ id: string; scraps: Array<{ title: string; napkinId: string | null }> }>;
    const scrap = piles.find((one) => one.id === pileId)!.scraps.find((one) => one.napkinId === made.id)!;
    assert.equal(scrap.title, '新名字', 'the scrap follows the rename');
  });

  test('a member reads the writing and the arrows, sticks a note, and the scene stays the same; the person adopts or removes notes', async () => {
    const made = await api('POST', `/projects/${project}/napkins`, { title: '回合' });
    await api('PUT', `/napkins/${made.id}`, {
      base_revision: 0,
      scene: scene(box('s'), words('s-t', '開始回合', 's'), box('p'), words('p-t', '出牌', 'p'), arrow('ar', 's', 'p'), words('free', '記得洗牌')),
    });
    const before = createHash('sha256').update(JSON.stringify((await api('GET', `/napkins/${made.id}`)).scene)).digest('hex');
    const looked = (await tool('look_at_napkin', { ref: `napkin:${made.id}` })).result;
    assert.deepEqual(looked.arrows, [{ id: 'ar', from: '開始回合', to: '出牌', says: '' }]);
    assert.deepEqual(looked.texts.map((one: { text: string }) => one.text).sort(), ['出牌', '開始回合', '記得洗牌'].sort());
    const stuck = (await tool('stick_note_on_napkin', { ref: `napkin:${made.id}`, near_elements: ['p'], text: '出牌之後要不要先抽一張？' })).result;
    assert.equal(stuck.result, 'stuck');
    const unknown = await tool('stick_note_on_napkin', { ref: `napkin:${made.id}`, near_elements: ['nope'], text: 'x' });
    assert.equal(unknown.result?.code ?? unknown.code, 'unknown_elements', JSON.stringify(unknown));
    const after = await api('GET', `/napkins/${made.id}`);
    assert.equal(createHash('sha256').update(JSON.stringify(after.scene)).digest('hex'), before, 'the scene is untouched');
    assert.deepEqual(after.notes.map((note: { anchors: string[]; memberName: string }) => [note.anchors, note.memberName]), [[['p'], '企劃']]);
    await api('POST', `/napkin-notes/${after.notes[0].id}/settle`, { choice: 'adopted' });
    assert.deepEqual((await api('GET', `/napkins/${made.id}`)).notes, []);
    const twice = await call(core, `/napkin-notes/${after.notes[0].id}/settle`, { method: 'POST', body: { choice: 'removed' } });
    assert.equal(twice.status, 404);
  });

  test('a member cannot reach another project\'s napkin, and has no tool that writes the scene', async () => {
    const other = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('other') } })).body.id;
    const elsewhere = await api('POST', `/projects/${other}/napkins`, { title: '別的' });
    const refused = await tool('look_at_napkin', { ref: `napkin:${elsewhere.id}` });
    assert.equal(refused.result?.code ?? refused.code, 'not_found', JSON.stringify(refused));
    const names: string[] = (await call(core, '/tools', { method: 'GET' })).body.items.map((one: string | { name: string }) => (typeof one === 'string' ? one : one.name));
    assert.ok(names.includes('look_at_napkin') && names.includes('stick_note_on_napkin'), names.join(', '));
    assert.ok(!names.some((name) => /napkin/.test(name) && !['look_at_napkin', 'stick_note_on_napkin'].includes(name)), names.join(', '));
  });
});

describe('a napkin embedded in a wiki block (順位 3-2 草稿 1)', () => {
  let core: TestCore;
  let project: string;
  let member: string;
  const api = async (method: string, route: string, body?: unknown) => {
    const response = await call(core, route, { method, body });
    assert.ok(response.status < 400, `${method} ${route}: ${response.status} ${JSON.stringify(response.body)}`);
    return response.body;
  };
  before(async () => {
    core = await startTestCore();
    project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('embed') } })).body.id;
    member = await addMember(core, project, { roleId: 'designer', name: '企劃' });
  });
  after(() => core.stop());

  test("only this project's napkin, still there; a member reads its name and picture, never its scene", async () => {
    const napkin = await api('POST', `/projects/${project}/napkins`, { title: '出牌的流程' });
    await api('PUT', `/napkins/${napkin.id}`, { base_revision: 0, scene: scene(box('a'), words('a-t', '出牌', 'a')) });
    await api('PUT', `/napkins/${napkin.id}/picture`, { data: PNG });
    const page = (await api('POST', `/projects/${project}/wiki`, { titleZh: '戰鬥', titleEn: 'Combat' })).id;
    const block = (await api('POST', `/wiki/${page}/blocks`, { kind: 'embed', content: `napkin:${napkin.id}` })).id;
    const other = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('embed-other') } })).body.id;
    const elsewhere = await api('POST', `/projects/${other}/napkins`, { title: '別的' });
    for (const content of [`napkin:${elsewhere.id}`, 'napkin:npk_nothing']) {
      const refused = await call(core, `/wiki/${page}/blocks`, { method: 'POST', body: { kind: 'embed', content } });
      assert.equal(refused.status, 404, content);
      assert.equal(refused.body.code, 'not_found');
    }
    const pulled = (await call(core, `/members/${member}/tools/pull_from_shelf`, { method: 'POST', body: { ref: `wiki-block:${block}` } })).body.result;
    assert.equal(pulled.content, `napkin:${napkin.id}`);
    assert.equal(pulled.napkin.title, '出牌的流程');
    assert.match(pulled.napkin.picture, /\.png$/);
    assert.ok(!JSON.stringify(pulled).includes('"elements"'), 'no scene');
    const wholePage = (await call(core, `/members/${member}/tools/pull_from_shelf`, { method: 'POST', body: { ref: `wiki-page:${page}` } })).body.result;
    assert.equal(wholePage.blocks[0].napkin.title, '出牌的流程');
    await api('DELETE', `/napkins/${napkin.id}`);
    const gone = (await call(core, `/members/${member}/tools/pull_from_shelf`, { method: 'POST', body: { ref: `wiki-block:${block}` } })).body.result;
    assert.deepEqual(gone.napkin, { gone: true }, 'the block stays, saying the napkin is gone');
  });
});

describe('napkin versions', () => {
  test('a save over a minute after the last one starts a new version; closer ones join it', () => {
    let clock = Date.parse('2026-12-11T09:00:00Z');
    const db = openDatabase(path.join(mkdtempSync(path.join(os.tmpdir(), 'ludyn-napkins-')), 'studio.sqlite'));
    db.exec('PRAGMA foreign_keys = OFF');
    const napkins = new Napkins({ db, events: new EventHub(), home: os.tmpdir(), projectExists: () => true, member: () => undefined, now: () => clock });
    const made = napkins.create('prj_x', { title: '回合' });
    const save = (revision: number) => napkins.save(made.id, { base_revision: revision, scene: scene(box(`b${revision}`)) });
    assert.equal(save(0).version, 1);
    clock += 30_000;
    assert.equal(save(1).version, 1, 'thirty seconds later');
    clock += 59_000;
    assert.equal(save(2).version, 1, 'fifty-nine seconds after the last save (89 after the first): still drawing');
    clock += 61_000;
    const later = save(3);
    assert.deepEqual([later.revision, later.version], [4, 2], 'over a minute after the last save');
    db.close();
  });
});

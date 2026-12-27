import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { pngBytes } from '../fixtures/picture.mjs';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// Pictures on scraps.

let core: TestCore;
let project: string;
let pile: string;
const png = (width = 64, height = 64) => Buffer.from(pngBytes(width, height)).toString('base64');
const api = (method: string, route: string, body?: unknown) => call(core, route, { method, body });
const scrap = async (body = 'a scrap') => (await api('POST', `/projects/${project}/scraps`, { pileId: pile, body })).body.id as string;
const add = (id: string, data = png()) => api('POST', `/scraps/${id}/pictures`, { data });
const pictures = async (id: string) => (await api('GET', `/scraps/${id}`)).body.pictures as any[];
const files = () => (existsSync(path.join(core.dataDir, 'scrap-pictures')) ? readdirSync(path.join(core.dataDir, 'scrap-pictures')) : []);

beforeEach(async () => {
  core = await startTestCore();
  project = (await api('POST', '/projects', { folderPath: core.makeFolder('game') })).body.id;
  pile = (await api('POST', `/projects/${project}/piles`, { name: 'one' })).body.id;
});
afterEach(() => core.stop());

test('the first is the cover until another is chosen; read back as it came; removed with its file', async () => {
  const id = await scrap();
  const first = (await add(id)).body.id;
  const second = (await add(id, png(80, 70))).body.id;
  assert.deepEqual((await pictures(id)).map((one) => [one.id, one.cover, one.width]), [[first, true, 64], [second, false, 80]]);
  await api('POST', `/scrap-pictures/${second}/cover`);
  assert.deepEqual((await pictures(id)).map((one) => one.cover), [false, true]);
  await api('DELETE', `/scrap-pictures/${second}`);
  assert.deepEqual((await pictures(id)).map((one) => [one.id, one.cover]), [[first, true]]);
  assert.equal(files().length, 1);
  assert.equal((await api('GET', `/projects/${project}/bench`)).body.piles.find((one: any) => one.id === pile).scraps[0].pictures.length, 1);
});

test('judged by its bytes; too big, too many pixels, too many: each says why', async () => {
  const id = await scrap();
  assert.equal((await add(id, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'))).body.code, 'picture_kind');
  assert.equal((await add(id, Buffer.from('not a picture').toString('base64'))).body.code, 'picture_kind');
  assert.equal((await add(id, Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64'))).body.code, 'picture_too_large');
  // Only the header says how big it is: no such picture has to be drawn for this.
  const wide = Buffer.from(pngBytes(64, 64));
  wide.writeUInt32BE(12_001, 16);
  assert.equal((await add(id, wide.toString('base64'))).body.code, 'picture_too_wide');
  wide.writeUInt32BE(10_000, 16);
  wide.writeUInt32BE(10_000, 20);
  assert.equal((await add(id, wide.toString('base64'))).body.code, 'picture_too_wide');
  for (let n = 0; n < 12; n++) assert.equal((await add(id)).status, 201);
  assert.equal((await add(id)).body.code, 'too_many_pictures');
  assert.equal(files().length, 12);
});

test('pasted as a new scrap, and taken back; a picture that cannot be taken leaves no scrap', async () => {
  const made = await api('POST', `/projects/${project}/scraps/paste`, { pileId: pile, body: 'Pasted picture', data: png() });
  assert.deepEqual([made.status, made.body.title, made.body.pictures.length], [201, 'Pasted picture', 1]);
  assert.equal((await api('POST', `/scraps/${made.body.id}/undo-paste`)).status, 204);
  assert.deepEqual([(await api('GET', `/scraps/${made.body.id}`)).status, files()], [404, []]);
  assert.equal((await api('POST', `/projects/${project}/scraps/paste`, { pileId: pile, body: 'x', data: 'AAAA' })).body.code, 'picture_kind');
  assert.equal((await api('GET', `/projects/${project}/bench`)).body.piles.find((one: any) => one.id === pile).scraps.length, 0);
  // One that was written, or changed since, cannot be taken back this way.
  assert.equal((await api('POST', `/scraps/${await scrap()}/undo-paste`)).body.code, 'scrap_in_use');
});

test('a paste something was added to since cannot be taken back', async () => {
  const other = (await api('POST', `/projects/${project}/piles`, { name: 'two' })).body.id;
  const pasted = async () => (await api('POST', `/projects/${project}/scraps/paste`, { pileId: pile, body: 'x', data: png() })).body.id as string;
  const changes: Array<(id: string) => Promise<unknown>> = [
    (id) => add(id),
    (id) => api('POST', `/scraps/${id}/tags`, { name: 't' }),
    (id) => api('POST', `/scraps/${id}/move`, { pileId: other }),
    (id) => api('POST', `/scraps/${id}/set-aside`, {}),
    (id) => api('PATCH', `/scraps/${id}`, { body: 'y' }),
  ];
  for (const change of changes) {
    const id = await pasted();
    await change(id);
    assert.equal((await api('POST', `/scraps/${id}/undo-paste`)).body.code, 'scrap_in_use');
    assert.equal((await api('GET', `/scraps/${id}`)).status, 200);
  }
});

test('the pictures of a project that was removed are deleted at the next start; nothing else is', async () => {
  const member = await addMember(core, project);
  const id = await scrap();
  await add(id);
  await api('POST', `/projects/${project}/launches`, { scrapIds: [id], memberId: member, title: 'go', text: '' });
  const stranger = path.join(core.dataDir, 'scrap-pictures', 'mine.png');
  writeFileSync(stranger, 'x');
  const starts = () => readdirSync(path.join(core.dataDir, 'quest-pictures')).length;
  await core.restart();
  assert.deepEqual([files().length, starts()], [2, 1]);
  await api('DELETE', `/projects/${project}`);
  await core.restart();
  assert.deepEqual([files(), starts()], [['mine.png'], 0]);
});

test('started: the quest gets copies of its own, which stay when the scrap loses its picture', async () => {
  const member = await addMember(core, project);
  const id = await scrap();
  const picture = (await add(id)).body.id;
  const { questId } = (await api('POST', `/projects/${project}/launches`, { scrapIds: [id], memberId: member, title: 'go', text: 'do it' })).body;
  const lines = (await api('GET', `/quests/${questId}`)).body.about.split('\n');
  assert.equal(lines[0], 'do it');
  assert.ok(lines[1].includes('quest-pictures') && existsSync(lines[1]), lines[1]);
  await api('DELETE', `/scrap-pictures/${picture}`);
  assert.ok(existsSync(lines[1]));
});

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { call, startTestCore, type TestCore } from './helpers.ts';

describe('/projects', () => {
  let core: TestCore;
  beforeEach(async () => {
    core = await startTestCore();
  });
  afterEach(() => core.stop());

  const create = (body: unknown) => call(core, '/projects', { method: 'POST', body });

  test('starts empty, in the list shape', async () => {
    const response = await call(core, '/projects');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { items: [] });
  });

  test('create returns the project and names it after the folder', async () => {
    const folder = core.makeFolder('space-game');
    const response = await create({ folderPath: folder });

    assert.equal(response.status, 201);
    const project = response.body;
    assert.deepEqual(Object.keys(project).sort(), [
      'createdAt',
      'engine',
      'engineChosen',
      'focusedMemberId',
      'folderMissing',
      'folderPath',
      'id',
      'isOpen',
      'lastOpenedAt',
      'memberCount',
      'name',
      'updatedAt',
      'view',
    ]);
    assert.match(project.id, /^prj_[0-9a-z]{20}$/);
    assert.equal(project.name, 'space-game');
    assert.equal(project.folderPath.toLowerCase(), folder.toLowerCase());
    assert.equal(new Date(project.createdAt).toISOString(), project.createdAt);
    assert.equal(project.updatedAt, project.createdAt);
  });

  test('create accepts an explicit name and trims it', async () => {
    const response = await create({ folderPath: core.makeFolder('a'), name: '  太空遊戲  ' });
    assert.equal(response.status, 201);
    assert.equal(response.body.name, '太空遊戲');
  });

  test('list returns projects oldest first; read returns one', async () => {
    const first = (await create({ folderPath: core.makeFolder('one') })).body;
    const second = (await create({ folderPath: core.makeFolder('two') })).body;

    const list = await call(core, '/projects');
    assert.deepEqual(list.body, { items: [first, second] });

    const read = await call(core, `/projects/${second.id}`);
    assert.equal(read.status, 200);
    assert.deepEqual(read.body, second);
  });

  test('the same folder cannot become a second project', async () => {
    const folder = core.makeFolder('only-once');
    assert.equal((await create({ folderPath: folder })).status, 201);

    const first = (await call(core, '/projects')).body.items[0];
    const again = await create({ folderPath: folder });
    assert.equal(again.status, 200, 'not created: the existing project comes back');
    assert.deepEqual(again.body, first);

    const list = await call(core, '/projects');
    assert.equal(list.body.items.length, 1);
  });

  test('the same folder written differently is still the same folder', async () => {
    const folder = core.makeFolder('Mixed-Case');
    const original = await create({ folderPath: folder });
    assert.equal(original.status, 201);

    const spellings = [
      folder + path.sep,
      path.join(folder, '..', 'Mixed-Case'),
      path.join(folder, '.'),
    ];
    if (process.platform === 'win32') {
      spellings.push(folder.toUpperCase(), folder.toLowerCase(), folder.replaceAll('\\', '/'));
    }
    for (const spelling of spellings) {
      const response = await create({ folderPath: spelling });
      assert.equal(response.status, 200, spelling);
      assert.equal(response.body.id, original.body.id, spelling);
    }
    assert.equal((await call(core, '/projects')).body.items.length, 1);
  });

  test('a removed folder can be added again as a new project', async () => {
    const folder = core.makeFolder('comeback');
    const first = (await create({ folderPath: folder })).body;
    assert.equal((await call(core, `/projects/${first.id}`, { method: 'DELETE' })).status, 204);

    const second = await create({ folderPath: folder });
    assert.equal(second.status, 201);
    assert.notEqual(second.body.id, first.id);
  });

  test('create rejects folders that cannot be projects', async () => {
    const file = path.join(core.makeFolder('holder'), 'note.txt');
    writeFileSync(file, 'x');

    const cases: Array<[unknown, string]> = [
      [{}, 'invalid_folder_path'],
      [{ folderPath: 42 }, 'invalid_folder_path'],
      [{ folderPath: '' }, 'invalid_folder_path'],
      [{ folderPath: 'relative\\folder' }, 'invalid_folder_path'],
      [{ folderPath: path.join(core.dataDir, 'does-not-exist') }, 'folder_not_found'],
      [{ folderPath: file }, 'folder_not_directory'],
      [{ folderPath: core.makeFolder('named'), name: '   ' }, 'invalid_name'],
      [{ folderPath: core.makeFolder('named'), name: 'x'.repeat(121) }, 'invalid_name'],
    ];
    for (const [body, code] of cases) {
      const response = await create(body);
      assert.equal(response.status, 422, JSON.stringify(body));
      assert.equal(response.body.code, code);
    }
    assert.equal((await call(core, '/projects')).body.items.length, 0);
  });

  test('create rejects bodies that are not a JSON object', async () => {
    const notJson = await call(core, '/projects', { method: 'POST', rawBody: '{oops' });
    assert.equal(notJson.status, 400);
    assert.equal(notJson.body.code, 'invalid_json');

    const array = await create([]);
    assert.equal(array.status, 400);
    assert.equal(array.body.code, 'invalid_json');

    const wrongType = await call(core, '/projects', {
      method: 'POST',
      rawBody: '{}',
      headers: { 'Content-Type': 'text/plain' },
    });
    assert.equal(wrongType.status, 415);
    assert.equal(wrongType.body.code, 'unsupported_media_type');
  });

  test('rename changes the name and updatedAt, nothing else', async () => {
    const project = (await create({ folderPath: core.makeFolder('old-name') })).body;
    await new Promise((resolve) => setTimeout(resolve, 5));

    const response = await call(core, `/projects/${project.id}`, {
      method: 'PATCH',
      body: { name: 'New name' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.name, 'New name');
    assert.equal(response.body.id, project.id);
    assert.equal(response.body.folderPath, project.folderPath);
    assert.equal(response.body.createdAt, project.createdAt);
    assert.ok(response.body.updatedAt > project.updatedAt);

    const read = await call(core, `/projects/${project.id}`);
    assert.deepEqual(read.body, response.body);
  });

  test('rename validates the name and the ID', async () => {
    const project = (await create({ folderPath: core.makeFolder('p') })).body;

    const empty = await call(core, `/projects/${project.id}`, {
      method: 'PATCH',
      body: { name: '' },
    });
    assert.equal(empty.status, 422);
    assert.equal(empty.body.code, 'invalid_name');

    const missing = await call(core, '/projects/prj_missing', {
      method: 'PATCH',
      body: { name: 'x' },
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'project_not_found');
  });

  test('remove forgets the project and leaves the folder alone', async () => {
    const folder = core.makeFolder('keep-my-files');
    writeFileSync(path.join(folder, 'work.txt'), 'important');
    const project = (await create({ folderPath: folder })).body;

    const removed = await call(core, `/projects/${project.id}`, { method: 'DELETE' });
    assert.equal(removed.status, 204);
    assert.equal(removed.body, undefined);

    assert.equal((await call(core, `/projects/${project.id}`)).status, 404);
    assert.deepEqual((await call(core, '/projects')).body, { items: [] });
    assert.equal((await import('node:fs')).readFileSync(path.join(folder, 'work.txt'), 'utf8'), 'important');

    const twice = await call(core, `/projects/${project.id}`, { method: 'DELETE' });
    assert.equal(twice.status, 404);
  });

  test('projects survive a restart of core', async () => {
    const project = (await create({ folderPath: core.makeFolder('persistent') })).body;
    await core.restart();
    const list = await call(core, '/projects');
    assert.deepEqual(list.body, { items: [project] });
  });
});

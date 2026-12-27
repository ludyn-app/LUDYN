import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { API_REVISION, REVISION_HEADER } from '../../src/shared/api-types.ts';
import { call, startTestCore, type TestCore } from './helpers.ts';

// The start form: what a picked folder holds, read only.

let core: TestCore;
let projectId: string;
let folder: string;
const api = (pathname: string) => call(core, pathname, { method: 'GET' });

before(async () => {
  core = await startTestCore();
  folder = core.makeFolder('星塵 小鎮');
  projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
});
after(() => core.stop());

test('free, a README.md already there, a design doc already there; the default folder; names outside the project are refused', async () => {
  const state = async (name?: string) => (await api(`/projects/${projectId}/design-doc/folder-state${name === undefined ? '' : `?folder=${encodeURIComponent(name)}`}`)).body;
  assert.deepEqual(await state(), { folder: 'design-doc', state: 'free', chapters: 0 }, 'the default folder, not there yet');
  mkdirSync(path.join(folder, '只有說明'));
  writeFileSync(path.join(folder, '只有說明', 'README.md'), '# 說明\r\n');
  assert.deepEqual(await state('只有說明'), { folder: '只有說明', state: 'readme', chapters: 0 });
  mkdirSync(path.join(folder, '舊企劃'));
  writeFileSync(path.join(folder, '舊企劃', 'README.md'), '# 舊\n\n1. [核心循環](核心循環.md)\n');
  writeFileSync(path.join(folder, '舊企劃', '核心循環.md'), '# 核心循環\n');
  writeFileSync(path.join(folder, '舊企劃', '經濟.MD'), '---\nchapter: abc123\nready: no\nnumbers: no\n---\n# 經濟\n');
  // Only chapter files count: listed in the contents (no first lines yet) or with their chapter: line; notes, a
  // changelog, a file with the chapter line twice (a git conflict leftover) do not.
  writeFileSync(path.join(folder, '舊企劃', 'CHANGELOG.md'), '# 改了什麼\n');
  writeFileSync(path.join(folder, '舊企劃', '筆記.md'), '---\ntitle: 不是章\n---\n# 筆記\n');
  writeFileSync(path.join(folder, '舊企劃', '衝突留下的.md'), '---\nchapter: aaa111\nchapter: bbb222\n---\n# 兩個代號\n');
  assert.deepEqual(await state('舊企劃'), { folder: '舊企劃', state: 'doc', chapters: 2 }, 'chapter files counted, any case of .md, other .md files not');
  mkdirSync(path.join(folder, '只有筆記'));
  writeFileSync(path.join(folder, '只有筆記', 'README.md'), '# 筆記\n\n隨便寫的，沒有目錄。\n');
  writeFileSync(path.join(folder, '只有筆記', '待辦.md'), '- 買牛奶\n');
  assert.deepEqual(await state('只有筆記'), { folder: '只有筆記', state: 'readme', chapters: 0 }, 'a README and a note: not a design doc');
  mkdirSync(path.join(folder, '只有章'));
  writeFileSync(path.join(folder, '只有章', '核心循環.md'), '# 核心循環\n');
  assert.equal((await state('只有章')).state, 'free', 'no README.md: Create would make one');
  for (const bad of ['..', '../other', folder, 'C:\\Windows'])
    assert.equal((await api(`/projects/${projectId}/design-doc/folder-state?folder=${encodeURIComponent(bad)}`)).body.code, 'invalid_folder', bad);
  assert.equal((await api('/projects/prj_nope/design-doc/folder-state')).body.code, 'project_not_found');
});

test('reading is allowed to any caller with the app token (it changes nothing), the phone included', async () => {
  const fromPhone = await call(core, `/projects/${projectId}/design-doc/folder-state`, { method: 'GET', headers: { [REVISION_HEADER]: String(API_REVISION) } });
  assert.equal(fromPhone.status, 200);
});

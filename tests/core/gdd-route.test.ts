import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { API_REVISION, REVISION_HEADER } from '../../src/shared/api-types.ts';
import { call, startTestCore, type TestCore } from './helpers.ts';

/** Not LUDYN's own window (as the phone is). */
const outside = { [REVISION_HEADER]: String(API_REVISION) };

// The GDD area wired through a real core: the design doc's chapters reach gdd/ through the routes; only LUDYN's own
// window makes the folder.

let core: TestCore;
before(async () => {
  core = await startTestCore();
});
after(async () => {
  await core.stop();
});

test('the design doc into gdd/: made from the window only, the chapters and the home page written, read back by the routes', async () => {
  const folder = core.makeFolder('game');
  const projectId = (await call(core, `/projects`, { method: 'POST', body: { folderPath: folder } })).body.id;
  assert.equal((await call(core, `/projects/${projectId}/design-doc`, { method: 'POST', body: { inProject: true, title: '書', chapters: [{ title: '核心循環' }, { title: '數值與進度' }] } })).status, 201);
  assert.equal((await call(core, `/projects/${projectId}/gdd`)).body.folder, null, 'no GDD before it is made');
  assert.equal((await call(core, `/projects/${projectId}/gdd`, { method: 'POST', body: {}, headers: outside })).status, 403, 'only LUDYN\'s own window makes it');
  const made = await call(core, `/projects/${projectId}/gdd`, { method: 'POST', body: { inProject: true } });
  assert.equal(made.status, 201);
  assert.equal(made.body.folder, 'gdd');
  assert.deepEqual(made.body.status, { state: 'match' });
  assert.deepEqual(
    made.body.pages.map((page: { kind: string; file: string }) => [page.kind, page.file]),
    [
      ['home', '首頁.md'],
      ['chapter', '企劃書/核心循環.md'],
      ['chapter', '企劃書/數值與進度.md'],
    ],
  );
  const chapter = readFileSync(path.join(folder, 'gdd', '企劃書', '核心循環.md'), 'utf8');
  assert.match(chapter, /^---\nid: [0-9a-z]{6}\nkind: chapter\nfrom: 企劃書・核心循環\nupdated: \d{4}-\d\d-\d\d \d\d:\d\d\neditable: yes\n---\n# 核心循環\n/);
  assert.match(readFileSync(path.join(folder, 'gdd', '首頁.md'), 'utf8'), /- \[\[核心循環\]\]\n- \[\[數值與進度\]\]/);
  assert.ok(!existsSync(path.join(folder, '.gitignore')), "the user's own ignore file is not made or touched");
  const page = await call(core, `/projects/${projectId}/gdd/pages/${made.body.pages[1].id}`);
  assert.equal(page.status, 200);
  assert.match(page.body.body, /^# 核心循環\n/);
  assert.ok(page.body.header.includes('kind: chapter'));
  assert.equal((await call(core, `/projects/${projectId}/gdd/rewrite`, { method: 'POST', headers: outside })).status, 403);
  assert.equal((await call(core, `/projects/${projectId}/gdd/rewrite`, { method: 'POST' })).status, 200);
  assert.ok(existsSync(path.join(folder, 'gdd', '企劃書', '數值與進度.md')));
});

test('a chapter changed in gdd/ waits; 是我改的 from the window writes it into the design doc as the source gdd', async () => {
  const folder = core.makeFolder('game-back');
  const projectId = (await call(core, `/projects`, { method: 'POST', body: { folderPath: folder } })).body.id;
  await call(core, `/projects/${projectId}/design-doc`, { method: 'POST', body: { inProject: true, title: '書', chapters: [{ title: '核心循環' }] } });
  const made = await call(core, `/projects/${projectId}/gdd`, { method: 'POST', body: { inProject: true } });
  const chapter = made.body.pages.find((page: { kind: string }) => page.kind === 'chapter');
  const pageFile = path.join(folder, 'gdd', '企劃書', '核心循環.md');
  writeFileSync(pageFile, `${readFileSync(pageFile, 'utf8')}\n我在 Obsidian 寫的一段。\n`);
  const deadline = Date.now() + 10_000;
  let state: string | undefined;
  while (Date.now() < deadline) {
    state = (await call(core, `/projects/${projectId}/gdd`)).body.pages.find((page: { id: string }) => page.id === chapter.id).change?.state;
    if (state === 'wait') break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(state, 'wait');
  const designFile = path.join(folder, 'design-doc', '核心循環.md');
  assert.doesNotMatch(readFileSync(designFile, 'utf8'), /我在 Obsidian 寫的一段/, 'the design doc waits for the boss');
  assert.equal((await call(core, `/projects/${projectId}/gdd/pages/${chapter.id}/confirm`, { method: 'POST', headers: outside })).status, 403, 'only from the window');
  // 我來合併: from the window only, and only for a page in conflict.
  assert.equal((await call(core, `/projects/${projectId}/gdd/pages/${chapter.id}/merge`, { method: 'POST', body: { body: '# 核心循環\n' }, headers: outside })).status, 403, 'merge only from the window');
  const notInConflict = await call(core, `/projects/${projectId}/gdd/pages/${chapter.id}/merge`, { method: 'POST', body: { body: '# 核心循環\n' } });
  assert.equal(notInConflict.status, 409);
  assert.equal(notInConflict.body.code ?? notInConflict.body.error?.code, 'gdd_not_in_conflict');
  const confirmed = await call(core, `/projects/${projectId}/gdd/pages/${chapter.id}/confirm`, { method: 'POST' });
  assert.equal(confirmed.status, 200);
  assert.match(readFileSync(designFile, 'utf8'), /我在 Obsidian 寫的一段。/);
  const shown = await call(core, `/projects/${projectId}/design-doc/chapters/${chapter.id}`);
  assert.equal(shown.body.history.at(-1).source, 'gdd');
  // The design doc did not see it as changed outside LUDYN.
  assert.equal(shown.body.disk, 'same');
});

test('2b through a real core: a copied chapter added (是我加的), a renamed chapter and an encyclopedia paragraph confirmed', async () => {
  const folder = core.makeFolder('game-2b');
  const projectId = (await call(core, `/projects`, { method: 'POST', body: { folderPath: folder } })).body.id;
  await call(core, `/projects/${projectId}/design-doc`, { method: 'POST', body: { inProject: true, title: '書', chapters: [{ title: '核心循環' }] } });
  const wikiPage = (await call(core, `/projects/${projectId}/wiki`, { method: 'POST', body: { titleZh: '稀有度' } })).body;
  await call(core, `/wiki/${wikiPage.id}/blocks`, { method: 'POST', body: { kind: 'text', content: '普通。' } });
  await call(core, `/projects/${projectId}/gdd`, { method: 'POST', body: { inProject: true } });
  const gddDir = path.join(folder, 'gdd');
  const waitFor = async (check: (view: { pages: Array<{ id: string; change: { state: string } | null }>; copies: Array<{ id: string }> }) => boolean) => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const view = (await call(core, `/projects/${projectId}/gdd`)).body;
      if (check(view)) return view;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('timed out');
  };
  // A copy: added as a new chapter at the end of the contents.
  const chapterFile = path.join(gddDir, '企劃書', '核心循環.md');
  writeFileSync(path.join(gddDir, '企劃書', '核心循環 抄本.md'), readFileSync(chapterFile, 'utf8'));
  const withCopy = await waitFor((view) => view.copies.length === 1);
  assert.equal((await call(core, `/projects/${projectId}/gdd/copies/${withCopy.copies[0]!.id}/add`, { method: 'POST', headers: outside })).status, 403);
  assert.equal((await call(core, `/projects/${projectId}/gdd/copies/${withCopy.copies[0]!.id}/add`, { method: 'POST' })).status, 200);
  const contents = (await call(core, `/projects/${projectId}/design-doc`)).body;
  assert.deepEqual(contents.chapters.map((one: { title: string }) => one.title), ['核心循環', '核心循環 抄本']);
  // A rename in the folder: confirmed, the chapter's title and design-doc file follow.
  const chapterId = contents.chapters[0].chapterId ?? contents.chapters[0].id;
  const { renameSync } = await import('node:fs');
  renameSync(chapterFile, path.join(gddDir, '企劃書', '循環.md'));
  await waitFor((view) => view.pages.find((page) => page.id === chapterId)?.change?.state === 'wait');
  assert.equal((await call(core, `/projects/${projectId}/gdd/pages/${chapterId}/confirm`, { method: 'POST' })).status, 200);
  assert.ok(existsSync(path.join(folder, 'design-doc', '循環.md')), 'the design doc file renamed');
  assert.equal(existsSync(path.join(folder, 'design-doc', '核心循環.md')), false);
  // An encyclopedia paragraph: the boss's edit, without sources.
  const wikiFile = path.join(gddDir, '百科', '稀有度.md');
  writeFileSync(wikiFile, readFileSync(wikiFile, 'utf8').replace('普通。', '普通，很多。'));
  await waitFor((view) => view.pages.find((page) => page.id === wikiPage.id)?.change?.state === 'wait');
  assert.equal((await call(core, `/projects/${projectId}/gdd/pages/${wikiPage.id}/confirm`, { method: 'POST' })).status, 200);
  const blocks = (await call(core, `/wiki/${wikiPage.id}`)).body.blocks;
  assert.deepEqual(blocks.map((block: { content: string; sources: unknown[] }) => [block.content, block.sources.length]), [['普通，很多。', 0]]);
});

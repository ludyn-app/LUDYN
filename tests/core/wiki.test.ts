import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { addMember, call, startTestCore, until, type TestCore } from './helpers.ts';

// The project wiki, over the real HTTP API, the member tool amend_on_shelf, SQLite and git. No
// real CLI.

describe('the wiki on the Shelf', () => {
  let core: TestCore;
  let project: string;
  let folder: string;
  let member: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' }).trim();
  const api = async (method: string, route: string, body?: unknown) => {
    const response = await call(core, route, { method, body });
    assert.ok(response.status < 400, `${method} ${route}: ${response.status} ${JSON.stringify(response.body)}`);
    return response.body;
  };
  const tool = async (name: string, body: unknown) => (await call(core, `/members/${member}/tools/${name}`, { method: 'POST', body })).body;
  const saveFile = path.join('Assets', 'Scripts', 'Save', 'SaveSystem.cs');
  const lines = (count: number) => Array.from({ length: count }, (_, index) => `// line ${index + 1}`).join('\n') + '\n';

  before(async () => {
    core = await startTestCore({ headCheckMs: 500 });
    folder = core.makeFolder('castle');
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'test');
    git('config', 'user.email', 'test@example.invalid');
    mkdirSync(path.join(folder, 'Assets', 'Scripts', 'Save'), { recursive: true });
    writeFileSync(path.join(folder, saveFile), lines(80));
    git('add', '.');
    git('commit', '-q', '-m', 'save');
    project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    member = await addMember(core, project, { roleId: 'engineer', name: '程式' });
  });
  after(() => core.stop());

  const newPage = async (title: string) => (await api('POST', `/projects/${project}/wiki`, { titleZh: title })).id as string;
  const page = (pageId: string) => api('GET', `/wiki/${pageId}`);

  test('a member adds a block quoting SaveSystem.cs#L40-L72; line 50 changed and committed → "source changed" within 10 seconds', async () => {
    const pageId = await newPage('存檔系統');
    const added = await tool('amend_on_shelf', { ref: `wiki-page:${pageId}`, change: { add_block: { kind: 'text', content: '存檔在背景執行緒序列化。' } }, sources: [{ kind: 'file', ref: 'Assets/Scripts/Save/SaveSystem.cs#L40-L72' }], why: '整理存檔的做法' });
    assert.equal(added.ok, true, JSON.stringify(added));
    assert.equal(added.result.result, 'in_force');
    const block = (await page(pageId)).blocks[0];
    assert.equal(block.sourcesState, 'ok');
    assert.equal(block.addedByMember, true);

    const text = lines(80).split('\n');
    text[49] = '// line 50, changed';
    writeFileSync(path.join(folder, saveFile), text.join('\n'));
    git('commit', '-q', '-am', 'change line 50');
    const started = Date.now();
    await until(async () => (await page(pageId)).blocks[0].sourcesState, (state) => state === 'changed', 'the block to be marked "source changed"', 10_000);
    assert.ok(Date.now() - started <= 10_000);
    assert.equal((await page(pageId)).sourcesChanged, 1);
    // Back as it was, for the other tests.
    writeFileSync(path.join(folder, saveFile), lines(80));
    git('commit', '-q', '-am', 'back');
  });

  test('a member block without a source is refused and the page does not change', async () => {
    const pageId = await newPage('戰鬥');
    const before = (await page(pageId)).version;
    const refused = await tool('amend_on_shelf', { ref: `wiki-page:${pageId}`, change: { add_block: { content: '固定步長 50Hz' } }, why: 'x' });
    assert.equal(refused.ok, false);
    assert.match(JSON.stringify(refused.result), /source_needed|at least one source/);
    const after = await page(pageId);
    assert.equal(after.version, before);
    assert.equal(after.blocks.length, 0);
  });

  test('acceptances 3 and 4: a block the user changed is not overwritten; three-way view; "merge myself" makes the user the author, version + 1', async () => {
    const pageId = await newPage('經濟');
    const added = await tool('amend_on_shelf', { ref: `wiki-page:${pageId}`, change: { add_block: { content: '金幣上限 9999' } }, sources: [{ kind: 'user_said', ref: '2026-11-17' }], why: 'x' });
    const blockId = String(added.result.ref).slice(11);
    await api('PATCH', `/wiki-blocks/${blockId}`, { content: '金幣上限 99999', baseVersion: 1 });
    const proposed = await tool('amend_on_shelf', { ref: `wiki-block:${blockId}`, base_version: 2, change: { content: '金幣上限 50000' }, sources: [{ kind: 'user_said', ref: '2026-11-17' }], why: '平衡' });
    assert.equal(proposed.result.result, 'proposed');
    assert.equal((await page(pageId)).blocks[0].content, '金幣上限 99999');
    const desk = (await api('GET', '/wiki/desk')).items;
    assert.ok(desk.some((line: { projectId: string }) => line.projectId === project));
    const view = await api('GET', `/proposals/${proposed.result.proposal}`);
    assert.equal(view.base.content, '金幣上限 99999');
    assert.equal(view.current.content, '金幣上限 99999');
    assert.equal(view.proposed.content, '金幣上限 50000');
    // An older base: the three columns differ.
    const older = await tool('amend_on_shelf', { ref: `wiki-block:${blockId}`, base_version: 1, change: { content: '金幣上限 20000' }, sources: [{ kind: 'user_said', ref: '2026-11-17' }], why: 'x' });
    const three = await api('GET', `/proposals/${older.result.proposal}`);
    assert.deepEqual([three.base.content, three.current.content, three.proposed.content], ['金幣上限 9999', '金幣上限 99999', '金幣上限 20000']);

    await api('POST', `/proposals/${proposed.result.proposal}/settle`, { choice: 'merge', content: '金幣上限 60000' });
    const merged = (await page(pageId)).blocks[0];
    assert.equal(merged.content, '金幣上限 60000');
    assert.equal(merged.lastAuthorKind, 'user');
    assert.equal(merged.version, 3);
    await api('POST', `/proposals/${older.result.proposal}/settle`, { choice: 'keep' });
    assert.equal((await page(pageId)).blocks[0].content, '金幣上限 60000');
  });

  test('five versions of a page; v1 and v5 compared; restoring v2 is word for word, as a new version', async () => {
    const pageId = await newPage('關卡');
    const blockId = (await api('POST', `/wiki/${pageId}/blocks`, { content: '第一版' })).id as string; // page v2
    for (const [index, content] of ['第二版', '第三版', '第四版'].entries()) await api('PATCH', `/wiki-blocks/${blockId}`, { content, baseVersion: index + 1 }); // v3–v5
    const timeline = (await api('GET', `/wiki/${pageId}/timeline`)).items;
    assert.equal(timeline.length, 5);
    const v1 = await api('GET', `/wiki/${pageId}/versions/1`);
    const v5 = await api('GET', `/wiki/${pageId}/versions/5`);
    assert.deepEqual(v1.blocks, []);
    assert.equal(v5.blocks[0].content, '第四版');
    const v2 = await api('GET', `/wiki/${pageId}/versions/2`);
    await api('POST', `/wiki/${pageId}/restore`, { version: 2 });
    const now = await page(pageId);
    assert.equal(now.blocks[0].content, v2.blocks[0].content);
    assert.equal(now.version, 6);
    assert.equal((await api('GET', `/wiki/${pageId}/timeline`)).items.at(-1).reason, 'restore page v2');
  });

  test('while the user is editing a block, a member change becomes a proposal and the text is untouched', async () => {
    const pageId = await newPage('UI');
    const added = await tool('amend_on_shelf', { ref: `wiki-page:${pageId}`, change: { add_block: { content: '按鈕用圓角' } }, sources: [{ kind: 'user_said', ref: 'x' }], why: 'x' });
    const blockId = String(added.result.ref).slice(11);
    await api('POST', `/wiki-blocks/${blockId}/editing`);
    const change = await tool('amend_on_shelf', { ref: `wiki-block:${blockId}`, base_version: 1, change: { content: '按鈕用方角' }, sources: [{ kind: 'user_said', ref: 'x' }], why: 'x' });
    assert.equal(change.result.result, 'proposed');
    assert.ok(change.result.because.some((reason: string) => reason.includes('editing')));
    assert.equal((await page(pageId)).blocks[0].content, '按鈕用圓角');
    // Not editing: a member's own block changes at once.
    await api('DELETE', `/wiki-blocks/${blockId}/editing`);
    const direct = await tool('amend_on_shelf', { ref: `wiki-block:${blockId}`, base_version: 1, change: { content: '按鈕用方角' }, sources: [{ kind: 'user_said', ref: 'x' }], why: 'x' });
    assert.equal(direct.result.result, 'in_force');
  });

  test('members cannot remove: removing a block is a proposal; a stale base is refused into a proposal with the latest version; ask_shelf finds blocks', async () => {
    const pageId = await newPage('音效');
    const added = await tool('amend_on_shelf', { ref: `wiki-page:${pageId}`, change: { add_block: { content: '腳步聲要和步伐同步' } }, sources: [{ kind: 'user_said', ref: 'x' }], why: 'x' });
    const blockId = String(added.result.ref).slice(11);
    const removal = await tool('amend_on_shelf', { ref: `wiki-block:${blockId}`, base_version: 1, change: { remove: true }, why: '過時' });
    assert.equal(removal.result.result, 'proposed');
    assert.equal((await page(pageId)).blocks.length, 1);
    const found = await tool('ask_shelf', { question: '腳步聲' });
    assert.ok(found.result.results.some((result: { ref: string }) => result.ref === `wiki-block:${blockId}`));
    const pulled = await tool('pull_from_shelf', { ref: `wiki-page:${pageId}` });
    assert.equal(pulled.result.blocks[0].content, '腳步聲要和步伐同步');
    const doubt = await tool('raise_doubt', { ref: `wiki-block:${blockId}`, reason: '新版音效系統不同步了' });
    assert.ok(doubt.result.proposal);
  });

  test('export: one file per page and a contents page, Markdown or HTML; HTML in a block stays text', async () => {
    const pageId = await newPage('匯出測試');
    await api('POST', `/wiki/${pageId}/blocks`, { content: '**粗體** 與 <script>alert(1)</script>' });
    await api('POST', `/wiki/${pageId}/blocks`, { kind: 'table', content: '欄 A | 欄 B\n1 | 2' });
    const out = path.join(core.makeFolder('export'), 'wiki');
    const markdown = await api('POST', `/projects/${project}/wiki/export`, { folder: path.join(out, 'md'), format: 'markdown' });
    const pages = (await api('GET', `/projects/${project}/wiki`)).items.length;
    assert.equal(markdown.files, pages + 1);
    const mdFiles = readdirSync(path.join(out, 'md'));
    assert.ok(mdFiles.includes('index.md'));
    const mdPage = readFileSync(path.join(out, 'md', mdFiles.find((name) => name.startsWith('匯出測試'))!), 'utf8');
    assert.match(mdPage, /^# 匯出測試/);
    assert.match(mdPage, /\| 欄 A \| 欄 B \|\n\| --- \| --- \|/);
    await api('POST', `/projects/${project}/wiki/export`, { folder: path.join(out, 'html'), format: 'html' });
    const htmlPage = readFileSync(path.join(out, 'html', readdirSync(path.join(out, 'html')).find((name) => name.startsWith('匯出測試'))!), 'utf8');
    assert.match(htmlPage, /<strong>粗體<\/strong>/);
    assert.ok(htmlPage.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !htmlPage.includes('<script>'));
  });

  test('looks like a secret: refused; at most 20 blocks an hour per member', async () => {
    const pageId = await newPage('部署');
    const secret = await tool('amend_on_shelf', { ref: `wiki-page:${pageId}`, change: { add_block: { content: 'DB_PASSWORD=hunter22xyz' } }, sources: [{ kind: 'user_said', ref: 'x' }], why: 'x' });
    assert.equal(secret.ok, false);
    assert.match(JSON.stringify(secret.result), /shaped like a credential/);
    let refused: { ok: boolean; result: unknown } | undefined;
    for (let index = 0; index < 25 && !refused; index++) {
      const answer = await tool('amend_on_shelf', { ref: `wiki-page:${pageId}`, change: { add_block: { content: `第 ${index} 段` } }, sources: [{ kind: 'user_said', ref: 'x' }], why: 'x' });
      if (!answer.ok) refused = answer;
    }
    assert.match(JSON.stringify(refused?.result), /At most 20 wiki blocks an hour/);
  });
});

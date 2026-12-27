import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';
import { pngBytes } from '../fixtures/picture.mjs';

// Art references, fourth version, part one, through core's routes (choice 3): members read every note and where it
// points; a reference that does not agree to AI use gives its source and the user's notes, never the picture; a style
// book's citation can point at one mark.

let core: TestCore;
let projectId: string;
let artist: string;
let boardId: string;
let refA: string;
let refNoAi: string;

const api = async (pathname: string, method = 'GET', body?: unknown, asMember = false) => call(core, pathname, { method, body, headers: asMember ? { 'ludyn-api-revision': '1' } : {} });

before(async () => {
  core = await startTestCore();
  const folder = core.makeFolder('village');
  projectId = (await api('/projects', 'POST', { folderPath: folder })).body.id;
  artist = await addMember(core, projectId, { roleId: 'artist', name: '美術' });
  boardId = (await api(`/projects/${projectId}/art-boards`, 'POST', { name: '場景' })).body.id;
  const outside = core.makeFolder('downloads');
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(outside, '村莊夜景.png'), pngBytes(64, 64));
  refA = (await api(`/art-boards/${boardId}/refs`, 'POST', { path: path.join(outside, '村莊夜景.png') })).body.id;
  refNoAi = (await api(`/art-boards/${boardId}/pins`, 'POST', { picture: pngBytes(64, 64).toString('base64'), fileName: 'night.png', url: 'https://www.example.org/night', noAiPage: true })).body.id;
  const a = (await api(`/art-boards/${boardId}`)).body.directions[0].id as string;
  for (const ref of [refA, refNoAi]) await api(`/art-refs/${ref}`, 'PATCH', { directionId: a, take: ref === refA ? '取它的光' : '夜晚的顏色' });
  await api(`/art-boards/${boardId}/choose`, 'POST', { directionId: a });
});
after(async () => {
  await core?.stop();
});

test('marks are the window\'s alone: a member cannot set them; the window can, and a removed number is not given again', async () => {
  const marks = [
    { n: 1, kind: 'box', colour: 'red', x: 0.06, y: 0.12, w: 0.3, h: 0.3, note: '取這裡的光（月光打在屋頂上的冷色）' },
    { n: 2, kind: 'arrow', colour: 'gold', points: [[0.5, 0.5], [0.8, 0.85]], note: '不要這個造型，屋頂太尖' },
    { n: 3, kind: 'pin', colour: 'white', points: [[0.72, 0.42]], note: '窗戶的暖色，用在夜晚的室內光' },
  ];
  assert.equal((await api(`/art-refs/${refA}/marks`, 'PUT', { marks }, true)).status, 403, 'members have no route to marks');
  const set = await api(`/art-refs/${refA}/marks`, 'PUT', { marks, base_revision: 0 });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.markNext, 4);
  await api(`/art-refs/${refNoAi}/marks`, 'PUT', { marks: [{ n: 1, kind: 'circle', colour: 'gold', x: 0.4, y: 0.4, w: 0.2, h: 0.2, note: '月亮的黃' }], base_revision: 0 });
});

test('the member asked for the style book reads the three notes, their kinds and places; the no-AI reference by its source and notes only', async () => {
  const asked = await api(`/art-boards/${boardId}/style-book/ask`, 'POST', { memberId: artist, colours: [] });
  assert.equal(asked.status, 201, JSON.stringify(asked.body));
  const quest = (await api(`/quests/${asked.body.questId}`)).body as Record<string, unknown>;
  const text = JSON.stringify(quest);
  for (const line of [
    '標記的位置照圖的寬和高算，左上角是 0%，右下角是 100%。',
    '標記 1（框，左上，x 6%–36%，y 12%–42%）：取這裡的光（月光打在屋頂上的冷色）',
    '標記 2（箭頭，從中間指向右下，(50%, 50%) → (80%, 85%)）：不要這個造型，屋頂太尖',
    '標記 3（釘點，右邊中間，(72%, 42%)）：窗戶的暖色，用在夜晚的室內光',
    '- night.png｜出處：https://www.example.org/night',
    '這張的頁面不同意 AI 使用：不給隊員看圖，只給出處和你寫的筆記。',
    '取它的哪一點：夜晚的顏色',
    '標記 1（圓，中間，x 40%–60%，y 40%–60%）：月亮的黃',
    'art-reference 資料夾裡標成不同意 AI 使用的圖，不要打開。',
  ]) assert.ok(text.includes(line), `the quest carries: ${line}\n${text}`);
  assert.deepEqual(asked.body.given.refs.map((one: { id: string }) => one.id), [refA], 'the no-AI reference is still not given to cite');
});

test('a version taken cites one mark of a do\'s reference; a deleted mark reads as gone, never another', async () => {
  const quest = (await api(`/art-boards/${boardId}/style-book`)).body.drafting;
  assert.ok(quest, 'the version asked for is being drafted');
  const drafted = (await api(`/members/${artist}/tools/style_book_draft`, 'POST', { colours: [{ hex: '#E8A04B', label: '暖橘' }], keywords: ['夜'], do: [{ text: '月光的冷色', ref: refA }], dont: [{ text: '屋頂太尖', ref: refA }], takes: [] })).body;
  assert.equal(drafted.ok, true, JSON.stringify(drafted));
  const draftId = (await api(`/art-boards/${boardId}/style-book`)).body.draft.id as string;
  assert.equal((await api(`/style-book-versions/${draftId}/cite-mark`, 'PUT', { item: 'do:0', mark: 1 })).status, 409, 'a draft cannot cite yet');
  assert.equal((await api(`/style-book-versions/${draftId}/take`, 'POST')).status, 200);
  assert.equal((await api(`/style-book-versions/${draftId}/cite-mark`, 'PUT', { item: 'do:0', mark: 1 }, true)).status, 403, 'members cannot');
  assert.equal((await api(`/style-book-versions/${draftId}/cite-mark`, 'PUT', { item: 'do:0', mark: 2 })).body.citeMarks['do:0'], 2, 'the arrow (mark 2 is still there)');
  assert.equal((await api(`/style-book-versions/${draftId}/cite-mark`, 'PUT', { item: 'dont:0', mark: 9 })).status, 422, 'no mark 9');
  assert.equal((await api(`/style-book-versions/${draftId}/cite-mark`, 'PUT', { item: 'do:5', mark: 1 })).status, 422, 'no such item');
  assert.deepEqual((await api(`/style-book-versions/${draftId}/cite-mark`, 'PUT', { item: 'do:0', mark: null })).body.citeMarks, {}, 'back to the whole picture');
  await api(`/style-book-versions/${draftId}/cite-mark`, 'PUT', { item: 'dont:0', mark: 2 });
  // Mark 2 deleted: the citation keeps its number; the window says it is gone. The next new mark is 4, not 2.
  const left = (await api(`/art-boards/${boardId}`)).body.refs.find((one: { id: string }) => one.id === refA).marks.filter((one: { n: number }) => one.n !== 2);
  assert.equal((await api(`/art-refs/${refA}/marks`, 'PUT', { marks: left, base_revision: 1 })).body.markNext, 4);
  assert.equal((await api(`/art-boards/${boardId}/style-book`)).body.live.citeMarks['dont:0'], 2);
});

test('a folder export names the marked copies and takes only a PNG for them, once; the HTML page lays the marks over the picture', async () => {
  const outFolder = core.makeFolder('exports');
  mkdirSync(outFolder, { recursive: true });
  const made = (await api(`/art-boards/${boardId}/export`, 'POST', { format: 'folder', onlyChosen: false, folder: outFolder, marked: true })).body;
  assert.deepEqual(made.markedFor.map((one: { name: string }) => one.name).sort(), ['night.marked.png', '村莊夜景.marked.png']);
  const one = made.markedFor.find((m: { name: string }) => m.name === '村莊夜景.marked.png');
  const put = (bytes: Buffer, asMember = false) => call(core, `/art-exports/${made.exportId}/marked/${one.refId}`, { method: 'PUT', rawBody: bytes, headers: { 'Content-Type': 'application/octet-stream', ...(asMember ? { 'ludyn-api-revision': '1' } : {}) } });
  assert.equal((await put(pngBytes(64, 64), true)).status, 403);
  assert.equal((await put(Buffer.from('<svg/>'))).status, 422, 'only a PNG');
  assert.equal((await put(pngBytes(64, 64))).status, 200);
  assert.equal((await put(pngBytes(64, 64))).status, 404, 'once');
  const sources = (await import('node:fs')).readFileSync(path.join(made.folder, 'sources.md'), 'utf8');
  assert.ok(sources.includes('marked copy / 帶標記的圖: 村莊夜景.marked.png'), sources);
  const page = (await api(`/art-boards/${boardId}/export`, 'POST', { format: 'html', onlyChosen: false, marked: true })).body.html as string;
  assert.ok(page.includes('<div class="marked"><img') && page.includes('viewBox="0 0 64 64"'), 'the SVG over the picture, in the picture\'s own pixels');
  assert.ok(!(await api(`/art-boards/${boardId}/export`, 'POST', { format: 'html', onlyChosen: false })).body.html.includes('class="marked"'), 'not ticked: no marks on the pictures');
});

test('the paste route: raw bytes and the LUDYN-Paste header; the window only; a refusal is a paste_* code', async () => {
  const facts = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const send = (bytes: Buffer, header: unknown, asMember = false) => call(core, `/art-boards/${boardId}/paste`, { method: 'POST', rawBody: bytes, headers: { 'Content-Type': 'application/octet-stream', 'LUDYN-Paste': facts(header), ...(asMember ? { 'ludyn-api-revision': '1' } : {}) } });
  assert.equal((await send(pngBytes(32, 32), { typeName: 'PNG' }, true)).status, 403);
  const added = await send(pngBytes(32, 32), { typeName: 'PNG', page: 'https://www.example.org/p', title: '港口', index: 1, count: 1 });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  assert.deepEqual([added.body.via, added.body.url, added.body.pageTitle, added.body.sourceUnknown], ['clipboard', 'https://www.example.org/p', '港口', false]);
  const refused = await send(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { typeName: '' });
  assert.equal(refused.body.code ?? refused.body.error?.code, 'paste_format');
  // The count is only what the window says (nit): not checked here.
  const many = await send(pngBytes(32, 32), { index: 1, count: 21 });
  assert.equal(many.status, 201);
});

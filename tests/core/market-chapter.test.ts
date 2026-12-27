import assert from 'node:assert/strict';
import { cpSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fieldsIn, figuresOf, footnotesOf, judgeFigure, marketTable } from '../../src/shared/market-cite.ts';
import { call, type TestCore } from './helpers.ts';
import { games, KITCHEN, marketCore, outside, TRUCK } from './market-helpers.ts';

// Market data in a chapter through core's routes (tests 1, 10, 13, 17).

async function project(core: TestCore, chapters: object[] = [{ title: '市場', market: true }], name = 'game') {
  const folder = core.makeFolder(name);
  const projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
  const doc = (await call(core, `/projects/${projectId}/design-doc`, { method: 'POST', body: { inProject: true, title: '書', chapters } })).body;
  const chapterId = doc.chapters[0].chapterId as string;
  const url = `/projects/${projectId}/design-doc/chapters/${chapterId}`;
  return { folder, projectId, doc, url, text: async () => (await call(core, url)).body.text as string, cite: async (cite: string, at = projectId) => (await call(core, `/projects/${at}/market/cites/${cite}`)).body };
}

test('the mark of a market chapter is one more line only where it is set; it goes on and off', async () => {
  const core = await marketCore(outside());
  try {
    const { folder, doc, projectId } = await project(core, [{ title: '市場', market: true }, { title: '經濟', numbers: true }]);
    const file = (name: string) => readFileSync(path.join(folder, 'design-doc', name), 'utf8');
    assert.deepEqual(doc.chapters.map((one: { market?: boolean }) => one.market), [true, undefined]);
    assert.match(file('市場.md'), /\nnumbers: no\nmarket: yes\n---\n/);
    const before = file('經濟.md');
    assert.equal(before.includes('market'), false);
    const flags = `/projects/${projectId}/design-doc/chapters/${doc.chapters[1].chapterId}/flags`;
    await call(core, flags, { method: 'PATCH', body: { market: true } });
    assert.match(file('經濟.md'), /\nmarket: yes\n---\n/);
    await call(core, flags, { method: 'PATCH', body: { market: false } });
    const chapters = (await call(core, `/projects/${projectId}/design-doc`)).body.chapters;
    assert.deepEqual(chapters.map((one: { market?: boolean }) => one.market), [true, undefined]);
    const starting = (await call(core, '/design-templates')).body.starting;
    assert.deepEqual([starting.length, starting[15].title['zh-TW'], starting[15].market, starting[15].ticked], [17, '市場', true, false]);
  } finally {
    await core.stop();
  }
});

test('looked up, put into the chapter: every number opens a source with the values the sources gave', async () => {
  const world = outside();
  const core = await marketCore(world);
  try {
    const { url, text, cite } = await project(core);
    const table = marketTable(await games(core, [KITCHEN]), [], 'zh-TW');
    assert.equal((await call(core, `${url}/market`, { method: 'POST', body: { text: table, under: ['沒有這個'] } })).body.code, 'heading_not_found');
    assert.equal((await call(core, `${url}/market`, { method: 'POST', body: { text: table, under: null } })).body.written, true);
    const now = await text();
    const figures = figuresOf(now);
    assert.deepEqual(figures.map((one) => one.text), ['2018-08-07', '24.99', '12,345']);
    for (const figure of figures) {
      assert.equal(judgeFigure(figure, fieldsIn(footnotesOf(now))).state, 'ok');
      const card = await cite(figure.cites[0]!);
      const note = footnotesOf(now).get(figure.cites[0]!)!;
      assert.equal(card.known, true);
      assert.equal(card.url, note.url);
      assert.equal(new URL(card.url).host, { wikidata: 'www.wikidata.org', cheapshark: 'www.cheapshark.com' }[card.source as string]);
      assert.equal(note.trust, 'ok');
    }
    const price = await cite(figures[1]!.cites[0]!);
    assert.deepEqual(price.values.find((one: { field: string }) => one.field === 'price').raw, { field: 'normalPrice', value: '24.99' });
    // The same reads put in a second time: one footnote each.
    await call(core, `${url}/market`, { method: 'POST', body: { text: table, under: null } });
    const twice = await text();
    for (const id of footnotesOf(twice).keys()) assert.equal(twice.split(`[^${id}]:`).length, 2);
    // Only a press asks outside: opening cards and writing asked nothing.
    const asked = world.asked.length;
    await cite(figures[0]!.cites[0]!);
    assert.equal(world.asked.length, asked);
  } finally {
    await core.stop();
  }
});

test('on a computer without those reads the footnote still says it all', async () => {
  const core = await marketCore(outside());
  const other = await marketCore(outside());
  try {
    const here = await project(core);
    await call(core, `${here.url}/market`, { method: 'POST', body: { text: marketTable(await games(core, [KITCHEN]), [], 'zh-TW'), under: null } });
    const folder = other.makeFolder('copy');
    cpSync(path.join(here.folder, 'design-doc'), path.join(folder, 'design-doc'), { recursive: true });
    const projectId = (await call(other, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
    await call(other, `/projects/${projectId}/design-doc/confirm`, { method: 'POST', body: {} });
    const chapter = (await call(other, `/projects/${projectId}/design-doc`)).body.chapters[0];
    assert.equal(chapter.market, true);
    const text = (await call(other, `/projects/${projectId}/design-doc/chapters/${chapter.chapterId}`)).body.text as string;
    const notes = footnotesOf(text);
    assert.equal(notes.size, 2);
    for (const note of notes.values()) {
      assert.deepEqual((await call(other, `/projects/${projectId}/market/cites/${note.cite}`)).body, { known: false });
      assert.ok(note.when !== '' && note.fields.length > 0 && note.trust === 'ok');
    }
  } finally {
    await core.stop();
    await other.stop();
  }
});

test('a number entered by hand needs where it was seen, belongs to its project, and is written as the user\'s', async () => {
  const core = await marketCore(outside());
  try {
    const { projectId, cite } = await project(core);
    const add = (more: object) => call(core, `/projects/${projectId}/market/notes`, { method: 'POST', body: { game: '餐車日記', field: 'price', value: '14.99 美元', url: 'https://shop.example/a', place: '', ...more } });
    for (const [more, code] of [[{ url: '' }, 'invalid_note_source'], [{ url: 'http://shop.example/a' }, 'invalid_note_source'], [{ url: 'https://me:pw@shop.example/' }, 'invalid_note_source'], [{ value: ' ' }, 'invalid_note'], [{ field: 'sales' }, 'invalid_note']] as const) assert.equal((await add(more)).body.code, code, JSON.stringify(more));
    assert.equal((await add({ url: '', place: '發表會上說的' })).status, 201);
    const note = (await add({})).body;
    assert.match(note.cite, /^h/);
    const card = await cite(note.cite);
    assert.deepEqual([card.kind, card.value, card.memberName, card.seenAt], ['manual', '14.99 美元', null, null]);
    const second = await project(core, undefined, 'second');
    assert.deepEqual(await cite(note.cite, second.projectId), { known: false });
    assert.equal((await call(core, `/projects/${projectId}/market/cites/${note.cite}/seen`, { method: 'POST' })).status, 204);
    assert.notEqual((await cite(note.cite)).seenAt, null);
    assert.equal((await call(core, `/projects/${projectId}/market/cites/m0000000/seen`, { method: 'POST' })).body.code, 'market_note_not_found');
  } finally {
    await core.stop();
  }
});

test('a chapter changed outside is not written over', async () => {
  const core = await marketCore(outside());
  try {
    const { folder, url } = await project(core);
    const file = path.join(folder, 'design-doc', readdirSync(path.join(folder, 'design-doc')).find((name) => name.startsWith('市場'))!);
    const { appendFileSync } = await import('node:fs');
    appendFileSync(file, '外面寫的。\n');
    const text = marketTable(await games(core, [TRUCK]), [], 'en');
    assert.deepEqual((await call(core, `${url}/market`, { method: 'POST', body: { text, under: null } })).body, { written: false });
    assert.ok(readFileSync(file, 'utf8').endsWith('外面寫的。\n'));
  } finally {
    await core.stop();
  }
});

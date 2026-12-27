import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeMarkdown, figuresOf, footnotesOf } from '../../src/shared/market-cite.ts';
import { addMember, call, type TestCore } from './helpers.ts';
import { KITCHEN, marketCore, outside } from './market-helpers.ts';

// A member's two tools and the check on a redraft (tests 10, 11).

async function setUp(core: TestCore) {
  const projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body.id as string;
  const doc = (await call(core, `/projects/${projectId}/design-doc`, { method: 'POST', body: { inProject: true, title: '書', chapters: [{ title: '市場', market: true }, { title: '循環' }] } })).body;
  const [chapter, plain] = doc.chapters.map((one: { chapterId: string }) => one.chapterId) as [string, string];
  const url = `/projects/${projectId}/design-doc/chapters/${chapter}`;
  const read = async () => (await call(core, url)).body;
  const before = await read();
  await call(core, `${url}/text`, { method: 'PUT', body: { text: `${before.frontMatter}# 市場\n\n我們想賣 12 美元。\n\n## 同類\n\n之後補。\n` } });
  const member = await addMember(core, projectId, { roleId: 'designer', name: '小企' });
  const started = await call(core, `/projects/${projectId}/design-rounds`, { method: 'POST', body: { memberId: member, chapters: [chapter, plain] } });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const tool = async (name: string, args: object) => (await call(core, `/members/${member}/tools/${name}`, { method: 'POST', body: args })).body;
  const propose = async (add: string, more: object = {}) => tool('propose_design_edit', { round_id: started.body.roundId, chapter, base_revision: (await read()).revision, changes: [{ under_heading: '同類', add }], why: '補同類遊戲', ...more });
  return { projectId, plain, roundId: started.body.roundId as string, read, tool, propose, cite: async (id: string) => (await call(core, `/projects/${projectId}/market/cites/${id}`)).body };
}

test('a member looks a game up and gets what to write, with its footnotes; private names are not sent', async () => {
  const world = outside();
  const core = await marketCore(world);
  try {
    const { tool, cite } = await setUp(core);
    const refused = await tool('find_market_facts', { title: 'game' });
    assert.equal(refused.result.code, 'private_name', JSON.stringify(refused));
    assert.equal(world.asked.length, 0);
    const found = (await tool('find_market_facts', { title: '廚房風暴' })).result;
    assert.equal(found.candidates[0].key, KITCHEN);
    const [game] = (await tool('find_market_facts', { games: [KITCHEN] })).result.games;
    const price = game.facts.find((one: { field: string }) => one.field === 'price');
    assert.match(price.write, /^(24\.99 美元|US\\\$24\.99)\[\^m[0-9a-z]{7}\]$/);
    assert.deepEqual(game.facts.find((one: { field: string }) => one.field === 'tags').state, 'to_check');
    assert.equal(game.footnotes.length, 2);
    assert.ok(game.footnotes.every((line: string) => [...footnotesOf(line).values()][0]!.trust === 'ok'));
    assert.equal((await cite(price.write.match(/\[\^(.+)\]/)[1])).memberName, '小企');
  } finally {
    await core.stop();
  }
});

test('a redraft of a market chapter: no footnote, a made-up one, a changed value, a changed footnote are refused; the right one waits', async () => {
  const core = await marketCore(outside());
  try {
    const { tool, propose, read, plain, roundId } = await setUp(core);
    const [game] = (await tool('find_market_facts', { games: [KITCHEN] })).result.games;
    const write = (field: string) => game.facts.find((one: { field: string }) => one.field === field).write as string;
    const notes = game.footnotes.join('\n');
    const row = `| 遊戲 | 定價 | 評價數 |\n|---|---|---|\n| ${escapeMarkdown(game.name)} | ${write('price')} | ${write('reviews')} |`;
    const was = (await read()).text;
    const refused = async (add: string, code: string) => {
      const answer = await propose(add);
      assert.equal(answer.result.code, code, `${add}\n${JSON.stringify(answer)}`);
    };
    await refused('賣了 300 萬套。', 'needs_source');
    await refused('賣了 300 萬套。[^1]\n\n[^1]: 我記得的', 'needs_source');
    await refused('賣 9.99 美元[^m2345678]。', 'source_mismatch');
    await refused('賣 9.99 美元[^m2345678]。\n\n[^m2345678]: CheapShark（Steam 店），2026-12-19 14:31 查到：〈甲〉定價 9.99 美元。<https://www.cheapshark.com/redirect?dealID=x>', 'source_mismatch');
    await refused(`${row.replace('24.99', '19.99')}\n\n${notes}`, 'source_mismatch');
    await refused(`${row}\n\n${notes.replace('24.99', '19.99')}`, 'source_mismatch');
    await refused(row, 'source_mismatch');
    const taken = await propose(`${row}\n\n${notes}\n\n標籤待查。`);
    assert.equal(taken.result?.status, 'waiting', JSON.stringify(taken));
    const after = await read();
    assert.equal(after.text, was, 'the chapter waits for the user');
    assert.ok(after.redraft);
    assert.equal((await call(core, `/design-redrafts/${after.redraft.redraftId}/accept`, { method: 'POST' })).status, 200);
    const now = (await read()).text as string;
    assert.deepEqual(figuresOf(now).map((one) => one.text), ['12', '24.99', '12,345']);
    // The user's own number without a source does not stop a member, also when its sentence is rewritten.
    const reworded = await propose('', { changes: [{ find: '我們想賣 12 美元。', replace: '我們打算賣 12 美元，晚一點再定。' }] });
    assert.equal(reworded.result?.status, 'waiting', JSON.stringify(reworded));
    // An ordinary chapter is not checked.
    const loop = await tool('propose_design_edit', { round_id: roundId, chapter: plain, base_revision: 1, changes: [{ under_heading: '', add: '一輪 20 分鐘。' }], why: '' });
    assert.equal(loop.result?.status, 'waiting', JSON.stringify(loop));
  } finally {
    await core.stop();
  }
});

test('a number a member read on a page: needs the page, says who entered it, and may stand in the chapter', async () => {
  const core = await marketCore(outside());
  try {
    const { tool, propose, cite, projectId } = await setUp(core);
    const input = { game: '餐車日記', field: 'price', value: '14.99', url: 'https://shop.example/a', where_on_page: '右上角' };
    for (const url of ['', 'http://shop.example/a', '我記得']) {
      const answer = await tool('cite_market_fact', { ...input, url });
      assert.equal(answer.result.code, 'invalid_note_source', JSON.stringify(answer));
    }
    const made = (await tool('cite_market_fact', input)).result;
    const id = made.write.match(/\[\^(h.+)\]/)[1] as string;
    const card = await cite(id);
    assert.deepEqual([card.kind, card.memberName, card.seenAt, card.place], ['manual', '小企', null, '右上角']);
    assert.equal((await propose(`餐車日記賣 ${made.write}。\n\n${made.footnotes.join('\n')}`)).result?.status, 'waiting');
    await call(core, `/projects/${projectId}/market/cites/${id}/seen`, { method: 'POST' });
    assert.notEqual((await cite(id)).seenAt, null);
  } finally {
    await core.stop();
  }
});

test('ten games a quest; the user is not counted', async () => {
  const world = outside();
  const core = await marketCore(world);
  try {
    const { tool } = await setUp(core);
    for (let index = 0; index < 10; index += 1) await tool('find_market_facts', { title: `沒有的遊戲 ${index}` });
    const asked = world.asked.length;
    const over = (await tool('find_market_facts', { title: '廚房風暴' })).result;
    assert.deepEqual(over.problems.map((one: { problem: string }) => one.problem), ['quest_limit']);
    assert.equal(world.asked.length, asked);
    assert.equal((await call(core, '/market/search', { method: 'POST', body: { title: '廚房風暴' } })).body.candidates.length, 2);
  } finally {
    await core.stop();
  }
});

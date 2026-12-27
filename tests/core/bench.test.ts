import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { searchTokens, splitSentences } from '../../src/core/knowledge/text.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// The Bench and brain dumps, first version (its appendix). Search is full text and synonyms
// only.

describe('text helpers', () => {
  test('Chinese becomes pairs, other words lower case', () => {
    assert.deepEqual(searchTokens('存檔卡頓 Save HP'), ['存檔', '檔卡', '卡頓', 'save', 'hp']);
    assert.deepEqual(searchTokens('血'), ['血']);
  });

  test('sentences split at line breaks, sentence marks and bullets, and cover the text', () => {
    const text = '主選單按鈕改成圓角。Boss 要有二階段！\n- 背包上限 30 格\n1. 存檔加密？ Maybe later. v1.2 ships';
    const parts = splitSentences(text).map((sentence) => text.slice(sentence.start, sentence.end));
    assert.deepEqual(parts, ['主選單按鈕改成圓角。', 'Boss 要有二階段！', '背包上限 30 格', '存檔加密？', 'Maybe later.', 'v1.2 ships']);
  });
});

describe('the Bench over HTTP', () => {
  let core: TestCore;
  let project: string;
  let member: string;
  let second: string;
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await call(core, path, { method, body });
    assert.ok(response.status < 400, `${method} ${path}: ${response.status} ${JSON.stringify(response.body)}`);
    return response.body;
  };
  const board = () => api('GET', `/projects/${project}/bench`);
  const pileOf = (view: any, name: string) => view.piles.find((pile: any) => pile.name === name);

  before(async () => {
    core = await startTestCore();
    project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('castle') } })).body.id;
    member = await addMember(core, project, { roleId: 'engineer', name: '程式' });
    second = await addMember(core, project, { roleId: 'artist', name: '美術' });
  });
  after(() => core.stop());

  test('three piles of my own; names, order and places survive a restart', async () => {
    for (const name of ['戰鬥系統', '這週', '永遠不會']) await api('POST', `/projects/${project}/piles`, { name });
    const battle = pileOf(await board(), '戰鬥系統');
    for (const body of ['受擊硬直', '連段判定', 'Boss 二階段\n血量一半時換招']) await api('POST', `/projects/${project}/scraps`, { pileId: battle.id, body });
    const week = pileOf(await board(), '這週');
    await api('POST', `/projects/${project}/scraps`, { pileId: week.id, body: '修存檔卡頓', checklist: [{ text: '量時間' }, { text: '改非同步' }] });
    // Reorder: the third scrap to the top.
    const third = pileOf(await board(), '戰鬥系統').scraps[2];
    await api('POST', `/scraps/${third.id}/move`, { position: 0 });
    const before = await board();
    await core.restart();
    const after = await board();
    assert.deepEqual(after.piles.map((pile: any) => pile.name), ['戰鬥系統', '這週', '永遠不會']);
    assert.deepEqual(after.piles.map((pile: any) => pile.scraps.map((scrap: any) => scrap.title)), before.piles.map((pile: any) => pile.scraps.map((scrap: any) => scrap.title)));
    assert.deepEqual(pileOf(after, '戰鬥系統').scraps.map((scrap: any) => scrap.title), ['Boss 二階段', '受擊硬直', '連段判定']);
  });

  test('started, the scrap stays in place with a stamp; when the quest is finished the stamp is finished', async () => {
    const scrap = pileOf(await board(), '戰鬥系統').scraps[1]; // 受擊硬直
    const launched = await api('POST', `/projects/${project}/launches`, { scrapIds: [scrap.id], memberId: member, title: '做受擊硬直', text: '0.2 秒' });
    const view = pileOf(await board(), '戰鬥系統');
    assert.equal(view.scraps[1].id, scrap.id, 'same pile, same place');
    assert.equal(view.scraps[1].stamps.length, 1);
    assert.equal(view.scraps[1].stamps[0].memberName, '程式');
    assert.equal(view.scraps[1].stamps[0].state, 'working');
    // The member turns it in; the user accepts it.
    const done = await call(core, `/members/${member}/tools/hand_over`, { method: 'POST', body: { quest_id: launched.questId, kind: 'done', files: [makePicture(core.makeFolder('castle'))], note: '好了' } });
    assert.equal(done.body.ok, true, JSON.stringify(done.body));
    const item = (await api('GET', '/desk')).items.find((candidate: any) => candidate.questId === launched.questId);
    await api('POST', `/desk/${item.id}/accept`);
    assert.equal(pileOf(await board(), '戰鬥系統').scraps[1].stamps[0].state, 'finished');
  });

  test('started twice shows two stamps; two scraps in one quest point to it, each at its version', async () => {
    const scrap = pileOf(await board(), '戰鬥系統').scraps[1];
    await api('POST', `/projects/${project}/launches`, { scrapIds: [scrap.id], memberId: second, title: '受擊硬直的特效', text: '' });
    assert.equal(pileOf(await board(), '戰鬥系統').scraps[1].stamps.length, 2);
    const [first, , third] = pileOf(await board(), '戰鬥系統').scraps;
    await api('PATCH', `/scraps/${third.id}`, { body: '連段判定\n三段之後重置' }); // version 2
    const joint = await api('POST', `/projects/${project}/launches`, { scrapIds: [first.id, third.id], memberId: member, title: '戰鬥手感', text: '' });
    const view = pileOf(await board(), '戰鬥系統');
    assert.equal(view.scraps[0].stamps.at(-1).questId, joint.questId);
    assert.equal(view.scraps[2].stamps.at(-1).questId, joint.questId);
    const origins = (await api('GET', `/quests/${joint.questId}/origins`)).items;
    assert.deepEqual(origins.map((origin: any) => [origin.scrapId, origin.launchedVersion]).sort(), [[first.id, 1], [third.id, 2]].sort());
  });

  test('edited after starting, the stamp says so and the quest keeps the old text', async () => {
    const scrap = pileOf(await board(), '戰鬥系統').scraps[0]; // Boss 二階段, started at v1
    await api('PATCH', `/scraps/${scrap.id}`, { body: 'Boss 二階段\n血量三成時換招' });
    const stamp = pileOf(await board(), '戰鬥系統').scraps[0].stamps.at(-1);
    assert.equal(stamp.launchedVersion, 1);
    assert.equal(stamp.editedSince, true);
    const origin = (await api('GET', `/quests/${stamp.questId}/origins`)).items.find((candidate: any) => candidate.scrapId === scrap.id);
    assert.equal(origin.launched.body, 'Boss 二階段\n血量一半時換招');
    assert.equal(origin.current.body, 'Boss 二階段\n血量三成時換招');
  });

  test('a scrap can be started into a member\'s drawer; the stamp says it is in the drawer', async () => {
    const scrap = pileOf(await board(), '這週').scraps[0];
    const launched = await api('POST', `/projects/${project}/launches`, { scrapIds: [scrap.id], memberId: second, toDrawer: true, title: '修存檔卡頓', text: '先量時間' });
    assert.ok(launched.drawerNoteId);
    assert.equal(pileOf(await board(), '這週').scraps[0].stamps[0].state, 'in-drawer');
  });

  test('appendix 2, acceptances 1–3: set aside with nothing required, fold, search with the set-aside label, wake on My Desk, back in place', async () => {
    const pile = pileOf(await board(), '永遠不會');
    const created = await api('POST', `/projects/${project}/scraps`, { pileId: pile.id, body: '多人連線模式' });
    await api('POST', `/scraps/${created.id}/set-aside`, {}); // no reason, no wake date
    let view = pileOf(await board(), '永遠不會');
    assert.equal(view.scraps.length, 0);
    assert.equal(view.aside.length, 1);
    await api('POST', `/scraps/${created.id}/take-back`);
    view = pileOf(await board(), '永遠不會');
    assert.equal(view.scraps.length, 1);
    // Set aside again, it is still found, labelled set aside.
    await api('POST', `/scraps/${created.id}/set-aside`, { reason: '等 Steam 頁面上線', wakeAt: new Date(Date.now() + 1500).toISOString() });
    const found = (await api('GET', `/projects/${project}/bench/search?q=${encodeURIComponent('連線')}`)).items;
    assert.equal(found[0].id, created.id);
    assert.ok(found[0].aside);
    // The wake date comes: a line for My Desk; opening it brings the scrap back.
    let woke: any[] = [];
    for (let i = 0; i < 40 && woke.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      woke = (await api('GET', '/bench/woke')).items;
    }
    assert.equal(woke[0].scrapId, created.id);
    assert.equal(woke[0].title, '多人連線模式');
    await api('POST', `/scraps/${created.id}/wake-seen`);
    assert.equal((await api('GET', '/bench/woke')).items.length, 0);
    assert.equal(pileOf(await board(), '永遠不會').scraps.length, 1);
  });

  test('a scrap set aside that is started comes back onto the board', async () => {
    const scrap = pileOf(await board(), '永遠不會').scraps[0];
    await api('POST', `/scraps/${scrap.id}/set-aside`, {});
    await api('POST', `/projects/${project}/launches`, { scrapIds: [scrap.id], memberId: member, title: '試做連線', text: '' });
    assert.equal(pileOf(await board(), '永遠不會').aside.length, 0);
  });

  test('synonyms widen a search (HP = 血量)', async () => {
    const pile = pileOf(await board(), '這週');
    await api('POST', `/projects/${project}/scraps`, { pileId: pile.id, body: '血量條要閃紅' });
    assert.equal((await api('GET', `/projects/${project}/bench/search?q=HP`)).items.length, 0);
    await api('POST', `/projects/${project}/synonyms`, { words: ['HP', '血量', '生命值'] });
    const found = (await api('GET', `/projects/${project}/bench/search?q=HP`)).items;
    assert.equal(found[0].title, '血量條要閃紅');
  });

  test('a member can jot a scrap onto the Bench; it lands in "picked up by crew", at most 10 a day', async () => {
    const jotted = await call(core, `/members/${member}/tools/jot_on_bench`, { method: 'POST', body: { text: '敵人可以共用受擊動畫', related_refs: ['Assets/Anim'] } });
    assert.equal(jotted.body.ok, true, JSON.stringify(jotted.body));
    const crew = (await board()).piles.find((pile: any) => pile.system === 'picked-up');
    assert.equal(crew.name, '隊員撿到的');
    assert.match(crew.scraps[0].body, /敵人可以共用受擊動畫/);
    assert.equal((await call(core, `/piles/${crew.id}`, { method: 'DELETE' })).body.code, 'system_pile');
    for (let i = 0; i < 9; i++) await call(core, `/members/${member}/tools/jot_on_bench`, { method: 'POST', body: { text: `點子 ${i}` } });
    const eleventh = await call(core, `/members/${member}/tools/jot_on_bench`, { method: 'POST', body: { text: '第 11 張' } });
    assert.equal(eleventh.body.ok, false);
  });

  test('a brain dump split by rules, every sentence placed or background, put away; scraps point back to their sentences', async () => {
    const text = '把主選單按鈕改成圓角。\n上次說不做 PVP，但我想加競技場。\n背包上限 30 格！\n這段是背景，不用處理。';
    const split = await api('POST', `/projects/${project}/intakes/split`, { text });
    assert.equal(split.mode, 'rules');
    assert.equal(split.items.length, 4);
    // The cards' questions (`questions`, formerly `openQuestions` on the card) are none without AI.
    assert.ok(split.items.every((item: any) => item.questions.length === 0), 'no questions without AI');
    const pile = pileOf(await board(), '這週');
    // Leaving one sentence without a place is refused.
    const items = split.items.slice(0, 3).map((item: any, index: number) => ({ ...item, destination: index === 1 ? { kind: 'drawer', memberId: second } : { kind: 'pile', pileId: pile.id } }));
    const refused = await call(core, `/projects/${project}/intakes`, { method: 'POST', body: { text, items } });
    assert.equal(refused.body.code, 'not_all_placed');
    const done = await api('POST', `/projects/${project}/intakes`, { text, items, background: [3] });
    assert.equal(done.results.length, 3);
    const scrapId = done.results.find((result: any) => result.kind === 'scrap').id;
    const scrap = await api('GET', `/scraps/${scrapId}`);
    assert.equal(scrap.origin.kind, 'dump');
    const [intakeId, sentences] = scrap.origin.ref.split('#');
    const record = await api('GET', `/intakes/${intakeId}`);
    const first = record.sentences[Number(sentences.split(',')[0])];
    assert.equal(record.text.slice(first.start, first.end), '把主選單按鈕改成圓角。');
  });

  test('more than 20,000 characters is refused', async () => {
    const response = await call(core, `/projects/${project}/intakes/split`, { method: 'POST', body: { text: '字'.repeat(20_001) } });
    assert.equal(response.body.code, 'dump_too_long');
  });
});

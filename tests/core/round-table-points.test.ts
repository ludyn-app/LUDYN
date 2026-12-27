import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, test } from 'node:test';
import { KEPT_TEXT, keptRoom, keptToRead, keptWords } from '../../src/core/knowledge/round-table-kept.ts';
import { fileSource } from '../../src/core/knowledge/round-table-sources.ts';
import { safeAnswer, whyAbsent, WITHHELD } from '../../src/core/knowledge/round-table.ts';
import { ANTIGRAVITY_PROMPT_MAX } from '../../src/core/knowledge/side-seat.ts';
import { NEEDS_PERMISSION } from '../../src/shared/round-table.ts';
import { pieces } from '../../src/core/knowledge/round-table-close.ts';
import { addMember, call, makeFakeClis, removeFolder, startTestCore, until, type TestCore } from './helpers.ts';

// The round table point by point, over the real API with stand-in CLIs.

const clis = makeFakeClis(['claude', 'codex', 'agy']);
const seats = [
  { name: '企劃', cli: 'claude-code', stance: '企劃' },
  { name: '程式', cli: 'claude-code', stance: '程式' },
];

// Stopped whatever a test came to: one left running would keep the whole run from ending.
const cores: TestCore[] = [];
afterEach(async () => {
  for (const core of cores.splice(0)) await core.stop();
});

async function setUp(extra: Record<string, string> = {}) {
  const core = await startTestCore({ env: { ...clis.env, ...extra } });
  cores.push(core);
  const folder = core.makeFolder('castle');
  writeFileSync(path.join(folder, 'save.md'), 'JSON 存檔\n第二行\n');
  const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
  return { core, folder, project };
}
const start = (core: TestCore, project: string, body: Record<string, unknown> = {}) => call(core, `/projects/${project}/round-tables`, { method: 'POST', body: { topic: '存檔要用 JSON 還是二進位？', seats, byStep: true, ...body } });
const table = async (core: TestCore, id: string) => (await call(core, `/round-tables/${id}`)).body;
const still = (core: TestCore, id: string) => until(() => table(core, id), (body) => body.paused || body.state !== 'running', 'the step to end', 30_000);
const post = (core: TestCore, route: string, body: unknown = {}) => call(core, route, { method: 'POST', body });
const cards = async (core: TestCore) => ((await call(core, '/sheet/waiting')).body.items as any[]).filter((card) => card.tableSlip);

describe('a round table point by point', () => {
  test('one step at a time; every point has a source LUDYN found, or none; answers are joined to what they answer', async () => {
    const { core, project } = await setUp({ FAKECLI_SIDE_SOURCE: 'file:save.md#L1-L1' });
    const id = (await start(core, project, { extraSteps: ['outside', 'failure', 'swap'], outsideCli: 'codex' })).body.id;
    let now = await still(core, id);
    assert.deepEqual([now.steps.join(' '), now.stepsDone, now.step, now.round], ['draft critique rebuttal swap failure outside verdict', 1, 'critique', 1]);
    const drafts = now.points.map((point: any) => point.id);
    assert.equal(drafts.length, 4);
    assert.deepEqual([now.points[0].source.kind, now.points[0].source.title, now.points[0].source.text, now.points[1].source], ['file', 'save.md#L1', 'JSON 存檔', null]);
    // Nothing more happens by itself; another table may be begun meanwhile, and one at a time is said.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await table(core, id)).stepsDone, 1);
    // What the user thinks is told to the next step, and what they say between two steps.
    await post(core, `/round-tables/${id}/points/${drafts[0]}`, { vote: 'agree' });
    await post(core, `/round-tables/${id}/chime`, { text: '請考慮手機版' });
    assert.equal((await post(core, `/round-tables/${id}/next`)).status, 202);
    now = await still(core, id);
    assert.equal(now.stepsDone, 2);
    const critique = now.turns.find((turn: any) => turn.round === 2);
    assert.match(critique.prompts[0], /"agrees":\["(企劃|程式)/);
    assert.match(critique.prompts[0], /請考慮手機版/);
    const against = now.points.slice(4);
    assert.ok(against.length === 2 && against.every((point: any) => drafts.includes(point.about) && point.source === null), 'a file that is not there is no source');
    await post(core, `/round-tables/${id}/next`, { all: true });
    now = await until(() => table(core, id), (body) => body.state !== 'running', 'the rest', 60_000);
    assert.equal(now.state, 'done', now.error);
    const of = (round: number) => now.points.filter((point: any) => now.turns.find((turn: any) => turn.id === point.turnId).round === round);
    assert.ok(of(3).every((point: any) => against.some((one: any) => one.id === point.about)), 'an answer is joined to the critique');
    assert.deepEqual([of(5).length, of(6).length, of(7).length], [2, 2, 1]);
    // Swap sides: for the other's proposal.
    assert.match(of(5)[0].text, /企劃替程式說|程式替企劃說/);
    const outside = now.turns.find((turn: any) => turn.round === 7);
    assert.equal(now.seats.find((seat: any) => seat.id === outside.seatId).cli, 'codex');
    assert.equal(now.turns.filter((turn: any) => turn.seatId === outside.seatId).length, 1, 'it speaks in its own step only');
    assert.match(now.turns.at(-1).prompts[0], /"host":\{"agrees"/);
  });

  test('the CLI from outside has no seat at the table', async () => {
    const { core, project } = await setUp();
    assert.equal((await start(core, project, { extraSteps: ['outside'], outsideCli: 'claude-code' })).body.code, 'invalid_outside');
    assert.equal((await start(core, project, { extraSteps: ['dance'] })).body.code, 'invalid_step');
  });

  test('wrap up while it waits; a point is in one list only', async () => {
    const { core, project } = await setUp();
    const id = (await start(core, project)).body.id;
    const first = (await still(core, id)).points[0].id;
    await post(core, `/round-tables/${id}/points/${first}`, { pin: 'decided' });
    await post(core, `/round-tables/${id}/points/${first}`, { pin: 'todo' });
    assert.equal((await table(core, id)).points[0].pin, 'todo');
    assert.equal((await post(core, `/round-tables/${id}/points/${first}`, { pin: 'x' })).body.code, 'invalid_pin');
    assert.equal((await post(core, `/round-tables/${id}/close`)).body.code, 'round_table_running');
    await post(core, `/round-tables/${id}/wrap-up`);
    const done = await until(() => table(core, id), (body) => body.state !== 'running', 'the verdict', 30_000);
    assert.deepEqual([done.state, done.endedEarly], ['done', 1]);
  });

  test('closed: decisions become request slips that hold their quest, what is to do becomes quests, the record a wiki page', async () => {
    const { core, project } = await setUp();
    const member = await addMember(core, project, { name: 'Che' });
    const quest = (await post(core, `/members/${member}/quests`, { title: '存檔系統', text: '做存檔' })).body;
    assert.ok(quest.id, JSON.stringify(quest));
    const id = (await start(core, project, { byStep: false, budget: { rounds: 1 } })).body.id;
    await until(() => table(core, id), (body) => body.state === 'done', 'the table', 30_000);
    assert.equal((await post(core, `/round-tables/${id}/close`, { slips: [{ text: 'x', questId: 'qst_none' }] })).body.code, 'quest_not_found');
    assert.equal((await post(core, `/round-tables/${id}/close`, { todos: [{ text: 'x', memberId: 'mbr_none' }] })).body.code, 'member_not_found');
    assert.equal((await table(core, id)).closedAt, null);
    const closed = await post(core, `/round-tables/${id}/close`, { slips: [{ text: '第一版用 JSON', questId: quest.id }, { text: '不做排行榜' }], todos: [{ text: '量一次存檔大小' }, { text: '寫轉版本', memberId: member }], wiki: true, language: 'zh-TW' });
    assert.deepEqual([closed.status, closed.body.slips, closed.body.quests], [200, 2, 2], JSON.stringify(closed.body));
    assert.equal((await post(core, `/round-tables/${id}/close`)).body.code, 'round_table_closed');
    const quests = (await call(core, '/quests')).body.items as any[];
    const own = quests.find((one) => one.title === '量一次存檔大小');
    assert.equal(own.holderMemberId, null);
    assert.equal(quests.find((one) => one.title === '寫轉版本').holderMemberId, member);
    // The user did their own.
    assert.equal((await post(core, `/quests/${quest.id}/finish`)).body.code, 'not_in_your_hands');
    assert.ok((await post(core, `/quests/${own.id}/finish`)).body.acceptedAt);
    // On the desk; the tied quest is held: not turned in, not handed on, only asked about.
    const slips = await cards(core);
    assert.deepEqual(slips.map((slip) => [slip.tableSlip.text, slip.questId]), [['第一版用 JSON', quest.id], ['不做排行榜', null]]);
    const turnIn = () => call(core, `/members/${member}/tools/hand_over`, { method: 'POST', body: { quest_id: quest.id, kind: 'done', note: '好了' } });
    assert.match(JSON.stringify((await turnIn()).body), /waits for 使用者/);
    const list = async () => (await call(core, `/projects/${project}/round-tables`)).body.items[0];
    assert.equal((await list()).decided, 0);
    const words = async () => (await call(core, `/wiki/${closed.body.wikiPageId}`)).body.blocks.map((block: any) => block.content).join('\n');
    assert.match(await words(), /等你蓋章：第一版用 JSON[\s\S]*要做的[\s\S]*量一次存檔大小[\s\S]*下週先做一個最小原型[\s\S]*盲寫[\s\S]*企劃/);
    assert.equal((await post(core, `/round-table-slips/${slips[0].tableSlip.id}`, { take: true })).status, 204);
    assert.equal((await post(core, `/round-table-slips/${slips[0].tableSlip.id}`, { take: false })).body.code, 'slip_answered');
    await post(core, `/round-table-slips/${slips[1].tableSlip.id}`, { take: false });
    assert.doesNotMatch(JSON.stringify((await turnIn()).body), /waits for 使用者/);
    assert.equal((await list()).decided, 1);
    assert.equal((await cards(core)).length, 0);
    const page = await until(words, (text) => !text.includes('等你蓋章'), 'the page to say what came of it', 5_000);
    assert.match(page, /決定：第一版用 JSON/);
    assert.match(page, /沒有採用：不做排行榜/);
    // Both on the decision wall, as they were stamped: taken, and none of the options (不算).
    const wall = (await call(core, `/projects/${project}/decisions`)).body.items as any[];
    assert.deepEqual(
      wall.map((entry) => [entry.source, entry.kind, entry.question.text, entry.chosen, entry.questTitle, entry.tableId, entry.raisedBy]).sort(),
      [
        ['table', 'table', '不做排行榜', -1, null, id, ''],
        ['table', 'table', '第一版用 JSON', 0, '存檔系統', id, ''],
      ],
    );
    assert.ok(wall.every((entry) => typeof entry.tableTopic === 'string' && entry.tableTopic !== ''));
  });

  test('tied to a quest that was split up, everyone on it is told it stops and told it goes on', async () => {
    const { core, project } = await setUp();
    const [main, helper] = [await addMember(core, project, { name: 'Che' }), await addMember(core, project, { name: 'Bo' })];
    await call(core, '/lines', { method: 'PUT', body: { fromMemberId: main, toMemberId: helper, mode: 'direct' } });
    const quest = (await post(core, `/members/${main}/quests`, { title: '存檔系統', text: '做存檔' })).body;
    const split = await call(core, `/members/${main}/tools/split_up`, { method: 'POST', body: { quest_id: quest.id, parts: [{ to: 'Bo', title: '讀檔', note: '做讀檔' }] } });
    assert.equal(split.status, 200, JSON.stringify(split.body));
    const part = ((await call(core, '/quests')).body.items as any[]).find((one) => one.parentId === quest.id);
    if (part.holderMemberId !== helper) await post(core, `/quests/${part.id}/move`, { memberId: helper });
    const id = (await start(core, project, { byStep: false, budget: { rounds: 1 } })).body.id;
    await until(() => table(core, id), (body) => body.state === 'done', 'the table', 30_000);
    const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
    const told = (member: string) => (db.prepare("SELECT text FROM deliveries WHERE member_id = ? AND kind = 'notice' ORDER BY sequence").all(member) as Array<{ text: string }>).map((row) => row.text);
    await post(core, `/round-tables/${id}/close`, { slips: [{ text: '用 JSON', questId: quest.id }] });
    assert.match(told(main).at(-1)!, /「存檔系統」先停住/);
    assert.match(told(helper).at(-1)!, /「讀檔」先停住/);
    await post(core, `/round-table-slips/${(await cards(core))[0].tableSlip.id}`, { take: true });
    assert.match(told(main).at(-1)!, /「用 JSON」。差事「存檔系統」可以繼續/);
    assert.match(told(helper).at(-1)!, /「用 JSON」。差事「讀檔」可以繼續/);
    db.close();
  });

  test('what is shaped like a key or a password is not quoted, kept or sent on', async () => {
    const { core, folder, project } = await setUp({ FAKECLI_SIDE_SOURCE: 'file:.env' });
    const secret = `${'sk-ant-'}api03-${'a1B2c3D4'.repeat(11)}`;
    writeFileSync(path.join(folder, '.env'), `KEY=${secret}\n`);
    assert.equal((await start(core, project, { topic: `用 ${secret}？` })).body.code, 'looks_like_secret');
    const id = (await start(core, project)).body.id;
    const now = await still(core, id);
    assert.deepEqual([now.points[0].source.title, now.points[0].source.text], ['.env', '']);
    assert.equal((await post(core, `/round-tables/${id}/chime`, { text: secret })).body.code, 'looks_like_secret');
    assert.ok(!JSON.stringify(await table(core, id)).includes(secret));
    assert.deepEqual(safeAnswer({ points: [{ text: `the key is ${secret}`, source: 'file:a.ts', about: 'rtp_1' }, { text: 'fine', source: null }] }), { points: [{ text: WITHHELD, source: 'file:a.ts', about: 'rtp_1' }, { text: 'fine', source: null }] });
  });

  test('something shaped like a password is not put in the wiki, and then nothing is made', async () => {
    const { core, project } = await setUp();
    const id = (await start(core, project, { byStep: false, budget: { rounds: 1 } })).body.id;
    await until(() => table(core, id), (body) => body.state === 'done', 'the table', 30_000);
    const before = (await call(core, `/projects/${project}/wiki`)).body.items.length;
    const refused = await post(core, `/round-tables/${id}/close`, { slips: [{ text: `金鑰 ${'sk-ant-'}api03-${'a1B2c3D4'.repeat(11)}` }], wiki: true });
    assert.equal(refused.body.code, 'looks_like_secret', JSON.stringify(refused.body));
    assert.deepEqual([(await call(core, `/projects/${project}/wiki`)).body.items.length, (await cards(core)).length, (await table(core, id)).closedAt], [before, 0, null]);
  });
});

describe('a design doc kept outside the project', () => {
  /** A project with a design doc made in LUDYN, and a line written into its first chapter's file. */
  async function withDoc(inProject: boolean, ref: string) {
    const made = await setUp({ FAKECLI_SIDE_SOURCE: ref });
    assert.equal((await post(made.core, `/projects/${made.project}/design-doc`, { inProject, title: '城堡', chapters: [{ title: '經濟' }] })).status, 201);
    const base = inProject ? made.folder : path.join(made.core.dataDir, 'projects', made.project, 'files');
    writeFileSync(path.join(base, 'design-doc', '商店.md'), '# 商店\n藥水賣 30 金幣\n');
    assert.equal(existsSync(path.join(made.folder, 'design-doc')), inProject);
    return { ...made, doc: path.join(base, 'design-doc') };
  }
  const outside = [seats[0]!, { name: '程式', cli: 'codex', stance: '程式' }];

  test('Claude Code is told where it is and Codex is given its text; a seat can name it as a source', async () => {
    const { core, project, doc } = await withDoc(false, 'file:design-doc/商店.md#L2');
    const id = (await start(core, project, { seats: outside, materials: ['file:design-doc/商店.md'], moderatorCli: 'codex' })).body.id;
    let now = await still(core, id);
    const said = (cli: string, round = 1) => now.turns.find((turn: any) => turn.round === round && now.seats.find((seat: any) => seat.id === turn.seatId)?.cli === cli).prompts[0] as string;
    assert.ok(said('claude-code').includes(`design-doc: ${doc}`), said('claude-code'));
    assert.doesNotMatch(said('claude-code'), /藥水賣 30 金幣/);
    assert.match(said('codex'), /## design-doc\/商店\.md\n# 商店\n藥水賣 30 金幣/);
    for (const cli of ['claude-code', 'codex']) assert.doesNotMatch(said(cli), /in the project yourself/, cli);
    assert.deepEqual([now.points[0].source.kind, now.points[0].source.ref, now.points[0].source.text], ['file', 'file:design-doc/商店.md', '藥水賣 30 金幣']);
    // The moderator reads it the same way.
    await post(core, `/round-tables/${id}/next`, { all: true });
    now = await until(() => table(core, id), (body) => body.state !== 'running', 'the rest', 60_000);
    assert.equal(now.state, 'done', now.error);
    assert.match(now.turns.at(-1).prompts[0], /藥水賣 30 金幣/);
  });

  test('nothing named: the seats are told of it all the same', async () => {
    const { core, project } = await withDoc(false, 'file:design-doc/商店.md');
    const now = await still(core, (await start(core, project, { seats: outside })).body.id);
    assert.ok(now.turns.every((turn: any) => turn.prompts[0].includes('kept outside its folder')));
  });

  test('kept in the project, it is read there as before', async () => {
    const { core, project } = await withDoc(true, 'file:design-doc/商店.md#L2');
    const now = await still(core, (await start(core, project, { seats: outside, materials: ['file:design-doc/商店.md'] })).body.id);
    for (const turn of now.turns) {
      assert.match(turn.prompts[0], /Read design-doc\/商店\.md in the project yourself/);
      assert.doesNotMatch(turn.prompts[0], /kept outside its folder/);
    }
    assert.equal(now.points[0].source.text, '藥水賣 30 金幣');
  });

  test('what has a key in it, or does not fit, is named and not shown; the files the user named come first', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'ludyn-kept-'));
    try {
      mkdirSync(path.join(base, 'design-doc', '.hidden'), { recursive: true });
      const put = (name: string, text: string) => writeFileSync(path.join(base, 'design-doc', name), text);
      put('a.md', 'a'.repeat(KEPT_TEXT - 10));
      put('b.md', '第二份有二十個字以上，所以放不下第一份了。');
      put('key.md', `${'sk-ant-'}api03-${'a1B2c3D4'.repeat(11)}`);
      put('.hidden/c.md', '看不到');
      put('picture.png', 'x');
      const words = keptWords('codex', [{ name: 'design-doc', base }], ['design-doc/b.md']);
      assert.match(words, /第二份有二十個字以上/);
      assert.match(words, /Not shown here: design-doc\/a\.md, design-doc\/key\.md$/);
      assert.doesNotMatch(words, /sk-ant|看不到|picture/);
      assert.deepEqual([keptToRead('codex', [{ name: 'gdd', base }]), keptToRead('antigravity', [{ name: 'gdd', base }])], [[], []]);
      assert.deepEqual(keptToRead('claude-code', [{ name: 'gdd', base }]), [path.join(base, 'gdd')]);
      // Antigravity CLI is handed its prompt on the command line: less fits, and never more than that holds.
      put('c.md', '丙'.repeat(19_000));
      const rest = 'r'.repeat(1_500);
      const agy = keptWords('antigravity', [{ name: 'design-doc', base }], ['design-doc/b.md'], keptRoom('antigravity', rest));
      assert.match(agy, /第二份有二十個字以上/);
      assert.match(agy, /Not shown here: design-doc\/a\.md, design-doc\/c\.md, design-doc\/key\.md$/);
      assert.equal(keptRoom('antigravity', 'r'.repeat(ANTIGRAVITY_PROMPT_MAX)), 0);
      assert.equal(keptRoom('codex', rest), KEPT_TEXT);
    } finally {
      removeFolder(base);
    }
  });
});

test('why a seat is absent: that it reached for something it may not do is a code the window words', () => {
  assert.equal(whyAbsent({ error: 'there was no answer', needsPermission: true }), NEEDS_PERMISSION);
  assert.equal(whyAbsent({ error: 'exited with code 1: no' }), 'exited with code 1: no');
});

describe('a file as a source', () => {
  test('only a text file of the project, with lines that are there', async () => {
    const core = await startTestCore({});
    cores.push(core);
    const folder = core.makeFolder('files');
    writeFileSync(path.join(folder, 'a.md'), 'one\ntwo\nthree');
    writeFileSync(path.join(folder, 'b.bin'), Buffer.from([1, 0, 2]));
    mkdirSync(path.join(folder, '.git'));
    writeFileSync(path.join(folder, '.git', 'config'), 'x');
    mkdirSync(path.join(folder, 'sub', '.git'), { recursive: true });
    writeFileSync(path.join(folder, 'sub', '.git', 'config'), 'x');
    writeFileSync(path.join(folder, 'id_rsa'), 'hello');
    assert.equal(fileSource(folder, 'id_rsa')?.text, '');
    const elsewhere = core.makeFolder('elsewhere');
    writeFileSync(path.join(elsewhere, 'secret.md'), 'secret');
    symlinkSync(elsewhere, path.join(folder, 'link'), 'junction');
    assert.equal(fileSource(folder, 'a.md#L2-L3')?.text, 'two\nthree');
    assert.equal(fileSource(folder, 'a.md:2')?.title, 'a.md#L2');
    for (const ref of ['a.md#L9', 'b.bin', '.git/config', 'sub/.git/config', 'link/secret.md', '../elsewhere/secret.md', path.join(elsewhere, 'secret.md'), '', '.', 'none.md']) assert.equal(fileSource(folder, ref), null, ref);
  });

  test('a long record is cut where lines end', () => {
    assert.deepEqual(pieces('aaa\nbbb\nccc', 8), ['aaa\nbbb', 'ccc']);
    assert.deepEqual(pieces('abcdefgh', 3), ['abc', 'def', 'gh']);
  });
});

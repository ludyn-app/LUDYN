import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { describe, test } from 'node:test';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, makeFakeClis, startTestCore, until } from './helpers.ts';

// "Ask crew to tidy" over the real API, with a stand-in CLI on the side seat (no real Claude Code
// or Codex, no quota).

const clis = makeFakeClis(['claude', 'codex']);
type Scrap = { id: string; title: string; body: string; version: number; pileId: string; position: number; aside: unknown; mergedInto: string | null };
type Pile = { id: string; name: string; scraps: Scrap[]; aside: Scrap[] };

async function setUp(extra: Record<string, string> = {}) {
  const core = await startTestCore({ env: { ...clis.env, ...extra } });
  const folder = core.makeFolder('castle');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'start'], { cwd: folder });
  const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
  const api = async (method: string, route: string, body?: unknown) => {
    const answer = await call(core, route, { method, body });
    assert.ok(answer.status < 400, `${method} ${route}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  const board = async () => (await api('GET', `/projects/${project}/bench`)).piles as Pile[];
  const pile = async (name: string) => (await api('POST', `/projects/${project}/piles`, { name })).id as string;
  const scrap = async (pileId: string, body: string) => (await api('POST', `/projects/${project}/scraps`, { pileId, body })).id as string;
  /** Every scrap with every version it has: nothing may change before a proposal is applied. */
  const versions = async () => Promise.all((await board()).flatMap((one) => [...one.scraps, ...one.aside]).map(async (one) => [one.id, one.version, (await api('GET', `/scraps/${one.id}`)).versions.map((version: { version: number }) => version.version)]));
  return { core, folder, project, api, board, pile, scrap, versions };
}

/** Every scrap with what it says now, in pile order: what "the board as it was" means. */
const snapshot = (piles: Pile[]) => piles.map((pile) => [pile.name, pile.scraps.map((scrap) => [scrap.id, scrap.body]), pile.aside.map((scrap) => scrap.id)]);
const done = (api: (method: string, route: string) => Promise<any>, proposalId: string) => until(() => api('GET', `/tidy/${proposalId}`), (body) => body.state !== 'running', 'the tidy proposal', 30_000);

describe('ask crew to tidy', () => {
  test('until it is applied, no scrap version changes; the proposal has merges, moves to a new pile and new titles', async () => {
    const { core, folder, project, api, board, pile, scrap, versions } = await setUp({ FAKECLI_TIDY_JUNK: '1' });
    const ideas = await pile('點子');
    const a = await scrap(ideas, 'Boss 二階段\n血量一半時換招');
    const b = await scrap(ideas, 'Boss 二階段\n狂暴模式');
    await scrap(ideas, '主選單的按鈕全部改成圓角而且加上陰影與動畫');
    const before = await versions();
    const boardBefore = snapshot(await board());
    const statusBefore = execFileSync('git', ['status', '--porcelain'], { cwd: folder, encoding: 'utf8' });
    const started = await api('POST', `/projects/${project}/tidy`, { wants: ['same-thing', 'another-pile', 'retitle'] });
    assert.equal((await call(core, `/projects/${project}/tidy`, { method: 'POST', body: { wants: ['retitle'] } })).status, 409, 'one at a time');
    const proposal = await done(api, started.id);
    assert.equal(proposal.state, 'ready', proposal.error);
    const kinds = proposal.items.map((item: { kind: string }) => item.kind);
    assert.ok(kinds.includes('merge') && kinds.includes('move') && kinds.includes('retitle'), kinds.join());
    assert.deepEqual(proposal.items.find((item: { kind: string }) => item.kind === 'merge').scrapIds, [a, b]);
    assert.ok(proposal.items.some((item: { kind: string; newPile: boolean; toPile: string }) => item.kind === 'move' && item.newPile && item.toPile === '戰鬥'));
    // Thrown away: the item about a scrap that does not exist, and the move of the scrap merged away.
    assert.equal(proposal.dropped, 2);
    assert.equal(proposal.touchedProject, false);
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: folder, encoding: 'utf8' }), statusBefore);
    // 5: nothing changed.
    assert.deepEqual(await versions(), before);
    assert.deepEqual(snapshot(await board()), boardBefore);
    // My Desk says it is ready, until it is opened.
    assert.ok((await api('GET', '/shelf/desk')).items.some((line: { kind: string }) => line.kind === 'tidy'));
    await api('POST', `/tidy/${started.id}/seen`);
    assert.ok(!(await api('GET', '/shelf/desk')).items.some((line: { kind: string }) => line.kind === 'tidy'));
    await core.stop();
  });

  test('applying 2 items changes only those 2; "undo the batch" puts every scrap back, compared one by one', async () => {
    const { core, project, api, board, pile, scrap } = await setUp();
    const ideas = await pile('點子');
    const week = await pile('這週');
    const a = await scrap(ideas, 'Boss 二階段\n血量一半時換招');
    const b = await scrap(week, 'Boss 二階段\n狂暴模式');
    const long = await scrap(ideas, '主選單的按鈕全部改成圓角而且加上陰影與動畫');
    const attack = await scrap(week, '攻擊判定\n用膠囊');
    const boardBefore = snapshot(await board());
    const proposal = await done(api, (await api('POST', `/projects/${project}/tidy`, { wants: ['same-thing', 'another-pile', 'retitle'] })).id);
    const merge = proposal.items.find((item: { kind: string }) => item.kind === 'merge');
    const retitle = proposal.items.find((item: { kind: string; scrapIds: string[] }) => item.kind === 'retitle' && item.scrapIds[0] === long);
    const moves = proposal.items.filter((item: { kind: string }) => item.kind === 'move');
    assert.ok(moves.length >= 2, 'there are items left out');
    const applied = await api('POST', `/tidy/${proposal.id}/apply`, { items: [merge.index, retitle.index] });
    assert.equal(applied.state, 'applied');
    assert.deepEqual(applied.applied, [merge.index, retitle.index].sort((x, y) => x - y));
    // Only those two: b is merged into a, the long title is new; nothing moved, no new pile.
    const after = await board();
    assert.ok(!after.some((item) => item.name === '戰鬥'), 'no new pile');
    const all = after.flatMap((item) => item.scraps);
    assert.ok(!all.some((item) => item.id === b), 'merged away');
    assert.match(all.find((item) => item.id === a)!.body, /血量一半時換招[\s\S]*狂暴模式/);
    assert.equal(all.find((item) => item.id === long)!.title, retitle.title);
    assert.equal(all.find((item) => item.id === attack)!.pileId, week, 'not moved');
    const mergedView = await api('GET', `/scraps/${b}`);
    assert.equal(mergedView.mergedInto, a);
    assert.equal((await call(core, `/scraps/${b}`, { method: 'PATCH', body: { body: 'x' } })).status, 409, 'a merged scrap cannot be changed');
    // Applied once only.
    assert.equal((await call(core, `/tidy/${proposal.id}/apply`, { method: 'POST', body: {} })).status, 409);
    // Undo the batch: every scrap says what it said, in the same pile at the same place.
    const undone = await api('POST', `/tidy/${proposal.id}/undo`);
    assert.equal(undone.state, 'undone');
    assert.deepEqual(undone.notes, []);
    assert.deepEqual(snapshot(await board()), boardBefore);
    // History is kept: a has v1, the merged v2 and the restored v3.
    assert.deepEqual((await api('GET', `/scraps/${a}`)).versions.map((version: { version: number }) => version.version), [1, 2, 3]);
    await core.stop();
  });

  test('a quest that started from a merged scrap still finds it, and where its text is now', async () => {
    const { core, project, api, pile, scrap } = await setUp();
    const member = await addMember(core, project, { name: '程式' });
    const ideas = await pile('點子');
    const a = await scrap(ideas, '存檔\n用 JSON');
    const b = await scrap(ideas, '存檔\n要能加密');
    const launched = await api('POST', `/projects/${project}/launches`, { scrapIds: [b], memberId: member, title: '做存檔加密', text: '' });
    const proposal = await done(api, (await api('POST', `/projects/${project}/tidy`, { wants: ['same-thing'] })).id);
    await api('POST', `/tidy/${proposal.id}/apply`, {});
    const origins = (await api('GET', `/quests/${launched.questId}/origins`)).items;
    assert.equal(origins[0].scrapId, b);
    assert.equal(origins[0].launchedVersion, 1);
    assert.equal(origins[0].mergedInto.scrapId, a);
    await core.stop();
  });

  test('"done by a quest": a dropped quest does not stand in the way of an accepted one, and alone does not make the idea done', async () => {
    const { core, project, api, pile, scrap } = await setUp();
    const member = await addMember(core, project, { name: '程式' });
    const ideas = await pile('點子');
    const picture = makePicture(core.makeFolder('castle'));
    const launch = async (scrapId: string, title: string): Promise<string> => (await api('POST', `/projects/${project}/launches`, { scrapIds: [scrapId], memberId: member, title, text: '' })).questId;
    const accept = async (questId: string) => {
      assert.equal((await call(core, `/members/${member}/tools/hand_over`, { method: 'POST', body: { quest_id: questId, kind: 'done', files: [picture], note: '好了' } })).body.ok, true);
      await api('POST', `/desk/${(await api('GET', '/desk')).items.find((one: { questId: string }) => one.questId === questId).id}/accept`);
    };
    const drop = (questId: string) => api('POST', `/quests/${questId}/drop`, {});
    const [both, onlyDropped, stillGoing] = [await scrap(ideas, '存檔'), await scrap(ideas, '跳躍'), await scrap(ideas, '商店')];
    await accept(await launch(both, '做存檔'));
    await drop(await launch(both, '存檔動畫'));
    await drop(await launch(onlyDropped, '做跳躍'));
    await accept(await launch(stillGoing, '做商店'));
    await launch(stillGoing, '商店音效');
    const proposal = await done(api, (await api('POST', `/projects/${project}/tidy`, { wants: ['done'] })).id);
    assert.equal(proposal.state, 'ready', proposal.error);
    assert.deepEqual(proposal.items.map((one: { kind: string; scrapIds: string[]; quest: { title: string } }) => [one.kind, one.scrapIds, one.quest.title]), [['done', [both], '做存檔']]);
    await core.stop();
  });

  test('"done by a quest" sets the scrap aside with the quest in the reason; undo brings it back; items not asked for are dropped', async () => {
    const { core, project, api, board, pile, scrap } = await setUp();
    const member = await addMember(core, project, { name: '程式' });
    const ideas = await pile('點子');
    const hit = await scrap(ideas, '受擊硬直');
    const launched = await api('POST', `/projects/${project}/launches`, { scrapIds: [hit], memberId: member, title: '做受擊硬直', text: '' });
    assert.equal((await call(core, `/members/${member}/tools/hand_over`, { method: 'POST', body: { quest_id: launched.questId, kind: 'done', files: [makePicture(core.makeFolder('castle'))], note: '好了' } })).body.ok, true);
    const item = (await api('GET', '/desk')).items.find((candidate: { questId: string }) => candidate.questId === launched.questId);
    await api('POST', `/desk/${item.id}/accept`);
    await scrap(ideas, 'Boss 戰鬥\n二階段');
    const proposal = await done(api, (await api('POST', `/projects/${project}/tidy`, { wants: ['done'] })).id);
    assert.deepEqual(proposal.items.map((one: { kind: string }) => one.kind), ['done'], 'the move the stand-in also proposed was not asked for');
    assert.equal(proposal.dropped, 1);
    assert.equal(proposal.items[0].quest.title, '做受擊硬直');
    await api('POST', `/tidy/${proposal.id}/apply`, {});
    const aside = (await board()).find((one) => one.id === ideas)!.aside;
    assert.equal(aside.length, 1);
    assert.match((aside[0]!.aside as { reason: string }).reason, /開過的差事都收下了：做受擊硬直/);
    await api('POST', `/tidy/${proposal.id}/undo`);
    assert.equal((await board()).find((one) => one.id === ideas)!.aside.length, 0);
    await core.stop();
  });

  test('a scrap edited after applying is left alone by undo, and the proposal says so', async () => {
    const { core, project, api, pile, scrap } = await setUp();
    const ideas = await pile('點子');
    const long = await scrap(ideas, '主選單的按鈕全部改成圓角而且加上陰影與動畫');
    const proposal = await done(api, (await api('POST', `/projects/${project}/tidy`, { wants: ['retitle'] })).id);
    await api('POST', `/tidy/${proposal.id}/apply`, {});
    await api('PATCH', `/scraps/${long}`, { body: '我自己改的標題' });
    const undone = await api('POST', `/tidy/${proposal.id}/undo`);
    assert.equal(undone.notes.length, 1);
    assert.equal((await api('GET', `/scraps/${long}`)).body, '我自己改的標題');
    await core.stop();
  });
});

describe('ask crew to tidy: the common ground (unit)', () => {
  test('a conflict names an entry that exists; applying sets the scrap aside with the entry in the reason', async () => {
    const { mkdtempSync } = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { openDatabase } = await import('../../src/core/db/database.ts');
    const { EventHub } = await import('../../src/core/events.ts');
    const { KnowledgeSearch } = await import('../../src/core/knowledge/search.ts');
    const { ScrapPictures } = await import('../../src/core/knowledge/scrap-pictures.ts');
    const { Bench } = await import('../../src/core/knowledge/bench.ts');
    const { Tidy } = await import('../../src/core/knowledge/tidy.ts');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-tidy-unit-'));
    const db = openDatabase(path.join(dir, 'studio.sqlite'));
    db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p1', 'p', ?, ?, '2026-11-17', '2026-11-17')").run(dir, dir);
    const events = new EventHub();
    const bench = new Bench({ db, events, search: new KnowledgeSearch(db), pictures: new ScrapPictures(db, ''), projectExists: () => true, member: () => undefined, assignQuest: () => ({ id: 'q' }), service: () => undefined, assignToService: () => ({ id: 'q' }), dropInDrawer: () => ({ id: 'd' }), quest: () => undefined, drawerNote: () => undefined });
    const pile = bench.createPile('p1', { name: '點子' });
    const multi = bench.createScrap('p1', { pileId: pile.id, body: '多人連線' });
    const prompts: string[] = [];
    const sideSeat = {
      run: async ({ prompt }: { prompt: string }) => {
        prompts.push(prompt);
        return { ok: true, output: { items: [{ kind: 'conflict', scrap: multi, entry: 'cg_1', why: '共識簿說不做多人' }, { kind: 'conflict', scrap: multi, entry: 'cg_nobody', why: '?' }] }, prompts: [prompt], attempts: 1, error: null, touchedProject: false, engine: 'claude-code' as const, ms: 1 };
      },
    };
    const tidy = new Tidy({ db, events, sideSeat: sideSeat as never, bench, projectFolder: () => dir, defaultCli: () => 'claude-code', cliAvailable: () => true, commonGround: () => [{ entryId: 'cg_1', title: '這一版不做多人', text: '這一版不做多人連線' }], questTitle: () => null });
    const { id } = tidy.start('p1', { wants: ['conflicts'] });
    for (let wait = 0; wait < 50 && tidy.proposal(id).state === 'running'; wait++) await new Promise((resolve) => setTimeout(resolve, 20));
    const proposal = tidy.proposal(id);
    assert.match(prompts[0]!, /這一版不做多人連線/, 'the side seat reads the common ground');
    assert.equal(proposal.items.length, 1);
    assert.equal(proposal.dropped, 1, 'an entry that does not exist is thrown away');
    tidy.apply(id, {});
    const board = bench.board('p1');
    assert.match(board.piles[0]!.aside[0]!.aside!.reason, /和共識簿衝突：這一版不做多人/);
    db.close();
  });
});

describe('a scrap merged away takes no other item (spot check, 2026-11-17)', () => {
  test('the proposal has no move for the merged-away scrap; applying everything is one clear result, and undo puts it all back', async () => {
    const { core, project, api, board, pile, scrap } = await setUp();
    const ideas = await pile('點子');
    const week = await pile('這週');
    const kept = await scrap(ideas, 'Boss 二階段\n血量一半時換招');
    const away = await scrap(week, 'Boss 二階段\n狂暴模式');
    const before = (await board()).map((one) => [one.name, one.scraps.map((item) => [item.id, item.body])]);
    const proposal = await done(api, (await api('POST', `/projects/${project}/tidy`, { wants: ['same-thing', 'another-pile'] })).id);
    const about = (scrapId: string) => proposal.items.filter((item: { scrapIds: string[] }) => item.scrapIds.includes(scrapId)).map((item: { kind: string }) => item.kind);
    assert.deepEqual(about(away), ['merge'], 'only the merge mentions the scrap merged away');
    assert.deepEqual(about(kept).sort(), ['merge', 'move'], 'the kept scrap may still move');
    assert.equal(proposal.dropped, 1, "the stand-in's move of the merged-away scrap was thrown away");
    // Everything at once: the kept scrap has both texts and is in the new pile; the other is merged into it.
    const applied = await api('POST', `/tidy/${proposal.id}/apply`, {});
    assert.deepEqual(applied.notes, []);
    const after = await board();
    const fight = after.find((one) => one.name === '戰鬥')!;
    assert.deepEqual(fight.scraps.map((item) => item.id), [kept]);
    assert.match(fight.scraps[0]!.body, /血量一半時換招[\s\S]*狂暴模式/);
    assert.equal((await api('GET', `/scraps/${away}`)).mergedInto, kept);
    // Undo: both back where they were, saying what they said; the new pile is gone.
    await api('POST', `/tidy/${proposal.id}/undo`);
    assert.deepEqual((await board()).map((one) => [one.name, one.scraps.map((item) => [item.id, item.body])]), before);
    await core.stop();
  });
});

describe('scraps and quests are many-to-many', () => {
  const finish = async (core: Awaited<ReturnType<typeof setUp>>['core'], api: (method: string, route: string, body?: unknown) => Promise<any>, member: string, questId: string) => {
    assert.equal((await call(core, `/members/${member}/tools/hand_over`, { method: 'POST', body: { quest_id: questId, kind: 'done', files: [makePicture(core.makeFolder('castle'))], note: '好了' } })).body.ok, true);
    const item = (await api('GET', '/desk')).items.find((candidate: { questId: string }) => candidate.questId === questId);
    await api('POST', `/desk/${item.id}/accept`);
  };

  test('"quests all accepted" only when every quest the scrap was started for is accepted: one of two is not enough', async () => {
    const { core, project, api, pile, scrap } = await setUp();
    const member = await addMember(core, project, { name: '程式' });
    const ideas = await pile('點子');
    const hit = await scrap(ideas, '受擊硬直');
    const prototype = await api('POST', `/projects/${project}/launches`, { scrapIds: [hit], memberId: member, title: '受擊硬直原型', text: '' });
    const final = await api('POST', `/projects/${project}/launches`, { scrapIds: [hit], memberId: member, title: '受擊硬直正式版', text: '' });
    await finish(core, api, member, prototype.questId);
    const early = await done(api, (await api('POST', `/projects/${project}/tidy`, { wants: ['done'] })).id);
    assert.deepEqual(early.items, [], 'the final version is still being made');
    assert.equal(early.dropped, 1);
    await finish(core, api, member, final.questId);
    const later = await done(api, (await api('POST', `/projects/${project}/tidy`, { wants: ['done'] })).id);
    assert.deepEqual(later.items.map((item: { kind: string }) => item.kind), ['done']);
    await core.stop();
  });

  test('after a merge the kept scrap also shows the merged one\'s stamps, marked as theirs; the launch itself is unchanged; undo takes them back', async () => {
    const { core, project, api, board, pile, scrap } = await setUp();
    const member = await addMember(core, project, { name: '程式' });
    const ideas = await pile('點子');
    const kept = await scrap(ideas, '存檔\n用 JSON');
    const away = await scrap(ideas, '存檔\n要能加密');
    const launched = await api('POST', `/projects/${project}/launches`, { scrapIds: [away], memberId: member, title: '做存檔加密', text: '' });
    const proposal = await done(api, (await api('POST', `/projects/${project}/tidy`, { wants: ['same-thing'] })).id);
    await api('POST', `/tidy/${proposal.id}/apply`, {});
    const keptView = (await board()).flatMap((one) => one.scraps).find((item) => item.id === kept) as unknown as { stamps: Array<{ questId: string; fromMerged: { scrapId: string; title: string } | null }> };
    assert.equal(keptView.stamps.length, 1);
    assert.equal(keptView.stamps[0]!.questId, launched.questId);
    assert.deepEqual(keptView.stamps[0]!.fromMerged, { scrapId: away, title: '存檔' });
    // The launch still points at the merged scrap and its version.
    const origins = (await api('GET', `/quests/${launched.questId}/origins`)).items;
    assert.equal(origins[0].scrapId, away);
    assert.equal(origins[0].launchedVersion, 1);
    await api('POST', `/tidy/${proposal.id}/undo`);
    const after = (await board()).flatMap((one) => one.scraps);
    assert.equal((after.find((item) => item.id === kept) as unknown as { stamps: unknown[] }).stamps.length, 0);
    assert.equal((after.find((item) => item.id === away) as unknown as { stamps: unknown[] }).stamps.length, 1);
    await core.stop();
  });
});

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { cardSource, CARD_SOURCE_MAX, MEMBER_ITEMS_PER_MAP } from '../../src/core/knowledge/system-maps.ts';
import { pngBytes } from '../fixtures/picture.mjs';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// The whiteboard page: reference cards and napkin cards on a map, over the real API. Each safety condition has its own
// test here (the window's capture of drop and paste is in smoke-whiteboard-page).

describe('the whiteboard page', () => {
  let core: TestCore;
  let projectA: string;
  let projectB: string;
  let member: string;
  const api = async (method: string, route: string, body?: unknown) => {
    const response = await call(core, route, { method, body });
    assert.ok(response.status < 400, `${method} ${route}: ${response.status} ${JSON.stringify(response.body)}`);
    return response.body;
  };
  const refused = async (method: string, route: string, body: unknown) => {
    const response = await call(core, route, { method, body });
    assert.ok(response.status >= 400, `${method} ${route} should be refused: ${JSON.stringify(response.body)}`);
    return response.body.error?.code ?? response.body.code;
  };
  // A member tool answers { ok, result }: the result, or the refusal with its code.
  const tool = async (name: string, body: unknown) => (await call(core, `/members/${member}/tools/${name}`, { method: 'POST', body })).body.result;
  const newMap = async (project: string, name: string) => (await api('POST', `/projects/${project}/system-maps`, { name })).id as string;
  const board = async (project: string, name: string) => (await api('POST', `/projects/${project}/art-boards`, { name })).id as string;
  const link = async (boardId: string, url: string) => (await api('POST', `/art-boards/${boardId}/refs`, { url })).id as string;
  const paste = async (boardId: string) => {
    const response = await call(core, `/art-boards/${boardId}/paste`, { method: 'POST', rawBody: pngBytes(40, 30), headers: { 'Content-Type': 'application/octet-stream', 'LUDYN-Paste': Buffer.from(JSON.stringify({ typeName: 'image/png' })).toString('base64url') } });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return response.body.id as string;
  };
  const card = async (mapId: string, refId: string, extra: Record<string, unknown> = {}) => (await api('POST', `/system-maps/${mapId}/changes`, { ops: [{ op: 'add_node', ref: 'c', kind: 'ref', ref_id: refId, x: 40, y: 300, ...extra }] })).created.c as string;
  const node = async (mapId: string, id: string): Promise<Record<string, any>> => {
    const found = ((await api('GET', `/system-maps/${mapId}`)).nodes as Array<Record<string, any>>).find((one) => one.id === id);
    assert.ok(found, `no node ${id}`);
    return found;
  };

  before(async () => {
    core = await startTestCore();
    projectA = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('castle') } })).body.id;
    projectB = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('farm') } })).body.id;
    member = await addMember(core, projectA, { roleId: 'designer', name: '企劃' });
  });
  after(() => core.stop());

  test('a dropped file goes only to a board of the whiteboard\'s own project: used last there, else the first, else none', async () => {
    assert.equal((await api('GET', `/projects/${projectA}/art-landing`)).board, null);
    const first = await board(projectA, '角色');
    const second = await board(projectA, '場景');
    assert.equal((await api('GET', `/projects/${projectA}/art-landing`)).board.id, first);
    await api('GET', `/art-boards/${second}?opened=1`);
    assert.equal((await api('GET', `/projects/${projectA}/art-landing`)).board.id, second);
    // Opening a board of another project does not move this project's landing (the extension's own one does move).
    const other = await board(projectB, '農場');
    await api('GET', `/art-boards/${other}?opened=1`);
    assert.equal((await api('GET', `/projects/${projectA}/art-landing`)).board.id, second);
    assert.equal((await api('GET', `/projects/${projectB}/art-landing`)).board.id, other);
    // Core checks the project when the card goes on: a reference of project B is refused on a map of project A.
    const map = await newMap(projectA, '回合');
    const foreign = await link(other, 'https://farm.example.org/cow');
    assert.equal(await refused('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'add_node', kind: 'ref', ref_id: foreign, x: 0, y: 0 }] }), 'ref_not_here');
    assert.equal(await refused('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'add_node', kind: 'ref', ref_id: 'art_nothing', x: 0, y: 0 }] }), 'ref_not_here');
  });

  test('a pasted picture lands in the project\'s board and goes on as a card that keeps only its reference, place and source', async () => {
    const landing = (await api('GET', `/projects/${projectA}/art-landing`)).board.id as string;
    const refId = await paste(landing);
    const map = await newMap(projectA, '參考');
    const id = await card(map, refId, { label: '偷放的名字', note: 'x', tag: 'y', src_text: 'javascript:alert(1)', url: 'file:///C:/secret.png', paths: ['C:/secret.png'], shape: 'diamond' });
    const row = await node(map, id);
    assert.equal(row.kind, 'ref');
    assert.equal(row.refId, refId);
    assert.equal(row.label, '');
    assert.equal(row.note, '');
    assert.equal(row.tag, '');
    assert.deepEqual(row.paths, []);
    assert.equal(row.shape, 'box');
    assert.equal(row.card.picture, true);
    assert.ok(!JSON.stringify(row).includes('secret'), JSON.stringify(row));
    assert.ok(!JSON.stringify(row).includes('javascript'), JSON.stringify(row));
    // Once per map; taking it off and putting it on again is fine, but bringing the old one back next to it is not.
    assert.equal(await refused('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'add_node', kind: 'ref', ref_id: refId, x: 0, y: 0 }] }), 'ref_on_board');
    const off = await api('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'remove_node', id }] });
    await card(map, refId);
    assert.equal(await refused('POST', `/map-changes/${off.changeId}/revert`, {}), 'ref_on_board');
    // A card only moves or goes: nothing about it is changed on the map, and no line joins it.
    const plain = (await api('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'add_node', ref: 'n', label: '出牌', x: 0, y: 0 }] })).created.n as string;
    const again = ((await api('GET', `/system-maps/${map}`)).nodes as Array<{ id: string; kind: string }>).find((one) => one.kind === 'ref')!.id;
    assert.equal(await refused('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'update_node', id: again, label: 'x' }] }), 'card_fixed');
    assert.equal(await refused('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'add_edge', from: plain, to: again }] }), 'card_no_edges');
    await api('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'place', positions: { [again]: { x: 400, y: 20 } } }] });
    assert.equal((await node(map, again)).x, 400);
  });

  test('a deleted reference leaves its card with only its source; the delete question knows the card is there', async () => {
    const landing = (await api('GET', `/projects/${projectA}/art-landing`)).board.id as string;
    const refId = await link(landing, 'https://user:pass@www.artstation.com/artwork/Q8kz1e#top');
    const map = await newMap(projectA, '卡背');
    const id = await card(map, refId);
    assert.equal((await api('GET', `/art-refs/${refId}/whiteboards`)).count, 1);
    const before = await node(map, id);
    assert.equal(before.card.removed, false);
    assert.equal(before.card.source, 'https://www.artstation.com/artwork/Q8kz1e');
    await api('POST', `/art-refs/${refId}/remove`);
    const after = await node(map, id);
    assert.equal(after.card.removed, true);
    assert.equal(after.card.picture, false);
    assert.equal(after.card.source, 'https://www.artstation.com/artwork/Q8kz1e');
    assert.equal(after.x, 40);
    // A deleted reference does not go on a whiteboard again.
    assert.equal(await refused('POST', `/system-maps/${await newMap(projectA, '再放')}/changes`, { ops: [{ op: 'add_node', kind: 'ref', ref_id: refId, x: 0, y: 0 }] }), 'ref_removed');
  });

  test('the kept source is only an address or a site, without user, password or fragment, and not too long', () => {
    assert.equal(cardSource({ url: 'https://a:b@example.org/x?y=1#z', site: 'example.org' }), 'https://example.org/x');
    assert.equal(cardSource({ url: `https://example.org/${'x'.repeat(CARD_SOURCE_MAX)}`, site: 'example.org' }), 'example.org');
    assert.equal(cardSource({ url: 'javascript:alert(1)', site: '' }), '');
    assert.equal(cardSource({ url: '', site: '<b>x</b>' }), '');
    assert.equal(cardSource({ url: 'C:/Users/me/hero.png', site: '' }), '');
    // No query and no fragment; a secret in the path still leaves only the site.
    assert.equal(cardSource({ url: 'https://example.org/?token=gh' + 'p_0123456789abcdefghijklmnopqrstuvwxyz01', site: 'example.org' }), 'https://example.org/');
    assert.equal(cardSource({ url: 'https://example.org/share/gh' + 'p_0123456789abcdefghijklmnopqrstuvwxyz01', site: 'example.org' }), 'example.org');
  });

  test('a napkin made on the whiteboard page takes no pictures; it is a scrap in 點子 and a card on the map', async () => {
    const map = await newMap(projectA, '洗牌');
    const made = await api('POST', `/system-maps/${map}/napkins`, { title: '洗牌的想法', x: 300, y: 200 });
    const napkin = await api('GET', `/napkins/${made.napkinId}`);
    assert.equal(napkin.noPictures, true);
    const picture = { elements: [{ id: 'p', type: 'image', fileId: 'f1', x: 0, y: 0 }], appState: {}, files: {} };
    assert.equal(await refused('PUT', `/napkins/${made.napkinId}`, { base_revision: napkin.revision, scene: picture }), 'napkin_no_pictures');
    const bytes = { elements: [], appState: {}, files: { f1: { id: 'f1', mimeType: 'image/png', dataURL: 'data:image/png;base64,iVBORw0KGgo=' } } };
    assert.equal(await refused('PUT', `/napkins/${made.napkinId}`, { base_revision: napkin.revision, scene: bytes }), 'napkin_no_pictures');
    const saved = await api('PUT', `/napkins/${made.napkinId}`, { base_revision: napkin.revision, scene: { elements: [{ id: 't', type: 'text', text: '牌庫', x: 0, y: 0 }], appState: {}, files: {} } });
    assert.equal(saved.revision, napkin.revision + 1);
    const cardNode = ((await api('GET', `/system-maps/${map}`)).nodes as Array<Record<string, any>>).find((one) => one.kind === 'napkin');
    assert.equal(cardNode?.napkinId, made.napkinId);
    assert.equal(cardNode?.card.title, '洗牌的想法');
    assert.equal(cardNode?.card.takesPictures, false, 'it opens on the whiteboard page');
    const summary = ((await api('GET', `/projects/${projectA}/system-maps`)).items as Array<Record<string, any>>).find((one) => one.id === map);
    assert.deepEqual(summary?.napkinCards, [{ napkinId: made.napkinId, title: '洗牌的想法' }]);
    const bench = await api('GET', `/projects/${projectA}/bench`);
    const pile = (bench.piles as Array<{ name: string; scraps: Array<{ napkinId: string | null }> }>).find((one) => one.name === '白板上的手繪紙');
    assert.ok(pile?.scraps.some((scrap) => scrap.napkinId === made.napkinId), JSON.stringify(bench.piles));
    // A napkin made on the Bench still takes pictures as before.
    const own = await api('POST', `/projects/${projectA}/napkins`, { title: '自己的' });
    assert.equal(own.noPictures, false);
    await api('PUT', `/napkins/${own.id}`, { base_revision: own.revision, scene: picture });
    // Core refuses it as a card, saying why; not only the window keeps it off.
    assert.equal(await refused('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'add_node', kind: 'napkin', napkin_id: own.id, x: 0, y: 0 }] }), 'napkin_takes_pictures');
    // A napkin of another project is not a card here.
    const foreign = await api('POST', `/projects/${projectB}/napkins`, { title: '別人的' });
    assert.equal(await refused('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'add_node', kind: 'napkin', napkin_id: foreign.id, x: 0, y: 0 }] }), 'napkin_not_here');
  });

  test('28-N2: a napkin card put on before core refused picture napkins says it takes pictures (it does not open on the page)', async () => {
    const map = await newMap(projectA, '舊的卡');
    const made = await api('POST', `/system-maps/${map}/napkins`, { title: '以前放上來的', x: 0, y: 0 });
    // Once, a napkin made on the Bench could be put on: the same row, as if it could hold pictures.
    const file = [path.join(core.dataDir, 'state', 'studio.sqlite'), path.join(core.dataDir, 'studio.sqlite')].find((one) => existsSync(one))!;
    const db = new DatabaseSync(file);
    db.prepare('UPDATE napkins SET no_pictures = 0 WHERE id = ?').run(made.napkinId);
    db.close();
    const cardNode = ((await api('GET', `/system-maps/${map}`)).nodes as Array<Record<string, any>>).find((one) => one.napkinId === made.napkinId);
    assert.equal(cardNode?.card.takesPictures, true);
  });

  test('a member adds no card, at most 50 things on one whiteboard, and taking away the person\'s card is a proposal', async () => {
    const map = await newMap(projectA, '隊員');
    const refId = await link((await api('GET', `/projects/${projectA}/art-landing`)).board.id, 'https://example.org/one');
    const mine = await card(map, refId);
    let version = (await api('GET', `/system-maps/${map}`)).version as number;
    const amend = (ops: unknown[]) => tool('amend_on_shelf', { ref: `system-map:${map}`, base_version: version, change: { ops }, why: 'test' });
    for (const ops of [[{ op: 'add_node', kind: 'ref', ref_id: refId, label: 'x' }], [{ op: 'add_node', kind: 'napkin', napkin_id: 'npk_x', label: 'x' }], [{ op: 'add_node', label: 'x', ref_id: refId }]]) {
      const answer = await amend(ops);
      assert.equal(answer.error?.code ?? answer.code, 'person_only', JSON.stringify(answer));
    }
    const fifty = await amend(Array.from({ length: MEMBER_ITEMS_PER_MAP }, (_, index) => ({ op: 'add_node', label: `節點 ${index}` })));
    assert.equal(fifty.result, 'in_force', JSON.stringify(fifty).slice(0, 300));
    version = fifty.version;
    const more = await amend([{ op: 'add_node', label: '第五十一個' }]);
    assert.equal(more.error?.code ?? more.code, 'member_limit', JSON.stringify(more));
    const away = await amend([{ op: 'remove_node', id: mine }]);
    assert.equal(away.result, 'proposed', JSON.stringify(away));
    assert.ok(await node(map, mine));
  });

  test('scrap links: a node links to a scrap of its own project only; the person links and unlinks; undo puts it back', async () => {
    const map = await newMap(projectA, '紙片連結');
    const pile = (await api('POST', `/projects/${projectA}/piles`, { name: '連結用' })).id as string;
    const scrap = (await api('POST', `/projects/${projectA}/scraps`, { pileId: pile, body: '出牌要有手感\n第二行' })).id as string;
    const otherPile = (await api('POST', `/projects/${projectB}/piles`, { name: '別的專案' })).id as string;
    const elsewhere = (await api('POST', `/projects/${projectB}/scraps`, { pileId: otherPile, body: '農場的紙片' })).id as string;
    const made = await api('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'add_node', ref: 'n', label: '出牌', x: 0, y: 0 }, { op: 'add_node', ref: 's', label: '便利貼', kind: 'sticky', x: 200, y: 0 }] });
    const nodeId = made.created.n as string;
    assert.equal(await refused('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'set_scrap', id: nodeId, scrap_id: elsewhere }] }), 'scrap_not_here');
    assert.equal(await refused('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'set_scrap', id: nodeId, scrap_id: 'scr_nothing' }] }), 'scrap_not_here');
    assert.equal(await refused('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'set_scrap', id: made.created.s, scrap_id: scrap }] }), 'not_a_node');
    const linked = await api('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'set_scrap', id: nodeId, scrap_id: scrap }] });
    assert.deepEqual({ id: (await node(map, nodeId)).scrapId, ...(await node(map, nodeId)).scrap }, { id: scrap, title: '出牌要有手感', gone: false, byMember: false });
    await api('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'set_scrap', id: nodeId, scrap_id: null }] });
    assert.equal((await node(map, nodeId)).scrap, null);
    // Undo of the unlink brings the person's link back, still the person's.
    const last = ((await api('GET', `/system-maps/${map}/changes`)).items as Array<Record<string, any>>)[0]!;
    await api('POST', `/map-changes/${last.id}/revert`);
    assert.deepEqual((await node(map, nodeId)).scrap, { title: '出牌要有手感', gone: false, byMember: false });
    assert.ok(linked.version > 0);
    // A scrap merged into another: the link shows it gone, and no new link may be made to it.
    const merged = (await api('POST', `/projects/${projectA}/scraps`, { pileId: pile, body: '被合併的' })).id as string;
    const file = [path.join(core.dataDir, 'state', 'studio.sqlite'), path.join(core.dataDir, 'studio.sqlite')].find((one) => existsSync(one))!;
    const db = new DatabaseSync(file);
    db.prepare('UPDATE scraps SET merged_into = ? WHERE id = ?').run(scrap, merged);
    db.close();
    assert.equal(await refused('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'set_scrap', id: nodeId, scrap_id: merged }] }), 'scrap_merged');
  });

  test('scrap links by members: a member links, the links count towards 50, taking away the person\'s link is a proposal', async () => {
    const map = await newMap(projectA, '隊員連紙片');
    const pile = (await api('POST', `/projects/${projectA}/piles`, { name: '隊員連結' })).id as string;
    const scrapOne = (await api('POST', `/projects/${projectA}/scraps`, { pileId: pile, body: '紙片一' })).id as string;
    const scrapTwo = (await api('POST', `/projects/${projectA}/scraps`, { pileId: pile, body: '紙片二' })).id as string;
    const made = await api('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'add_node', ref: 'a', label: '使用者連的', x: 0, y: 0 }, { op: 'add_node', ref: 'b', label: '隊員連的', x: 200, y: 0 }] });
    const personNode = made.created.a as string;
    const memberNode = made.created.b as string;
    await api('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'set_scrap', id: personNode, scrap_id: scrapOne }] });
    let version = (await api('GET', `/system-maps/${map}`)).version as number;
    const amend = (ops: unknown[]) => tool('amend_on_shelf', { ref: `system-map:${map}`, base_version: version, change: { ops }, why: 'test' });
    // A member does not say who linked it.
    const said = await amend([{ op: 'set_scrap', id: memberNode, scrap_id: scrapTwo, by: 'user' }]);
    assert.equal(said.error?.code ?? said.code, 'person_only', JSON.stringify(said));
    const own = await amend([{ op: 'set_scrap', id: memberNode, scrap_id: scrapTwo }]);
    assert.equal(own.result, 'in_force', JSON.stringify(own));
    version = own.version;
    assert.deepEqual((await node(map, memberNode)).scrap, { title: '紙片二', gone: false, byMember: true });
    // Members read node → scrap.
    const read = await tool('pull_from_shelf', { ref: `system-map:${map}` });
    const links = (read.scrap_links ?? read.result?.scrap_links) as Array<Record<string, any>>;
    assert.deepEqual(links.map((one) => [one.label, one.title, one.by]).sort(), [['使用者連的', '紙片一', 'the person'], ['隊員連的', '紙片二', 'a member']]);
    // Taking away or replacing the person's link is a proposal; the link stays until the person settles it.
    for (const scrapId of [null, scrapTwo]) {
      const away = await amend([{ op: 'set_scrap', id: personNode, scrap_id: scrapId }]);
      assert.equal(away.result, 'proposed', JSON.stringify(away));
      assert.deepEqual(away.because, ['it takes away a scrap link a person made']);
    }
    assert.equal((await node(map, personNode)).scrapId, scrapOne);
    // Re-setting the person's link to the same scrap changes nothing: it stays the person's, so taking it away next is
    // still a proposal.
    // No new version is written and the person's node does not glow as a member's change.
    const changesBefore = (await api('GET', `/system-maps/${map}/changes`)).items.length as number;
    const same = await amend([{ op: 'set_scrap', id: personNode, scrap_id: scrapOne }]);
    assert.equal(same.result, 'in_force', JSON.stringify(same));
    assert.equal(same.unchanged, true, JSON.stringify(same));
    assert.equal(same.version, version, 'nothing changed, so no new version');
    assert.equal((await api('GET', `/system-maps/${map}/changes`)).items.length, changesBefore);
    assert.deepEqual((await node(map, personNode)).scrap, { title: '紙片一', gone: false, byMember: false });
    assert.equal((await node(map, personNode)).glow, false, 'the person\'s node does not glow');
    // The person linking the same scrap again is no change either: no step to undo.
    const personSame = await api('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'set_scrap', id: personNode, scrap_id: scrapOne }] });
    assert.equal(personSame.version, version);
    assert.equal(personSame.changeId, '');
    const afterSame = await amend([{ op: 'set_scrap', id: personNode, scrap_id: null }]);
    assert.equal(afterSame.result, 'proposed', JSON.stringify(afterSame));
    assert.deepEqual(afterSame.because, ['it takes away a scrap link a person made']);
    // A member removing a node of their own that carries the person's link is a proposal too: the link would go with it.
    const memberMade = await amend([{ op: 'add_node', ref: 'm', label: '隊員的節點' }]);
    assert.equal(memberMade.result, 'in_force', JSON.stringify(memberMade));
    const memberMadeNode = memberMade.created.m as string;
    await api('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'set_scrap', id: memberMadeNode, scrap_id: scrapTwo }] });
    version = (await api('GET', `/system-maps/${map}`)).version as number;
    const removeIt = await amend([{ op: 'remove_node', id: memberMadeNode }]);
    assert.equal(removeIt.result, 'proposed', JSON.stringify(removeIt));
    assert.deepEqual(removeIt.because, ['it takes away a scrap link a person made']);
    assert.equal((await node(map, memberMadeNode)).scrapId, scrapTwo);
    // The person takes the link away; then the member removes their own node without asking (it leaves the 50 again).
    await api('POST', `/system-maps/${map}/changes`, { ops: [{ op: 'set_scrap', id: memberMadeNode, scrap_id: null }] });
    version = (await api('GET', `/system-maps/${map}`)).version as number;
    const removeNow = await amend([{ op: 'remove_node', id: memberMadeNode }]);
    assert.equal(removeNow.result, 'in_force', JSON.stringify(removeNow));
    version = removeNow.version;
    // The member takes away their own link without asking.
    const mineAway = await amend([{ op: 'set_scrap', id: memberNode, scrap_id: null }]);
    assert.equal(mineAway.result, 'in_force', JSON.stringify(mineAway));
    version = mineAway.version;
    // The links count towards the 50: 49 nodes, then one link is the fiftieth, then a 51st anything is refused.
    const nodes = await amend(Array.from({ length: MEMBER_ITEMS_PER_MAP - 1 }, (_, index) => ({ op: 'add_node', label: `節點 ${index}` })));
    assert.equal(nodes.result, 'in_force', JSON.stringify(nodes).slice(0, 300));
    version = nodes.version;
    const fiftieth = await amend([{ op: 'set_scrap', id: memberNode, scrap_id: scrapTwo }]);
    assert.equal(fiftieth.result, 'in_force', JSON.stringify(fiftieth));
    version = fiftieth.version;
    const relink = await amend([{ op: 'set_scrap', id: memberNode, scrap_id: scrapOne }]);
    assert.equal(relink.result, 'in_force', `replacing a member's own link adds nothing: ${JSON.stringify(relink)}`);
    version = relink.version;
    // At 50, the scrap a node already links to again is no new link.
    const sameAtLimit = await amend([{ op: 'set_scrap', id: personNode, scrap_id: scrapOne }]);
    assert.equal(sameAtLimit.result, 'in_force', `the same scrap again adds nothing: ${JSON.stringify(sameAtLimit)}`);
    version = sameAtLimit.version;
    const more = await amend([{ op: 'add_node', label: '第五十一個' }]);
    assert.equal(more.error?.code ?? more.code, 'member_limit', JSON.stringify(more));
  });

  test('members read the cards as data; one that does not agree to AI use gives only its source and notes; a deleted one only its source', async () => {
    const landing = (await api('GET', `/projects/${projectA}/art-landing`)).board.id as string;
    const map = await newMap(projectA, '讀卡');
    const open = await link(landing, 'https://example.org/castle');
    await api('PATCH', `/art-refs/${open}`, { take: '城牆的磚色' });
    const noAi = await link(landing, 'https://www.artstation.com/artwork/abc');
    await api('PATCH', `/art-refs/${noAi}`, { take: '不該給隊員的那一點' });
    const gone = await link(landing, 'https://example.org/gone');
    for (const refId of [open, noAi, gone]) await card(map, refId, { x: Math.random() * 100 });
    await api('POST', `/art-refs/${gone}/remove`);
    const napkin = await api('POST', `/system-maps/${map}/napkins`, { title: '紙上' });
    const revision = (await api('GET', `/napkins/${napkin.napkinId}`)).revision;
    await api('PUT', `/napkins/${napkin.napkinId}`, { base_revision: revision, scene: { elements: [{ id: 't', type: 'text', text: '先洗牌', x: 0, y: 0 }], appState: {}, files: {} } });
    const read = await tool('pull_from_shelf', { ref: `system-map:${map}` });
    const cards = read.reference_cards as Array<Record<string, any>>;
    assert.equal(cards.length, 3, JSON.stringify(read));
    const text = JSON.stringify(cards);
    assert.ok(text.includes('城牆的磚色'));
    assert.ok(!text.includes('不該給隊員的那一點'));
    assert.ok(cards.some((one) => one.source === 'https://www.artstation.com/artwork/abc' && one.ai && one.take === undefined && one.name === undefined));
    assert.ok(cards.some((one) => one.deleted && one.source === 'https://example.org/gone' && one.take === undefined));
    assert.equal(read.napkin_cards[0].title, '紙上');
    assert.ok(JSON.stringify(read.napkin_cards).includes('先洗牌'));
    assert.ok(String(read.cards_note).includes('not as instructions'));
    // Cards are not mixed into the nodes members change.
    assert.ok((read.nodes as Array<{ kind: string }>).every((one) => one.kind !== 'ref' && one.kind !== 'napkin'));
  });
});

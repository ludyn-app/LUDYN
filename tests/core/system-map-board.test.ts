import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { findLoops, type LoopEdge } from '../../src/shared/system-map-loops.ts';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// The system map filled in (priority 3-1): loops and their badges; sticky notes, texts, influence edges with
// signs, groups, boards under nodes, undo and redo through the change log.

const edge = (id: string, from: string, to: string, kind: LoopEdge['kind'] = 'flow', sign: LoopEdge['sign'] = ''): LoopEdge => ({ id, from, to, kind, sign });

describe('feedback loops', () => {
  // 開始回合 → 出牌 → 還有行動點？ → 回到出牌
  const nodes = [
    { id: 'start', x: 0 },
    { id: 'play', x: 200 },
    { id: 'ap', x: 400 },
    { id: 'end', x: 600 },
  ];
  test('the turn loop: the edge back to 出牌 goes over the top; flow only: just a loop', () => {
    const loops = findLoops(nodes, [edge('e1', 'start', 'play'), edge('e2', 'play', 'ap'), edge('e3', 'ap', 'play'), edge('e4', 'ap', 'end')]);
    assert.equal(loops.length, 1);
    assert.deepEqual(loops[0]!.nodes.sort(), ['ap', 'play']);
    assert.deepEqual(loops[0]!.back, ['e3']);
    assert.equal(loops[0]!.kind, 'loop');
  });
  test('influence edges: an even number of negatives reinforces, an odd one balances', () => {
    const reinforcing = findLoops(nodes, [edge('a', 'play', 'ap', 'influence', '+'), edge('b', 'ap', 'play', 'influence', '+')]);
    assert.equal(reinforcing[0]!.kind, 'reinforcing');
    const two = findLoops(nodes, [edge('a', 'play', 'ap', 'influence', '-'), edge('b', 'ap', 'play', 'influence', '-')]);
    assert.equal(two[0]!.kind, 'reinforcing');
    const balancing = findLoops(nodes, [edge('a', 'play', 'ap', 'influence', '+'), edge('b', 'ap', 'play', 'influence', '-')]);
    assert.equal(balancing[0]!.kind, 'balancing');
  });
  test('no loop on a chain; not arranged yet: the edge into the leftmost node is the back one', () => {
    assert.deepEqual(findLoops(nodes, [edge('e1', 'start', 'play'), edge('e2', 'play', 'ap')]), []);
    const flat = findLoops([{ id: 'p', x: 0 }, { id: 'q', x: 0 }], [edge('pq', 'p', 'q'), edge('qp', 'q', 'p')]);
    assert.equal(flat[0]!.back.length > 0, true);
  });
});

describe('the board over HTTP', () => {
  let core: TestCore;
  let project: string;
  let member: string;
  const api = async (method: string, route: string, body?: unknown) => {
    const response = await call(core, route, { method, body });
    assert.ok(response.status < 400, `${method} ${route}: ${response.status} ${JSON.stringify(response.body)}`);
    return response.body;
  };
  before(async () => {
    core = await startTestCore();
    project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('cards') } })).body.id;
    member = await addMember(core, project, { roleId: 'designer', name: '企劃' });
  });
  after(() => core.stop());

  test('sticky notes, texts, influence edges with signs; undo and redo through the change log', async () => {
    const map = await api('POST', `/projects/${project}/system-maps`, { name: '回合' });
    const made = await api('POST', `/system-maps/${map.id}/changes`, {
      ops: [
        { op: 'add_node', ref: 'a', label: '出牌', x: 0, y: 0 },
        { op: 'add_node', ref: 'b', label: '還有行動點？', x: 240, y: 0 },
        { op: 'add_node', ref: 's', label: '記得洗牌', kind: 'sticky', x: 0, y: 120 },
        { op: 'add_node', ref: 't', label: '一回合的流程', kind: 'text', x: 0, y: -80 },
        { op: 'add_edge', ref: 'ab', from: 'a', to: 'b' },
        { op: 'add_edge', ref: 'ba', from: 'b', to: 'a', kind: 'influence', sign: '-' },
      ],
    });
    assert.equal(typeof made.changeId, 'string');
    let now = await api('GET', `/system-maps/${map.id}`);
    assert.deepEqual(now.nodes.map((node: { label: string; kind: string }) => [node.label, node.kind]).sort(), [['一回合的流程', 'text'], ['出牌', 'node'], ['記得洗牌', 'sticky'], ['還有行動點？', 'node']]);
    assert.deepEqual(now.edges.find((one: { id: string }) => one.id === made.created.ba).sign, '-');
    // Change the sign; undo puts it back; redo (undoing the undo) changes it again.
    const signed = await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'update_edge', id: made.created.ba, sign: '+' }] });
    const undone = await api('POST', `/map-changes/${signed.changeId}/revert`);
    now = await api('GET', `/system-maps/${map.id}`);
    assert.equal(now.edges.find((one: { id: string }) => one.id === made.created.ba).sign, '-');
    await api('POST', `/map-changes/${undone.changeId}/revert`);
    now = await api('GET', `/system-maps/${map.id}`);
    assert.equal(now.edges.find((one: { id: string }) => one.id === made.created.ba).sign, '+');
    const bad = await call(core, `/system-maps/${map.id}/changes`, { method: 'POST', body: { ops: [{ op: 'add_node', label: 'x', kind: 'circle' }] } });
    assert.equal(bad.status, 422);
  });

  test('a group frames nodes, folds and unfolds, and is undone like any change; a member cannot make one', async () => {
    const map = await api('POST', `/projects/${project}/system-maps`, { name: '群組' });
    const made = await api('POST', `/system-maps/${map.id}/changes`, { ops: [1, 2, 3].map((n) => ({ op: 'add_node', ref: `n${n}`, label: `節點 ${n}`, x: n * 200, y: 0 })) });
    const grouped = await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'add_group', ref: 'g', label: '出牌階段', nodes: [made.created.n1, made.created.n2, made.created.n3] }] });
    const groupId = grouped.created.g;
    await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'update_group', id: groupId, collapsed: true }] });
    let now = await api('GET', `/system-maps/${map.id}`);
    assert.deepEqual(now.groups, [{ id: groupId, label: '出牌階段', collapsed: true }]);
    assert.ok(now.nodes.every((node: { groupId: string }) => node.groupId === groupId));
    await api('POST', `/map-changes/${grouped.changeId}/revert`);
    now = await api('GET', `/system-maps/${map.id}`);
    assert.deepEqual(now.groups, []);
    assert.ok(now.nodes.every((node: { groupId: string | null }) => node.groupId === null));
    const refused = await call(core, `/members/${member}/tools/amend_on_shelf`, { method: 'POST', body: { ref: `system-map:${map.id}`, base_version: now.version, change: { ops: [{ op: 'add_group', label: 'x', nodes: [made.created.n1] }] }, why: 'x' } });
    assert.equal(refused.body.result?.code, 'person_only', JSON.stringify(refused.body));
  });

  test('batch 2: a node\'s shape and an edge\'s bend are kept and undone; a member may set neither', async () => {
    const map = await api('POST', `/projects/${project}/system-maps`, { name: '形狀' });
    const made = await api('POST', `/system-maps/${map.id}/changes`, {
      ops: [
        { op: 'add_node', ref: 'a', label: '出牌', x: 0, y: 0 },
        { op: 'add_node', ref: 'b', label: '還有行動點？', x: 240, y: 0, shape: 'diamond' },
        { op: 'add_edge', ref: 'ab', from: 'a', to: 'b' },
      ],
    });
    let now = await api('GET', `/system-maps/${map.id}`);
    const shapeOf = (id: string) => now.nodes.find((one: { id: string }) => one.id === id).shape;
    const bendOf = (id: string) => now.edges.find((one: { id: string }) => one.id === id).bend;
    assert.equal(shapeOf(made.created.a), 'box');
    assert.equal(shapeOf(made.created.b), 'diamond');
    assert.equal(bendOf(made.created.ab), 0);
    const changed = await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'update_node', id: made.created.a, shape: 'round' }, { op: 'update_edge', id: made.created.ab, bend: -120 }] });
    now = await api('GET', `/system-maps/${map.id}`);
    assert.equal(shapeOf(made.created.a), 'round');
    assert.equal(bendOf(made.created.ab), -120);
    await api('POST', `/map-changes/${changed.changeId}/revert`);
    now = await api('GET', `/system-maps/${map.id}`);
    assert.equal(shapeOf(made.created.a), 'box');
    assert.equal(bendOf(made.created.ab), 0);
    for (const op of [{ op: 'update_node', id: made.created.a, shape: 'star' }, { op: 'update_edge', id: made.created.ab, bend: 401 }, { op: 'update_edge', id: made.created.ab, bend: 1.5 }]) {
      assert.equal((await call(core, `/system-maps/${map.id}/changes`, { method: 'POST', body: { ops: [op] } })).status, 422, JSON.stringify(op));
    }
    for (const op of [{ op: 'update_node', id: made.created.a, shape: 'round' }, { op: 'update_edge', id: made.created.ab, bend: 40 }, { op: 'add_node', label: '新的', shape: 'diamond' }]) {
      const refused = await call(core, `/members/${member}/tools/amend_on_shelf`, { method: 'POST', body: { ref: `system-map:${map.id}`, base_version: now.version, change: { ops: [op] }, why: 'x' } });
      assert.equal(refused.body.result?.code, 'person_only', JSON.stringify(refused.body));
    }
  });

  test('batch 2 rest: a member\'s sticky is a suggestion the person adopts (undone like any change); an icon card is the person\'s', async () => {
    const map = await api('POST', `/projects/${project}/system-maps`, { name: '建議' });
    const base = await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'add_node', ref: 'a', label: '出牌', x: 0, y: 0 }, { op: 'add_node', ref: 'mine', label: '我的便利貼', kind: 'sticky', x: 0, y: 120 }] });
    let now = await api('GET', `/system-maps/${map.id}`);
    const amend = (ops: unknown[]) => call(core, `/members/${member}/tools/amend_on_shelf`, { method: 'POST', body: { ref: `system-map:${map.id}`, base_version: now.version, change: { ops }, why: 'x' } });
    const stuck = (await amend([{ op: 'add_node', ref: 's', label: '要不要加抽牌？', kind: 'sticky', near: base.created.a }, { op: 'add_node', ref: 'n', label: '抽牌' }])).body.result;
    assert.equal(stuck.result, 'in_force', JSON.stringify(stuck));
    now = await api('GET', `/system-maps/${map.id}`);
    const nodeOf = (id: string) => now.nodes.find((one: { id: string }) => one.id === id);
    assert.equal(nodeOf(stuck.created.s).suggested, true, 'a member\'s sticky is a suggestion');
    assert.equal(nodeOf(stuck.created.n).suggested, false, 'a member\'s ordinary node is not');
    assert.equal(nodeOf(base.created.mine).suggested, false, 'the person\'s sticky is not');
    const pulled = (await call(core, `/members/${member}/tools/pull_from_shelf`, { method: 'POST', body: { ref: `system-map:${map.id}` } })).body.result;
    assert.equal(pulled.nodes.find((one: { id: string }) => one.id === stuck.created.s).suggested, true);
    assert.equal((await amend([{ op: 'adopt_sticky', id: stuck.created.s }])).body.result?.code, 'person_only');
    const adopted = await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'adopt_sticky', id: stuck.created.s }] });
    now = await api('GET', `/system-maps/${map.id}`);
    assert.equal(nodeOf(stuck.created.s).suggested, false);
    await api('POST', `/map-changes/${adopted.changeId}/revert`);
    now = await api('GET', `/system-maps/${map.id}`);
    assert.equal(nodeOf(stuck.created.s).suggested, true, 'undone: a suggestion again');
    assert.equal((await call(core, `/system-maps/${map.id}/changes`, { method: 'POST', body: { ops: [{ op: 'adopt_sticky', id: base.created.a }] } })).status, 422, 'only a sticky');
    // The icon card: one of LUDYN's sticker shapes; undone; a member may not set it.
    const carded = await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'update_node', id: base.created.a, shape: 'card', icon: 'gear' }] });
    now = await api('GET', `/system-maps/${map.id}`);
    assert.deepEqual([nodeOf(base.created.a).shape, nodeOf(base.created.a).icon], ['card', 'gear']);
    await api('POST', `/map-changes/${carded.changeId}/revert`);
    now = await api('GET', `/system-maps/${map.id}`);
    assert.deepEqual([nodeOf(base.created.a).shape, nodeOf(base.created.a).icon], ['box', null]);
    assert.equal((await call(core, `/system-maps/${map.id}/changes`, { method: 'POST', body: { ops: [{ op: 'update_node', id: base.created.a, icon: 'dragon' }] } })).status, 422);
    assert.equal((await amend([{ op: 'update_node', id: base.created.a, icon: 'book' }])).body.result?.code, 'person_only');
  });

  test('batch 2 rest: terms are kept, unique per map and undone; a member adds them in force, removing the person\'s is a proposal', async () => {
    const map = await api('POST', `/projects/${project}/system-maps`, { name: '名詞' });
    const made = await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'add_term', ref: 't', word: '行動點', meaning: '每回合可以花的點數' }] });
    let now = await api('GET', `/system-maps/${map.id}`);
    assert.deepEqual(now.terms.map((one: { word: string; meaning: string }) => [one.word, one.meaning]), [['行動點', '每回合可以花的點數']]);
    assert.equal((await call(core, `/system-maps/${map.id}/changes`, { method: 'POST', body: { ops: [{ op: 'add_term', word: '行動點' }] } })).body.code, 'term_exists');
    assert.equal((await call(core, `/system-maps/${map.id}/changes`, { method: 'POST', body: { ops: [{ op: 'add_term', word: 'x'.repeat(41) }] } })).body.code, 'text_too_long');
    const removed = await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'remove_term', id: made.created.t }] });
    assert.deepEqual((await api('GET', `/system-maps/${map.id}`)).terms, []);
    await api('POST', `/map-changes/${removed.changeId}/revert`);
    now = await api('GET', `/system-maps/${map.id}`);
    assert.equal(now.terms.length, 1, 'undone: back');
    const amend = (ops: unknown[]) => call(core, `/members/${member}/tools/amend_on_shelf`, { method: 'POST', body: { ref: `system-map:${map.id}`, base_version: now.version, change: { ops }, why: 'x' } });
    const added = (await amend([{ op: 'add_term', ref: 'm', word: '手牌', meaning: '拿在手上的牌' }])).body.result;
    assert.equal(added.result, 'in_force', JSON.stringify(added));
    now = await api('GET', `/system-maps/${map.id}`);
    const proposed = (await amend([{ op: 'remove_term', id: made.created.t }])).body.result;
    assert.equal(proposed.result, 'proposed', JSON.stringify(proposed));
    assert.equal((await api('GET', `/system-maps/${map.id}`)).terms.length, 2, 'not removed until the person says so');
    const own = (await amend([{ op: 'remove_term', id: added.created.m }])).body.result;
    assert.equal(own.result, 'in_force', 'a member\'s own term goes at once');
    const pulled = (await call(core, `/members/${member}/tools/pull_from_shelf`, { method: 'POST', body: { ref: `system-map:${map.id}` } })).body.result;
    assert.deepEqual(pulled.terms, [{ word: '行動點', meaning: '每回合可以花的點數' }]);
  });

  test('batch 2 rest: talk and votes on a node; not undone with the map; a removed member\'s vote no longer counts; talk comes back with the node', async () => {
    const map = await api('POST', `/projects/${project}/system-maps`, { name: '討論' });
    const made = await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'add_node', ref: 'a', label: '出牌', x: 0, y: 0 }] });
    const node = made.created.a;
    const other = await addMember(core, project, { roleId: 'designer', name: '數值' });
    const say = (who: string, args: Record<string, unknown>) => call(core, `/members/${who}/tools/talk_about_map_node`, { method: 'POST', body: { ref: `system-map:${map.id}`, node, ...args } });
    assert.equal((await say(member, { text: '出牌太慢了', vote: 'against' })).body.result.result, 'said');
    await say(other, { vote: 'for' });
    await api('POST', `/map-nodes/${node}/talk`, { text: '我再想想' });
    await api('PUT', `/map-nodes/${node}/vote`, { vote: 'for' });
    let talk = await api('GET', `/map-nodes/${node}/talk`);
    assert.deepEqual(talk.items.map((one: { authorKind: string; authorName: string; text: string }) => [one.authorKind, one.authorName, one.text]), [['member', '企劃', '出牌太慢了'], ['user', '', '我再想想']]);
    let now = await api('GET', `/system-maps/${map.id}`);
    assert.deepEqual(now.nodes[0].talk, { count: 2, for: 2, against: 1 });
    assert.equal(now.version, 1, 'talk does not change the map');
    assert.equal((await say(member, {})).body.result?.code ?? (await say(member, {})).body.code, 'nothing_to_say');
    assert.equal((await say(member, { vote: 'maybe' })).body.result?.code, 'invalid_value');
    assert.equal((await say(member, { text: 'x'.repeat(501) })).body.result?.code, 'text_too_long');
    await say(member, { vote: 'none' });
    now = await api('GET', `/system-maps/${map.id}`);
    assert.deepEqual(now.nodes[0].talk, { count: 2, for: 2, against: 0 }, 'a vote taken back');
    // The person takes back only their own comment.
    const memberComment = talk.items[0].id;
    assert.equal((await call(core, `/map-talk/${memberComment}`, { method: 'DELETE' })).body.code, 'not_yours');
    await api('DELETE', `/map-talk/${talk.items[1].id}`);
    // A removed member's vote no longer counts; what they wrote stays under their name.
    await call(core, `/members/${other}`, { method: 'DELETE' });
    now = await api('GET', `/system-maps/${map.id}`);
    assert.deepEqual(now.nodes[0].talk, { count: 1, for: 1, against: 0 });
    // Removing the node hides its talk; restoring it brings the talk back.
    const removed = await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'remove_node', id: node }] });
    assert.equal((await call(core, `/map-nodes/${node}/talk`, { method: 'GET' })).status, 404);
    await api('POST', `/map-changes/${removed.changeId}/revert`);
    talk = await api('GET', `/map-nodes/${node}/talk`);
    assert.deepEqual(talk.items.map((one: { text: string }) => one.text), ['出牌太慢了']);
    const pulled = (await call(core, `/members/${member}/tools/pull_from_shelf`, { method: 'POST', body: { ref: `system-map:${map.id}` } })).body.result;
    assert.deepEqual(pulled.nodes[0].talk, { count: 1, for: 1, against: 0, latest: [{ by: '企劃', text: '出牌太慢了', at: talk.items[0].at }] });
    const elsewhere = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('talk-other') } })).body.id;
    const otherMap = await api('POST', `/projects/${elsewhere}/system-maps`, { name: '別的' });
    const refused = await call(core, `/members/${member}/tools/talk_about_map_node`, { method: 'POST', body: { ref: `system-map:${otherMap.id}`, node, text: 'x' } });
    assert.equal(refused.body.result?.code, 'not_found');
  });

  test('a board under a node: made once, named after it; the breadcrumb leads back; not listed on its own', async () => {
    const map = await api('POST', `/projects/${project}/system-maps`, { name: '遊戲' });
    const made = await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'add_node', ref: 'a', label: '戰鬥', x: 0, y: 0 }] });
    const first = await api('POST', `/map-nodes/${made.created.a}/child`);
    const again = await api('POST', `/map-nodes/${made.created.a}/child`);
    assert.equal(first.mapId, again.mapId);
    const child = await api('GET', `/system-maps/${first.mapId}`);
    assert.equal(child.name, '戰鬥');
    assert.deepEqual(child.parents, [{ mapId: map.id, name: '遊戲', nodeId: made.created.a }]);
    const parent = await api('GET', `/system-maps/${map.id}`);
    assert.equal(parent.nodes[0].childMapId, first.mapId);
    const summaries = (await api('GET', `/projects/${project}/system-maps`)).items;
    assert.equal(summaries.find((one: { id: string }) => one.id === first.mapId).parentMapId, map.id);
  });
});

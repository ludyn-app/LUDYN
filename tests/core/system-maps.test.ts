import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { arrange, NODE_HEIGHT, nodeWidth } from '../../src/shared/system-map-layout.ts';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// System maps over the real API, the member tool and SQLite; the layout with dagre in Node.

describe('auto-arrange with pinned nodes', () => {
  const nodes = Array.from({ length: 12 }, (_, index) => ({ id: `n${index}`, label: `系統 ${index}`, pinned: false, x: index * 10 as number | null, y: 0 as number | null }));
  const edges = nodes.slice(1).map((node, index) => ({ from: `n${Math.floor(index / 2)}`, to: node.id }));

  test('a pinned node does not move by a pixel, and no other node lands on it', () => {
    const pinned = nodes.map((node) => (node.id === 'n3' ? { ...node, pinned: true, x: 333, y: 77 } : node.id === 'n7' ? { ...node, pinned: true, x: -120, y: 410 } : node));
    const places = arrange(pinned, edges);
    assert.equal(places['n3'], undefined);
    assert.equal(places['n7'], undefined);
    const box = (x: number, y: number, label: string) => ({ x, y, width: nodeWidth(label), height: NODE_HEIGHT });
    const fixed = [box(333, 77, '系統 3'), box(-120, 410, '系統 7')];
    for (const [nodeId, place] of Object.entries(places)) {
      const mine = box(place.x, place.y, nodes.find((node) => node.id === nodeId)!.label);
      for (const other of fixed) assert.ok(!(mine.x < other.x + other.width && other.x < mine.x + mine.width && mine.y < other.y + other.height && other.y < mine.y + mine.height), `${nodeId} overlaps a pinned node`);
    }
  });

  test('speed: 50 nodes are arranged within 1 second', () => {
    const many = Array.from({ length: 50 }, (_, index) => ({ id: `m${index}`, label: `節點 ${index}`, pinned: false, x: null, y: null }));
    const links = many.slice(1).map((node, index) => ({ from: `m${Math.floor(index / 3)}`, to: node.id }));
    const started = performance.now();
    const places = arrange(many, links);
    assert.equal(Object.keys(places).length, 50);
    assert.ok(performance.now() - started < 1000, `${performance.now() - started} ms`);
  });
});

describe('system maps over HTTP', () => {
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
  const tool = async (body: unknown) => (await call(core, `/members/${member}/tools/amend_on_shelf`, { method: 'POST', body })).body;

  before(async () => {
    core = await startTestCore();
    folder = core.makeFolder('castle');
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'test');
    git('config', 'user.email', 'test@example.invalid');
    mkdirSync(path.join(folder, 'Assets', 'Economy'), { recursive: true });
    writeFileSync(path.join(folder, 'Assets', 'Economy', 'Shop.cs'), 'class Shop {}\n');
    git('add', '.');
    git('commit', '-q', '-m', 'shop');
    project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    member = await addMember(core, project, { roleId: 'engineer', name: '程式' });
  });
  after(() => core.stop());

  const newMap = async (name: string) => {
    const map = await api('POST', `/projects/${project}/system-maps`, { name });
    const made = await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'add_node', ref: 'a', label: '商店', paths: ['Assets/Economy/Shop.cs'], x: 0, y: 0 }, { op: 'add_node', ref: 'b', label: '金幣', x: 240, y: 0 }, { op: 'add_edge', from: 'a', to: 'b', label: '花費' }] });
    return { id: map.id as string, a: made.created.a as string, b: made.created.b as string, version: made.version as number };
  };

  test('a member’s change with coordinates is refused and the map does not change', async () => {
    const map = await newMap('經濟');
    const before = await api('GET', `/system-maps/${map.id}`);
    const refused = await tool({ ref: `system-map:${map.id}`, base_version: map.version, change: { ops: [{ op: 'add_node', label: '寶箱', x: 10, y: 10 }] }, why: 'x' });
    assert.equal(refused.ok, false);
    assert.match(JSON.stringify(refused.result), /coordinates_not_allowed|do not place nodes/);
    assert.deepEqual(await api('GET', `/system-maps/${map.id}`), before);
  });

  test('a member adds 2 nodes and 1 edge (they glow, placed beside a neighbour); reverting that change puts the map back', async () => {
    const map = await newMap('戰鬥');
    const before = await api('GET', `/system-maps/${map.id}`);
    const done = await tool({ ref: `system-map:${map.id}`, base_version: map.version, change: { ops: [{ op: 'add_node', ref: 'c', label: '暴擊', near: map.a }, { op: 'add_node', ref: 'd', label: '閃避' }, { op: 'add_edge', from: 'c', to: 'd', label: '互斥' }] }, why: '補上戰鬥數值' });
    assert.equal(done.result.result, 'in_force', JSON.stringify(done));
    const after = await api('GET', `/system-maps/${map.id}`);
    assert.equal(after.nodes.length, 4);
    const added = after.nodes.filter((node: { glow: boolean }) => node.glow);
    assert.equal(added.length, 2);
    assert.ok(added.every((node: { x: number | null }) => node.x !== null));
    assert.equal(after.edges.filter((edge: { glow: boolean }) => edge.glow).length, 1);
    const change = (await api('GET', `/system-maps/${map.id}/changes`)).items.find((item: { authorKind: string }) => item.authorKind === 'member');
    await api('POST', `/map-changes/${change.id}/revert`);
    const back = await api('GET', `/system-maps/${map.id}`);
    assert.deepEqual(back.nodes.map((node: { id: string }) => node.id).sort(), before.nodes.map((node: { id: string }) => node.id).sort());
    assert.deepEqual(back.edges, before.edges);
  });

  test('the file a node points to is deleted and committed → "path missing"', async () => {
    const map = await newMap('商店');
    assert.equal((await api('GET', `/system-maps/${map.id}`)).nodes.find((node: { id: string }) => node.id === map.a).pathMissing, false);
    rmSync(path.join(folder, 'Assets', 'Economy', 'Shop.cs'));
    git('commit', '-q', '-am', 'remove shop');
    assert.equal((await api('GET', `/system-maps/${map.id}`)).nodes.find((node: { id: string }) => node.id === map.a).pathMissing, true);
  });

  test('an old base_version is refused and the answer carries the latest version', async () => {
    const map = await newMap('關卡');
    await api('POST', `/system-maps/${map.id}/changes`, { ops: [{ op: 'update_node', id: map.b, label: '金幣（改）' }] });
    const stale = await tool({ ref: `system-map:${map.id}`, base_version: map.version, change: { ops: [{ op: 'update_node', id: map.a, label: '商店 2' }] }, why: 'x' });
    assert.equal(stale.result.result, 'version_moved');
    assert.equal(stale.result.latest_version, map.version + 1);
    assert.equal((await api('GET', `/system-maps/${map.id}`)).nodes.find((node: { id: string }) => node.id === map.a).label, '商店');
  });

  test('removing a node a person made is a proposal; the user decides; "make it a topic" makes a topic', async () => {
    const map = await newMap('UI');
    const proposal = await tool({ ref: `system-map:${map.id}`, base_version: map.version, change: { ops: [{ op: 'remove_node', id: map.a }] }, why: '過時' });
    assert.equal(proposal.result.result, 'proposed');
    assert.equal((await api('GET', `/system-maps/${map.id}`)).nodes.length, 2);
    await api('POST', `/map-proposals/${proposal.result.proposal}/settle`, { choice: 'keep' });
    assert.equal((await api('GET', `/system-maps/${map.id}`)).nodes.length, 2);
    const topic = await api('POST', `/map-nodes/${map.b}/make-topic`);
    assert.ok((await api('GET', `/projects/${project}/topics`)).items.some((item: { id: string; nameZh: string }) => item.id === topic.topicId && item.nameZh === '金幣'));
    assert.equal((await api('GET', `/system-maps/${map.id}`)).nodes.find((node: { id: string }) => node.id === map.b).topicId, topic.topicId);
  });
});

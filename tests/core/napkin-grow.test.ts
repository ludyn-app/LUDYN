import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { growProblem, NapkinGrows } from '../../src/core/knowledge/napkin-grow.ts';
import { addMember, call, makeFakeClis, startTestCore, until } from './helpers.ts';

// A system map grown from a napkin over the real API, with a stand-in CLI on the side seat (no real Claude Code or
// Codex, no quota): the seat reads the writing, never the members' notes that are not adopted; its answer is checked
// before it is shown; the map is made only when the person says.

const clis = makeFakeClis(['claude', 'codex']);
const element = (fields: Record<string, unknown>) => ({ angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, roughness: 1, opacity: 100, groupIds: [], seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, width: 100, height: 60, x: 0, y: 0, ...fields });
const box = (id: string) => element({ id, type: 'rectangle' });
const words = (id: string, text: string, containerId: string | null = null) => element({ id, type: 'text', text, originalText: text, containerId, fontSize: 20, fontFamily: 5, textAlign: 'center', verticalAlign: 'middle' });
const arrow = (id: string, from: string, to: string) => element({ id, type: 'arrow', points: [[0, 0], [100, 0]], startBinding: { elementId: from, focus: 0, gap: 1 }, endBinding: { elementId: to, focus: 0, gap: 1 } });
const scene = (...elements: unknown[]) => ({ type: 'excalidraw', version: 2, source: 'test', elements, appState: {}, files: {} });

describe('growProblem', () => {
  const node = (key: string, label = key) => ({ key, label, note: null });
  test('a map that can be made passes; each kind of wrong answer is named', () => {
    assert.equal(growProblem({ name: '回合', nodes: [node('a'), node('b')], edges: [{ from: 'a', to: 'b', kind: 'flow', sign: null }] }), null);
    assert.match(growProblem({ name: '', nodes: [node('a')], edges: [] })!, /name/);
    assert.match(growProblem({ name: 'x'.repeat(81), nodes: [node('a')], edges: [] })!, /name/);
    assert.match(growProblem({ name: 'm', nodes: [], edges: [] })!, /nodes/);
    assert.match(growProblem({ name: 'm', nodes: Array.from({ length: 41 }, (_, n) => node(`k${n}`)), edges: [] })!, /nodes/);
    assert.match(growProblem({ name: 'm', nodes: [node('a'), node('a')], edges: [] })!, /twice/);
    assert.match(growProblem({ name: 'm', nodes: [node('a', 'x'.repeat(81))], edges: [] })!, /label/);
    assert.match(growProblem({ name: 'm', nodes: [{ key: 'a', label: 'a', note: 'x'.repeat(1001) }], edges: [] })!, /note/);
    assert.match(growProblem({ name: 'm', nodes: [node('a')], edges: [{ from: 'a', to: 'nope', kind: 'flow', sign: null }] })!, /join/);
    assert.match(growProblem({ name: 'm', nodes: [node('a'), node('b')], edges: [{ from: 'a', to: 'b', kind: 'causes', sign: null }] })!, /kind/);
    assert.match(growProblem({ name: 'm', nodes: [node('a'), node('b')], edges: [{ from: 'a', to: 'b', kind: 'influence', sign: '±' }] })!, /sign/);
    assert.match(growProblem({ name: 'm', nodes: [node('a'), node('b')], edges: Array.from({ length: 81 }, () => ({ from: 'a', to: 'b', kind: 'flow', sign: null })) })!, /edges/);
  });
});

describe('what a member drew is checked', () => {
  test('a start refused for want of a project folder keeps nothing: the napkin can be tried again', () => {
    let folder: string | undefined;
    const grows = new NapkinGrows({
      run: () => new Promise(() => {}),
      napkin: () => ({ projectId: 'prj_x', title: '回合', texts: [], shapes: [], arrows: [] }),
      projectFolder: () => folder,
      makeMap: () => 'smp_x',
    });
    assert.throws(() => grows.start('npk_x', { cli: 'claude-code' }), (error: { code?: string }) => error.code === 'project_not_found');
    folder = 'C:/somewhere';
    assert.equal(grows.start('npk_x', { cli: 'claude-code' }).state, 'running', 'not already_growing');
  });
});

describe('a system map grown from a napkin', () => {
  test('when the map refuses the change, no map is left and the proposal can be tried again', async () => {
    const core = await startTestCore({ env: { ...clis.env } });
    try {
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('grow-refused') } })).body.id as string;
      const api = async (method: string, route: string, body?: unknown) => {
        const answer = await call(core, route, { method, body });
        assert.ok(answer.status < 400, `${method} ${route}: ${answer.status} ${JSON.stringify(answer.body)}`);
        return answer.body;
      };
      // Writing shaped like an access key: the seat's answer passes LUDYN's check of the answer, the map's own check refuses it.
      const keyShaped = `${'AK'}IA${'ABCDEFGH23456789'}`;
      const napkin = await api('POST', `/projects/${project}/napkins`, { title: '金鑰' });
      await api('PUT', `/napkins/${napkin.id}`, { base_revision: 0, scene: scene(box('k'), words('k-t', keyShaped, 'k')) });
      const started = await api('POST', `/napkins/${napkin.id}/grow`, { cli: 'claude-code' });
      const ready = await until(() => api('GET', `/napkin-grows/${started.id}`), (body) => body.state !== 'running', 'the proposal', 30_000);
      assert.equal(ready.state, 'ready', JSON.stringify(ready));
      for (const attempt of [1, 2]) {
        const refused = await call(core, `/napkin-grows/${started.id}/build`, { method: 'POST' });
        assert.equal(refused.body.code, 'looks_like_secret', `attempt ${attempt}`);
        assert.equal((await api('GET', `/projects/${project}/system-maps`)).items.length, 0, `no map left after attempt ${attempt}`);
      }
      assert.equal((await api('GET', `/napkin-grows/${started.id}`)).state, 'ready', 'still there to drop or try again');
    } finally {
      await core.stop();
    }
  });

  test('the seat reads the writing, not the notes; the answer is shown, made into a map by the person in one change, or dropped', async () => {
    const promptCopy = path.join(os.tmpdir(), `ludyn-grow-prompt-${process.pid}.txt`);
    const core = await startTestCore({ env: { ...clis.env, FAKECLI_PROMPT_COPY: promptCopy, FAKECLI_GROW_BAD_FIRST: '1' } });
    try {
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('grow') } })).body.id as string;
      const member = await addMember(core, project, { roleId: 'designer', name: '企劃' });
      const api = async (method: string, route: string, body?: unknown) => {
        const answer = await call(core, route, { method, body });
        assert.ok(answer.status < 400, `${method} ${route}: ${answer.status} ${JSON.stringify(answer.body)}`);
        return answer.body;
      };
      const napkin = await api('POST', `/projects/${project}/napkins`, { title: '回合' });
      await api('PUT', `/napkins/${napkin.id}`, { base_revision: 0, scene: scene(box('s'), words('s-t', '開始回合', 's'), box('p'), words('p-t', '出牌', 'p'), arrow('ar', 's', 'p')) });
      await call(core, `/members/${member}/tools/stick_note_on_napkin`, { method: 'POST', body: { ref: `napkin:${napkin.id}`, near_elements: ['p'], text: '還沒採納的祕密建議' } });
      assert.equal((await call(core, `/napkins/${napkin.id}/grow`, { method: 'POST', body: { cli: 'gemini' } })).status, 422);

      const started = await api('POST', `/napkins/${napkin.id}/grow`, { cli: 'claude-code' });
      assert.equal(started.state, 'running');
      const ready = await until(() => api('GET', `/napkin-grows/${started.id}`), (body) => body.state !== 'running', 'the proposal', 30_000);
      assert.equal(ready.state, 'ready', JSON.stringify(ready));
      // The stand-in's first answer used a key twice: LUDYN asked again, and the second one is what is shown.
      assert.ok(existsSync(promptCopy));
      const prompt = readFileSync(promptCopy, 'utf8');
      assert.match(prompt, /\[LUDYN\] Your previous answer/, 'asked again after the doubled key');
      assert.match(prompt, /開始回合/);
      assert.ok(!prompt.includes('還沒採納的祕密建議'), 'no note that is not adopted reaches the seat (BN-01)');
      assert.deepEqual(ready.grown.nodes.map((one: { label: string }) => one.label).sort(), ['出牌', '開始回合'].sort());
      assert.equal(ready.grown.edges.length, 1);
      assert.equal((await api('GET', `/projects/${project}/system-maps`)).items.length, 0, 'nothing made before the person says so');

      const built = await api('POST', `/napkin-grows/${started.id}/build`);
      const map = await api('GET', `/system-maps/${built.mapId}`);
      assert.equal(map.name, ready.grown.name);
      assert.deepEqual(map.nodes.map((one: { label: string }) => one.label).sort(), ['出牌', '開始回合'].sort());
      assert.equal(map.edges.length, 1);
      assert.ok(map.nodes.every((one: { x: number | null; createdBy: string }) => one.x !== null && one.createdBy === 'user'), 'arranged, made by the person');
      const changes = (await api('GET', `/system-maps/${built.mapId}/changes`)).items;
      assert.deepEqual(changes.map((one: { authorKind: string }) => one.authorKind), ['user'], 'one change, by the person');
      assert.equal((await call(core, `/napkin-grows/${started.id}/build`, { method: 'POST' })).body.code, 'grow_not_ready', 'made once');

      // "No thanks": dropped, gone.
      const again = await api('POST', `/napkins/${napkin.id}/grow`, { cli: 'codex' });
      await until(() => api('GET', `/napkin-grows/${again.id}`), (body) => body.state !== 'running', 'the second proposal', 30_000);
      await api('DELETE', `/napkin-grows/${again.id}`);
      assert.equal((await call(core, `/napkin-grows/${again.id}`, { method: 'GET' })).status, 404);
    } finally {
      await core.stop();
    }
  });
});

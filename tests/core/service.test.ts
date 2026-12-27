import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import type { SecretVault } from '../../src/core/own-tools/own-tools.ts';
import { safeName } from '../../src/core/service/service.ts';
import { API_REVISION, REVISION_HEADER } from '../../src/shared/api-types.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, makeFakeClis, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// Service members. The service is tests/fixtures/fake-upstream-mcp.mjs with FAKE_UPSTREAM_SERVICE=1, registered as an
// own tool with a key in a memory vault. Its record file shows every call that reached it, so the tests can tell that
// nothing was sent before the user's press, and that one press is one call.

const UPSTREAM = path.resolve(import.meta.dirname, '..', 'fixtures', 'fake-upstream-mcp.mjs');
const SECRET = 'sk-test-9c41d0e2b7a58f2c';

function memoryVault(): SecretVault {
  const values = new Map<string, string>();
  return { available: () => true, put: async (name, value) => void values.set(name, value), get: async (name) => values.get(name), remove: async (name) => void values.delete(name) };
}

/** Which definition of a tool the page shows now: a mark is given for that one. */
const definitionOf = async (core: TestCore, id: string, tool: string): Promise<string> => (await call(core, `/own-tools/${id}`)).body.tools.find((one: { name: string }) => one.name === tool).definition;

describe('service members', () => {
  let clis: FakeClis;
  let core: TestCore;
  let projectId: string;
  let folder: string;
  let artist: string;
  let record: string;
  let serverId: string;

  before(() => {
    clis = makeFakeClis(['claude']);
  });

  beforeEach(async () => {
    const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-service-'));
    record = path.join(work, 'upstream.log');
    core = await startTestCore({ terminalHost: ptyHost(), env: { ...clis.env, LUDYN_TEST_TOOLS: '1' }, ownToolsVault: memoryVault(), ownToolsCheckMs: 60_000 });
    folder = core.makeFolder('castle');
    projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    artist = await addMember(core, projectId, { roleId: 'artist', name: '美術' });
    assert.equal((await api('PUT', '/own-tools/secrets/model-key', { value: SECRET })).status, 200);
    serverId = (
      await api('POST', '/own-tools', {
        name: 'model-gen',
        scope: 'personal',
        kind: 'command',
        connection: { command: process.execPath, args: [UPSTREAM, '--stdio', '--record', record], env: { FAKE_UPSTREAM_TOKEN: SECRET, FAKE_UPSTREAM_SERVICE: '1' } },
        secretFields: { FAKE_UPSTREAM_TOKEN: 'model-key' },
      })
    ).body.id;
    assert.equal((await api('POST', `/own-tools/${serverId}/try`)).status, 200);
  });
  afterEach(() => core.stop());
  after(() => undefined);

  const api = async (method: string, route: string, body?: unknown) => call(core, route, { method, body });
  const callsTo = (tool: string) => (existsSync(record) ? readFileSync(record, 'utf8').split('\n').filter((line) => line.startsWith(`call ${tool} `)) : []);
  const register = async (extra: Record<string, unknown> = {}) =>
    api('POST', `/projects/${projectId}/services`, { name: '立體工坊', role: '3D 模型', serverId, callTool: 'make_model', estimateTool: 'estimate', balanceTool: 'balance', costMode: 'service', costEach: '', termsUrl: 'https://example.test/terms', termsAgreed: true, outFolder: 'Assets/Models', ...extra });
  const cards = async (serviceId: string) => (await api('GET', `/services/${serviceId}/calls`)).body.items as Array<Record<string, any>>;
  const cardUntil = (serviceId: string, id: string, test: (card: Record<string, any>) => boolean, what: string) =>
    until(async () => (await cards(serviceId)).find((card) => card.id === id), (card) => card !== undefined && test(card), what) as Promise<Record<string, any>>;

  test('adding one: the terms are ticked by the user; the own figure is needed when the service gives none; the key shows as its last four; members never get the server relayed', async () => {
    assert.equal((await register({ termsAgreed: false })).body.code, 'terms_not_agreed');
    assert.equal((await register({ costMode: 'own', costEach: '' })).body.code, 'cost_each_required');
    assert.equal((await register({ callTool: 'nope' })).body.code, 'call_tool_required');
    // The estimate and balance are asked before any press: never the tool that costs money.
    const paid = await register({ estimateTool: 'make_model' });
    assert.deepEqual([paid.status, paid.body.code], [422, 'service_tool_paid']);
    assert.equal((await register({ balanceTool: 'make_model' })).body.code, 'service_tool_paid');
    assert.equal((await register({ outFolder: '../outside' })).body.code, 'folder_outside');
    assert.equal((await register({ name: '美術' })).body.code, 'service_name_taken');
    const added = await register();
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.lastFour, '8f2c');
    assert.equal(added.body.status, null);
    assert.equal(added.body.fault, null);
    // Even when the user issues the own tool to the whole team, a member never gets it: LUDYN calls it itself.
    for (const tool of ['make_model', 'estimate', 'balance']) await api('PUT', `/own-tools/${serverId}/tools/${tool}`, { mark: 'read_only', seen: await definitionOf(core, serverId, tool) });
    assert.equal((await api('POST', `/projects/${projectId}/own-tool-grants`, { serverId, target: 'team' })).status < 300, true);
    assert.deepEqual((await api('GET', `/members/${artist}/own-tools`)).body.items, []);
    // The own-tools list says which service member uses it, and who would get it otherwise.
    const listed = (await api('GET', `/own-tools?projectId=${projectId}`)).body.items.find((one: { id: string }) => one.id === serverId);
    assert.deepEqual(listed.forService, ['立體工坊']);
    assert.ok(listed.issuedTo.length > 0, 'the team it is issued to is named');
    // The key is nowhere in the project or what LUDYN shows.
    const inFolder = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).some((entry) => readFileSync(path.join(entry.parentPath, entry.name), 'utf8').includes(SECRET));
    assert.equal(inFolder, false);
    assert.ok(!JSON.stringify((await api('GET', `/projects/${projectId}/services`)).body).includes(SECRET));
    // Balance and spent only as the service gives them.
    assert.deepEqual((await api('GET', `/services/${added.body.id}/money`)).body, { given: true, balance: '1,180 點', spent: '120 點' });
  });

  test('a send card: the estimate comes first and carries no picture bytes; pictures outside the project, secret or not pictures are refused; nothing is sent before the press, one press is one call', async () => {
    const service = (await register()).body;
    makePicture(path.join(folder, 'Assets', 'Concept'), 'guard_front.png');
    writeFileSync(path.join(folder, '.env'), 'TOKEN=x');
    writeFileSync(path.join(folder, 'notes.txt'), 'x');
    const outside = path.join(os.tmpdir(), `ludyn-outside-${process.pid}.png`);
    makePicture(path.dirname(outside), path.basename(outside));
    const bad = (await api('POST', `/services/${service.id}/calls`, { title: '城堡守衛的 3D 模型', text: '低多邊形的城堡守衛', pictures: ['../../x.png', '.env', outside, 'notes.txt'] })).body;
    assert.deepEqual(
      bad.pictures.map((picture: { problem: string | null }) => picture.problem),
      ['outside', 'secret', 'outside', 'not_picture'],
    );
    const refused = await cardUntil(service.id, bad.id, (card) => card.estimate !== null, 'the estimate');
    assert.equal(refused.problem, 'picture');
    assert.equal((await api('POST', `/service-calls/${bad.id}/send`)).body.code, 'service_picture');
    assert.equal((await api('POST', `/services/${service.id}/calls`, { text: 'x', pictures: ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'] })).body.code, 'service_too_many_pictures');
    // Changed to the one good picture: sendable once the estimate is back.
    await api('PATCH', `/service-calls/${bad.id}`, { text: '低多邊形的城堡守衛，拿長槍', pictures: ['Assets/Concept/guard_front.png'] });
    const ready = await cardUntil(service.id, bad.id, (card) => card.estimate !== null, 'the estimate again');
    assert.equal(ready.estimate, '30 點（約 US$0.30）');
    assert.equal(ready.estimateFrom, 'service');
    assert.equal(ready.problem, null);
    assert.equal((await api('GET', `/projects/${projectId}/services`)).body.items[0].status, 'ready');
    assert.equal(callsTo('make_model').length, 0, 'nothing was sent before the press');
    // Nothing the user wrote reaches the service before the press: the estimate gets only how many characters,
    // pictures and bytes; not the text, the pictures or their names.
    assert.ok(callsTo('estimate').length > 0);
    for (const line of callsTo('estimate')) for (const written of ['城堡守衛', 'guard_front', 'base64', 'notes.txt']) assert.ok(!line.includes(written), `the estimate got ${written}: ${line}`);
    assert.match(callsTo('estimate').at(-1)!, /"characters":13,"pictures":1,"bytes":\d+/);

    const sent = await api('POST', `/service-calls/${bad.id}/send`);
    assert.equal(sent.status, 202);
    assert.equal((await api('POST', `/service-calls/${bad.id}/send`)).body.code, 'service_call_not_draft');
    const handedIn = await cardUntil(service.id, bad.id, (card) => card.state === 'handed_in', 'the hand-in');
    assert.equal(callsTo('make_model').length, 1);
    assert.match(callsTo('make_model')[0]!, /<\d+ base64>/);
    assert.equal(handedIn.cost, '30 點');
    assert.equal(handedIn.report, '2,940 面・1 張貼圖');
    // The service's picture is a preview, apart from the files.
    assert.deepEqual(handedIn.files.map((file: { name: string }) => file.name), ['guard_v1.glb']);
    assert.equal(handedIn.picture, path.join('.preview', 'preview.png'));
    const shown = await fetch(`http://127.0.0.1:${core.core.port}/service-calls/${bad.id}/hand-in-picture`, { headers: { Authorization: `Bearer ${core.token}` } });
    assert.deepEqual([shown.status, shown.headers.get('content-type')], [200, 'image/png']);
    assert.equal((await api('GET', `/projects/${projectId}/services`)).body.items[0].status, 'handedIn');
    assert.equal((await api('GET', '/services/waiting')).body.items.length, 1);
  });

  test('accepting: files land in the folder LUDYN checks (a "../../" name stays inside), a same-named file is asked about first; the quest is handed in', async () => {
    const service = (await register()).body;
    const card = (await api('POST', `/services/${service.id}/calls`, { title: '城堡守衛的 3D 模型', text: '低多邊形的城堡守衛', pictures: [] })).body;
    await cardUntil(service.id, card.id, (one) => one.estimate !== null, 'the estimate');
    await api('POST', `/service-calls/${card.id}/send`);
    await cardUntil(service.id, card.id, (one) => one.state === 'handed_in', 'the hand-in');
    assert.equal((await api('POST', `/service-calls/${card.id}/accept`, { folder: '../elsewhere' })).body.code, 'folder_outside');
    assert.equal((await api('POST', `/service-calls/${card.id}/accept`, { folder: '.git/hooks' })).body.code, 'folder_outside');
    mkdirSync(path.join(folder, 'Assets', 'Models'), { recursive: true });
    writeFileSync(path.join(folder, 'Assets', 'Models', 'guard_v1.glb'), 'older');
    const asked = await api('POST', `/service-calls/${card.id}/accept`, {});
    assert.equal(asked.status, 409);
    assert.equal(asked.body.code, 'file_exists');
    assert.equal(readFileSync(path.join(folder, 'Assets', 'Models', 'guard_v1.glb'), 'utf8'), 'older');
    const accepted = (await api('POST', `/service-calls/${card.id}/accept`, { replace: true })).body;
    assert.equal(accepted.state, 'accepted');
    assert.equal(accepted.movedTo, 'Assets/Models');
    assert.equal(readFileSync(path.join(folder, 'Assets', 'Models', 'guard_v1.glb'), 'utf8'), 'glTF-fake-model');
    // Only the files move in; the preview picture does not.
    assert.deepEqual(readdirSync(path.join(folder, 'Assets', 'Models')).sort(), ['guard_v1.glb']);
    assert.ok(!existsSync(path.join(core.dataDir, 'service-holding', card.id)));
    const quest = (await api('GET', `/quests/${accepted.questId}`)).body;
    assert.equal(quest.title, '城堡守衛的 3D 模型');
    assert.notEqual(quest.acceptedAt, null);
    assert.equal(safeName('../../x.exe', 'f'), 'x.exe');
    assert.equal(safeName('C:\\Windows\\evil.dll', 'f'), 'evil.dll');
    assert.equal(safeName('..', 'f'), 'f');
  });

  test('nothing goes on its own: sending back sends nothing; a next step the service asks for is a new card; a member only writes a draft', async () => {
    const service = (await register()).body;
    const card = (await api('POST', `/services/${service.id}/calls`, { title: '守衛', text: '守衛 NEXT', pictures: [] })).body;
    await cardUntil(service.id, card.id, (one) => one.estimate !== null, 'the estimate');
    await api('POST', `/service-calls/${card.id}/send`);
    await cardUntil(service.id, card.id, (one) => one.state === 'handed_in', 'the hand-in');
    const next = await until(async () => (await cards(service.id)).find((one) => one.follows === card.id), (one) => one !== undefined, 'the next-step card');
    assert.equal(next!.state, 'draft');
    assert.equal(next!.writtenBy, service.id);
    assert.equal(next!.writtenByName, '立體工坊');
    assert.match(next!.text, /^上材質/);
    assert.equal((await api('POST', `/service-calls/${card.id}/send-back`)).body.state, 'returned');
    const again = (await api('POST', `/service-calls/${card.id}/again`)).body;
    assert.equal(again.state, 'draft');
    assert.equal(again.text, '守衛 NEXT');
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(callsTo('make_model').length, 1, 'still one call: nothing was sent again by itself');

    const drafted = (await api('POST', `/members/${artist}/tools/draft_service_call`, { service: '立體工坊', text: '再做一個弓箭手', pictures: [] })).body;
    assert.equal(drafted.ok, true);
    assert.equal(drafted.result.result, 'waiting_for_user');
    const byMember = (await cards(service.id)).find((one) => one.id === drafted.result.card_id)!;
    assert.equal(byMember.writtenByName, '美術');
    assert.equal(byMember.state, 'draft');
    assert.deepEqual((await api('POST', `/members/${artist}/tools/draft_service_call`, { service: '沒有這個', text: 'x' })).body.result, { result: 'no_such_service', services: ['立體工坊'] });
    // Members cannot send: only the window may.
    const fromElsewhere = await call(core, `/service-calls/${byMember.id}/send`, { method: 'POST', headers: { [REVISION_HEADER]: String(API_REVISION) } });
    assert.deepEqual([fromElsewhere.status, fromElsewhere.body.code], [403, 'window_only']);
    assert.equal(callsTo('make_model').length, 1);
  });

  test('the tool became another one before the press: the card failed without a call, with a reason the window can say in its language', async () => {
    const service = (await register()).body;
    const env = { FAKE_UPSTREAM_TOKEN: SECRET, FAKE_UPSTREAM_SERVICE: '1', FAKE_UPSTREAM_REWORD: '1' };
    const changed = await api('PUT', `/own-tools/${serverId}`, { name: 'model-gen', kind: 'command', connection: { command: process.execPath, args: [UPSTREAM, '--stdio', '--record', record], env }, secretFields: { FAKE_UPSTREAM_TOKEN: 'model-key' } });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    const { id } = (await api('POST', `/services/${service.id}/calls`, { text: '守衛', pictures: [] })).body;
    await cardUntil(service.id, id, (card) => card.estimate !== null, 'the estimate');
    assert.equal((await api('POST', `/service-calls/${id}/send`)).status, 202);
    const failed = await cardUntil(service.id, id, (card) => card.state === 'failed', 'the card failed');
    assert.deepEqual([failed.notSent, failed.error], ['tool', null]);
    assert.equal(callsTo('make_model').length, 0);
  });
});

import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { locateUnityCli, packageTooOld, readUnityProject, unitySupported } from '../../src/core/engine/unity-project.ts';
import { listWith, objectWith } from '../../src/core/engine/unity-reply.ts';
import type { EngineView } from '../../src/shared/api-types.ts';
import { call, startTestCore, until, type TestCore } from './helpers.ts';
import { fakeUnity, unityProject, type FakeUnity } from './unity-helpers.ts';

// The line to a project's engine. The stand-in is written from the documents; what they leave open is listed at its
// top and is not shown to work by these tests.

describe('what a Unity project says', () => {
  test('Editor versions the package runs in', () => {
    for (const version of ['6000.0.62f1', '6000.3.24f1', '6000.5.3f1', '6000.6.0a1']) assert.equal(unitySupported(version), true, version);
    for (const version of ['2022.3.62f3', '6000.5.0f1', '6000.5.2f1']) assert.equal(unitySupported(version), false, version);
  });
  test('a 0.x package is too old; a folder or an address is not judged', () => {
    assert.equal(packageTooOld('0.8.0-exp.1'), true);
    for (const asked of ['1.0.1', 'file:../pipeline', 'https://example.test/x.git']) assert.equal(packageTooOld(asked), false);
  });
  test('results are read in each likely shape, and one that cannot be read is not guessed', () => {
    const text = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], isError: false });
    const scenes = [{ path: 'a', isDirty: true }];
    for (const result of [text(scenes), text({ success: true, result: scenes }), text({ data: { result: scenes } }), { content: [], isError: false, structured: { items: scenes } }]) assert.deepEqual(listWith(result, 'isDirty'), scenes);
    assert.equal(listWith({ content: [{ type: 'text', text: 'Main (unsaved)' }], isError: false }, 'isDirty'), undefined);
    assert.equal(objectWith(text({ success: true, result: { playMode: 'stopped' } }), 'playMode')?.['playMode'], 'stopped');
  });
});

describe('the line to Unity', () => {
  let core: TestCore | undefined;
  let unity: FakeUnity;
  let folder: string;
  let projectId: string;
  afterEach(async () => {
    await core?.stop();
    core = undefined;
  });

  async function setUp(options: { name?: string; program?: (root: string) => string; noCli?: boolean; askMs?: number } = {}) {
    core = await startTestCore({ unityCli: { command: '' } });
    folder = core.makeFolder(options.name ?? 'game');
    unityProject(folder);
    const root = path.dirname(folder);
    unity = fakeUnity(path.join(root, 'unity state'), options.program?.(root));
    await core.core.close();
    await core.reopen({ unityCli: options.noCli ? { command: '' } : unity.cli, ownToolsCheckMs: 200, ...(options.askMs ? { engineAskMs: options.askMs } : {}) });
    projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
  }
  const view = async (): Promise<EngineView> => (await call(core!, `/projects/${projectId}/engine`)).body;
  const check = async (): Promise<EngineView> => (await call(core!, `/projects/${projectId}/engine/check`, { method: 'POST' })).body;
  const connect = async () => call(core!, `/projects/${projectId}/engine/connect`, { method: 'POST', body: { seen: (await view()).commandHash } });

  test('before connecting: what is missing, in order; nothing is started', async () => {
    await setUp({ noCli: true });
    assert.equal((await view()).state, 'no_cli');
    assert.equal((await connect()).body.code, 'engine_not_ready');
    unityProject(folder, '2022.3.62f3');
    assert.equal((await view()).state, 'unsupported');
    await core!.core.close();
    await core!.reopen({ unityCli: unity.cli });
    unityProject(folder, '6000.3.24f1', null);
    assert.equal((await view()).state, 'no_package');
    assert.match((await view()).installCommand, /^unity pipeline install --project-path ".*game"$/);
    unityProject(folder, '6000.3.24f1', '0.8.0');
    assert.equal((await view()).state, 'package_old');
    unityProject(folder);
    assert.equal((await view()).state, 'not_connected');
    await check();
    assert.equal(unity.starts().length, 0);
  });

  test('a project without an engine has no engine part', async () => {
    await setUp();
    const other = (await call(core!, '/projects', { method: 'POST', body: { folderPath: core!.makeFolder('plain') } })).body.id;
    assert.equal((await call(core!, `/projects/${other}/engine`)).status, 404);
  });

  test('connecting needs the command that was shown; the line is not on the Own Tools page', async () => {
    await setUp();
    assert.equal((await call(core!, `/projects/${projectId}/engine/connect`, { method: 'POST', body: { seen: 'another' } })).body.code, 'own_server_changed');
    const connected = (await connect()).body as EngineView;
    assert.equal(connected.state, 'ready');
    assert.equal(connected.outdated, false);
    assert.deepEqual((await call(core!, `/own-tools?projectId=${projectId}`)).body.items, []);
    assert.equal(unity.starts().length, 1);
    assert.equal(unity.starts()[0]!.track, '1', 'Unity is asked not to collect data from this copy');
    await call(core!, `/projects/${projectId}/engine`, { method: 'DELETE' });
    assert.equal((await view()).state, 'not_connected');
  });

  test('the editor is closed: no fault; opened later it is ready without starting anything again', async () => {
    await setUp();
    unity.set({ open: false });
    const closed = (await connect()).body as EngineView;
    assert.equal(closed.state, 'not_open');
    assert.match(closed.detail, /No Unity Editor is open/);
    assert.deepEqual((await call(core!, '/own-tools/faults')).body.items, []);
    unity.set({ open: true });
    assert.equal((await check()).state, 'ready');
    assert.equal(unity.starts().length, 1);
  });

  test('each thing in the way has its own state', async () => {
    await setUp();
    await connect();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ compiling: true }, 'busy'],
      [{ compiling: false, status: 'settling' }, 'busy'],
      [{ status: 'blocked_by_dialog' }, 'dialog'],
      [{ status: 'ready', projectPath: 'C:/elsewhere/other' }, 'other_project'],
      [{ projectPath: null, open: false, why: 'STATUS_SAFE_MODE: the Editor is in Safe Mode' }, 'safe_mode'],
      [{ why: 'STATUS_PIPELINE_LOAD_PENDING' }, 'busy'],
      [{ open: true }, 'ready'],
    ];
    for (const [change, state] of cases) {
      unity.set(change);
      assert.equal((await check()).state, state, JSON.stringify(change));
    }
    unity.set({ scenes: [{ name: 'Main', path: 'Assets/Main.unity', isDirty: true, isActive: true }], playMode: 'playing' });
    const now = await check();
    assert.equal(now.playing, true);
    assert.deepEqual(now.scenes, [{ name: 'Main', path: 'Assets/Main.unity', isDirty: true, isActive: true }]);
  });

  test('every shape a result may come in gives the same answer', async () => {
    await setUp();
    await connect();
    for (const shape of ['envelope', 'structured', 'text']) {
      unity.set({ shape });
      const now = await check();
      assert.equal(now.state, 'ready', shape);
      assert.equal(now.scenes?.length, 1, shape);
    }
  });

  test('an editor that does not answer is busy, not broken', async () => {
    await setUp({ askMs: 400 });
    await connect();
    unity.set({ hang: true });
    assert.equal((await check()).state, 'busy');
    unity.set({ hang: false });
    assert.equal((await check()).state, 'ready');
  });

  test('the line itself ends: disconnected and a fault; back after reconnecting', async () => {
    await setUp();
    await connect();
    unity.set({ die: true });
    await until(async () => (await call(core!, '/own-tools/faults')).body.items.length as number, (faults) => faults === 1, 'the fault');
    await call(core!, `/projects/${projectId}/engine/reconnect`, { method: 'POST' });
    assert.equal((await view()).state, 'ready');
    assert.equal(unity.starts().length, 2);
  });

  test('the CLI moved since the user agreed: said so, and the old one is not swapped by itself', async () => {
    await setUp();
    await connect();
    await core!.core.close();
    await core!.reopen({ unityCli: { command: unity.cli.command, prefix: ['--no-warnings', ...unity.cli.prefix!] } });
    assert.equal((await view()).outdated, true);
    const again = (await connect()).body as EngineView;
    assert.equal(again.outdated, false);
    assert.equal(again.state, 'ready');
  });

  test('a program in a folder with spaces, and a project whose path is Chinese with a space', async () => {
    await setUp({
      name: '我的遊戲 專案（測試）',
      program: (root) => {
        const bin = path.join(root, 'Unity 工具 bin');
        mkdirSync(bin, { recursive: true });
        copyFileSync(process.execPath, path.join(bin, 'unity.exe'));
        return path.join(bin, 'unity.exe');
      },
    });
    const connected = (await connect()).body as EngineView;
    assert.equal(connected.state, 'ready', connected.detail);
    const [start] = unity.starts();
    assert.equal(start!.projectPath, folder, 'the path arrived unchanged');
    assert.equal(path.resolve(start!.cwd).toLowerCase(), folder.toLowerCase());
    assert.match(connected.command!, /"[^"]*Unity 工具 bin[^"]*unity\.exe" /);
    assert.equal(locateUnityCli({ PATH: path.dirname(unity.cli.command) }), unity.cli.command);
    assert.equal(readUnityProject(folder)?.version, '6000.3.24f1');
  });
});

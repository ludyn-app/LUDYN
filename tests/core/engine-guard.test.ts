import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import type { EngineView } from '../../src/shared/api-types.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore } from './helpers.ts';
import { fakeUnity, unityProject } from './unity-helpers.ts';

// The opening brief and the hook before acting: through a real core with stand-in CLIs. Whether each real CLI obeys the
// hook is the hands-on check of the hook itself.

const clis = makeFakeClis(['claude', 'codex']);

describe('going around the line to Unity', () => {
  after(() => undefined);

  test('the brief goes to those who have the engine only; the hook stops unity commands, and hand edits while someone has the editor', async () => {
    const core = await startTestCore({ unityCli: { command: '' } });
    const terminals: Array<{ close(): Promise<void> | void }> = [];
    try {
      const folder = core.makeFolder('game');
      const plainFolder = core.makeFolder('plain');
      unityProject(folder);
      const unity = fakeUnity(path.join(path.dirname(folder), 'unity'));
      await core.core.close();
      await core.reopen({ terminalHost: ptyHost(), env: { ...clis.env, LUDYN_TEST_TOOLS: '1' }, unityCli: unity.cli, engineWatchMs: 60_000 });
      const api = async (method: string, route: string, body?: unknown) => (await call(core, route, { method, body })).body;
      const projectId = (await api('POST', '/projects', { folderPath: folder })).id;
      const plainId = (await api('POST', '/projects', { folderPath: plainFolder })).id;
      const seen = ((await api('GET', `/projects/${projectId}/engine`)) as EngineView).commandHash;
      assert.equal((await api('POST', `/projects/${projectId}/engine/connect`, { seen })).state, 'ready');
      await api('PUT', `/projects/${projectId}/engine/roles`, { roles: ['engineer'] });

      const start = async (where: string, roleId: string, name: string) => {
        const memberId = await addMember(core, where, { roleId, name });
        const session = await api('POST', `/members/${memberId}/sessions`, {});
        const terminal = await openTerminal(core, session.id);
        terminals.push(terminal);
        await terminal.waitFor('READY');
        const record = clis.records('claude').find((one) => one.env['LUDYN_SESSION_ID'] === session.id)!;
        const token = record.env['LUDYN_SIGNAL_TOKEN']!;
        const hook = async (body: Record<string, unknown>) => (await call(core, `/sessions/${session.id}/lesson-guard`, { method: 'POST', token, body: { hook_event_name: 'PreToolUse', ...body } })).body;
        return {
          memberId,
          told: readFileSync(record.args[record.args.indexOf('--append-system-prompt-file') + 1]!, 'utf8'),
          run: (command: string, tool = 'Bash') => hook({ tool_name: tool, tool_input: { command }, cwd: where === projectId ? folder : plainFolder }),
          edit: (file: string) => hook({ tool_name: 'Edit', tool_input: { file_path: path.join(where === projectId ? folder : plainFolder, file) } }),
          hook,
        };
      };
      const mist = await start(projectId, 'engineer', '霧荊');
      const artist = await start(projectId, 'artist', '美術');
      const plain = await start(plainId, 'engineer', '平常');
      const no = (answer: any) => answer.hookSpecificOutput?.permissionDecision === 'deny';

      assert.match(mist.told, /engine_take/);
      for (const other of [artist, plain]) assert.doesNotMatch(other.told, /engine_take|engine_shot/);

      for (const command of ['unity command scene save', 'unity mcp', 'cd x && unity run . -- -quit', 'bash -c "unity close"']) assert.ok(no(await mist.run(command)), command);
      assert.ok(no(await mist.run('unity.exe command scene save', 'PowerShell')));
      assert.ok(no(await mist.run('unity command scene save')), 'sending it again does not let it through');
      assert.ok(no(await artist.run('unity command scene save')), 'also a member without the engine');
      for (const command of ['unity status', 'unity test .', 'git status', 'echo unity command']) assert.deepEqual(await mist.run(command), {}, command);
      assert.deepEqual(await plain.run('unity command scene save'), {}, 'a project without an engine is as before');

      assert.deepEqual(await mist.edit('Assets/Main.unity'), {}, 'nobody has the editor');
      await api('POST', `/members/${mist.memberId}/tools/quest_open`, { title: '方塊' });
      assert.equal((await api('POST', `/members/${mist.memberId}/tools/engine_take`, {})).result.result, 'yours');
      for (const file of ['Assets/Main.unity', 'Assets/Deep/Cube.prefab', 'ProjectSettings/TagManager.asset']) assert.ok(no(await artist.edit(file)), file);
      assert.deepEqual(await artist.edit('Assets/Move.cs'), {});
      assert.deepEqual(await plain.edit('Assets/Main.unity'), {});
      // The same question in the shape of Antigravity CLI and of Codex's patches.
      assert.equal((await artist.hook({ toolCall: { name: 'write_file', args: { Path: path.join(folder, 'Assets/Main.unity') } } })).decision, 'deny');
      assert.ok(no(await artist.hook({ tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: Assets/Main.unity\n' }, cwd: folder })));
      await api('POST', `/members/${mist.memberId}/tools/engine_give_back`, {});
      assert.deepEqual(await artist.edit('Assets/Main.unity'), {}, 'given back');
    } finally {
      for (const terminal of terminals) await terminal.close();
      await core.stop();
    }
  });
});

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { EngineView } from '../../src/shared/api-types.ts';
import { call, startTestCore } from './helpers.ts';
import { fakeUnity, unityProject } from './unity-helpers.ts';

// Stand-ins for what is outside LUDYN (the market's sources, robots.txt, the Unity CLI) are handed to core by main, which
// takes them from the environment only in a development build (scripts/check-formal-build.mjs checks a formal one).

test('core itself reads no stand-in from the environment', () => {
  const core = path.join(import.meta.dirname, '..', '..', 'src', 'core');
  const reading = readdirSync(core, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .filter((name) => /\[['"]LUDYN_\w+_FIXTURE['"]\]|env\.LUDYN_\w+_FIXTURE/.test(readFileSync(path.join(core, name), 'utf8')));
  assert.deepEqual(reading, []);
});

test('a program named in LUDYN_UNITY_FIXTURE is not taken for the Unity CLI, and neither is the installed one under the test tools', async () => {
  const core = await startTestCore({ unityCli: { command: '' } });
  try {
    const folder = core.makeFolder('game');
    unityProject(folder);
    const unity = fakeUnity(path.join(path.dirname(folder), 'unity state'));
    await core.core.close();
    await core.reopen({ unityCli: undefined, env: { ...process.env, LUDYN_TEST_TOOLS: '1', LUDYN_UNITY_FIXTURE: JSON.stringify(unity.cli) } });
    const { id } = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body;
    assert.equal(((await call(core, `/projects/${id}/engine`)).body as EngineView).state, 'no_cli');
  } finally {
    await core.stop();
  }
});

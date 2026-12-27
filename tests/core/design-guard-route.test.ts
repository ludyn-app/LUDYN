import assert from 'node:assert/strict';
import { readdirSync, readFileSync, renameSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { OTHER } from '../../src/core/design/say.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, type FakeClis, type TestCore } from './helpers.ts';

// The design doc guard wired through a real core and a stand-in Claude Code. No real CLI runs; the real Claude
// Code run is a hands-on check.

let clis: FakeClis;
let core: TestCore;
before(async () => {
  clis = makeFakeClis(['claude']);
  core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
});
after(async () => {
  await core.stop();
});

test('Claude Code gets the hook in its settings; the route denies a write into the folder and lets others go', async () => {
  const folder = core.makeFolder('game');
  const projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
  assert.equal((await call(core, `/projects/${projectId}/design-doc`, { method: 'POST', body: { inProject: true, title: '書', chapters: [{ title: '核心循環' }] } })).status, 201);
  const member = await addMember(core, projectId, { roleId: 'designer', name: '企劃' });
  const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
  const terminal = await openTerminal(core, session.id);
  await terminal.waitFor('READY');
  try {
    const args = clis.record('claude').args;
    const settings = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1]!, 'utf8'));
    const guard = settings.hooks.PreToolUse.find((group: { matcher?: string }) => group.matcher === 'Edit|Write|MultiEdit|NotebookEdit');
    assert.ok(guard, 'the hook is in the settings Claude Code is started with');
    assert.match(guard.hooks[0].url, new RegExp(`/sessions/${session.id}/design-guard$`));

    const ask = (body: unknown) => call(core, `/sessions/${session.id}/design-guard`, { method: 'POST', body });
    const denied = await ask({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(folder, 'design-doc', '新的一章.md'), content: 'x' }, cwd: folder });
    assert.equal(denied.status, 200);
    assert.equal(denied.body.hookSpecificOutput.permissionDecision, 'deny');
    assert.ok([OTHER.hookDeny['zh-TW'], OTHER.hookDeny.en].includes(denied.body.hookSpecificOutput.permissionDecisionReason));
    const allowed = await ask({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(folder, 'src', 'main.ts') }, cwd: folder });
    assert.deepEqual(allowed.body, {});
    assert.deepEqual((await call(core, '/sessions/ses_nosuch/design-guard', { method: 'POST', body: { tool_name: 'Write', tool_input: { file_path: path.join(folder, 'design-doc', 'x.md') } } })).body, {}, 'an unknown session: nothing decided');

    // The folder replaced by a junction out of the project. The guard answers (nothing to guard, no error), and the
    // overview refuses to read it.
    const outside = core.makeFolder('outside-the-project');
    renameSync(path.join(folder, 'design-doc'), path.join(folder, 'design-doc-moved'));
    symlinkSync(outside, path.join(folder, 'design-doc'), 'junction');
    const afterSwap = await ask({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(folder, 'design-doc', 'x.md') }, cwd: folder });
    assert.equal(afterSwap.status, 200);
    assert.deepEqual(afterSwap.body, {});
    const overview = await call(core, `/projects/${projectId}/design-doc`);
    assert.equal(overview.body.code, 'invalid_folder');
    assert.deepEqual(readdirSync(outside), [], 'nothing made outside');
  } finally {
    await terminal.close();
  }
});

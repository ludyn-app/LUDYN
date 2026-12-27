import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, test } from 'node:test';
import { addMember, call, makeFakeClis, memberOf, openTerminal, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// A running conversation keeps the opening brief it started with. LUDYN notices when the brief
// it would give now is different and says so in the pane; it never types anything into the
// member's terminal. Stand-in CLIs only (no real Claude Code or Codex).

describe('an opening brief that changed after the conversation started', () => {
  let clis: FakeClis;
  let core: TestCore;
  let projectId: string;

  before(() => {
    clis = makeFakeClis(['claude', 'codex']);
  });

  beforeEach(async () => {
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env, briefCheckMs: 300 });
    const folder = core.makeFolder('game');
    projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
  });
  afterEach(async () => {
    await core.core.close();
  });

  const start = (memberId: string, mode: 'fresh' | 'resume' = 'fresh') => call(core, `/members/${memberId}/sessions`, { method: 'POST', body: { mode } });
  const end = async (sessionId: string, memberId: string) => {
    await call(core, `/sessions/${sessionId}`, { method: 'DELETE' });
    await until(() => memberOf(core, memberId), (member) => member.session?.state !== 'running', 'the session to end');
  };
  const lesson = (claim: string) => call(core, `/projects/${projectId}/lessons`, { method: 'POST', body: { claim, sources: [{ kind: 'user_said', ref: '2026-11-17 我說的' }] } });
  const stale = async (memberId: string) => (await memberOf(core, memberId)).session?.briefStale;
  const ready = async (sessionId: string) => {
    const terminal = await openTerminal(core, sessionId);
    await terminal.waitFor('READY');
    return terminal;
  };

  test('a new lesson while the member runs marks the conversation; nothing is typed into it', async () => {
    const member = await addMember(core, projectId);
    const session = (await start(member)).body;
    const terminal = await ready(session.id);
    assert.equal(session.briefStale, false);

    assert.equal((await lesson('存檔要在主執行緒外序列化')).status, 201);
    await until(() => stale(member), (value) => value === true, 'the session to be marked out of date', 5000);
    assert.ok(!terminal.text().includes('存檔要在主執行緒外序列化'), 'the lesson was not typed into the terminal');
    await terminal.close();
  });

  test('Claude Code resumed: the current brief goes in through the resume hook, so it is up to date', async () => {
    const member = await addMember(core, projectId);
    const first = (await start(member)).body;
    (await ready(first.id)).close();
    await end(first.id, member);
    await lesson('戰鬥用固定步長');

    const resumed = (await start(member, 'resume')).body;
    assert.equal(resumed.briefStale, false);
    (await ready(resumed.id)).close();
    const args = clis.record('claude').args;
    assert.ok(args.includes('--resume') || args.includes('--continue'), args.join(' '));
    // The settings file for this run carries the resume hook, and the brief file has the new lesson.
    const settingsFile = args[args.indexOf('--settings') + 1]!;
    const hook = JSON.parse(readFileSync(settingsFile, 'utf8')).hooks.SessionStart[0];
    assert.equal(hook.matcher, 'resume');
    assert.ok(readFileSync(path.join(path.dirname(settingsFile), 'brief-on-resume.md'), 'utf8').includes('戰鬥用固定步長'));
    // Still the same after the next check.
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(await stale(member), false);
  });

  test('Codex resumed: it keeps the brief from its start, so the pane says the brief changed', async () => {
    const member = await addMember(core, projectId, { cli: 'codex' });
    const first = (await start(member)).body;
    (await ready(first.id)).close();
    await end(first.id, member);
    await lesson('戰鬥用固定步長');

    const resumed = (await start(member, 'resume')).body;
    assert.equal(resumed.briefStale, true);
    // A new conversation brings it in.
    await end(resumed.id, member);
    const fresh = (await start(member)).body;
    assert.equal(fresh.briefStale, false);
  });
});

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { antigravityAdapter } from '../../src/core/adapters/antigravity.ts';
import { claudeCodeAdapter } from '../../src/core/adapters/claude-code.ts';
import { codexAdapter } from '../../src/core/adapters/codex.ts';
import type { LaunchRequest } from '../../src/core/adapters/adapter.ts';
import { openDatabase } from '../../src/core/db/database.ts';
import { SessionStore } from '../../src/core/sessions/session-store.ts';
import type { CliId } from '../../src/shared/api-types.ts';
import { addMember, call, makeFakeClis, memberOf, openTerminal, ptyHost, startTestCore, untilState, type FakeClis } from './helpers.ts';

// Choosing the model and effort in the member's head. "Switch now" is the settings, an end and a start that continues;
// "At next start" is only the settings. With stand-ins, never a real CLI.

/** What each CLI must be told on a start that continues: the conversation, the model, the effort (their documentation). */
const CLIS: Array<{ cli: CliId; fake: 'claude' | 'codex' | 'agy'; expect(id: string): Array<[string, string]> }> = [
  { cli: 'claude-code', fake: 'claude', expect: (id: string) => [['--resume', id], ['--model', 'opus'], ['--effort', 'xhigh']] },
  { cli: 'codex', fake: 'codex', expect: (id: string) => [['resume', id], ['-m', 'opus'], ['-c', 'model_reasoning_effort="xhigh"']] },
  { cli: 'antigravity', fake: 'agy', expect: (id: string) => [['--conversation', id], ['--model', 'opus'], ['--effort', 'xhigh']] },
];

const follows = (args: string[], flag: string, value: string) => args.some((one, index) => one === flag && args[index + 1] === value);

for (const { cli, fake, expect } of CLIS)
  test(`${cli}: started again with the new model and effort, in the same conversation`, async () => {
    const clis: FakeClis = makeFakeClis([fake]);
    // agy's stand-in is a batch file, which takes no line break in an argument (antigravity.test.ts).
    const oneLine = { ...antigravityAdapter, plan: (input: LaunchRequest) => { const plan = antigravityAdapter.plan(input); return { ...plan, args: plan.args.map((arg) => arg.replace(/\n/g, ' ')) }; } };
    const core = await startTestCore({ terminalHost: ptyHost(), env: clis.env, adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: oneLine } });
    try {
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body;
      const member = await addMember(core, project.id, { roleId: 'engineer', cli });
      const first = await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} });
      assert.equal(first.status, 201, JSON.stringify(first.body));
      assert.deepEqual(first.body.startedWith, { model: '', effort: '', fastMode: false });
      assert.equal(first.body.continues, false, 'nothing said yet: there is nothing to go on with');
      const terminal = await openTerminal(core, first.body.id);
      await terminal.waitFor('READY');
      assert.ok(!clis.record(fake).args.includes('--model'));
      terminal.type('work\r');
      await untilState(core, member, 'finished');
      assert.equal((await memberOf(core, member)).session!.continues, true, 'the window says the same conversation goes on');

      // "At next start": only the settings. The session still says what it was started with, so the head can compare.
      const patched = await call(core, `/members/${member}`, { method: 'PATCH', body: { model: 'opus', effort: 'xhigh' } });
      assert.equal(patched.status, 200, JSON.stringify(patched.body));
      const later = await memberOf(core, member);
      assert.deepEqual([later.model, later.effort, later.session!.startedWith], ['opus', 'xhigh', { model: '', effort: '', fastMode: false }]);
      assert.equal(clis.records(fake).length, 1, 'nothing was started by it');

      // "Switch now": ended and started again.
      await call(core, `/sessions/${first.body.id}`, { method: 'DELETE' });
      await terminal.waitForExit();
      const again = await call(core, `/members/${member}/sessions`, { method: 'POST', body: { mode: 'resume' } });
      assert.equal(again.status, 201, JSON.stringify(again.body));
      assert.deepEqual(again.body.startedWith, { model: 'opus', effort: 'xhigh', fastMode: false });
      const second = await openTerminal(core, again.body.id);
      await second.waitFor('READY');
      const { args } = clis.record(fake);
      const began = clis.records(fake)[0]!.args;
      const conversation = fake === 'claude' ? began[began.indexOf('--session-id') + 1]! : fake === 'codex' ? 'fake-thread-0001' : 'agy-fake-0001';
      for (const [flag, value] of expect(conversation)) assert.ok(follows(args, flag, value), `${flag} ${value} in ${JSON.stringify(args).slice(0, 900)}`);
      await second.close();
      await terminal.close();
    } finally {
      await core.stop();
    }
  });

test('a session from before this was kept says nothing of what it was started with', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-started-with-'));
  const db = openDatabase(path.join(dir, 'studio.sqlite'));
  try {
    const old = { id: 'ses_old', member_id: 'mbr_1', state: 'running', launch_mode: 'fresh', conversation_id: null, columns: 80, rows: 24, exit_code: null, started_at: '2026-12-01T00:00:00.000Z', ended_at: null, brief_digest: '', brief_stale: 0, started_model: null, started_effort: null };
    const said = new SessionStore(db).present(old as never);
    assert.equal(said.startedWith, null);
    assert.equal(said.continues, false);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { API_REVISION, REVISION_HEADER } from '../../src/shared/api-types.ts';
import { HOLD_MINUTES, LessonGuard, WARNING_TEXT_MAX, type Pitfall, type Who } from '../../src/core/knowledge/lesson-guard.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, type FakeClis, type TestCore } from './helpers.ts';

// The check before acting. First the guard on its own (a clock, stand-in pitfalls), then wired through a real core and
// a stand-in Claude Code. No real CLI runs; whether Claude Code really skips the command and shows the reason is the
// hands-on check.

const project = path.resolve('C:/work/castle');
const library: Pitfall = { id: 'lsn_library', title: '別刪 Library 資料夾，重建要半小時', claim: 'Unity 的 Library 不能刪', match: { commands: ['rm', 'Remove-Item', 'rmdir'], paths: ['Library/**'] } };
const devServer: Pitfall = { id: 'lsn_dev', title: '跑測試前先關掉開發伺服器', claim: 'npm test 和開發伺服器搶同一個埠', match: { commands: ['npm test'], paths: [] } };
const who = (sessionId = 'ses_a', language: 'zh-TW' | 'en' = 'zh-TW'): Who => ({ sessionId, memberId: `mbr_${sessionId}`, projectId: 'prj_1', projectFolder: project, language });
const bash = (command: string) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: project });
const powershell = (command: string) => ({ hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command }, cwd: project });

function setUp(pitfalls: Pitfall[] = [library, devServer]) {
  let now = Date.parse('2026-12-18T10:00:00Z');
  let next = 1;
  const rows = new Map<number, { lessonId: string; memberId: string; held: boolean; report: string | null }>();
  const guard = new LessonGuard({
    pitfalls: () => pitfalls,
    warned: (memberId, lessonIds, held) =>
      lessonIds.map((lessonId) => {
        const id = next++;
        rows.set(id, { lessonId, memberId, held, report: held ? 'held' : null });
        return id;
      }),
    warningThen: (ids, report) => {
      for (const id of ids) if (rows.get(id)?.report === 'held') rows.get(id)!.report = report;
    },
    clock: () => now,
    exists: () => true,
  });
  // The answers are read as Claude Code reads them (any shape): the tests look inside hookSpecificOutput.
  const reading = guard as unknown as { answer(who: Who | undefined, body: Record<string, unknown>): any; sweep(): void };
  return { guard: reading, rows, later: (minutes: number) => (now += minutes * 60_000) };
}

const reason = (answer: Record<string, any>) => answer.hookSpecificOutput?.permissionDecisionReason as string | undefined;

describe('the guard', () => {
  test('a delete that meets a pitfall is denied once, the pitfall in the reason; a held row', () => {
    const { guard, rows } = setUp();
    const answer = guard.answer(who(), powershell('Remove-Item -Recurse Library'));
    assert.equal(answer.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(reason(answer)!, /^LUDYN：書架上記過這個坑，先看一下再決定。\n〔lesson:lsn_library〕別刪 Library 資料夾，重建要半小時：Unity 的 Library 不能刪\n確認沒問題的話，同一個指令再送一次就會放行。$/);
    assert.deepEqual([...rows.values()], [{ lessonId: 'lsn_library', memberId: 'mbr_ses_a', held: true, report: 'held' }]);
  });

  test('the same command again within the time goes on (no answer); the row says resent', () => {
    const { guard, rows, later } = setUp();
    guard.answer(who(), bash('rm -rf Library'));
    later(HOLD_MINUTES - 1);
    assert.deepEqual(guard.answer(who(), bash('rm  -rf Library ')), {});
    assert.equal([...rows.values()][0]!.report, 'resent');
  });

  test('another command after a hold: changed; nothing sent within the time: dropped, and a later send is held again', () => {
    const one = setUp();
    one.guard.answer(who(), bash('rm -rf Library'));
    one.guard.answer(who(), bash('rm -rf Library/ShaderCache'));
    assert.equal([...one.rows.values()][0]!.report, 'changed');

    const two = setUp();
    two.guard.answer(who(), bash('rm -rf Library'));
    two.later(HOLD_MINUTES + 1);
    two.guard.sweep();
    assert.equal([...two.rows.values()][0]!.report, 'dropped');
    assert.equal(two.guard.answer(who(), bash('rm -rf Library')).hookSpecificOutput.permissionDecision, 'deny', 'held again after the time');
  });

  test('a hold is per session; another session sending the same command does not let it through', () => {
    const { guard, rows } = setUp();
    guard.answer(who('ses_a'), bash('rm -rf Library'));
    assert.equal(guard.answer(who('ses_b'), bash('rm -rf Library')).hookSpecificOutput.permissionDecision, 'deny', 'B is held on its own');
    assert.deepEqual([...rows.values()].map((row) => row.report), ['held', 'held'], "A's hold is still waiting for A");
  });

  test('a delete that meets nothing is not answered and not recorded', () => {
    const { guard, rows } = setUp();
    assert.deepEqual(guard.answer(who(), powershell('Remove-Item temp.txt')), {});
    assert.equal(rows.size, 0);
  });

  test('met but deletes nothing: held once for each pitfall in a session, sent again goes on, after that only noted', () => {
    const { guard, rows, later } = setUp();
    const en = who('ses_a', 'en');
    const first = guard.answer(en, bash('npm test'));
    assert.equal(first.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(reason(first)!, /^LUDYN: the shelf has this pitfall on record; look at it before deciding\.\n〔lesson:lsn_dev〕/);
    assert.deepEqual(guard.answer(en, bash('npm test')), {}, 'sent again: nothing more is said');
    // Another command that meets the same pitfall, and the same one after the time: noted, never held again.
    for (const line of ['npm test -- --watch', 'npm test']) {
      later(HOLD_MINUTES + 1);
      const noted = guard.answer(en, bash(line));
      assert.equal(noted.hookSpecificOutput.permissionDecision, undefined, line);
      assert.match(noted.hookSpecificOutput.additionalContext, /^LUDYN: the shelf has a pitfall on record about this command; keep it in mind\.\n〔lesson:lsn_dev〕/);
    }
    assert.deepEqual([...rows.values()].map((row) => [row.held, row.report]), [[true, 'resent'], [false, null], [false, null]]);
    assert.equal(guard.answer(who('ses_b'), bash('npm test')).hookSpecificOutput.permissionDecision, 'deny', 'another session has not seen it');
  });

  test('a pitfall already shown does not let a delete through; a new pitfall is held though another was seen', () => {
    const readLibrary: Pitfall = { id: 'lsn_read', title: '看 Library 前先關編輯器', claim: '不然檔案會被鎖住', match: { commands: ['ls', 'rm'], paths: ['Library/**'] } };
    const { guard } = setUp([library, readLibrary]);
    assert.match(reason(guard.answer(who(), bash('ls Library')))!, /lesson:lsn_read/);
    const deleting = reason(guard.answer(who(), bash('rm -rf Library')))!;
    assert.match(deleting, /lesson:lsn_library/);
    assert.match(deleting, /lesson:lsn_read/, 'seen before, but this one deletes');
  });

  test('a wrapped delete is held too', () => {
    const { guard } = setUp();
    assert.equal(guard.answer(who(), bash('bash -c "rm -rf Library"')).hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(guard.answer(who('ses_c'), powershell('pwsh -Command "Remove-Item -Recurse Library"')).hookSpecificOutput.permissionDecision, 'deny');
  });

  test('file writes: Write over a file that is there is held each time; Edit is held once, then noted', () => {
    const settings: Pitfall = { id: 'lsn_tags', title: '別直接改 TagManager', claim: '改 Tag 要從編輯器改', match: { commands: [], paths: ['ProjectSettings/*.asset'] } };
    const { guard, later } = setUp([settings]);
    const file = path.join(project, 'ProjectSettings', 'TagManager.asset');
    assert.equal(guard.answer(who(), { tool_name: 'Write', tool_input: { file_path: file, content: 'x' }, cwd: project }).hookSpecificOutput.permissionDecision, 'deny');
    const editing = () => guard.answer(who('ses_d'), { tool_name: 'Edit', tool_input: { file_path: file, old_string: 'a', new_string: 'b' }, cwd: project });
    assert.equal(editing().hookSpecificOutput.permissionDecision, 'deny');
    later(HOLD_MINUTES + 1);
    const edit = editing();
    assert.equal(edit.hookSpecificOutput.permissionDecision, undefined);
    assert.match(edit.hookSpecificOutput.additionalContext, /lesson:lsn_tags/);
    // A held Edit does not let a Write over the same file through.
    guard.answer(who('ses_e'), { tool_name: 'Edit', tool_input: { file_path: file }, cwd: project });
    assert.equal(guard.answer(who('ses_e'), { tool_name: 'Write', tool_input: { file_path: file, content: 'x' }, cwd: project }).hookSpecificOutput.permissionDecision, 'deny');
  });

  test('a long title and claim with line breaks go in as one line of at most 200', () => {
    const long: Pitfall = { ...library, title: `第一行\n第二行\u0007${'長'.repeat(300)}`, claim: '主張\r\n也很長' };
    const { guard } = setUp([long]);
    const text = reason(guard.answer(who(), bash('rm -rf Library')))!;
    const line = text.split('\n')[1]!;
    assert.ok(line.startsWith('〔lesson:lsn_library〕第一行 第二行 長'), line.slice(0, 40));
    assert.equal(/[\u0000-\u001f]/.test(line), false);
    assert.ok([...line.slice('〔lesson:lsn_library〕'.length)].length <= WARNING_TEXT_MAX);
    assert.equal(text.split('\n').length, 3, 'no line breaks from the lesson');
  });

  test('anything that goes wrong lets the command through', () => {
    const broken = new LessonGuard({ pitfalls: () => { throw new Error('the database is gone'); }, warned: () => [], warningThen: () => undefined });
    assert.deepEqual(broken.answer(who(), bash('rm -rf Library')), {});
    const { guard } = setUp();
    assert.deepEqual(guard.answer(undefined, bash('rm -rf Library')), {}, 'no session known');
    assert.deepEqual(guard.answer(who(), { tool_name: 'Bash', tool_input: {} }), {}, 'no command');
    assert.deepEqual(guard.answer(who(), { tool_name: 'Read', tool_input: { file_path: 'Library/x' } }), {}, 'a tool it does not look at');
  });
});

describe('through a real core and a stand-in Claude Code', () => {
  let clis: FakeClis;
  let core: TestCore;
  before(async () => {
    clis = makeFakeClis(['claude']);
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  });
  after(async () => {
    await core.stop();
  });

  test('the hook is in the settings; the route holds once, records it, and only that session token is taken', async () => {
    const folder = core.makeFolder('castle');
    const projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    const put = await call(core, `/projects/${projectId}/lessons`, { method: 'POST', body: { claim: 'Unity 的 Library 不能刪，重建要半小時', kind: 'pitfall', title: '別刪 Unity 專案的 Library 資料夾，重建要很久', trigger: '要清快取或刪資料夾時', sources: [{ kind: 'user_said', ref: '重建 Library 花了半小時' }], trigger_match: { commands: ['rm', 'Remove-Item', 'rmdir'], paths: ['Library/**'] } } });
    assert.ok([200, 201].includes(put.status), JSON.stringify(put.body));
    const lessonId = put.body.lessonId;
    // 試試看: case and ./ do not matter; nothing is recorded.
    const tried = await call(core, `/projects/${projectId}/lesson-match-test`, { method: 'POST', body: { match: { commands: ['rm'], paths: ['Library/**'] }, line: 'rm -rf ./library/cache' } });
    assert.deepEqual(tried.body, { met: true, loses: 'delete', reads: false });
    assert.deepEqual((await call(core, `/projects/${projectId}/lesson-match-test`, { method: 'POST', body: { match: { paths: ['Library/**'] }, line: 'ls Library' } })).body, { met: true, loses: null, reads: true });

    const first = await addMember(core, projectId, { roleId: 'designer', name: '程式' });
    const second = await addMember(core, projectId, { roleId: 'designer', name: '程式二' });
    const one = (await call(core, `/members/${first}/sessions`, { method: 'POST', body: {} })).body;
    const two = (await call(core, `/members/${second}/sessions`, { method: 'POST', body: {} })).body;
    const terminals = [await openTerminal(core, one.id), await openTerminal(core, two.id)];
    try {
      for (const terminal of terminals) await terminal.waitFor('READY');
      const started = (sessionId: string) => clis.records('claude').find((record) => record.env['LUDYN_SESSION_ID'] === sessionId)!;
      const args = started(one.id).args;
      const settings = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1]!, 'utf8'));
      const hook = settings.hooks.PreToolUse.find((group: { matcher?: string }) => group.matcher === 'Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit');
      assert.match(hook.hooks[0].url, new RegExp(`/sessions/${one.id}/lesson-guard$`));
      assert.equal(hook.hooks[0].timeout, 5);

      const tokenOne = started(one.id).env['LUDYN_SIGNAL_TOKEN']!;
      const tokenTwo = started(two.id).env['LUDYN_SIGNAL_TOKEN']!;
      const ask = (sessionId: string, token: string | null, command: string) => call(core, `/sessions/${sessionId}/lesson-guard`, { method: 'POST', token, body: { hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command }, cwd: folder } });
      const held = await ask(one.id, tokenOne, 'Remove-Item -Recurse Library');
      assert.equal(held.status, 200);
      assert.equal(held.body.hookSpecificOutput.permissionDecision, 'deny');
      assert.match(held.body.hookSpecificOutput.permissionDecisionReason, new RegExp(`lesson:${lessonId}`));
      // Another session's token cannot speak for this session (and so cannot let its command through); no token neither.
      assert.equal((await ask(one.id, tokenTwo, 'Remove-Item -Recurse Library')).status, 401);
      assert.equal((await ask(one.id, null, 'Remove-Item -Recurse Library')).status, 401);
      // Sent again by the same session: through.
      assert.deepEqual((await ask(one.id, tokenOne, 'Remove-Item -Recurse Library')).body, {});
      // Nothing met: nothing.
      assert.deepEqual((await ask(one.id, tokenOne, 'Remove-Item temp.txt')).body, {});
      // An unknown session: nothing decided, the command goes on.
      assert.deepEqual((await call(core, '/sessions/ses_nosuch/lesson-guard', { method: 'POST', body: { tool_name: 'Bash', tool_input: { command: 'rm -rf Library' } } })).body, {});
      // A body that is not JSON: nothing decided.
      assert.deepEqual((await call(core, `/sessions/${one.id}/lesson-guard`, { method: 'POST', token: tokenOne, rawBody: 'not json' })).body, {});

      // 試試看 is the window's only: a member's own token cannot ask which commands would be held.
      const tryBody = { match: { commands: ['rm'], paths: ['Library/**'] }, line: 'rm -rf Library' };
      assert.equal((await call(core, `/projects/${projectId}/lesson-match-test`, { method: 'POST', token: tokenOne, body: tryBody })).status, 401);
      const notWindow = await call(core, `/projects/${projectId}/lesson-match-test`, { method: 'POST', headers: { [REVISION_HEADER]: String(API_REVISION) }, body: tryBody });
      assert.deepEqual([notWindow.status, notWindow.body.code], [403, 'window_only']);

      const uses = (await call(core, `/lessons/${lessonId}/uses`)).body.items.filter((use: any) => use.way === 'warning');
      assert.deepEqual(uses.map((use: any) => [use.memberId, use.report]), [[first, 'resent']]);
    } finally {
      for (const terminal of terminals) await terminal.close();
    }
  });
});

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { agyHooksJson } from '../../src/core/adapters/agy-hooks.ts';
import { CODEX_HOOKS_FILE, codexHooksJson } from '../../src/core/adapters/codex-hooks.ts';
import { actionOf, LessonGuard, patchAction, type Pitfall, type Who } from '../../src/core/knowledge/lesson-guard.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, type FakeClis, type TestCore } from './helpers.ts';

// The check before acting for Codex and Antigravity CLI: their hook files' commands are run here the way each CLI's
// page says, against a real core, with the input those pages describe. No real Codex or agy runs: whether they pass on
// their environment and show the model the reason is the hands-on check.

const project = path.resolve('C:/work/castle');
const npmCi: Pitfall = { id: 'lsn_ci', title: '別跑乾淨安裝', claim: '會清掉套件', match: { commands: ['npm ci'], paths: [] } };
const settings: Pitfall = { id: 'lsn_settings', title: '設定檔從編輯器改', claim: '直接改會被寫回', match: { commands: [], paths: ['ProjectSettings/*.asset'] } };
const agyBody = (name: string, args: Record<string, unknown>, cwd = project) => ({ hookEventName: 'PreToolUse', conversationId: 'c1', stepIdx: 3, cwd, toolCall: { id: 't1', name, args } });

describe('what each CLI says it is about to do', () => {
  test("Codex's patch: every file it names; added, deleted and moved onto ones count as replaced whole", () => {
    const patch = ['*** Begin Patch', '*** Update File: src/a.ts', '*** Move to: src/b.ts', '@@', '-old', '+*** Delete File: not-a-header', '*** Add File: docs/new.md', '+hi', '*** Delete File: C:\\work\\castle\\old.txt', '*** End Patch'].join('\r\n');
    assert.deepEqual(patchAction(patch), { kind: 'write', files: ['src/a.ts', 'src/b.ts', 'docs/new.md', 'C:\\work\\castle\\old.txt'], over: ['src/b.ts', 'docs/new.md', 'C:\\work\\castle\\old.txt'] });
    assert.equal(patchAction('something else'), null);
    assert.equal(actionOf({ tool_name: 'apply_patch', tool_input: { command: patch } })?.kind, 'write');
  });

  test("agy's tools", () => {
    assert.deepEqual(actionOf(agyBody('run_command', { CommandLine: 'npm ci', WaitMsBeforeAsync: 5000 })), { kind: 'command', line: 'npm ci' });
    assert.deepEqual(actionOf(agyBody('write_file', { Path: 'a.txt', Content: 'x' })), { kind: 'write', files: ['a.txt'], over: ['a.txt'] });
    assert.deepEqual(actionOf(agyBody('write_file', { Path: 'a.txt', Append: true })), { kind: 'write', files: ['a.txt'], over: [] });
    assert.deepEqual(actionOf(agyBody('edit_file', { Path: 'a.txt' })), { kind: 'write', files: ['a.txt'], over: [] });
    assert.equal(actionOf(agyBody('read_file', { Path: 'a.txt' })), null);
    assert.equal(actionOf({ toolCall: null }), null);
  });

  test('agy is answered in its own shape, and a pitfall it has seen is neither said nor recorded (it has no notes)', () => {
    const warned: boolean[] = [];
    let now = 0;
    const guard = new LessonGuard({ pitfalls: () => [npmCi, settings], warned: (_member, ids, held) => (warned.push(held), ids.map((_, index) => index)), warningThen: () => undefined, exists: () => true, clock: () => now });
    const who: Who = { sessionId: 'ses_g', memberId: 'mbr_g', projectId: 'prj_1', projectFolder: project, language: 'zh-TW' };
    const edit = agyBody('edit_file', { Path: path.join(project, 'ProjectSettings', 'TagManager.asset') });
    const answer = guard.answer(who, edit) as { decision: string; reason: string };
    assert.deepEqual(Object.keys(answer), ['decision', 'reason']);
    assert.equal(answer.decision, 'deny');
    assert.match(answer.reason, /lesson:lsn_settings/);
    now += 3_600_000;
    assert.deepEqual(guard.answer(who, edit), {});
    assert.deepEqual(warned, [true]);
  });

  test("agy's file: the documented shape, the same every time, no address or token, short enough for cmd.exe", () => {
    const content = agyHooksJson();
    assert.equal(content, agyHooksJson());
    assert.doesNotMatch(content, /127\.0\.0\.1|ses_/);
    const [group] = JSON.parse(content)['ludyn-before-acting'].PreToolUse;
    for (const tool of ['run_command', 'write_file', 'edit_file']) assert.match(tool, new RegExp(group.matcher));
    assert.doesNotMatch('read_file', new RegExp(group.matcher));
    assert.equal(group.hooks[0].type, 'command');
    assert.ok(group.hooks[0].command.length < 8191, `${group.hooks[0].command.length} characters`);
  });
});

/** Runs one hook command through the given shell with this JSON on stdin. */
function runHook(shell: 'powershell' | 'cmd', command: string, body: unknown, env: Record<string, string>): Promise<{ status: number | null; stdout: string }> {
  return new Promise((resolve) => {
    const child =
      shell === 'cmd'
        ? spawn('cmd.exe', ['/d', '/s', '/c', command], { windowsHide: true, env: { ...process.env, ...env } })
        : spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, env: { ...process.env, ...env } });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.on('close', (status) => resolve({ status, stdout }));
    child.stdin.end(JSON.stringify(body), 'utf8');
  });
}

describe('the hook files against a real core', () => {
  let clis: FakeClis;
  let core: TestCore;
  let folder: string;
  let projectId: string;
  let env: Record<string, string>;
  let terminal: Awaited<ReturnType<typeof openTerminal>>;
  before(async () => {
    clis = makeFakeClis(['codex']);
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    folder = core.makeFolder('castle');
    projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    for (const [title, command] of [['套件資料夾是捷徑時別跑乾淨安裝', 'npm ci'], ['上架指令會直接送到公開的頻道', 'npm run release']]) {
      const put = await call(core, `/projects/${projectId}/lessons`, { method: 'POST', body: { claim: `${title}，以前出過事`, kind: 'pitfall', title, trigger: '要動手之前', sources: [{ kind: 'user_said', ref: title }], trigger_match: { commands: [command], paths: [] } } });
      assert.ok(put.status === 201 && put.body.result === 'added', JSON.stringify(put.body));
    }
    const member = await addMember(core, projectId, { roleId: 'engineer', cli: 'codex' });
    const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
    terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    const started = clis.record('codex').env;
    env = { LUDYN_SIGNAL_URL: started['LUDYN_SIGNAL_URL']!, LUDYN_SIGNAL_TOKEN: started['LUDYN_SIGNAL_TOKEN']! };
  });
  after(async () => {
    await terminal?.close();
    await core.stop();
  });

  test('Codex: npm ci is denied with the lesson, sent again nothing is printed; outside LUDYN and on a wrong token nothing either', async () => {
    const guard = JSON.parse(codexHooksJson()).hooks.PreToolUse[1];
    assert.equal(guard.matcher, '^(Bash|apply_patch)$');
    const body = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm ci' }, cwd: folder, turn_id: 't', tool_use_id: 'u' };
    const command = guard.hooks[0].commandWindows;
    assert.deepEqual(await runHook('powershell', command, body, { LUDYN_SIGNAL_URL: '', LUDYN_SIGNAL_TOKEN: '' }), { status: 0, stdout: '' });
    assert.deepEqual(await runHook('powershell', command, body, { ...env, LUDYN_SIGNAL_TOKEN: 'wrong' }), { status: 0, stdout: '' });
    const first = await runHook('powershell', command, body, env);
    assert.equal(first.status, 0);
    const answer = JSON.parse(first.stdout).hookSpecificOutput;
    assert.deepEqual([answer.hookEventName, answer.permissionDecision], ['PreToolUse', 'deny']);
    assert.match(answer.permissionDecisionReason, /套件資料夾是捷徑時別跑乾淨安裝/, 'the Chinese text arrives whole');
    assert.deepEqual(await runHook('powershell', command, body, env), { status: 0, stdout: '' });
  });

  test('agy, through cmd.exe: the same in its own shape, {} whenever nothing is decided', async () => {
    // The session is a stand-in Codex's: the route looks at the body, and agy's adapter does not hand over these yet.
    const command = JSON.parse(agyHooksJson())['ludyn-before-acting'].PreToolUse[0].hooks[0].command;
    const body = agyBody('run_command', { CommandLine: 'npm run release' }, folder);
    assert.deepEqual(await runHook('cmd', command, body, { LUDYN_SIGNAL_URL: '', LUDYN_SIGNAL_TOKEN: '' }), { status: 0, stdout: '{}' });
    const first = await runHook('cmd', command, body, env);
    assert.equal(first.status, 0);
    const answer = JSON.parse(first.stdout);
    assert.equal(answer.decision, 'deny');
    assert.match(answer.reason, /上架指令會直接送到公開的頻道/);
    assert.deepEqual(await runHook('cmd', command, body, env), { status: 0, stdout: '{}' });
  });

  test('a Codex file from an earlier LUDYN is told as outdated and replaced only when asked; one the user changed is not', async () => {
    const url = `/projects/${projectId}/project-files`;
    const file = path.join(folder, CODEX_HOOKS_FILE);
    const stateOf = async () => (await call(core, `${url}?cli=codex`)).body.files[0].state;
    await call(core, url, { method: 'POST', body: { cli: 'codex', answer: 'yes' } });
    assert.equal(await stateOf(), 'ours');
    // As an earlier LUDYN would have left it: other content, recorded with its own sha256.
    const earlier = '{"hooks":{"PreToolUse":[]}}\n';
    writeFileSync(file, earlier);
    const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
    db.prepare('UPDATE project_files SET sha256 = ? WHERE project_id = ?').run(createHash('sha256').update(earlier).digest('hex'), projectId);
    db.close();
    assert.equal(await stateOf(), 'outdated');
    assert.equal(readFileSync(file, 'utf8'), earlier, 'reading the state changes nothing');
    await call(core, url, { method: 'POST', body: { cli: 'codex', answer: 'yes' } });
    assert.equal(await stateOf(), 'ours');
    assert.equal(readFileSync(file, 'utf8'), codexHooksJson());
    writeFileSync(file, earlier);
    assert.equal(await stateOf(), 'changed');
    await call(core, url, { method: 'POST', body: { cli: 'codex', answer: 'yes' } });
    assert.equal(readFileSync(file, 'utf8'), earlier, "the user's own version is left alone");
  });
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { LaunchRequest } from '../../src/core/adapters/adapter.ts';
import { ANTIGRAVITY_SETTINGS_FILE, antigravityAdapter, antigravitySignalFrom, antigravityStatusCommand } from '../../src/core/adapters/antigravity.ts';
import { claudeCodeAdapter } from '../../src/core/adapters/claude-code.ts';
import { codexAdapter } from '../../src/core/adapters/codex.ts';
import { cliVersion } from '../../src/core/outside/version.ts';
import { ANTIGRAVITY_PROMPT_MAX, SideSeat, sideSeatArgs, type JsonSchema } from '../../src/core/knowledge/side-seat.ts';
import { ASK_BEFORE_ACTING } from '../../src/core/roles/instructions.ts';
import { makeFakeClis } from './helpers.ts';

// The Antigravity CLI (agy) adapter, as measured with the real CLI.

const request = (overrides: Partial<LaunchRequest> = {}): LaunchRequest => ({
  mode: 'fresh',
  conversationId: null,
  instructions: '你是程式隊員。',
  brief: '',
  model: '',
  permissionMode: 'ask',
  handoffDir: 'C:\\handoff',
  signalUrl: 'http://127.0.0.1:5000/sessions/s1/signals',
  signalToken: 'tok',
  statusUrl: 'http://127.0.0.1:5000/sessions/s1/status',
  statusToken: 'stat',
  toolsUrl: 'http://127.0.0.1:5000/mcp',
  ...overrides,
});

test('a fresh start: per-session settings with a curl status line and the bell, the brief as the first message', () => {
  const plan = antigravityAdapter.plan(request());
  assert.equal(plan.args[0], '--settings');
  assert.equal(plan.args[1], path.join('C:\\handoff', ANTIGRAVITY_SETTINGS_FILE));
  assert.equal(plan.files.length, 1);
  assert.ok(plan.files[0]!.path.startsWith('C:\\handoff'), 'nothing is written outside the handoff folder');
  const settings = JSON.parse(plan.files[0]!.content);
  assert.equal(settings.notifications, true);
  assert.match(settings.statusLine.command, /curl\.exe .*--oauth2-bearer stat .*--data-binary @- http:\/\/127\.0\.0\.1:5000\/sessions\/s1\/status$/);
  assert.ok(!settings.statusLine.command.includes('"'), 'no quotes: with the real agy they reached curl as part of the address');
  const brief = plan.args[plan.args.indexOf('-i') + 1]!;
  assert.match(brief, /開場簡報/);
  assert.match(brief, /你是程式隊員。/);
  assert.equal(plan.env['AGY_CLI_DISABLE_AUTO_UPDATE'], 'true');
  assert.ok(!plan.args.some((arg) => /dangerously/.test(arg)));
  assert.ok(!plan.args.includes('--mode'));
  assert.equal(settings.agentMode, '', 'asking first is said outright: agy\'s own default became "auto" (v1.5.7)');
  assert.ok(!('trustedWorkspaces' in settings) && !('permissions' in settings), 'trust and permissions stay the user\'s');
  assert.ok(!('agentMode' in JSON.parse(antigravityAdapter.plan(request({ permissionMode: 'auto' })).files[0]!.content)));
});

test('resume by conversation id (or the latest), automatic approval as accept-edits, a model, no brief again', () => {
  const resumed = antigravityAdapter.plan(request({ mode: 'resume', conversationId: 'abc', permissionMode: 'auto', model: 'gemini-4-neon-xhigh' }));
  assert.deepEqual(resumed.args.slice(2), ['--conversation', 'abc', '--mode', 'accept-edits', '--model', 'gemini-4-neon-xhigh']);
  assert.deepEqual(antigravityAdapter.plan(request({ mode: 'resume' })).args.slice(2), ['--continue']);
});

test('a quest branch\'s own folder is added beside the project', () => {
  const { args } = antigravityAdapter.plan(request({ extraFolders: ['C:\\trees\\quest one'] }));
  assert.equal(args[args.indexOf('--add-dir') + 1], 'C:\\trees\\quest one');
});

test('the status line becomes signals: idle → working is a turn starting, working → idle a turn finishing', () => {
  assert.equal(antigravitySignalFrom('working', 'idle'), 'turn-started');
  assert.equal(antigravitySignalFrom('tool_use', 'working'), null, 'still the same turn');
  assert.equal(antigravitySignalFrom('idle', 'tool_use'), 'turn-finished');
  assert.equal(antigravitySignalFrom('idle', 'initializing'), null, 'starting up is not a turn');
  assert.equal(antigravitySignalFrom('working', null), 'turn-started');
  const report = antigravityAdapter.signalFromStatus!({ agent_state: 'idle', conversation_id: 'c1' }, 'working');
  assert.deepEqual(report, { kind: 'turn-finished', state: 'idle' });
  assert.equal(antigravityAdapter.conversationIdFrom({ conversation_id: 'c1' }), 'c1');
  assert.equal(antigravityAdapter.conversationIdFrom({ conversationId: 'c2' }), 'c2');
});

test('the status command is built from Windows\' own curl', () => {
  assert.match(antigravityStatusCommand(request(), { SystemRoot: 'C:\\Windows' }), /^C:\\Windows\\System32\\curl\.exe --silent/);
});

const speech: JsonSchema = { type: 'object', properties: { speech: { type: 'string' } }, required: ['speech'], additionalProperties: false };
// On one line: the stand-in is a batch file, which cannot take a line break in an argument (the real agy is an .exe).
const prompt = (activity: string, input: unknown) => `You are a guest. [[LUDYN side seat: ${activity}]] <<<INPUT ${JSON.stringify(input)} INPUT>>>`;

test('side seat: the prompt on the command line, plan mode, the JSON shape; too long a prompt is refused', async () => {
  const args = sideSeatArgs('antigravity', speech, { schema: 's.json', answer: 'a.json' }, 'hello');
  assert.deepEqual(args, ['-p', 'hello', '--output-format', 'json', '--json-schema', JSON.stringify(speech), '--mode', 'plan']);
  const clis = makeFakeClis(['agy']);
  const folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-agy-seat-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'start'], { cwd: folder });
  const seat = new SideSeat({ adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: antigravityAdapter }, signedIn: async () => clis.env, executablePath: () => '', maxAtOnce: () => 2 });
  const run = await seat.run({ cli: 'antigravity', folder, prompt: prompt('roundtable.draft', { seat: { name: '甲', stance: '企劃' }, topic: '存檔格式' }), schema: speech, timeoutMs: 20_000 });
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.match((run.output as { speech: string }).speech, /甲（企劃）認為：存檔格式/);
  assert.equal(run.touchedProject, false);
  const long = await seat.run({ cli: 'antigravity', folder, prompt: 'x'.repeat(ANTIGRAVITY_PROMPT_MAX + 1), schema: speech, timeoutMs: 20_000 });
  assert.equal(long.ok, false);
  assert.match(String(long.error), /command-line argument/);
  // It reached for a command and nobody could be asked: the next try is told so, and the reason is kept.
  const refused = await new SideSeat({ adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: antigravityAdapter }, signedIn: async () => ({ ...clis.env, FAKECLI_SIDE_DENIED: '1' }), executablePath: () => '', maxAtOnce: () => 2 }).run({ cli: 'antigravity', folder, prompt: prompt('roundtable.draft', { seat: { name: '甲', stance: '企劃' }, topic: '存檔格式' }), schema: speech, timeoutMs: 20_000, retries: 1 });
  assert.deepEqual([refused.ok, refused.needsPermission, refused.attempts], [false, true, 2]);
  assert.match(refused.prompts[1]!, /needs a permission \(command\).*Run no command/);
});

test('a member on agy: the status line drives working and finished, the bell means it waits for you', async () => {
  const { call, startTestCore, ptyHost, addMember, openTerminal, untilState } = await import('./helpers.ts');
  const clis = makeFakeClis(['agy']);
  // The stand-in is a batch file, which cannot take a line break in an argument; the real agy is an .exe. Only for
  // this test, the first message's line breaks are written as "⏎" (its words are checked in the plan test above).
  const oneLine = { ...antigravityAdapter, plan: (input: LaunchRequest) => { const plan = antigravityAdapter.plan(input); return { ...plan, args: plan.args.map((arg) => arg.replace(/\n/g, ' ⏎ ')) }; } };
  const core = await startTestCore({ terminalHost: ptyHost(), env: clis.env, adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: oneLine } });
  try {
    const projectFolder = core.makeFolder('game');
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: projectFolder } })).body;
    const member = await addMember(core, project.id, { roleId: 'engineer', cli: 'antigravity' });
    const startResponse = await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} });
    assert.equal(startResponse.status, 201, JSON.stringify(startResponse.body));
    const session = startResponse.body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    const started = clis.record('agy');
    assert.ok(started.args.includes('--settings'));
    assert.match(started.args[started.args.indexOf('-i') + 1] ?? '', /開場簡報/);
    // No reminder before acting, but no LUDYN tools yet either: not told to use one it does not have.
    assert.ok(!started.args.join(' ').includes(ASK_BEFORE_ACTING['zh-TW']));
    // The token on the status line opens only this session's status endpoint.
    const { readFileSync } = await import('node:fs');
    const statusCommand: string = JSON.parse(readFileSync(started.args[started.args.indexOf('--settings') + 1]!, 'utf8')).statusLine.command;
    const statusToken = /--oauth2-bearer (\S+)/.exec(statusCommand)![1]!;
    assert.match(statusCommand, new RegExp(`/sessions/${session.id}/status$`));
    const asStatus = (pathname: string, body: unknown = {}) => call(core, pathname, { method: 'POST', token: statusToken, body });
    assert.equal((await asStatus(`/sessions/${session.id}/signals?kind=turn-started`)).status, 401, 'not the other signals');
    assert.equal((await asStatus(`/sessions/${session.id}/tools`, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401, 'not LUDYN\'s tools');
    assert.equal((await asStatus('/projects')).status, 401, 'not the app API');
    assert.equal((await asStatus('/sessions/ses_other/status')).status, 401, 'not another session');
    assert.equal((await asStatus(`/sessions/${session.id}/status`, { agent_state: 'initializing' })).status, 204);
    terminal.type('start\r');
    const working = await untilState(core, member, 'working');
    assert.equal(working.now.turn!.guessed, false, 'the start came from the status line, not a guess');
    terminal.type('finish\r');
    await untilState(core, member, 'finished');
    terminal.type('start\r');
    await untilState(core, member, 'working');
    // A ring within 1.2 s of a finished turn is that turn's own ring (session-manager RING_WAIT_MS): wait past it.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    terminal.type('ask\r');
    await untilState(core, member, 'asking');
    // The conversation id from the status line is what "resume" uses.
    terminal.type('quit\r');
    await terminal.waitForExit();
    const resumed = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: { mode: 'resume' } })).body;
    const again = await openTerminal(core, resumed.id);
    await again.waitFor('READY');
    const args = clis.record('agy').args;
    assert.deepEqual(args.slice(args.indexOf('--conversation'), args.indexOf('--conversation') + 2), ['--conversation', 'agy-fake-0001']);
    assert.ok(!args.includes('-i'), 'no brief again on a resume');
    await again.close();
    await terminal.close();
  } finally {
    await core.stop();
  }
});

test('asking agy for its version never sets off its update', () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-agy-version-'));
  // A stand-in that only says its version when it was told not to update.
  const agy = path.join(folder, 'agy.cmd');
  writeFileSync(agy, '@if "%AGY_CLI_DISABLE_AUTO_UPDATE%"=="true" (echo 1.6.1) else (echo updating)\r\n');
  const env = { ...process.env };
  delete env['AGY_CLI_DISABLE_AUTO_UPDATE'];
  assert.equal(cliVersion(agy, env), '1.6.1');
  rmSync(folder, { recursive: true, force: true });
});

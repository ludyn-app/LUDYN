// The accounts the CLIs are signed in to: several at once, each in a folder of its own, with stand-in CLIs and real
// terminals (ConPTY).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, test } from 'node:test';
import { claudeCodeAdapter } from '../../src/core/adapters/claude-code.ts';
import { codexAdapter } from '../../src/core/adapters/codex.ts';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { SignIns } from '../../src/core/sign-ins/sign-ins.ts';
import { UsageBoard } from '../../src/core/usage/usage-board.ts';
import type { OwnSignIn, OwnSignIns, SignIn, SignInList } from '../../src/shared/api-types.ts';
import { SIGNED_IN, signedInFolder } from '../fixtures/signed-in.mjs';
import { addMember, call, makeFakeClis, openTerminalAt, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

const windowsOnly = { skip: process.platform !== 'win32' ? 'cmd.exe and ConPTY only' : false };
let core: TestCore;
let clis: FakeClis;
let projectId: string;

beforeEach(async () => {
  clis = makeFakeClis(['claude', 'codex', 'agy']);
  core = await startTestCore({ terminalHost: ptyHost(), env: { ...clis.env, FAKECLI_FULL_ENV: '1', ANTHROPIC_API_KEY: 'from-outside', CODEX_API_KEY: 'from-outside' } });
  projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('harbor') } })).body.id;
});
afterEach(async () => core.stop());

const list = async (): Promise<SignInList> => (await call(core, '/sign-ins')).body;
const one = async (id: string): Promise<SignIn> => (await list()).items.find((item) => item.id === id)!;
const post = (route: string, body: unknown = {}) => call(core, route, { method: 'POST', body });
const add = async (cli: string, name: string): Promise<SignIn> => {
  const made = await post('/sign-ins', { cli, name });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return made.body;
};
const folderOf = (id: string) => path.join(core.dataDir, 'sign-ins', id);
/** Signs in the way the user does: in the terminal, with what the page gave. */
const signIn = async (id: string, code = 'ok') => {
  assert.equal((await post(`/sign-ins/${id}/open`)).body.open, true);
  const terminal = await openTerminalAt(core, `/sign-ins/${id}/terminal`, id);
  await terminal.waitFor('Paste the code here');
  terminal.type(`${code}\r`);
  const now = await until(() => one(id), (item) => !item.open, 'the sign-in to end', 15_000);
  await terminal.close();
  return now;
};
const start = (memberId: string, mode = 'fresh') => post(`/members/${memberId}/sessions`, { mode });
const started = (name: 'claude' | 'codex', count: number) => until(() => clis.records(name), (all) => all.length === count, `start ${count} of ${name}`, 15_000);
const end = async (memberId: string) => {
  const session = (await call(core, `/members/${memberId}`)).body.session;
  await call(core, `/sessions/${session.id}`, { method: 'DELETE' });
  await until(async () => (await call(core, `/members/${memberId}`)).body.session.state, (state) => state !== 'running', 'the session to end', 15_000);
};

test('Claude Code and Codex have only what was made in LUDYN; Antigravity CLI has the one it already uses', windowsOnly, async () => {
  const all = await list();
  assert.deepEqual(all.items.map((item) => [item.id, item.cli, item.name]), [[SIGNED_IN['claude-code'], 'claude-code', 'LUDYN 專用'], [SIGNED_IN.codex, 'codex', 'LUDYN 專用'], ['default-antigravity', 'antigravity', null]]);
  assert.deepEqual(all.canAdd, ['claude-code', 'codex']);
  assert.deepEqual((await post('/sign-ins/check')).body.items.map((item: SignIn) => item.state), ['in', 'in', 'in']);
  assert.equal((await post('/sign-ins', { cli: 'antigravity', name: 'two' })).body.code, 'one_sign_in_only');
});

test('two accounts of one CLI are signed in at once, and members run on both side by side', windowsOnly, async () => {
  const work = await add('claude-code', '公司');
  const own = await add('claude-code', '個人');
  assert.deepEqual([work.state, own.state], ['out', 'out']);
  assert.equal((await signIn(work.id)).state, 'in');
  assert.equal((await one(own.id)).state, 'out', 'the other one is not touched');
  assert.equal((await signIn(own.id, 'wrong')).state, 'out', 'a code that is not right signs nobody in');
  assert.equal((await signIn(own.id)).state, 'in');
  assert.deepEqual(JSON.parse(readFileSync(path.join(folderOf(work.id), 'fake-signed-in.json'), 'utf8')).keys, [], 'no key from outside reaches it');

  const first = await addMember(core, projectId, { signIn: work.id });
  const second = await addMember(core, projectId, { signIn: own.id });
  const third = await addMember(core, projectId);
  for (const id of [first, second, third]) assert.equal((await start(id)).status, 201);
  const all = await started('claude', 3);
  assert.deepEqual(all.map((record) => record.env['CLAUDE_CONFIG_DIR']).sort(), [folderOf(work.id), folderOf(own.id), signedInFolder(core.dataDir, 'claude-code')].sort());
  for (const record of all) assert.equal((record as any).fullEnv.ANTHROPIC_API_KEY, undefined, 'no key from outside takes the account\'s place');
  assert.deepEqual((await call(core, `/projects/${projectId}/members`)).body.items.map((member: any) => member.signInName), ['公司', '個人', 'LUDYN 專用']);
});

test('Codex keeps each account in its own folder', windowsOnly, async () => {
  const made = await add('codex', '公司');
  assert.match(readFileSync(path.join(folderOf(made.id), 'config.toml'), 'utf8'), /^cli_auth_credentials_store = "file"$/m);
  assert.equal((await signIn(made.id)).state, 'in');
  await start(await addMember(core, projectId, { cli: 'codex', signIn: made.id }));
  const [record] = (await started('codex', 1)) as any[];
  assert.equal(record.fullEnv.CODEX_HOME, folderOf(made.id));
  assert.equal(record.fullEnv.CODEX_API_KEY, undefined);
});

test('a conversation is gone on with only under the sign-in it was held with', windowsOnly, async () => {
  const other = await add('claude-code', '公司');
  await signIn(other.id);
  const member = await addMember(core, projectId);
  await start(member);
  const first = (await started('claude', 1))[0]!.args;
  const conversation = first[first.indexOf('--session-id') + 1]!;
  await end(member);
  await call(core, `/members/${member}`, { method: 'PATCH', body: { signIn: other.id } });
  assert.equal((await start(member, 'resume')).body.launchMode, 'fresh', 'nothing to go on with there');
  assert.ok(!(await started('claude', 2))[1]!.args.includes('--resume'));
  await end(member);
  await call(core, `/members/${member}`, { method: 'PATCH', body: { signIn: '' } });
  assert.equal((await start(member, 'resume')).body.launchMode, 'resume');
  const third = (await started('claude', 3))[2]!.args;
  assert.equal(third[third.indexOf('--resume') + 1], conversation, 'the earlier conversation goes on');
});

test('a sign-in in use, open, or not this CLI\'s is refused; removing one takes its folder', windowsOnly, async () => {
  const made = await add('claude-code', '公司');
  const codex = await add('codex', '公司');
  const code = async (answer: Promise<{ body: any }>) => (await answer).body?.code;
  assert.equal(await code(post('/sign-ins', { cli: 'claude-code', name: ' 公司 ' })), 'sign_in_name_taken');
  assert.equal(await code(post('/sign-ins', { cli: 'claude-code', name: ' ' })), 'invalid_name');
  assert.equal(await code(post(`/projects/${projectId}/members`, { roleId: 'assistant', cli: 'claude-code', signIn: codex.id })), 'invalid_sign_in');
  const member = await addMember(core, projectId, { signIn: made.id });
  assert.equal((await one(made.id)).members, 1);
  assert.equal(await code(call(core, `/sign-ins/${made.id}`, { method: 'DELETE' })), 'sign_in_in_use');
  await call(core, `/members/${member}`, { method: 'PATCH', body: { signIn: '' } });
  await post(`/sign-ins/${made.id}/open`);
  assert.equal(await code(call(core, `/sign-ins/${made.id}`, { method: 'DELETE' })), 'sign_in_open');
  await post(`/sign-ins/${made.id}/stop`);
  // Closed by the user but not quite ended: it can be removed all the same.
  assert.equal((await call(core, `/sign-ins/${made.id}`, { method: 'PATCH', body: { name: '工作室' } })).body.name, '工作室');
  assert.equal((await call(core, `/sign-ins/${made.id}`, { method: 'DELETE' })).status, 204);
  assert.equal(existsSync(folderOf(made.id)), false);
  assert.deepEqual(readdirSync(path.join(core.dataDir, 'sign-ins')).sort(), [codex.id, ...Object.values(SIGNED_IN)].sort());
  assert.equal(await code(call(core, '/sign-ins/default-antigravity', { method: 'DELETE' })), 'default_sign_in');
});

test('every sign-in has limits of its own', () => {
  const db = new DatabaseSync(':memory:');
  const board = new UsageBoard(db, new EventHub());
  db.exec('CREATE TABLE usage_turns (session_id, member_id, project_id, cli, ended_at, cost_usd, tokens, kind)');
  board.signInName = (id) => (id === 'sin_a' ? '公司' : null);
  board.begin('s2', 'm2', 'p', 'claude-code', null, 'sin_a');
  board.begin('s1', 'm1', 'p', 'claude-code');
  const report = (usedPercent: number) => ({ model: null, effort: null, context: null, totalCostUsd: null, lastTurnTokens: null, quota: { fiveHour: { usedPercent, resetsAt: '2027-01-01T00:00:00.000Z' }, sevenDay: null } });
  board.report('s2', report(97));
  board.report('s1', report(12));
  const { quotas, notices } = board.overview();
  assert.deepEqual(quotas.map((quota) => [quota.signIn, quota.signInName, quota.fiveHour?.usedPercent]), [['', null, 12], ['sin_a', '公司', 97]]);
  assert.deepEqual(notices.map((notice) => [notice.signIn, notice.usedPercent]), [['sin_a', 97]]);
  board.dismiss('claude-code', 'fiveHour');
  assert.equal(board.overview().notices.length, 1, 'the other sign-in\'s line stays');
  board.dismiss('claude-code', 'fiveHour', 'sin_a');
  assert.equal(board.overview().notices.length, 0);
  db.close();
});

// ---- only LUDYN's own -----------------------------------------------------------------------------------------------------

const ownNow = async (cli: 'claude-code' | 'codex' = 'claude-code'): Promise<OwnSignIn> => ((await call(core, '/sign-ins/own')).body as OwnSignIns).items.find((item) => item.cli === cli)!;
const signInOf = async (memberId: string): Promise<string> => (await call(core, `/members/${memberId}`)).body.signIn;

/** A computer where nobody signed in inside LUDYN yet. */
const unasked = async () => {
  await core.stop();
  core = await startTestCore({ asksWhere: true, terminalHost: ptyHost(), env: { ...clis.env, FAKECLI_FULL_ENV: '1', ANTHROPIC_API_KEY: 'from-outside', CODEX_API_KEY: 'from-outside' } });
  projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('harbor') } })).body.id;
};
const starts = (name: 'claude' | 'codex') => clis.records(name).filter((one) => !['auth', 'login', '--version'].includes(one.args[0]!));

test('nobody signed in inside LUDYN yet: no Claude Code and no Codex starts; there is no other sign-in to be offered', windowsOnly, async () => {
  await unasked();
  assert.deepEqual((await list()).items.map((item) => item.id), ['default-antigravity']);
  for (const [cli, code] of [['claude-code', 'claude_sign_in_needed'], ['codex', 'codex_sign_in_needed']] as const) {
    const refused = await start(await addMember(core, projectId, { cli }));
    assert.deepEqual([refused.status, refused.body.code, refused.body.details], [409, code, { why: 'none' }]);
    const invited = await post(`/projects/${projectId}/members`, { roleId: 'assistant', cli, name: `新來的 ${cli}`, start: true });
    assert.equal(invited.body.startProblem.code, code);
    const needed = (await ownNow(cli)).needed!;
    assert.deepEqual([needed.why, needed.signIn], ['none', null]);
    assert.ok(needed.names.includes(`新來的 ${cli}`) && needed.names.length === 2, JSON.stringify(needed.names));
  }
  assert.equal((await post('/outside/messages', { text: '早安', language: 'zh-TW' })).body.code, 'claude_sign_in_needed');
  // None of the ways to say "the user's own" is one.
  const choose = (signInId: unknown) => call(core, '/sign-ins/own/chosen', { method: 'PUT', body: { signIn: signInId } });
  for (const signInId of ['', 'default-claude-code', 'default-codex', 'default-antigravity', 'sin_nothing', 7]) assert.equal((await choose(signInId)).body.code, 'invalid_sign_in');
  for (const signInId of ['default-claude-code', 'default-codex']) {
    assert.equal((await post(`/sign-ins/${signInId}/open`)).status, 404);
    assert.equal((await post(`/projects/${projectId}/members`, { roleId: 'assistant', cli: 'claude-code', signIn: signInId })).body.code, 'invalid_sign_in');
  }
  assert.equal((await post('/sign-ins/own', { cli: 'antigravity' })).body.code, 'invalid_cli');
  assert.deepEqual([starts('claude').length, starts('codex').length], [0, 0]);
  assert.notEqual((await start(await addMember(core, projectId, { cli: 'antigravity' }))).status, 409, 'agy has only the one it uses');
});

for (const cli of ['claude-code', 'codex'] as const) {
  const name = cli === 'codex' ? 'codex' : 'claude';
  const variable = cli === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR';
  test(`${cli}: signed in inside LUDYN, what waited starts; signed out again, nothing falls back`, windowsOnly, async () => {
    await unasked();
    const member = await addMember(core, projectId, { cli });
    await post(`/members/${member}/quests`, { title: '修門', text: '修門' });
    assert.equal((await start(member)).status, 409);
    assert.equal((await post('/sign-ins/own/use', { cli })).status, 404, 'none was made');
    const made = (await post('/sign-ins/own', { cli })).body as SignIn;
    assert.deepEqual([made.name, made.cli], ['LUDYN 專用', cli]);
    assert.equal(((await post('/sign-ins/own', { cli })).body as SignIn).id, made.id, 'the same one again');
    assert.equal((await post('/sign-ins/own/use', { cli })).body.code, 'sign_in_not_in');
    await signIn(made.id);
    assert.deepEqual((await post('/sign-ins/own/use', { cli })).body, { members: 1 });
    assert.deepEqual([(await ownNow(cli)).chosen, (await ownNow(cli)).needed], [made.id, null]);
    // It had a quest waiting: it is started by itself.
    await until(() => starts(name), (all) => all.length === 1, 'the member that waited', 15_000);
    assert.equal((starts(name)[0] as any).fullEnv[variable], folderOf(made.id));
    for (const asked of [{}, { signIn: '' }]) assert.equal(await signInOf(await addMember(core, projectId, { cli, ...asked })), made.id);
    const other = await add(cli, '公司');
    assert.equal(await signInOf(await addMember(core, projectId, { cli, signIn: other.id })), other.id);
    // Signed out there: refused.
    rmSync(path.join(folderOf(made.id), 'fake-signed-in.json'));
    await post('/sign-ins/check', { id: made.id, again: true });
    assert.deepEqual((await start(await addMember(core, projectId, { cli }))).body.details, { why: 'out' });
    assert.deepEqual([(await ownNow(cli)).needed!.why, (await ownNow(cli)).needed!.signIn], ['out', made.id]);
    assert.equal(starts(name).length, 1);
  });
}

test('which one LUDYN uses: the user\'s choice, else the oldest; the chosen one removed, the oldest again', windowsOnly, async () => {
  const other = await add('claude-code', '公司');
  const choose = (signInId: string) => call(core, '/sign-ins/own/chosen', { method: 'PUT', body: { signIn: signInId } });
  assert.equal((await ownNow()).chosen, SIGNED_IN['claude-code']);
  await choose(other.id);
  assert.deepEqual([(await ownNow()).chosen, (await ownNow('codex')).chosen], [other.id, SIGNED_IN.codex]);
  assert.equal((await call(core, `/sign-ins/${other.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await ownNow()).chosen, SIGNED_IN['claude-code']);
});

test('from an earlier LUDYN: the choice of the user\'s own is no choice any more, its members move, and the desk says so once', windowsOnly, async () => {
  await unasked();
  const member = await addMember(core, projectId, { cli: 'claude-code', name: '栩行' });
  const second = await addMember(core, projectId, { cli: 'codex', name: '小程' });
  await addMember(core, projectId, { cli: 'codex', name: '沒開始過的' });
  await core.core.close();
  const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
  for (const id of [member, second]) db.prepare("INSERT INTO sessions (id, member_id, state, launch_mode, conversation_id, columns, rows, started_at, sign_in) VALUES ('ses_' || ?, ?, 'exited', 'fresh', 'conv-' || ?, 80, 24, '2026-12-01T00:00:00.000Z', '')").run(id, id, id);
  db.exec('DELETE FROM sign_ins_moved');
  db.close();
  writeFileSync(path.join(core.dataDir, 'settings.jsonc'), '{ "signIns.claudeCode": "default-claude-code" }');
  await core.reopen();
  const said = async () => ((await call(core, '/sign-ins/own')).body as OwnSignIns).moved;
  assert.deepEqual(await said(), ['栩行', '小程']);
  assert.equal((await start(member)).body.code, 'claude_sign_in_needed');
  const made = (await post('/sign-ins/own', { cli: 'claude-code' })).body as SignIn;
  await signIn(made.id);
  await post('/sign-ins/own/use', { cli: 'claude-code' });
  assert.equal(await signInOf(member), made.id);
  assert.equal((await start(member, 'resume')).body.launchMode, 'fresh', 'the earlier conversation is not there');
  await post('/sign-ins/own/moved-seen');
  assert.equal(await said(), null);
  await core.restart();
  assert.equal(await said(), null);
});

test('work that is no member\'s goes through the same door', windowsOnly, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-own-sign-in-'));
  const db = openDatabase(path.join(dir, 'studio.sqlite'));
  try {
    const signIns = new SignIns({ db, events: new EventHub(), home: dir, env: { ...clis.env, CLAUDE_CONFIG_DIR: 'C:\\theirs', CODEX_HOME: 'C:\\theirs' }, host: ptyHost(), adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter } as never, cliPath: () => '' });
    for (const [cli, variable, code] of [['claude-code', 'CLAUDE_CONFIG_DIR', 'claude_sign_in_needed'], ['codex', 'CODEX_HOME', 'codex_sign_in_needed']] as const) {
      const folderNow = async () => (await signIns.signedInEnv(cli))[variable];
      assert.equal(signIns.env(cli, '')[variable], path.join(dir, 'sign-ins', 'none'), 'looked for without one: a folder that is not there');
      await assert.rejects(folderNow, { code }, 'none made');
      const { id } = signIns.makeOwn({ cli });
      await assert.rejects(folderNow, { code }, 'made, nobody signed in');
      writeFileSync(path.join(dir, 'sign-ins', id, 'fake-signed-in.json'), '{}');
      await signIns.useOwn({ cli });
      assert.equal(await folderNow(), path.join(dir, 'sign-ins', id));
      assert.equal(signIns.own().items.find((one) => one.cli === cli)!.needed, null);
      rmSync(path.join(dir, 'sign-ins', id, 'fake-signed-in.json'));
      await signIns.check({ id, again: true });
      await assert.rejects(folderNow, { code }, 'signed out there');
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

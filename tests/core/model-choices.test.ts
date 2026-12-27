import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fastFit, startChoice, versionOf, type ModelName } from '../../src/shared/model-catalog.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// The model a member is started with, fast mode with it, and what Claude Code's model names stand for as members report.

const named = (alias: string, name: string): ModelName[] => [{ alias, name, before: null, at: 't' }];

test('fast mode by version: one that has it, one started for it, one only by /fast in the terminal, none', () => {
  assert.equal(versionOf('opus', []), 'Opus 5.6', 'the documentation, until a member reported');
  assert.equal(versionOf('claude-opus-5-5', named('opus', 'Opus 5.7')), 'Opus 5.5');
  assert.equal(versionOf('claude-opus-5', []), 'Opus 5');
  assert.equal(versionOf('my-own', []), null);
  assert.deepEqual(['opus', 'opus[1m]', 'best', 'claude-opus-5-5', 'claude-opus-5-6', 'fable', 'sonnet', 'haiku', 'default', ''].map((model) => fastFit('claude-code', model, [])), ['older', 'older', 'older', 'yes', 'no', 'terminal', 'no', 'no', 'no', 'no']);
  assert.equal(fastFit('claude-code', 'opus', named('opus', 'Opus 5.5')), 'yes');
  assert.equal(fastFit('codex', 'opus', []), 'no');
  assert.deepEqual(startChoice('claude-code', 'opus[1m]', true, []), { model: 'claude-opus-5-5[1m]', fast: true });
  assert.deepEqual(startChoice('claude-code', 'opus', false, []), { model: 'opus', fast: false });
  assert.deepEqual(startChoice('claude-code', 'opus', true, named('opus', 'Opus 5.5')), { model: 'opus', fast: true });
  assert.deepEqual(startChoice('claude-code', 'fable', true, []), { model: 'fable', fast: false }, 'never said to be on where it is not');
});

let clis: FakeClis;
let core: TestCore;
let project: string;
before(async () => {
  clis = makeFakeClis(['claude', 'codex']);
  core = await startTestCore({ env: clis.env, terminalHost: ptyHost() });
  project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('castle') } })).body.id;
});
after(() => core.stop());

const settingsOf = (args: string[]) => JSON.parse(readFileSync(args[args.indexOf('--settings') + 1]!, 'utf8'));
/** Starts the member and returns how, and a way to report as its status line does. */
async function start(member: string) {
  const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: { mode: 'fresh' } })).body;
  const terminal = await openTerminal(core, session.id);
  await terminal.waitFor('READY');
  const { args } = clis.records('claude').find((one) => one.env['LUDYN_SESSION_ID'] === session.id)!;
  const relay = Buffer.from(/-EncodedCommand (\S+)/.exec(settingsOf(args).statusLine.command)![1]!, 'base64').toString('utf16le');
  const report = async (body: object) => {
    const answer = await fetch(/Create\('([^']+)'\)/.exec(relay)![1]!, { method: 'POST', headers: { Authorization: /'(Bearer [^']+)'/.exec(relay)![1]!, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(answer.status, 204);
  };
  const stop = async () => {
    await terminal.close();
    await call(core, `/sessions/${session.id}`, { method: 'DELETE' });
    await until(async () => (await call(core, `/members/${member}`)).body.now.running, (running) => running === false, 'the CLI to end', 15_000);
  };
  return { session, args, report, stop };
}
const names = async () => (await call(core, '/model-names')).body.items.map((one: ModelName) => [one.alias, one.name, one.before]);

test('a member with fast mode: given for that start with the model that has it; the user\'s own settings file is not touched', async () => {
  const member = await addMember(core, project, { name: '栩行', model: 'opus', fastMode: true });
  const first = await start(member);
  assert.equal(first.args[first.args.indexOf('--model') + 1], 'claude-opus-5-5');
  assert.equal(settingsOf(first.args).fastMode, true);
  assert.deepEqual(first.session.startedWith, { model: 'opus', effort: '', fastMode: true });
  await first.report({ model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, fast_mode: true });
  assert.equal((await call(core, `/members/${member}`)).body.usage.fast, true);
  assert.deepEqual(await names(), [], 'the version started for fast mode says nothing about "opus"');
  await first.stop();
  assert.equal((await call(core, `/members/${member}`, { method: 'PATCH', body: { fastMode: false } })).body.fastMode, false);
  const second = await start(member);
  assert.equal(second.args[second.args.indexOf('--model') + 1], 'opus');
  assert.equal(settingsOf(second.args).fastMode, false);
  await second.stop();
});

test('what a name stands for: learned from the first report of a start, marked new when it moved, until seen', async () => {
  const member = await addMember(core, project, { name: '千螢', model: 'opus[1m]' });
  const one = await start(member);
  await one.report({ model: { id: 'claude-opus-5-6', display_name: 'Opus 5.6' } });
  await one.report({ model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' } });
  assert.deepEqual(await names(), [['opus', 'Opus 5.6', null]], 'a later one may be the user\'s own choice in the terminal');
  await one.stop();
  const two = await start(member);
  await two.report({ model: { id: 'claude-opus-5-7', display_name: 'Opus 5.7' } });
  assert.deepEqual(await names(), [['opus', 'Opus 5.7', 'Opus 5.6']]);
  await two.stop();
  assert.equal((await call(core, '/model-names/seen', { method: 'POST' })).status, 204);
  assert.deepEqual(await names(), [['opus', 'Opus 5.7', null]]);
  const three = await start(member);
  await three.report({ model: { id: 'claude-sonnet-5-6', display_name: 'Sonnet 5.6' } });
  await three.stop();
  assert.deepEqual(await names(), [['opus', 'Opus 5.7', null]], 'another family is not what "opus" is');
});

test('another CLI has no fast mode', async () => {
  const member = await addMember(core, project, { name: '小碼', cli: 'codex', fastMode: true });
  assert.equal((await call(core, `/members/${member}`)).body.fastMode, false);
  assert.equal((await call(core, `/members/${member}`, { method: 'PATCH', body: { fastMode: 'yes' } })).body.code, 'invalid_argument');
});

import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, test } from 'node:test';
import { addMember, call, makeFakeClis, memberOf, openTerminal, ptyHost, startTestCore, until, untilState, type FakeClis, type TestCore } from './helpers.ts';

// Old item #11: another job for a member, and a second member like one. The stand-in CLI only.

describe('another job, and a copy of a member', () => {
  let clis: FakeClis;
  let core: TestCore;
  let projectId: string;
  let id: string;
  before(() => {
    clis = makeFakeClis(['claude', 'codex']);
  });
  beforeEach(async () => {
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body.id;
    id = await addMember(core, projectId);
  });
  afterEach(() => core.stop());
  const job = (body: unknown) => call(core, `/members/${id}/job`, { method: 'POST', body });
  const copy = (body: unknown) => call(core, `/members/${id}/duplicate`, { method: 'POST', body });
  const carries = async () => (await call(core, `/members/${id}/duplicate`)).body.carries;
  const begin = async () => {
    const session = (await call(core, `/members/${id}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    return { session, terminal };
  };

  test('never started: the job and the name change, and nothing is said', async () => {
    const response = await job({ roleId: 'tester', name: 'Newname', text: 'words' });
    assert.deepEqual([response.status, response.body.delivery, response.body.member.roleId, response.body.member.name], [200, 'none', 'tester', 'Newname']);
    assert.equal((await call(core, `/members/${id}/draft`)).body.text, '');
    assert.equal((await job({ roleId: 'nobody', name: 'x', text: '' })).body.code, 'invalid_role');
    assert.equal((await memberOf(core, id)).roleId, 'tester');
  });

  test('running: the same session goes on; a CLI that has not taken a turn gets no keys, the words wait in the box', async () => {
    const { session, terminal } = await begin();
    const response = await job({ roleId: 'tester', name: 'Newname', text: 'words' });
    assert.equal(response.body.delivery, 'in-box');
    assert.equal((await call(core, `/members/${id}/draft`)).body.text, 'words');
    assert.deepEqual([(await memberOf(core, id)).session!.id, (await memberOf(core, id)).session!.state], [session.id, 'running']);
    await terminal.close();
  });

  test('asleep: the words go under what is already in the box', async () => {
    const { terminal } = await begin();
    terminal.type('quit\r');
    await until(async () => (await memberOf(core, id)).session!.state !== 'running', (yes) => yes, 'the CLI to end');
    await call(core, `/members/${id}/draft`, { method: 'PUT', body: { text: 'mine', images: [] } });
    assert.equal((await job({ roleId: 'tester', name: 'Newname', text: 'words' })).body.delivery, 'in-box');
    assert.equal((await call(core, `/members/${id}/draft`)).body.text, 'mine\n\nwords');
    await terminal.close();
  });

  test('a copy before anything was said starts a new conversation', async () => {
    const { terminal } = await begin();
    assert.equal(await carries(), false);
    const made = await copy({ name: 'Second' });
    assert.equal(made.status, 201);
    assert.deepEqual([made.body.name, made.body.session.state], ['Second', 'running']);
    await until(async () => clis.record('claude').args[0] === '--session-id', (yes) => yes, 'a new conversation');
    assert.ok(!clis.record('claude').args.includes('--fork-session'));
    await terminal.close();
  });

  test('a copy after a turn takes the conversation along, under an ID of its own; role, model and instructions are the same', async () => {
    await call(core, `/members/${id}`, { method: 'PATCH', body: { model: 'sonnet', extraInstructions: 'only plans' } });
    const { terminal } = await begin();
    terminal.type('work\r');
    await untilState(core, id, 'finished');
    assert.equal(await carries(), true);
    const original = clis.record('claude').args[1];
    const made = (await copy({ name: 'Second' })).body;
    const from = await memberOf(core, id);
    assert.deepEqual([made.roleId, made.cli, made.model, made.extraInstructions, made.session.state], [from.roleId, from.cli, 'sonnet', 'only plans', 'running']);
    await until(async () => clis.record('claude').args.includes('--fork-session'), (yes) => yes, 'the copy to start');
    assert.deepEqual(clis.record('claude').args.slice(0, 3), ['--resume', original, '--fork-session']);
    const second = await openTerminal(core, made.session.id);
    await second.waitFor('READY');
    second.type('work\r');
    await untilState(core, made.id, 'finished');
    // Asleep and called again: its own conversation, not the one it was copied from.
    second.type('quit\r');
    await until(async () => (await memberOf(core, made.id)).session!.state !== 'running', (yes) => yes, 'the copy to end');
    const again = (await call(core, `/members/${made.id}/sessions`, { method: 'POST', body: { mode: 'resume' } })).body;
    const third = await openTerminal(core, again.id);
    await third.waitFor('READY');
    const args = clis.record('claude').args;
    assert.equal(args[0], '--resume');
    assert.notEqual(args[1], original);
    for (const one of [terminal, second, third]) await one.close();
  });

  test('on the list of the CLI itself nothing is typed by LUDYN until the first turn of the user; the chosen conversation is kept', async () => {
    const start = (body: unknown) => call(core, `/members/${id}/sessions`, { method: 'POST', body });
    const session = (await start({ mode: 'resume', pick: true })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    assert.equal(clis.record('claude').args[0], '--resume');
    assert.ok(clis.record('claude').args[1]!.startsWith('--'));
    await call(core, `/members/${id}/quests`, { method: 'POST', body: { title: 'a quest waiting', text: '' } });
    // Nor what the user writes in the box, sent, or set to send; nor after keys in the list that look like a turn.
    const put = (body: unknown) => call(core, `/members/${id}/draft`, { method: 'PUT', body });
    assert.equal((await memberOf(core, id)).onList, true);
    const sent = await call(core, `/members/${id}/messages`, { method: 'POST', body: { text: 'sent now', images: [] } });
    assert.deepEqual([sent.status, sent.body.code], [409, 'member_on_list']);
    terminal.type('look for something\r');
    assert.equal((await put({ text: 'set to send', images: [], sendAfterTurn: true })).body.sendAfterTurn, false);
    await new Promise((resolve) => setTimeout(resolve, 6000));
    for (const words of ['a quest waiting', 'sent now', 'set to send']) assert.ok(!terminal.text().includes(words), words);
    assert.equal((await call(core, `/members/${id}/draft`)).body.text, 'set to send');
    terminal.type('work\r');
    await terminal.waitFor('a quest waiting', 15_000);
    await call(core, `/sessions/${session.id}`, { method: 'DELETE' });
    await terminal.waitForExit();
    await terminal.close();
    const again = (await start({ mode: 'resume' })).body;
    const second = await openTerminal(core, again.id);
    await second.waitFor('READY');
    assert.deepEqual(clis.record('claude').args.slice(0, 2), ['--resume', '0a0a0a0a-1111-4222-8333-444455556666']);
    await second.close();
  });

  test('a draft set to send after the turn stays in the box when the list is opened', async () => {
    const { session, terminal } = await begin();
    terminal.type('work 4\r');
    await untilState(core, id, 'working');
    assert.equal((await call(core, `/members/${id}/draft`, { method: 'PUT', body: { text: 'later', images: [], sendAfterTurn: true } })).body.sendAfterTurn, true);
    await call(core, `/sessions/${session.id}`, { method: 'DELETE' });
    await terminal.waitForExit();
    await terminal.close();
    const again = (await call(core, `/members/${id}/sessions`, { method: 'POST', body: { mode: 'resume', pick: true } })).body;
    const list = await openTerminal(core, again.id);
    await list.waitFor('READY');
    // As the window does when its box is shown again.
    await call(core, `/members/${id}/draft`, { method: 'PUT', body: { text: 'later', images: [], sendAfterTurn: true } });
    await new Promise((resolve) => setTimeout(resolve, 2500));
    assert.ok(!list.text().includes('later'));
    assert.deepEqual((({ text, sendAfterTurn }) => [text, sendAfterTurn])((await call(core, `/members/${id}/draft`)).body), ['later', false]);
    await list.close();
  });

  test('a copy asks as the one it is copied from does, however loose the setting for everyone is', async () => {
    await call(core, '/settings?scope=global', { method: 'PATCH', body: { values: { 'cli.permissionMode': 'auto' } } });
    const own = await call(core, `/settings?scope=member:${id}`, { method: 'PATCH', body: { values: { 'cli.permissionMode': 'ask' } } });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    const made = (await copy({ name: 'Second' })).body;
    const terminal = await openTerminal(core, made.session.id);
    await terminal.waitFor('READY');
    const args = clis.record('claude').args;
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'default');
    await terminal.close();
  });

  test('a Codex member is copied without its conversation', async () => {
    id = (await call(core, `/projects/${projectId}/members`, { method: 'POST', body: { roleId: 'engineer', cli: 'codex' } })).body.id;
    const { terminal } = await begin();
    terminal.type('work\r');
    await untilState(core, id, 'finished');
    assert.equal(await carries(), false);
    await terminal.close();
  });
});

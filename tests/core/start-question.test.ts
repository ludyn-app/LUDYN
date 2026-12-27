import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { antigravityAdapter } from '../../src/core/adapters/antigravity.ts';
import { claudeCodeAdapter } from '../../src/core/adapters/claude-code.ts';
import { codexAdapter } from '../../src/core/adapters/codex.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// A CLI that asks something when it starts (whether to trust a folder, whether to add one): LUDYN types nothing until it
// is past that, whoever the words are from; then they go in one message at a time. The stand-in CLI only.

// The stand-in agy is a batch file, which cannot take a line break in an argument.
const oneLine: typeof antigravityAdapter = { ...antigravityAdapter, plan: (input) => { const plan = antigravityAdapter.plan(input); return { ...plan, args: plan.args.map((arg) => arg.replace(/\n/g, ' ')) }; } };
let clis: FakeClis;
let core: TestCore;
let work: string;
let hang: string;
let update: string;
let gone: string;
before(async () => {
  clis = makeFakeClis(['claude', 'codex', 'agy']);
  work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-start-question-'));
  hang = path.join(work, 'hang');
  update = path.join(work, 'update');
  gone = path.join(work, 'gone');
  core = await startTestCore({ env: { ...clis.env, FAKECLI_HANG_IF: hang, FAKECLI_UPDATE_IF: update, FAKECLI_NO_CONVERSATION_IF: gone }, terminalHost: ptyHost(), adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: oneLine } });
});
after(async () => {
  await core.stop();
  rmSync(work, { recursive: true, force: true });
});
const api = async (method: string, route: string, body?: unknown) => {
  const answer = await call(core, route, body === undefined ? { method } : { method, body });
  assert.ok(answer.status < 300, `${method} ${route}: ${answer.status} ${JSON.stringify(answer.body)}`);
  return answer.body;
};

test('a quest called off, a new one and a word from the user wait for the start question, then go in as three messages', async () => {
  const project = (await api('POST', '/projects', { folderPath: core.makeFolder('castle') })).id;
  const member = await addMember(core, project, { name: '栩行' });
  const first = await api('POST', `/members/${member}/sessions`, { mode: 'fresh' });
  const old = (await api('POST', `/members/${member}/quests`, { title: '舊的', text: '先做這件' })).id;
  const before = await openTerminal(core, first.id);
  await before.waitFor(/echo:.*舊的/, 20_000);
  await before.close();
  await api('DELETE', `/sessions/${first.id}`);
  await until(async () => (await api('GET', `/members/${member}`)).now.running, (running) => running === false, 'the CLI to end', 15_000);

  writeFileSync(hang, '');
  const second = await api('POST', `/members/${member}/sessions`, { mode: 'fresh' });
  const terminal = await openTerminal(core, second.id);
  await terminal.waitFor('Do you trust');
  await api('POST', `/quests/${old}/drop`, {});
  await api('POST', `/members/${member}/quests`, { title: '新的', text: '改做這件' });
  const refused = await call(core, `/members/${member}/messages`, { method: 'POST', body: { text: '我說一句', images: [] } });
  assert.deepEqual([refused.status, refused.body.code], [409, 'member_working']);
  // What the message box does with that answer.
  await api('PUT', `/members/${member}/draft`, { text: '我說一句', images: [], sendAfterTurn: true });
  await new Promise((resolve) => setTimeout(resolve, 4000));
  assert.ok(!/answered:|舊的|新的|我說一句/.test(terminal.text()), terminal.text());

  terminal.type('yes\r');
  await terminal.waitFor('READY');
  const lines = () => terminal.text().split(/\r?\n/).filter((line) => line.startsWith('echo:'));
  const seen = await until(lines, (all) => all.length >= 3, 'three messages', 45_000);
  const kinds = seen.map((line) => ['我說一句', '舊的', '新的'].filter((word) => line.includes(word)));
  assert.ok(kinds.every((one) => one.length === 1), JSON.stringify(seen));
  assert.ok(kinds.flat().indexOf('舊的') < kinds.flat().indexOf('新的'), 'called off first, then the new one');
  await terminal.close();
});

test('Codex does not say when it is past that question: what waits for the member goes along on its command line, the next one once the first is out of its hands', async () => {
  rmSync(hang, { force: true });
  const project = (await api('POST', '/projects', { folderPath: core.makeFolder('tower') })).id;
  const member = await addMember(core, project, { name: '小碼', cli: 'codex' });
  const first = await api('POST', `/members/${member}/quests`, { title: '第一張', text: '先做這件\n再看結果' });
  writeFileSync(hang, '');
  const session = await api('POST', `/members/${member}/sessions`, { mode: 'fresh' });
  assert.equal(session.firstMessageTaken, undefined, 'not the user\'s words');
  const terminal = await openTerminal(core, session.id);
  await terminal.waitFor('Do you trust');
  const { args } = clis.record('codex');
  // The stand-in is a batch file, which carries no line break: on one line then.
  assert.match(args[args.indexOf('--') + 1]!, /第一張.*先做這件 再看結果/);
  await api('POST', `/members/${member}/quests`, { title: '第二張', text: '再做這件' });
  await new Promise((resolve) => setTimeout(resolve, 7000));
  assert.ok(!/answered:|第二張/.test(terminal.text()), terminal.text());
  terminal.type('yes\r');
  await terminal.waitFor('READY');
  const lines = () => terminal.text().split(/\r?\n/).filter((line) => line.startsWith('echo:'));
  await until(lines, (all) => all.length >= 1, 'the first quest', 45_000);
  await new Promise((resolve) => setTimeout(resolve, 6000));
  assert.ok(lines().length === 1 && lines()[0]!.includes('第一張'), 'its turn is over, the quest is still in hand: ' + JSON.stringify(lines()));
  await api('POST', `/quests/${first.id}/drop`, { reason: '' });
  const seen = await until(lines, (all) => all.some((line) => line.includes('再做這件')), 'the second quest', 45_000);
  assert.equal(seen.filter((line) => line.includes('再做這件')).length, 1, JSON.stringify(seen));
  await terminal.close();
});

test('agy: nothing goes in before the turn it begins with is reported; the status it tells before that is not enough', async () => {
  const project = (await api('POST', '/projects', { folderPath: core.makeFolder('bridge') })).id;
  const member = await addMember(core, project, { name: '彩芽', cli: 'antigravity' });
  writeFileSync(hang, '');
  const session = await api('POST', `/members/${member}/sessions`, { mode: 'fresh' });
  const terminal = await openTerminal(core, session.id);
  await terminal.waitFor('Do you trust');
  // As the real one may: a status while it still asks.
  const { args } = clis.record('agy');
  const command = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1]!, 'utf8')).statusLine.command as string;
  for (const state of ['initializing', 'idle']) {
    const told = await fetch(/(http\S+)$/.exec(command)![1]!, { method: 'POST', headers: { Authorization: `Bearer ${/--oauth2-bearer (\S+)/.exec(command)![1]}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_state: state }) });
    assert.equal(told.status, 204);
  }
  await api('POST', `/members/${member}/quests`, { title: '畫封面', text: '做這件' });
  await new Promise((resolve) => setTimeout(resolve, 5000));
  assert.ok(!/answered:|畫封面/.test(terminal.text()), terminal.text());
  terminal.type('yes\r');
  await terminal.waitFor(/echo:.*畫封面/, 30_000);
  await terminal.close();
});

const codexAtUpdate = async (folder: string, name: string) => {
  rmSync(hang, { force: true });
  writeFileSync(update, '');
  const project = (await api('POST', '/projects', { folderPath: core.makeFolder(folder) })).id;
  const member = await addMember(core, project, { name, cli: 'codex' });
  const session = await api('POST', `/members/${member}/sessions`, { mode: 'fresh' });
  const terminal = await openTerminal(core, session.id);
  await terminal.waitFor('1. Update now');
  return { member, session, terminal };
};
const running = async (member: string) => (await api('GET', `/members/${member}/sessions`)).items.find((one: { state: string }) => one.state === 'running');

test('Codex started with nothing, standing at "Update now": a quest and a message from the user are never typed there', async () => {
  for (const [folder, words, give] of [
    ['well', '挖一口井', (member: string) => api('POST', `/members/${member}/quests`, { title: '水井', text: '挖一口井' })],
    ['mill', '蓋一座磨坊', (member: string) => api('POST', `/members/${member}/messages`, { text: '蓋一座磨坊', images: [] })],
  ] as Array<[string, string, (member: string) => Promise<unknown>]>) {
    const { member, session, terminal } = await codexAtUpdate(folder, `小碼${folder}`);
    await give(member);
    // It is started again with the words on its command line, and stands at the same question.
    const next = await until(() => running(member), (one) => one && one.id !== session.id, 'the CLI started again with the words', 15_000);
    const again = await openTerminal(core, next.id);
    await again.waitFor('1. Update now');
    assert.match(clis.record('codex').args.at(-1)!, new RegExp(words));
    await new Promise((resolve) => setTimeout(resolve, 4000));
    assert.doesNotMatch(terminal.text() + again.text(), /UPDATING/);
    assert.equal((await running(member)).id, next.id, 'once, not again and again');
    assert.equal((await running(member)).begunAgain, true, 'the talk page says so');
    // What comes while it stands there waits for the end of its first turn.
    await api('POST', `/members/${member}/quests`, { title: '後來的', text: '再做這件' });
    // It says in the crew list that it waits, and the desk has no card to type into.
    await until(async () => (await api('GET', `/members/${member}`)).now.question, (question) => question?.atStart === 'asks', 'the crew list to say so', 15_000);
    assert.deepEqual((await api('GET', '/desk')).items.filter((item: { memberId: string }) => item.memberId === member), []);
    again.type('2\r');
    await again.waitFor(new RegExp(`echo:.*${words}`), 20_000);
    // A quest that was given first is taken away: only then does the later one go in.
    for (const quest of (await api('GET', '/quests')).items) if (quest.title === '水井' && quest.holderMemberId === member) await api('POST', `/quests/${quest.id}/drop`, { reason: '' });
    await again.waitFor(/echo:.*後來的/, 45_000);
    await until(async () => (await api('GET', `/members/${member}`)).now.question, (question) => question === null, 'the crew list to let go', 15_000);
    await terminal.close();
    await again.close();
  }
});

test('once the user typed in that terminal, it is not started again: the words wait and the crew list says so', async () => {
  const { member, session, terminal } = await codexAtUpdate('gate', '小門');
  terminal.type('1');
  await new Promise((resolve) => setTimeout(resolve, 300));
  await api('POST', `/members/${member}/quests`, { title: '城門', text: '修城門' });
  await until(async () => (await api('GET', `/members/${member}`)).now.question, (question) => question?.atStart === 'words', 'the crew list to say so', 15_000);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  assert.equal((await running(member)).id, session.id);
  assert.doesNotMatch(terminal.text(), /UPDATING|修城門/);
  // The user's press starts it again, with all that waits: the quest and the message set to send.
  await api('PUT', `/members/${member}/draft`, { text: '漆成紅色', images: [], sendAfterTurn: true });
  await api('POST', `/members/${member}/begin`);
  const next = await until(() => running(member), (one) => one && one.id !== session.id, 'the CLI started again', 15_000);
  const again = await openTerminal(core, next.id);
  await again.waitFor('1. Update now');
  assert.match(clis.record('codex').args.at(-1)!, /修城門.*漆成紅色/);
  assert.equal((await api('GET', `/members/${member}/draft`)).text, '', 'it went along');
  assert.doesNotMatch(terminal.text() + again.text(), /UPDATING/);
  await terminal.close();
  await again.close();
});

test('words its command line cannot carry (a batch file and "!"): neither typed nor started again, until the user presses', async () => {
  const { member, session, terminal } = await codexAtUpdate('tide', '小潮');
  const quest = (await api('POST', `/members/${member}/quests`, { title: '潮水', text: '小心!快退潮了' })).id;
  await until(async () => (await api('GET', `/members/${member}`)).now.question, (question) => question?.atStart === 'words', 'the crew list to say so', 15_000);
  await new Promise((resolve) => setTimeout(resolve, 5000));
  assert.equal((await running(member)).id, session.id);
  assert.doesNotMatch(terminal.text(), /UPDATING|退潮/);
  // Said as long as it waits, and no longer.
  assert.equal((await api('GET', `/members/${member}`)).now.question.atStart, 'words');
  await api('POST', `/quests/${quest}/drop`, {});
  await api('POST', `/members/${member}/quests`, { title: '第二件', text: '又來了!' });
  await api('POST', `/members/${member}/begin`);
  const next = await until(() => running(member), (one) => one && one.id !== session.id, 'the CLI started again', 15_000);
  const again = await openTerminal(core, next.id);
  await again.waitFor('1. Update now');
  assert.match(clis.record('codex').args.at(-1)!, /又來了！/, 'written full-width');
  assert.doesNotMatch(again.text(), /UPDATING/);
  await terminal.close();
  await again.close();
  const none = await call(core, `/members/${member}/begin`, { method: 'POST' });
  assert.deepEqual([none.status, none.body.code], [409, 'nothing_to_begin']);
  rmSync(update, { force: true });
});

test('two quests that wait go along together, and it is started again once', async () => {
  const { member, session } = await codexAtUpdate('twins', '小雙');
  const project = (await api('GET', `/members/${member}`)).projectId;
  await api('DELETE', `/sessions/${session.id}`);
  await until(async () => (await api('GET', `/members/${member}`)).now.running, (now) => now === false, 'the CLI to end', 15_000);
  void project;
  const started = await api('POST', `/members/${member}/sessions`, { mode: 'fresh' });
  await Promise.all([api('POST', `/members/${member}/quests`, { title: '甲件', text: '做甲' }), api('POST', `/members/${member}/quests`, { title: '乙件', text: '做乙' })]);
  await until(() => running(member), (one) => one && one.id !== started.id, 'the CLI started again', 15_000);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const sessions = (await api('GET', `/members/${member}/sessions`)).items.filter((one: { begunAgain: boolean }) => one.begunAgain);
  assert.equal(sessions.length, 1);
  rmSync(update, { force: true });
});

test('a conversation Claude Code does not have: a new one begins by itself, says so, and nobody crashed', async () => {
  const project = (await api('POST', '/projects', { folderPath: core.makeFolder('harbor') })).id;
  const member = await addMember(core, project, { name: '祈澄' });
  const first = await api('POST', `/members/${member}/sessions`, { mode: 'fresh' });
  await (await openTerminal(core, first.id)).waitFor('READY');
  await api('DELETE', `/sessions/${first.id}`);
  await until(async () => (await api('GET', `/members/${member}`)).now.running, (now) => now === false, 'the CLI to end', 15_000);
  writeFileSync(gone, '');
  await api('POST', `/members/${member}/sessions`, { mode: 'resume' });
  const session = await until(() => running(member), (one) => one?.launchMode === 'fresh', 'a new conversation', 20_000);
  assert.equal(session.conversationLost, true);
  await (await openTerminal(core, session.id)).waitFor('READY');
  assert.equal((await api('GET', `/members/${member}`)).now.crashedAt, null);
  rmSync(gone, { force: true });
});

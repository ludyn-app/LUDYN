import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { DENIED_MESSAGE } from '../../src/core/worksheet/worksheet.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore } from './helpers.ts';

// The worksheet with a stand-in Claude Code (#13). The stand-in calls the hooks in the settings file LUDYN wrote, the
// way Claude Code does, and holds a permission request or a question until LUDYN answers.

async function until<T>(read: () => Promise<T | null | undefined | false>, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function setUp() {
  const clis = makeFakeClis(['claude']);
  const core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  const folder = core.makeFolder('game');
  // The project's own scripts, so that "npm run build" is recognised as its build (not a heavy item).
  writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ scripts: { build: 'tsc', test: 'node --test' } }));
  const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body;
  const member = await addMember(core, project.id, { roleId: 'engineer', cli: 'claude-code' });
  const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
  const terminal = await openTerminal(core, session.id);
  await terminal.waitFor('READY');
  const sheet = async () => (await call(core, `/members/${member}/sheet`)).body.items as any[];
  const lastTurn = async () => (await sheet()).at(-1);
  const waitingCard = (kind: string) =>
    until(async () => (await lastTurn())?.items.find((item: any) => item.kind === kind && item.state === 'waiting'), `a waiting ${kind} card`);
  return { clis, core, member, session, terminal, sheet, lastTurn, waitingCard };
}

test('one turn: prompt, command, changed file, a permission card answered in LUDYN, the last words; the CLI got it', async () => {
  const { core, terminal, lastTurn, waitingCard, clis } = await setUp();
  try {
    const started = clis.record('claude');
    const settings = JSON.parse(readFileSync(started.args[started.args.indexOf('--settings') + 1]!, 'utf8'));
    assert.equal(settings.hooks.PermissionRequest[0].hooks[0].timeout, 3600, 'held for an hour, then Claude Code asks in its terminal');
    assert.equal(settings.hooks.PreToolUse[0].matcher, 'AskUserQuestion');
    assert.deepEqual(settings.hooks.PermissionRequest[0].hooks[0].headers, { Authorization: 'Bearer $LUDYN_ANSWER_TOKEN' }, 'the token comes from the environment, not written in the file');
    const everyTool = settings.hooks.PreToolUse.find((group: any) => group.matcher === '*');
    assert.deepEqual(everyTool.hooks[0].headers, { Authorization: 'Bearer $LUDYN_SIGNAL_TOKEN' }, 'every tool as it starts, reported with the signal token from the environment');
    terminal.type('start\r');
    terminal.type('run npm test\r');
    await terminal.waitFor('ran npm test');
    terminal.type('edit src/save.ts\r');
    await terminal.waitFor('edited src/save.ts');
    terminal.type('permission npm run build\r');
    const card = await waitingCard('permission');
    assert.equal(card.summary, 'npm run build');
    assert.equal(card.source, 'hook');
    // Nothing answers it but the user's click: it is still waiting a while later.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal((await lastTurn()).items.find((item: any) => item.id === card.id).state, 'waiting');
    const answered = await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { behavior: 'allow' } });
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    await terminal.waitFor('permission -> allow');
    terminal.type('say 存檔改好了，測試都過了。\r');
    await terminal.waitFor('said');
    const turn = await until(async () => {
      const found = await lastTurn();
      return found?.endedAt ? found : null;
    }, 'the turn to end');
    assert.equal(turn.report, '存檔改好了，測試都過了。');
    assert.deepEqual(
      turn.items.map((item: any) => [item.kind, item.command ?? item.path ?? item.summary]),
      [['command', 'npm test'], ['change', 'src/save.ts'], ['permission', 'npm run build'], ['command', 'npm run build']],
    );
    const permission = turn.items.find((item: any) => item.kind === 'permission');
    assert.equal(permission.state, 'answered');
    assert.equal(permission.answer.behavior, 'allow');
    assert.equal(permission.result.ran, true, 'what the CLI really did: the command ran');
    // An answered card takes no second answer.
    assert.equal((await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { behavior: 'deny' } })).status, 409);
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('a heavy item: marked with its reason; allowed only when held for 0.8 s, which the screen reports', async () => {
  const { core, terminal, waitingCard } = await setUp();
  try {
    terminal.type('start\r');
    terminal.type('permission rm -rf build\r');
    const card = await waitingCard('permission');
    assert.deepEqual(card.heavy, { reasons: ['delete'] });
    const quick = await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { behavior: 'allow' } });
    assert.deepEqual([quick.status, quick.body.code], [422, 'hold_to_allow']);
    const short = await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { behavior: 'allow', heldMs: 500 } });
    assert.deepEqual([short.status, short.body.code], [422, 'hold_to_allow']);
    const held = await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { behavior: 'allow', heldMs: 820 } });
    assert.equal(held.status, 200, JSON.stringify(held.body));
    await terminal.waitFor('permission -> allow');
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('wet ink: a stamped answer waits 1.5 s and can be taken back; sent at once when asked; a heavy one waits 3 s', async () => {
  const { core, terminal, waitingCard, lastTurn } = await setUp();
  const itemOf = async (id: string) => (await lastTurn()).items.find((item: any) => item.id === id);
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    terminal.type('start\r');
    terminal.type('permission npm run build\r');
    const card = await waitingCard('permission');
    const stamped = (await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { behavior: 'allow' } })).body;
    assert.equal(stamped.state, 'stamped');
    const left = Date.parse(stamped.inkUntil) - Date.now();
    assert.ok(left > 1000 && left <= 1500, `about 1.5 s of wet ink (${left} ms left)`);
    await wait(700);
    assert.ok(!terminal.text().includes('permission -> allow'), 'nothing sent while the ink is wet');
    // Taken back: the card waits again; nothing went out.
    assert.equal((await call(core, `/sheet-items/${card.id}/withdraw`, { method: 'POST' })).body.state, 'waiting');
    await wait(1200);
    assert.ok(!terminal.text().includes('permission -> '), 'still nothing after the ink would have dried');
    assert.equal((await itemOf(card.id)).state, 'waiting');
    // Answered again and sent at once (Enter pressed again).
    await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { behavior: 'deny' } });
    const sent = await call(core, `/sheet-items/${card.id}/send-now`, { method: 'POST' });
    assert.equal(sent.body.state, 'answered');
    await terminal.waitFor('permission -> deny', 1000);
    assert.equal((await call(core, `/sheet-items/${card.id}/withdraw`, { method: 'POST' })).status, 409, 'once sent, it cannot be taken back');

    terminal.type('permission rm -rf build\r');
    const heavy = await until(async () => (await lastTurn())?.items.find((item: any) => item.kind === 'permission' && item.state === 'waiting' && item.heavy), 'the heavy card');
    const heavyStamp = (await call(core, `/sheet-items/${heavy.id}/answer`, { method: 'POST', body: { behavior: 'allow', heldMs: 900 } })).body;
    const heavyLeft = Date.parse(heavyStamp.inkUntil) - Date.now();
    assert.ok(heavyLeft > 2500 && heavyLeft <= 3000, `about 3 s for a heavy item (${heavyLeft} ms left)`);
    await wait(2000);
    assert.ok(!terminal.text().includes('permission -> allow'), 'a heavy item still wet at 2 s');
    await terminal.waitFor('permission -> allow', 3000);
    assert.equal((await itemOf(heavy.id)).state, 'answered');
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('wet ink: when the CLI goes on before the ink is dry (answered in the terminal), nothing is sent', async () => {
  const { core, terminal, waitingCard, lastTurn } = await setUp();
  try {
    terminal.type('start\r');
    terminal.type('permission-gives-up npm run build\r');
    const card = await waitingCard('permission');
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.equal((await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { behavior: 'allow' } })).body.state, 'stamped');
    // The CLI gives up at 2 s, before the ink (until about 2.4 s) is dry.
    await terminal.waitFor('permission -> given up', 3000);
    const settled = await until(async () => {
      const item = (await lastTurn()).items.find((one: any) => one.id === card.id);
      return item.state === 'terminal' ? item : null;
    }, 'the card to go to the terminal');
    assert.equal(settled.answer ?? null, null, 'LUDYN sent nothing');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.ok(!terminal.text().includes('permission -> allow'));
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('the waiting tray: every member\'s waiting cards, oldest first, with the quest each member is on and what the turn did so far; gone once answered', async () => {
  const { core, terminal, waitingCard, member } = await setUp();
  const project = (await call(core, `/members/${member}`)).body.projectId;
  const other = await addMember(core, project, { roleId: 'designer', cli: 'claude-code' });
  const otherSession = (await call(core, `/members/${other}/sessions`, { method: 'POST', body: {} })).body;
  const otherTerminal = await openTerminal(core, otherSession.id);
  try {
    await otherTerminal.waitFor('READY');
    // A quest delivered to the first member: its cards belong to that quest (the tray is ordered by quests).
    const quest = (await call(core, `/members/${member}/quests`, { method: 'POST', body: { title: '存檔系統', text: '做存檔' } })).body;
    await terminal.waitFor('echo:[LUDYN quest');
    terminal.type('start\r');
    terminal.type('run npm test\r');
    await terminal.waitFor('ran npm test');
    terminal.type('permission npm run build\r');
    const first = await waitingCard('permission');
    otherTerminal.type('start\r');
    otherTerminal.type('ask-card\r');
    const tray = async () => (await call(core, '/sheet/waiting')).body.items as any[];
    const both = await until(async () => {
      const items = await tray();
      return items.length === 2 ? items : null;
    }, 'two cards in the tray');
    assert.deepEqual(both.map((card) => [card.memberId, card.item.kind]), [[member, 'permission'], [other, 'question']], 'oldest first');
    assert.deepEqual(both[0].soFar, ['npm test'], 'what the turn did before the card');
    assert.deepEqual(both.map((card) => card.questId), [quest.id, null], 'the quest each member is on; none for the other');
    await call(core, `/sheet-items/${first.id}/answer`, { method: 'POST', body: { behavior: 'allow' } });
    assert.equal((await tray())[0].item.state, 'stamped', 'still there while the ink is wet');
    await terminal.waitFor('permission -> allow');
    assert.deepEqual((await tray()).map((card) => card.memberId), [other], 'gone once sent');
  } finally {
    await otherTerminal.close();
    await terminal.close();
    await core.stop();
  }
});

test('a permission said no to: the CLI is told no, and at the end of the turn the card says it did not run', async () => {
  const { core, terminal, lastTurn, waitingCard } = await setUp();
  try {
    terminal.type('start\r');
    terminal.type('permission rm -rf build\r');
    const card = await waitingCard('permission');
    await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { behavior: 'deny' } });
    await terminal.waitFor('permission -> deny');
    // The CLI is told who decided and where.
    await terminal.waitFor(DENIED_MESSAGE);
    terminal.type('say 好，我不刪。\r');
    await terminal.waitFor('said');
    const ended = await until(async () => {
      const found = await lastTurn();
      return found?.endedAt ? found : null;
    }, 'the turn to end');
    const item = ended.items.find((one: any) => one.id === card.id);
    assert.equal(item.answer.behavior, 'deny');
    assert.equal(item.result.ran, false);
    assert.ok(!ended.items.some((one: any) => one.kind === 'command'), 'no command ran');
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('a question card: one option, or words of the user\'s own (親批); wrong answers are refused; the CLI reports what it got', async () => {
  const { core, member, terminal, lastTurn, waitingCard } = await setUp();
  try {
    terminal.type('start\r');
    terminal.type('ask-card\r');
    const card = await waitingCard('question');
    assert.deepEqual(card.questions, [{ question: 'Which color?', header: 'Color', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }], multiSelect: false }]);
    const answer = (body: unknown) => call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body });
    assert.equal((await answer({ answers: { 'Which color?': 'Green' } })).status, 422, 'not an option');
    assert.equal((await answer({ answers: { 'Which color?': ['Red', 'Blue'] } })).status, 422, 'one choice only');
    assert.equal((await answer({ answers: {} })).status, 422, 'no answer');
    assert.equal((await answer({ answers: { 'Which color?': 'Blue' } })).status, 200);
    await terminal.waitFor('answers -> {"Which color?":"Blue"}');
    const done = await until(async () => (await lastTurn()).items.find((item: any) => item.id === card.id && item.result), 'the real result');
    assert.equal(done.state, 'answered');
    assert.deepEqual(done.result.answers, { 'Which color?': 'Blue' });

    terminal.type('ask-card\r');
    const second = await until(async () => (await lastTurn()).items.find((item: any) => item.kind === 'question' && item.state === 'waiting' && item.id !== card.id), 'a second card');
    assert.equal((await call(core, `/sheet-items/${second.id}/answer`, { method: 'POST', body: { answers: {}, note: '都不要，用綠色' } })).status, 200);
    await terminal.waitFor('answers -> {"Which color?":"都不要，用綠色"}');
    // On the decision wall once the ink is dry: the option, and the user's own words.
    const project = (await call(core, `/members/${member}`)).body.projectId;
    const wall = await until(async () => {
      const items = (await call(core, `/projects/${project}/decisions`)).body.items as any[];
      return items.length === 2 ? items : null;
    }, 'two decisions on the wall');
    const name = (await call(core, `/members/${member}`)).body.name;
    assert.deepEqual(
      wall.map((entry) => [entry.kind, entry.source, entry.ref, entry.question, entry.options.map((one: any) => [one.text, one.by]), entry.chosen, entry.chosenText, entry.raisedBy, entry.raisedName]),
      [
        ['question', 'slip', `${second.id}#0`, { text: 'Which color?' }, [['Red', name], ['Blue', name]], null, '都不要，用綠色', member, name],
        ['question', 'slip', `${card.id}#0`, { text: 'Which color?' }, [['Red', name], ['Blue', name]], 1, 'Blue', member, name],
      ],
    );
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('answered in the terminal first: the card shows what the CLI really got and where, not what LUDYN would have sent', async () => {
  const { core, member, terminal, lastTurn, waitingCard } = await setUp();
  try {
    terminal.type('start\r');
    terminal.type('ask-card-in-terminal Red\r');
    const card = await waitingCard('question');
    await terminal.waitFor('hook -> given up');
    const settled = await until(async () => {
      const item = (await lastTurn()).items.find((one: any) => one.id === card.id);
      return item.result ? item : null;
    }, 'the terminal answer');
    assert.equal(settled.state, 'terminal', 'answered in the terminal');
    assert.equal(settled.answer ?? null, null, 'LUDYN sent nothing');
    assert.deepEqual(settled.result.answers, { 'Which color?': 'Red' });
    // Clicking now changes nothing the CLI got.
    assert.equal((await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { answers: { 'Which color?': 'Blue' } } })).status, 409);
    // On the wall, without a choice: answered in the terminal.
    const project = (await call(core, `/members/${member}`)).body.projectId;
    const wall = (await call(core, `/projects/${project}/decisions`)).body.items as any[];
    assert.deepEqual(wall.map((entry) => [entry.kind, entry.ref, entry.chosen, entry.chosenText]), [['terminal', `${card.id}#0`, null, '']]);
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('the answer token asks only for its own session; the signal and app tokens cannot ask', async () => {
  const { core, terminal, clis, session } = await setUp();
  try {
    const started = clis.record('claude');
    const answerToken = started.env['LUDYN_ANSWER_TOKEN']!;
    const signalToken = started.env['LUDYN_SIGNAL_TOKEN']!;
    assert.ok(answerToken && answerToken !== signalToken);
    const ask = (id: string, token: string | null) => call(core, `/sessions/${id}/asks?kind=permission`, { method: 'POST', token, body: { tool_name: 'AskUserQuestion' } });
    assert.equal((await ask(session.id, signalToken)).status, 401);
    assert.equal((await ask(session.id, undefined as unknown as string)).status, 401, 'not the app token either');
    assert.equal((await ask('ses_other', answerToken)).status, 401);
    assert.equal((await call(core, `/sessions/${session.id}/signals?kind=turn-started`, { method: 'POST', token: answerToken, body: {} })).status, 401);
    assert.equal((await call(core, '/projects', { token: answerToken })).status, 401);
    // Its own session: AskUserQuestion's permission request decides nothing (its question card asks), at once.
    const own = await ask(session.id, answerToken);
    assert.equal(own.status, 200);
    assert.deepEqual(own.body, {});
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('the session ends with a card still waiting: it goes to the terminal, not answered by anyone', async () => {
  const { core, terminal, lastTurn, waitingCard } = await setUp();
  try {
    terminal.type('start\r');
    terminal.type('permission npm publish\r');
    const card = await waitingCard('permission');
    terminal.type('\x03');
    await call(core, `/sessions/${(await lastTurn()).sessionId}`, { method: 'DELETE' });
    const item = await until(async () => (await lastTurn()).items.find((one: any) => one.id === card.id && one.state !== 'waiting'), 'the card to leave');
    assert.equal(item.state, 'terminal');
    assert.equal(item.answer ?? null, null);
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('the step under way, pass and fail with time, a failure\'s last 10 lines, lines added and removed, every step counted', async () => {
  const { core, terminal, lastTurn } = await setUp();
  try {
    terminal.type('start\r');
    terminal.type('busy npm test\r');
    await terminal.waitFor('busy npm test');
    const busy = await until(async () => (await lastTurn())?.current, 'the step under way');
    assert.equal(busy.tool, 'Bash');
    assert.equal(busy.summary, 'npm test');
    terminal.type('run npm test\r');
    await terminal.waitFor('ran npm test');
    terminal.type('fail npm run lint\r');
    await terminal.waitFor('failed npm run lint');
    terminal.type('read src/save.ts\r');
    await terminal.waitFor('read src/save.ts');
    terminal.type('edit src/save.ts\r');
    await terminal.waitFor('edited src/save.ts');
    terminal.type('create src/backup.ts\r');
    await terminal.waitFor('created src/backup.ts');
    const turn = await until(async () => {
      const found = await lastTurn();
      return found.items.length === 5 ? found : null;
    }, 'five steps');
    assert.equal(turn.current, null, 'nothing under way once the tool has run');
    const [ran, failed, read, edited, created] = turn.items;
    assert.deepEqual([ran.kind, ran.failed ?? false, ran.durationMs], ['command', false, 1200]);
    assert.deepEqual([failed.kind, failed.failed, failed.durationMs], ['command', true, 3400]);
    assert.equal(failed.tail, Array.from({ length: 10 }, (_, index) => `error line ${index + 3}`).join('\n'), 'the last 10 of 12 lines');
    assert.deepEqual([read.kind, read.tool, read.summary], ['step', 'Read', 'src/save.ts']);
    assert.deepEqual([edited.kind, edited.added, edited.removed], ['change', 2, 1]);
    assert.deepEqual([created.kind, created.added, created.removed], ['change', 3, 0]);
    terminal.type('say-code\r');
    await terminal.waitFor('said with code');
    const ended = await until(async () => {
      const found = await lastTurn();
      return found.endedAt ? found : null;
    }, 'the round to end');
    assert.match(ended.report, /```ts\nconst line1 = 1;[\s\S]*const line20 = 20;\n```/);
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('a question held for the user counts as waiting although the report of the same tool comes after it; a card let through at once does not', async () => {
  const { core, terminal, member, waitingCard } = await setUp();
  const now = async () => (await call(core, `/members/${member}`)).body.now;
  try {
    terminal.type('ask-card\r');
    const card = await waitingCard('question');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.ok((await now()).question, 'still waiting for the user');
    await until(async () => (await call(core, '/desk')).body.items.find((item: any) => item.memberId === member && item.kind === 'stopped'), 'its card on the desk');
    const answered = await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { answers: { 'Which color?': 'Red' } } });
    assert.ok(answered.status < 300, JSON.stringify(answered.body));
    await terminal.waitFor('answers ->');
    await until(async () => (await now()).question === null, 'the member to go on');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal((await call(core, '/desk')).body.items.filter((item: any) => item.memberId === member && item.kind === 'stopped').length, 0, 'the desk lets go too');
  } finally {
    await terminal.close();
    await core.stop();
  }
});

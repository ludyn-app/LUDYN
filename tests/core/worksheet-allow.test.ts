import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore } from './helpers.ts';

// The always-allow list through a stand-in Claude Code's real hook (part one point 7, the six conditions, and the
// implementation note). The list is off unless the setting is turned on.

async function until<T>(read: () => Promise<T | null | undefined | false>, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function setUp() {
  const clis = makeFakeClis(['claude']);
  const core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  const folder = core.makeFolder('game');
  writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ scripts: { build: 'tsc', test: 'node --test' } }));
  const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body;
  const member = await addMember(core, project.id, { roleId: 'engineer', cli: 'claude-code' });
  const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
  const terminal = await openTerminal(core, session.id);
  await terminal.waitFor('READY');
  terminal.type('start\r');
  const items = async () => ((await call(core, `/members/${member}/sheet`)).body.items as any[]).flatMap((turn) => turn.items);
  const waiting = () => until(async () => (await items()).find((item) => item.kind === 'permission' && item.state === 'waiting'), 'a waiting permission card');
  const count = (text: string) => terminal.text().split(text).length - 1;
  const setOn = (values: Record<string, boolean>) => call(core, '/settings?scope=global', { method: 'PATCH', body: { values } });
  return { clis, core, member, session, terminal, items, waiting, count, setOn };
}

test('off by default: no "allow this kind", no rule can be added, nothing is allowed on its own', async () => {
  const { core, terminal, waiting, count } = await setUp();
  try {
    terminal.type('permission npm run build\r');
    const card = await waiting();
    assert.ok(!card.allowRuleOffer, 'no offer while the list is off');
    assert.equal((await call(core, `/sheet-items/${card.id}/allow-rule`)).status, 409);
    assert.equal((await call(core, `/sheet-items/${card.id}/allow-rule`, { method: 'POST', body: {} })).status, 409);
    assert.equal(count('permission -> allow'), 0);
    await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { behavior: 'deny' } });
    await call(core, `/sheet-items/${card.id}/send-now`, { method: 'POST' });
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('on: a rule added from a slip allows that slip; the same command again is allowed by LUDYN at once, stamped with the rule, not in the tray', async () => {
  const { core, member, terminal, items, waiting, count, setOn } = await setUp();
  try {
    await setOn({ 'worksheet.alwaysAllow': true });
    terminal.type('permission npm run build\r');
    const card = await waiting();
    assert.equal(card.allowRuleOffer, true);
    const offer = (await call(core, `/sheet-items/${card.id}/allow-rule`)).body;
    assert.equal(offer.proposal.kind, 'command');
    assert.equal(offer.proposal.command, 'npm run build');
    assert.equal(offer.bothKinds, false);
    const added = (await call(core, `/sheet-items/${card.id}/allow-rule`, { method: 'POST', body: {} })).body;
    assert.equal(added.item.state, 'stamped', 'the slip itself goes in wet ink, like any answer');
    await terminal.waitFor('permission -> allow', 5000);

    const sentAt = Date.now();
    terminal.type('permission npm run build\r');
    await until(async () => count('permission -> allow') === 2, 'the second allow, from the list');
    assert.ok(Date.now() - sentAt < 1400, 'no wet ink for an automatic allow');
    const auto = (await items()).filter((item) => item.kind === 'permission').at(-1);
    assert.equal(auto.state, 'answered');
    assert.equal(auto.alwaysAllowed.ruleId, added.rule.id);
    assert.match(auto.alwaysAllowed.rule, /^npm run build @ /);
    assert.deepEqual((await call(core, '/sheet/waiting')).body.items, [], 'never in the waiting tray');
    const board = (await call(core, `/members/${member}/allow-rules`)).body;
    assert.equal(board.today.length, 1, 'counted as one automatic allow today');
    assert.equal(board.rules[0].lastUsedAt !== null, true);

    // Only a little different: back to the slip (condition 1).
    terminal.type('permission npm run build -- --watch\r');
    const other = await waiting();
    assert.equal(other.summary, 'npm run build -- --watch');
    await call(core, `/sheet-items/${other.id}/answer`, { method: 'POST', body: { behavior: 'deny' } });
    await call(core, `/sheet-items/${other.id}/send-now`, { method: 'POST' });
    await terminal.waitFor('permission -> deny', 5000);
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('never on its own: a heavy item (and no offer for it), a paused member or everyone paused, a question; switched off again with the rule still there', async () => {
  const { core, member, terminal, waiting, count, setOn } = await setUp();
  const settle = async (id: string) => {
    await call(core, `/sheet-items/${id}/answer`, { method: 'POST', body: { behavior: 'deny' } });
    await call(core, `/sheet-items/${id}/send-now`, { method: 'POST' });
  };
  try {
    await setOn({ 'worksheet.alwaysAllow': true });
    terminal.type('permission npm run build\r');
    const first = await waiting();
    await call(core, `/sheet-items/${first.id}/allow-rule`, { method: 'POST', body: {} });
    await terminal.waitFor('permission -> allow', 5000);

    terminal.type('permission rm -rf build\r');
    const heavy = await waiting();
    assert.ok(heavy.heavy, 'heavy');
    assert.ok(!heavy.allowRuleOffer, 'no "allow this kind" for a heavy item');
    assert.equal((await call(core, `/sheet-items/${heavy.id}/allow-rule`, { method: 'POST', body: {} })).status, 409);
    await settle(heavy.id);
    await terminal.waitFor('permission -> deny', 5000);

    await call(core, `/members/${member}/allow-pause`, { method: 'PUT', body: { paused: true } });
    terminal.type('permission npm run build\r');
    await settle((await waiting()).id);
    await call(core, `/members/${member}/allow-pause`, { method: 'PUT', body: { paused: false } });

    await setOn({ 'worksheet.alwaysAllowPaused': true });
    terminal.type('permission npm run build\r');
    await settle((await waiting()).id);
    await setOn({ 'worksheet.alwaysAllowPaused': false });

    await setOn({ 'worksheet.alwaysAllow': false });
    terminal.type('permission npm run build\r');
    const off = await waiting();
    assert.ok(!off.allowRuleOffer);
    await settle(off.id);
    assert.equal(count('permission -> allow'), 1, 'only the one the user added by hand; nothing allowed on its own');

    await setOn({ 'worksheet.alwaysAllow': true });
    terminal.type('ask-card\r');
    const question = await until(async () => ((await call(core, `/members/${member}/sheet`)).body.items as any[]).flatMap((turn) => turn.items).find((item: any) => item.kind === 'question' && item.state === 'waiting'), 'a waiting question');
    assert.ok(!question.alwaysAllowed && !question.allowRuleOffer, 'questions are never answered by the list');
  } finally {
    await terminal.close();
    await core.stop();
  }
});

test('condition 4: only the session\'s own answer token can ask; with none, or another session\'s, nothing is allowed', async () => {
  const { clis, core, member, session, terminal, setOn, waiting } = await setUp();
  try {
    await setOn({ 'worksheet.alwaysAllow': true });
    terminal.type('permission npm run build\r');
    const card = await waiting();
    await call(core, `/sheet-items/${card.id}/allow-rule`, { method: 'POST', body: {} });
    await terminal.waitFor('permission -> allow', 5000);
    const own = clis.record('claude').env['LUDYN_ANSWER_TOKEN'];
    assert.ok(own);
    // A second member's session: its token does not open the first one's asks.
    const other = await addMember(core, (await call(core, `/members/${member}`)).body.projectId, { roleId: 'designer', cli: 'claude-code' });
    await call(core, `/members/${other}/sessions`, { method: 'POST', body: {} });
    // The stand-in writes its record when it starts: wait for the second one's.
    const otherToken = await until(async () => {
      const token = clis.record('claude').env['LUDYN_ANSWER_TOKEN'];
      return token && token !== own ? token : null;
    }, "the second session's answer token");
    const body = JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm run build' }, cwd: process.cwd() });
    for (const token of [undefined, otherToken, 'made-up']) {
      const response = await fetch(`${core.core.baseUrl}/sessions/${session.id}/asks?kind=permission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body,
      });
      assert.equal(response.status, 401, `refused with ${token === undefined ? 'no token' : token === otherToken ? "another session's token" : 'a made-up token'}`);
    }
  } finally {
    await terminal.close();
    await core.stop();
  }
});

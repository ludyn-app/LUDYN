import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { describe, test } from 'node:test';
import { addMember, call, makeFakeClis, startTestCore, until, type TestCore } from './helpers.ts';

// The round table over the real API, with stand-in CLIs on the side seats (no real Claude Code or
// Codex, no quota).

const clis = makeFakeClis(['claude', 'codex']);

async function setUp(extra: Record<string, string> = {}) {
  const core = await startTestCore({ env: { ...clis.env, ...extra } });
  const folder = core.makeFolder('castle');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'start'], { cwd: folder });
  const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
  return { core, folder, project };
}

const seats = [
  { name: '企劃', cli: 'claude-code', stance: '企劃' },
  { name: '程式', cli: 'claude-code', stance: '程式' },
  { name: '玩家', cli: 'codex', stance: '玩家視角' },
];
const table = (core: TestCore, tableId: string) => call(core, `/round-tables/${tableId}`).then((answer) => answer.body);
const done = (core: TestCore, tableId: string, timeoutMs = 30_000) => until(() => table(core, tableId), (body) => body.state !== 'running', 'the round table to end', timeoutMs);

describe('the round table', () => {
  test('acceptances 1, 2, 6 and 7: three seats (2 Claude, 1 Codex), members untouched, blind first round, no file changed, a point taken to a scrap', async () => {
    const { core, folder, project } = await setUp();
    const member = await addMember(core, project, { name: '程式隊員' });
    const membersBefore = (await call(core, `/projects/${project}/members`)).body.items;
    const statusBefore = execFileSync('git', ['status', '--porcelain'], { cwd: folder, encoding: 'utf8' });
    const workNotices = async () => { const board = (await call(core, `/projects/${project}/team`)).body; return { notices: board.notices, siteMap: board.siteMap, entries: board.entries }; };
    const teamBefore = await workNotices();
    const started = await call(core, `/projects/${project}/round-tables`, { method: 'POST', body: { topic: '存檔要用 JSON 還是二進位？', seats } });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const result = await done(core, started.body.id);
    assert.equal(result.state, 'done', result.error);
    // 1: no member added, no member started.
    const membersAfter = (await call(core, `/projects/${project}/members`)).body.items;
    assert.equal(membersAfter.length, membersBefore.length);
    assert.equal(membersAfter.find((item: { id: string }) => item.id === member).session, null);
    // …and no new work notice or entry on the team board (its sync state is not part of this).
    assert.deepEqual(await workNotices(), teamBefore);
    // 2: in round 1 nobody's prompt has anybody else's speech.
    const drafts = result.turns.filter((turn: { round: number }) => turn.round === 1);
    assert.equal(drafts.length, 3);
    for (const turn of drafts) for (const other of drafts) if (other.id !== turn.id) assert.ok(!turn.prompts.join('\n').includes(other.text), 'a draft prompt shows another seat');
    // 6: no file changed.
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: folder, encoding: 'utf8' }), statusBefore);
    assert.equal(result.touchedProject, false);
    // The verdict names turns that exist.
    const ids = new Set(result.turns.map((turn: { id: string }) => turn.id));
    assert.ok(result.verdict.consensus[0].from.every((turnId: string) => ids.has(turnId)));
    // 7: "take this" to a scrap: its origin goes back to the turns.
    const pile = (await call(core, `/projects/${project}/piles`, { method: 'POST', body: { name: '存檔' } })).body;
    const taken = await call(core, `/round-tables/${started.body.id}/take`, { method: 'POST', body: { to: 'scrap', pileId: pile.id, text: result.verdict.consensus[0].point, from: result.verdict.consensus[0].from } });
    assert.equal(taken.status, 201, JSON.stringify(taken.body));
    const scrap = (await call(core, `/scraps/${taken.body.id}`)).body;
    assert.equal(scrap.origin.kind, 'roundtable');
    assert.ok(scrap.origin.ref.startsWith(`${started.body.id}#`) && scrap.origin.ref.includes(result.verdict.consensus[0].from[0]));
    // My Desk says the verdict is in, until it is opened.
    assert.ok((await call(core, '/shelf/desk')).body.items.some((line: { kind: string }) => line.kind === 'roundtable'));
    await call(core, `/round-tables/${started.body.id}/seen`, { method: 'POST' });
    assert.ok(!(await call(core, '/shelf/desk')).body.items.some((line: { kind: string }) => line.kind === 'roundtable'));
    await core.stop();
  });

  test('a critique quoting a sentence nobody wrote is sent back and rewritten (visible in the debug view)', async () => {
    const { core, project } = await setUp({ FAKECLI_SIDE_BAD_FIRST: '1' });
    const started = await call(core, `/projects/${project}/round-tables`, { method: 'POST', body: { topic: '要不要做多人模式？', seats: seats.slice(0, 2) } });
    const result = await done(core, started.body.id);
    const critiques = result.turns.filter((turn: { round: number }) => turn.round === 2);
    assert.equal(critiques.length, 2);
    for (const critique of critiques) {
      assert.match(critique.note, /^sent-back:/);
      assert.equal(critique.prompts.length, 2);
      assert.match(critique.prompts[1], /not in what the others wrote/);
      assert.ok(!critique.text.includes('這句話其實沒有人說過'));
    }
    await core.stop();
  });

  test('a chime-in during round 2 is answered by every seat in round 3', async () => {
    const { core, project } = await setUp({ FAKECLI_SIDE_DELAY_MS: '900' });
    const started = await call(core, `/projects/${project}/round-tables`, { method: 'POST', body: { topic: '關卡要多長？', seats } });
    await until(() => table(core, started.body.id), (body) => body.round === 2, 'round 2', 20_000);
    await call(core, `/round-tables/${started.body.id}/chime`, { method: 'POST', body: { text: '請考慮手機版' } });
    const result = await done(core, started.body.id, 60_000);
    const replies = result.turns.filter((turn: { round: number }) => turn.round === 3);
    assert.equal(replies.length, 3);
    for (const reply of replies) assert.match(reply.text, /請考慮手機版/);
    await core.stop();
  });

  test('"wrap up now" in round 2: a verdict within 30 seconds, marked as ended in round 2', async () => {
    const { core, project } = await setUp({ FAKECLI_SIDE_DELAY_MS: '1500' });
    const started = await call(core, `/projects/${project}/round-tables`, { method: 'POST', body: { topic: 'UI 要不要用圓角？', seats } });
    await until(() => table(core, started.body.id), (body) => body.round === 2, 'round 2', 20_000);
    const asked = Date.now();
    assert.equal((await call(core, `/round-tables/${started.body.id}/wrap-up`, { method: 'POST' })).status, 202);
    const result = await done(core, started.body.id);
    assert.ok(Date.now() - asked < 30_000);
    assert.equal(result.state, 'done');
    assert.equal(result.endedEarly, 2);
    assert.ok(!result.turns.some((turn: { round: number }) => turn.round === 3));
    await core.stop();
  });

  test('while Stop all is on no round table starts', async () => {
    const { core, project } = await setUp();
    assert.equal((await call(core, '/hold-all', { method: 'PUT', body: { on: true } })).status, 200);
    const refused = await call(core, `/projects/${project}/round-tables`, { method: 'POST', body: { topic: '喊停中還能開嗎？', seats } });
    assert.deepEqual([refused.status, refused.body.code], [409, 'hold_all']);
    assert.equal((await call(core, `/projects/${project}/round-tables`)).body.items.length, 0);
    await call(core, '/hold-all', { method: 'PUT', body: { on: false } });
    await core.stop();
  });

  test('a seat whose CLI fails is absent; the table goes on and the verdict says so; one table at a time', async () => {
    const { core, project } = await setUp({ FAKECLI_SIDE_ABSENT: '玩家', FAKECLI_SIDE_DELAY_MS: '300' });
    const started = await call(core, `/projects/${project}/round-tables`, { method: 'POST', body: { topic: '要不要做成就系統？', seats } });
    const second = await call(core, `/projects/${project}/round-tables`, { method: 'POST', body: { topic: '另一場', seats } });
    assert.equal(second.status, 409);
    const result = await done(core, started.body.id);
    assert.equal(result.state, 'done');
    assert.ok(result.seats.find((seat: { name: string }) => seat.name === '玩家').absent !== '');
    const verdictPrompt = result.turns.find((turn: { round: number }) => turn.round === 4).prompts[0];
    assert.match(verdictPrompt, /Absent: 玩家/);
    await core.stop();
  });
});

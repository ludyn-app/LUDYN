import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { Worksheet } from '../../src/core/worksheet/worksheet.ts';
import { Yolo, YOLO_INK_MS, yoloSkipOf } from '../../src/core/yolo/yolo.ts';
import type { SheetQuestion } from '../../src/shared/api-types.ts';

// YOLO: what it stamps, what it leaves, taking back, pausing while away, the four ways it ends and the summary read
// from the cards it marked.

let dir: string;
let db: ReturnType<typeof openDatabase>;
let sheet: Worksheet;
let yolo: Yolo;
let away = false;
let clock = Date.parse('2026-12-12T14:02:00+08:00');
const decided: Array<{ itemId: string; yoloSince: string | null; answers: Record<string, string> | undefined }> = [];

const q = (question: string, labels: string[], multiSelect = false): SheetQuestion => ({ question, header: '', options: labels.map((label) => ({ label, description: '' })), multiSelect });
const ask = (questions: SheetQuestion[], memberId = 'mbr_a') => sheet.ask(`ses_${memberId}`, memberId, 'claude-code', 'question', { tool_name: 'AskUserQuestion', tool_input: { questions } });
const clearance = (memberId = 'mbr_a') => sheet.ask(`ses_${memberId}`, memberId, 'claude-code', 'permission', { tool_name: 'Bash', tool_input: { command: 'rm -rf build' }, cwd: '' });
const item = (itemId: string) => sheet.waitingCards().find((card) => card.item.id === itemId)?.item;
const makeYolo = () =>
  new Yolo({
    db,
    events: new EventHub(),
    sheet: { stampAsYolo: (...a) => sheet.stampAsYolo(...a), mark: (id, mark) => sheet.markYolo(id, mark), takeBackYolo: (id, by) => sheet.takeBackYolo(id, by), leftWet: (id) => sheet.yoloLeftWet(id), marked: (id) => sheet.yoloMarked(id) },
    away: () => away,
    member: (memberId) => ({ name: memberId === 'mbr_a' ? '阿澈' : '小薰', projectId: 'prj_1', projectName: '星塵小鎮' }),
    autoAccept: () => [],
    now: () => new Date(clock),
  });

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-yolo-'));
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  sheet = new Worksheet(db, new EventHub());
  away = false;
  clock = Date.parse('2026-12-12T14:02:00+08:00');
  decided.length = 0;
  sheet.onDecided = ({ itemId, yoloSince, answer }) => decided.push({ itemId, yoloSince, answers: answer?.answers });
  yolo = makeYolo();
  sheet.onArrived = (card) => yolo.arrived(card);
});
afterEach(() => {
  yolo.end('stop-all');
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('YOLO', () => {
  test('which slips are in scope: every question has exactly one crew pick; nothing else', () => {
    assert.equal(yoloSkipOf('question', [q('甲', ['A（建議）', 'B'])]), null);
    assert.equal(yoloSkipOf('question', [q('甲', ['A（建議）', 'B']), q('乙', ['C', 'D (Recommended)'])]), null);
    assert.equal(yoloSkipOf('question', [q('甲', ['A（建議）', 'B']), q('乙', ['C', 'D'])]), 'half-pick');
    assert.equal(yoloSkipOf('question', [q('甲', ['A', 'B'])]), 'no-pick');
    assert.equal(yoloSkipOf('question', [q('甲', ['A（建議）', 'B（建議）'])]), 'no-pick');
    assert.equal(yoloSkipOf('question', [q('甲', ['A（推薦）', 'B'])]), 'no-pick');
    assert.equal(yoloSkipOf('question', [q('甲', ['A（建議）', 'B'], true)]), 'several');
    assert.equal(yoloSkipOf('question', []), 'no-pick');
    assert.equal(yoloSkipOf('permission', []), 'clearance');
  });

  test('turning on needs a length; "until the end of today" is 23:59 local time; one at a time', () => {
    assert.throws(() => yolo.start({}), /length/);
    assert.throws(() => yolo.start({ length: '3h' }), /length/);
    const state = yolo.start({ length: 'today' });
    const until = new Date(state.now!.untilAt);
    assert.equal(`${until.getHours()}:${until.getMinutes()}`, '23:59');
    assert.throws(() => yolo.start({ length: '1h' }), /already on/);
    yolo.end('off');
    assert.equal(Date.parse(yolo.start({ length: '1h' }).now!.untilAt) - clock, 3600_000);
  });

  test('a slip with crew picks is stamped by YOLO in 10 s wet ink, sent with the labels as written, and on the wall as YOLO\'s', async () => {
    const run = yolo.start({ length: '1h' }).now!;
    const { itemId, output } = ask([q('快取要放哪裡？', ['存檔案', '存記憶體（建議）']), q('音量？', ['五成', '八成 (Recommended)'])]);
    const card = item(itemId)!;
    assert.equal(card.state, 'stamped');
    assert.deepEqual(card.yolo, { runId: run.id, since: run.startedAt, state: 'picked' });
    assert.ok(Math.abs(Date.parse(card.inkUntil!) - Date.now() - YOLO_INK_MS) < 1000, 'ten seconds of wet ink');
    assert.equal(sheet.yoloInk(itemId), true);
    sheet.sendNow(itemId);
    const sent = (await output) as { hookSpecificOutput: { updatedInput: { answers: Record<string, string> } } };
    assert.deepEqual(sent.hookSpecificOutput.updatedInput.answers, { '快取要放哪裡？': '存記憶體（建議）', '音量？': '八成 (Recommended)' });
    assert.deepEqual(decided, [{ itemId, yoloSince: run.startedAt, answers: sent.hookSpecificOutput.updatedInput.answers }]);
  });

  test('a clearance and slips without a pick on every question wait as before, marked why; their order is unchanged', () => {
    yolo.start({ length: '1h' });
    const first = clearance().itemId;
    const second = ask([q('甲', ['A', 'B'])], 'mbr_b').itemId;
    const third = ask([q('甲', ['A（建議）', 'B'], true)], 'mbr_c').itemId;
    const fourth = ask([q('甲', ['A（建議）', 'B']), q('乙', ['C', 'D'])], 'mbr_d').itemId;
    assert.deepEqual(
      sheet.waitingCards().map((card) => [card.item.id, card.item.state, card.item.yolo?.state, card.item.yolo?.reason]),
      [
        [first, 'waiting', 'left', 'clearance'],
        [second, 'waiting', 'left', 'no-pick'],
        [third, 'waiting', 'left', 'several'],
        [fourth, 'waiting', 'left', 'half-pick'],
      ],
    );
  });

  test('taken back while wet: nothing is sent, the slip waits, and YOLO never picks it again', () => {
    yolo.start({ length: '1h' });
    const { itemId } = ask([q('甲', ['A（建議）', 'B'])]);
    let again = '';
    sheet.onWaitsAgain = (memberId) => (again = memberId);
    sheet.withdraw(itemId);
    const card = item(itemId)!;
    assert.equal(card.state, 'waiting');
    assert.equal(card.yolo?.state, 'taken-back');
    assert.equal(card.answer, null);
    assert.equal(again, 'mbr_a', 'the member waits for the user again');
    assert.equal(decided.length, 0);
    assert.equal(sheet.yoloInk(itemId), false);
  });

  test('marked away: YOLO pauses (a pick in wet ink is taken back) and slips meanwhile wait; back with time left, it goes on', () => {
    yolo.start({ length: '1h' });
    const wet = ask([q('甲', ['A（建議）', 'B'])]).itemId;
    away = true;
    yolo.awayChanged();
    assert.equal(yolo.state().paused, true);
    assert.equal(item(wet)!.state, 'waiting');
    assert.equal(item(wet)!.yolo?.state, 'system-back');
    assert.equal(item(wet)!.yolo?.back, 'paused');
    const meanwhile = ask([q('乙', ['A（建議）', 'B'])], 'mbr_b').itemId;
    assert.equal(item(meanwhile)!.state, 'waiting');
    assert.equal(item(meanwhile)!.yolo?.state, 'paused');
    clock += 15 * 60_000;
    away = false;
    yolo.awayChanged();
    assert.equal(yolo.state().paused, false);
    assert.equal(item(meanwhile)!.state, 'waiting', 'still the user\'s after coming back');
    const after = ask([q('丙', ['A（建議）', 'B'])], 'mbr_c').itemId;
    assert.equal(item(after)!.state, 'stamped');
    const run = yolo.state().now!;
    assert.equal(run.pauses.length, 1);
    assert.equal(Date.parse(run.pauses[0]!.to!) - Date.parse(run.pauses[0]!.from), 15 * 60_000);
  });

  test('turned off: picks still wet are taken back, and the summary counts picked, taken back and left', async () => {
    yolo.start({ length: '1h' });
    const sent = ask([q('甲', ['A（建議）', 'B'])]);
    sheet.sendNow(sent.itemId);
    await sent.output;
    const back = ask([q('乙', ['A（建議）', 'B'])], 'mbr_b').itemId;
    sheet.withdraw(back);
    clearance('mbr_c');
    const wet = ask([q('丙', ['C', 'D（建議）'])], 'mbr_d').itemId;
    const state = yolo.end('off');
    assert.equal(state.now, null);
    assert.equal(item(wet)!.state, 'waiting');
    const summary = state.last!;
    assert.equal(summary.run.endedBy, 'off');
    assert.equal(summary.run.wetAtEnd, 1);
    assert.deepEqual(summary.picked.map((line) => [line.question, line.chosen, line.memberName]), [['甲', 'A', '阿澈']]);
    assert.deepEqual(summary.takenBack.map((line) => line.question), ['乙'], 'only what the user took back');
    assert.deepEqual(summary.systemBack.map((line) => [line.question, line.back]), [['丙', 'ended']]);
    assert.deepEqual(summary.left.map((line) => [line.question, line.reason]), [['rm -rf build', 'clearance']]);
    assert.throws(() => yolo.end('off'), /not on/);
  });

  test('what LUDYN took back (away, YOLO ended) is listed apart from what the user took back, each card once', () => {
    yolo.start({ length: '1h' });
    const byUser = ask([q('甲', ['A（建議）', 'B'])]).itemId;
    sheet.withdraw(byUser);
    ask([q('乙', ['A（建議）', 'B'])], 'mbr_b');
    away = true;
    yolo.awayChanged();
    away = false;
    yolo.awayChanged();
    ask([q('丙', ['A（建議）', 'B'])], 'mbr_c');
    const summary = yolo.end('off').last!;
    assert.deepEqual(summary.takenBack.map((line) => line.question), ['甲']);
    assert.deepEqual(summary.systemBack.map((line) => [line.question, line.back]), [['乙', 'paused'], ['丙', 'ended']]);
    assert.equal(summary.run.wetAtEnd, 1, 'only the one still wet at the end');
    assert.deepEqual(summary.picked, []);
    const all = [...summary.picked, ...summary.takenBack, ...summary.systemBack, ...summary.left].map((line) => line.itemId);
    assert.equal(new Set(all).size, all.length, 'no card counted twice');
  });

  test('a pick whose conversation went on before the ink was dry was never sent: not picked, taken back by LUDYN with why', async () => {
    yolo.start({ length: '1h' });
    const sent = ask([q('甲', ['A（建議）', 'B'])]);
    sheet.sendNow(sent.itemId);
    await sent.output;
    const movedOn = ask([q('乙', ['A（建議）', 'B'])], 'mbr_b');
    sheet.turnFinished('ses_mbr_b', 'mbr_b', 'claude-code', '');
    assert.deepEqual(await movedOn.output, {}, 'the CLI got nothing');
    const ended = ask([q('丙', ['A（建議）', 'B'])], 'mbr_c');
    sheet.sessionEnded('ses_mbr_c', 'mbr_c');
    assert.deepEqual(await ended.output, {});
    const summary = yolo.end('off').last!;
    assert.deepEqual(summary.picked.map((line) => line.question), ['甲'], 'only what reached the CLI');
    assert.deepEqual(summary.systemBack.map((line) => [line.question, line.back]), [['乙', 'not-sent'], ['丙', 'not-sent']]);
    assert.deepEqual(summary.takenBack, []);
    assert.equal(summary.run.wetAtEnd, 0);
    assert.equal(decided.filter((one) => one.answers).length, 1, 'only the sent one is on the wall');
  });

  test('picks in wet ink when LUDYN closed are counted in that YOLO\'s summary at the next start', () => {
    yolo.start({ length: '1h' });
    const before = sheet;
    const first = ask([q('甲', ['A（建議）', 'B'])]).itemId;
    const second = ask([q('乙', ['A（建議）', 'B'])], 'mbr_b').itemId;
    ask([q('丙', ['A', 'B'])], 'mbr_c');
    // LUDYN starts again on the same database: a new worksheet with no held hooks, then YOLO.
    sheet = new Worksheet(db, new EventHub());
    yolo = makeYolo();
    const summary = yolo.state().last!;
    assert.equal(summary.run.endedBy, 'closed');
    assert.equal(summary.run.wetAtEnd, 2);
    assert.deepEqual(summary.systemBack.map((line) => [line.itemId, line.back]), [[first, 'ended'], [second, 'ended']]);
    assert.deepEqual(summary.picked, []);
    assert.deepEqual(summary.left.map((line) => line.reason), ['no-pick']);
    assert.deepEqual(sheet.yoloMarked(summary.run.id).filter((one) => one.item.yolo?.state === 'system-back').map((one) => one.item.state), ['moved-on', 'moved-on']);
    // The ink timers of the worksheet before the restart go with it: its hooks ended with that LUDYN.
    for (const memberId of ['mbr_a', 'mbr_b', 'mbr_c']) before.sessionEnded(`ses_${memberId}`, memberId);
  });

  test('LUDYN closing in the ordinary way ends YOLO first, taking back and counting the picks in wet ink', async () => {
    yolo.start({ length: '1h' });
    const wet = ask([q('甲', ['A（建議）', 'B'])]);
    yolo.closing();
    sheet.sessionEnded('ses_mbr_a', 'mbr_a');
    assert.deepEqual(await wet.output, {}, 'nothing was sent');
    const again = makeYolo();
    const summary = again.state().last!;
    assert.equal(summary.run.endedBy, 'closed');
    assert.equal(summary.run.wetAtEnd, 1);
    assert.deepEqual(summary.systemBack.map((line) => [line.question, line.back]), [['甲', 'ended']]);
    assert.deepEqual(summary.picked, []);
  });

  test('the time runs out (also while away), stop all ends it, and LUDYN closing ends it with the summary at the next start', () => {
    yolo.start({ length: '30m' });
    away = true;
    yolo.awayChanged();
    clock += 31 * 60_000;
    yolo.check();
    assert.equal(yolo.state().now, null);
    assert.equal(yolo.state().last!.run.endedBy, 'time');
    away = false;
    yolo.start({ length: '1h' });
    assert.equal(yolo.end('stop-all').last!.run.endedBy, 'stop-all');
    yolo.start({ length: '2h' });
    clock += 10 * 60_000;
    const again = makeYolo();
    const last = again.state().last!;
    assert.equal(again.state().now, null, 'not on again by itself');
    assert.equal(last.run.endedBy, 'closed');
    assert.equal(last.run.summarySeen, false);
    assert.equal(again.seen().last!.run.summarySeen, true);
  });
});

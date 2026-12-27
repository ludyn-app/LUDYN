import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { call, makeFakeClis, startTestCore, until } from './helpers.ts';

// "Ask crew to fold these together" (請隊員整併) over the real API, with the stand-in CLI on the side seat (no real
// CLI, no quota).

const clis = makeFakeClis(['claude', 'codex', 'agy']);
/** A fresh folder for files a test makes outside LUDYN (a host repository, a copy of a prompt). */
const core0Dir = () => mkdtempSync(path.join(os.tmpdir(), 'ludyn-fold-test-'));

async function setUp(extra: Record<string, string> = {}) {
  const core = await startTestCore({ env: { ...clis.env, ...extra } });
  const folder = core.makeFolder('lantern');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'start'], { cwd: folder });
  const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
  const api = async (method: string, route: string, body?: unknown) => {
    const answer = await call(core, route, { method, body });
    assert.ok(answer.status < 400, `${method} ${route}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  const lesson = async (claim: string, more: Record<string, unknown> = {}) => (await api('POST', `/projects/${project}/lessons`, { claim, detail: `${claim}的細節`, sources: [{ kind: 'user_said', ref: claim }], ...more })).lessonId as string;
  /** Every row the Shelf keeps about lessons: nothing here may change before a proposal is applied. */
  const shelfRows = () => {
    const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'), { readOnly: true });
    try {
      return {
        lessons: db.prepare('SELECT * FROM lessons ORDER BY id').all(),
        revisions: db.prepare("SELECT * FROM revisions WHERE entity = 'lesson' ORDER BY entity_id, version").all(),
        doubts: db.prepare('SELECT * FROM lesson_doubts ORDER BY id').all(),
        places: db.prepare('SELECT * FROM lesson_map_places ORDER BY 1').all(),
      };
    } finally {
      db.close();
    }
  };
  const ready = (proposalId: string) => until(() => api('GET', `/folds/${proposalId}`), (body) => body.state !== 'running', 'the fold proposal', 30_000);
  return { core, folder, project, api, lesson, shelfRows, ready };
}

describe('ask crew to fold these together', () => {
  test('the data is the same before the proposal, once it is made, and after it is dismissed', async () => {
    const { core, folder, project, api, lesson, shelfRows, ready } = await setUp();
    try {
    const a = await lesson('存檔要在背景執行緒寫入', { anchors: [{ type: 'topic', value: '存檔' }] });
    const b = await lesson('存檔寫入不要卡住主執行緒', { anchors: [{ type: 'path', value: 'src/save/**' }] });
    const c = await lesson('存檔用背景執行緒，避免畫面卡頓', { relates_to: [a] });
    await lesson('Boss 二階段要換招');
    const before = shelfRows();
    const statusBefore = execFileSync('git', ['status', '--porcelain'], { cwd: folder, encoding: 'utf8' });
    const started = await api('POST', `/projects/${project}/folds`, { lessonIds: [a, b, c] });
    assert.equal((await call(core, `/projects/${project}/folds`, { method: 'POST', body: { lessonIds: [a, b] } })).status, 409, 'one at a time');
    const proposal = await ready(started.id);
    assert.equal(proposal.state, 'ready', proposal.error);
    assert.ok(proposal.groups.length >= 1, 'at least one group');
    assert.equal(proposal.touchedProject, false);
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: folder, encoding: 'utf8' }), statusBefore);
    assert.deepEqual(shelfRows(), before, 'nothing changed once the proposal was made');
    await api('POST', `/folds/${started.id}/dismiss`);
    assert.equal((await api('GET', `/folds/${started.id}`)).state, 'dismissed');
    assert.deepEqual(shelfRows(), before, 'nothing changed after it was dismissed');
    } finally {
      await core.stop();
    }
  });

  test('applying makes one new confirmed lesson with the unions; the originals are retired with "folded into" and leave the map', async () => {
    const { core, project, api, lesson, ready } = await setUp();
    try {
      await api('POST', `/projects/${project}/topics`, { nameZh: '存檔' });
      const outside = await lesson('Boss 二階段要換招');
      const a = await lesson('存檔要在背景執行緒寫入', { anchors: [{ type: 'topic', value: '存檔' }], relates_to: [outside] });
      const b = await lesson('存檔寫入不要卡住主執行緒', { anchors: [{ type: 'path', value: 'src/save/**' }], sources: [{ kind: 'user_said', ref: '存檔寫入不要卡住主執行緒' }, { kind: 'user_said', ref: '共同的出處' }] });
      const c = await lesson('存檔用背景執行緒，避免畫面卡頓', { relates_to: [a], sources: [{ kind: 'user_said', ref: '共同的出處' }] });
      const proposal = await ready((await api('POST', `/projects/${project}/folds`, { lessonIds: [a, b, c] })).id);
      assert.equal(proposal.groups.length, 1);
      const group = proposal.groups[0];
      assert.deepEqual(group.originals.map((one: { id: string }) => one.id), [a, b, c]);
      // The common source is listed once, from both lessons that had it.
      const common = group.sources.find((source: { ref: string }) => source.ref === '共同的出處');
      assert.deepEqual(common.from, [1, 2]);
      assert.ok((await api('GET', '/shelf/desk')).items.some((line: { kind: string; count: number }) => line.kind === 'fold' && line.count === 1), 'My Desk says the proposal is ready');
      const applied = await api('POST', `/folds/${proposal.id}/apply`, { groups: [{ index: 0, claim: '存檔一律在背景執行緒寫入，不卡主執行緒', detail: '使用者改過的細節' }] });
      assert.equal(applied.state, 'applied');
      assert.equal(applied.applied.length, 1);
      const made = await api('GET', `/lessons/${applied.applied[0].lessonId}`);
      assert.equal(made.trust, 'confirmed');
      assert.equal(made.claim, '存檔一律在背景執行緒寫入，不卡主執行緒');
      assert.equal(made.detail, '使用者改過的細節');
      assert.equal(made.authorKind, 'fold');
      assert.equal(made.authorId, proposal.id);
      assert.equal(made.version, 1);
      assert.deepEqual(made.sources.map((source: { ref: string }) => source.ref).sort(), ['共同的出處', '存檔寫入不要卡住主執行緒', '存檔要在背景執行緒寫入'].sort());
      assert.deepEqual(made.anchors, [{ type: 'topic', value: '存檔' }, { type: 'path', value: 'src/save/**' }]);
      // A link to a lesson outside the group stays; links among the group go.
      assert.deepEqual(made.relatesTo, [outside]);
      assert.equal(made.foldedInto, null);
      for (const id of [a, b, c]) {
        const original = await api('GET', `/lessons/${id}`);
        assert.equal(original.trust, 'retired');
        assert.equal(original.version, 2);
        assert.equal(original.versions.at(-1).reason, `fold-into:${made.id}:${made.claim}`);
        assert.deepEqual(original.foldedInto, { id: made.id, claim: made.claim });
      }
      // The map shows the new one and not the originals.
      const map = await api('GET', `/projects/${project}/lesson-map`);
      assert.deepEqual(map.lessons.map((one: { id: string }) => one.id).sort(), [outside, made.id].sort());
      assert.equal(map.lessons.find((one: { id: string }) => one.id === made.id).topicId !== null, true, 'on the 存檔 island');
      await core.stop();
    } catch (error) {
      await core.stop();
      throw error;
    }
  });

  test('undo puts the originals back and retires the new one; fold, undo, fold again leaves both made lessons in the record', async () => {
    const { core, project, api, lesson, ready } = await setUp();
    try {
      const a = await lesson('存檔要在背景執行緒寫入');
      const b = await lesson('存檔寫入不要卡住主執行緒');
      await api('POST', `/lessons/${b}/trust`, { trust: 'new' });
      const first = await ready((await api('POST', `/projects/${project}/folds`, { lessonIds: [a, b] })).id);
      const madeFirst = (await api('POST', `/folds/${first.id}/apply`, { groups: [{ index: 0 }] })).applied[0].lessonId;
      const undone = await api('POST', `/folds/${first.id}/undo`);
      assert.equal(undone.state, 'undone');
      assert.deepEqual(undone.notes, []);
      assert.equal((await api('GET', `/lessons/${a}`)).trust, 'confirmed');
      assert.equal((await api('GET', `/lessons/${b}`)).trust, 'new', 'back to the trust it had');
      assert.equal((await api('GET', `/lessons/${a}`)).foldedInto, null);
      const madeView = await api('GET', `/lessons/${madeFirst}`);
      assert.equal(madeView.trust, 'retired');
      assert.equal(madeView.foldUndone, true);
      assert.equal(madeView.versions.at(-1).reason, 'fold-undone');
      // Again.
      const second = await ready((await api('POST', `/projects/${project}/folds`, { lessonIds: [a, b] })).id);
      assert.equal(second.groups.length, 1, 'not stopped by the retired lesson the first fold made');
      const madeSecond = (await api('POST', `/folds/${second.id}/apply`, { groups: [{ index: 0 }] })).applied[0].lessonId;
      const original = await api('GET', `/lessons/${a}`);
      assert.deepEqual(original.versions.map((one: { reason: string }) => one.reason.replace(/:.*/, '')), ['', 'fold-into', 'fold-undone', 'fold-into']);
      assert.equal(original.foldedInto.id, madeSecond, 'points at the one in force, not the undone one');
      const retired = (await api('GET', `/projects/${project}/shelf`)).items.filter((one: { trust: string }) => one.trust === 'retired');
      assert.deepEqual(retired.map((one: { id: string }) => one.id).sort(), [a, b, madeFirst].sort());
      assert.equal(retired.find((one: { id: string }) => one.id === madeFirst).foldUndone, true);
      await core.stop();
    } catch (error) {
      await core.stop();
      throw error;
    }
  });

  test('a group a lesson of which changed after the proposal is not applied; undo leaves a group whose new lesson was edited', async () => {
    const { core, project, api, lesson, ready } = await setUp({ FAKECLI_FOLD_GROUPS: '2' });
    try {
      const ids = [];
      for (const claim of ['存檔一', '存檔二', '存檔三', '存檔四']) ids.push(await lesson(claim));
      const c = await lesson('戰鬥一');
      const d = await lesson('戰鬥二');
      const proposal = await ready((await api('POST', `/projects/${project}/folds`, { lessonIds: [...ids, c, d] })).id);
      assert.equal(proposal.groups.length, 3);
      // After the proposal: one lesson of the first group is edited, one of the second retired.
      await api('PATCH', `/lessons/${ids[0]}`, { claim: '存檔一（改過）' });
      await api('POST', `/lessons/${ids[2]}/trust`, { trust: 'retired' });
      const applied = await api('POST', `/folds/${proposal.id}/apply`, { groups: [{ index: 0 }, { index: 1 }, { index: 2 }] });
      assert.deepEqual(applied.notes, [`changed:${ids[0]}`, `gone:${ids[2]}`]);
      assert.equal(applied.applied.length, 1);
      assert.equal((await api('GET', `/lessons/${ids[1]}`)).trust, 'confirmed', 'the first group was not applied');
      // The new lesson is edited after it was applied: undo leaves that group as it is.
      const made = applied.applied[0].lessonId;
      await api('PATCH', `/lessons/${made}`, { detail: '使用者後來補的' });
      const undone = await api('POST', `/folds/${proposal.id}/undo`);
      assert.deepEqual(undone.notes.slice(-1), [`new-changed:${applied.applied[0].group}`]);
      assert.equal((await api('GET', `/lessons/${made}`)).trust, 'confirmed');
      assert.equal((await api('GET', `/lessons/${c}`)).trust, 'retired');
      await core.stop();
    } catch (error) {
      await core.stop();
      throw error;
    }
  });

  test('groups naming a lesson not picked, or one already grouped, are thrown away; a claim too long is asked again; fewer than 2 cannot be sent', async () => {
    const { core, project, api, lesson, ready } = await setUp({ FAKECLI_FOLD_JUNK: '1', FAKECLI_FOLD_LONG: '1' });
    try {
      const a = await lesson('存檔一');
      const b = await lesson('存檔二');
      const e = await lesson('戰鬥一');
      assert.equal((await call(core, `/projects/${project}/folds`, { method: 'POST', body: { lessonIds: [a] } })).status, 422);
      const proposal = await ready((await api('POST', `/projects/${project}/folds`, { lessonIds: [a, b, e] })).id);
      assert.equal(proposal.state, 'ready', proposal.error);
      assert.equal(proposal.groups.length, 1);
      assert.equal(proposal.dropped, 2);
      assert.ok([...proposal.groups[0].claim].length <= 200);
      assert.deepEqual(proposal.apart.map((one: { id: string }) => one.id), [e]);
      await api('POST', `/lessons/${e}/trust`, { trust: 'retired' });
      assert.equal((await call(core, `/projects/${project}/folds`, { method: 'POST', body: { lessonIds: [a, e] } })).status, 422, 'a retired lesson cannot be folded');
      await core.stop();
    } catch (error) {
      await core.stop();
      throw error;
    }
  });

  test('the basket holds at most 10; a prompt longer than the chosen CLI takes opens no side seat', async () => {
    const copy = path.join(core0Dir(), 'prompt-copy.txt');
    const { core, project, api, lesson } = await setUp({ FAKECLI_PROMPT_COPY: copy });
    try {
      const ids: string[] = [];
      // Long sources make the prompt long without breaking any lesson limit: 10 lessons, 12 sources of 200 characters each.
      for (let index = 0; index < 11; index++) {
        const sources = Array.from({ length: 12 }, (_, at) => ({ kind: 'user_said', ref: `第 ${index + 1} 則的第 ${at + 1} 個出處：` + '使用者在會議上說存檔不能卡住畫面'.repeat(12).slice(0, 180) }));
        ids.push(await lesson(`存檔第 ${index + 1} 則`, { sources }));
      }
      assert.equal((await call(core, `/projects/${project}/folds`, { method: 'POST', body: { lessonIds: ids } })).status, 422, '11 is one too many');
      const started = await api('POST', `/projects/${project}/folds`, { lessonIds: ids.slice(0, 10), cli: 'antigravity' });
      assert.equal(started.state, 'failed', 'failed at once, without a side seat');
      assert.match(started.error, /^this prompt has \d+ characters, more than the 24000 that fit/);
      assert.equal(existsSync(copy), false, 'the stand-in was never started');
      await core.stop();
    } catch (error) {
      await core.stop();
      throw error;
    }
  });

  test('a folded original keeps its folded-into line after a restore; the window offers no Confirm or Restore on it (proposal A; the API still does what it did)', async () => {
    const { core, project, api, lesson, ready } = await setUp();
    try {
      const a = await lesson('存檔一');
      const b = await lesson('存檔二');
      const c = await lesson('存檔三');
      const proposal = await ready((await api('POST', `/projects/${project}/folds`, { lessonIds: [a, b, c] })).id);
      const made = (await api('POST', `/folds/${proposal.id}/apply`, { groups: [{ index: 0 }] })).applied[0].lessonId;
      // Through the API (the window no longer offers it on a folded original, smoke-fold step 7): 確認 puts a back in force
      // beside the new one.
      await api('POST', `/lessons/${a}/trust`, { trust: 'confirmed' });
      const confirmed = await api('GET', `/lessons/${a}`);
      assert.equal(confirmed.trust, 'confirmed');
      assert.equal(confirmed.foldedInto, null, 'the folded-into line is gone');
      const onMap = (await api('GET', `/projects/${project}/lesson-map`)).lessons.map((one: { id: string }) => one.id);
      assert.ok(onMap.includes(a) && onMap.includes(made), 'both on the map');
      // 還原成這版 (v1) through the API on original b: still retired, a new version, and the folded-into line stays: it
      // follows the latest fold step, not the latest version.
      await api('POST', `/lessons/${b}/restore`, { version: 1 });
      const restored = await api('GET', `/lessons/${b}`);
      assert.equal(restored.trust, 'retired');
      assert.equal(restored.version, 3);
      assert.deepEqual(restored.foldedInto, { id: made, claim: (await api('GET', `/lessons/${made}`)).claim });
      // Undo afterwards: c comes back; a and b were changed after the fold, so they are left as they are, and said so.
      const undone = await api('POST', `/folds/${proposal.id}/undo`);
      assert.deepEqual(undone.notes.sort(), [`original-changed:${a}`, `original-changed:${b}`].sort());
      assert.equal((await api('GET', `/lessons/${a}`)).trust, 'confirmed');
      assert.equal((await api('GET', `/lessons/${b}`)).trust, 'retired', 'b stays retired after the undo');
      assert.equal((await api('GET', `/lessons/${c}`)).trust, 'confirmed');
      assert.equal((await api('GET', `/lessons/${made}`)).trust, 'retired');
      await core.stop();
    } catch (error) {
      await core.stop();
      throw error;
    }
  });

  test('promoted to the common ground: found in a draft in the outbox and, once sent, in the common ground', async () => {
    const { core, api, ready } = await setUp();
    try {
      // A project in a team needs a host: a bare repository on this computer.
      const root = core0Dir();
      const bare = path.join(root, 'host.git');
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
      const folder = path.join(root, 'teamed');
      execFileSync('git', ['clone', '-q', bare, folder]);
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'start'], { cwd: folder });
      execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: folder });
      execFileSync('git', ['config', 'user.name', 't'], { cwd: folder });
      execFileSync('git', ['config', 'user.email', 't@example.invalid'], { cwd: folder });
      const project = (await api('POST', '/projects', { folderPath: folder })).id as string;
      await api('POST', `/projects/${project}/team/found`, { name: '阿明', title: '程式' });
      const add = async (claim: string) => (await api('POST', `/projects/${project}/lessons`, { claim, sources: [{ kind: 'user_said', ref: claim }] })).lessonId as string;
      const a = await add('存檔要在背景執行緒寫入');
      const b = await add('存檔不要卡住主執行緒');
      const promotedOf = async () => {
        const proposal = await ready((await api('POST', `/projects/${project}/folds`, { lessonIds: [a, b] })).id);
        await api('POST', `/folds/${proposal.id}/dismiss`);
        return Object.fromEntries(proposal.groups[0].originals.map((one: { id: string; promoted: boolean }) => [one.id, one.promoted]));
      };
      assert.deepEqual(await promotedOf(), { [a]: false, [b]: false });
      await api('POST', `/lessons/${a}/promote`);
      assert.deepEqual(await promotedOf(), { [a]: true, [b]: false }, 'a draft in the outbox');
      const outbox = (await api('GET', `/projects/${project}/team`)).outbox as Array<{ id: string }>;
      assert.equal(outbox.length, 1);
      await api('POST', `/projects/${project}/team/outbox/${outbox[0]!.id}/send`, {});
      assert.equal((await api('GET', `/projects/${project}/team`)).outbox.length, 0);
      assert.deepEqual(await promotedOf(), { [a]: true, [b]: false }, 'sent: an entry of the common ground');
      await core.stop();
    } catch (error) {
      await core.stop();
      throw error;
    }
  });
});

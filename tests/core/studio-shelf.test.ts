import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// The studio shelf: lessons the user carries beyond the project they were written in. Stand-ins only: no CLI.

type Body = Record<string, any>;
const ok = async (core: TestCore, pathname: string, options: { method?: string; body?: unknown } = {}): Promise<Body> => {
  const response = await call(core, pathname, options);
  assert.ok(response.status < 300, `${options.method ?? 'GET'} ${pathname} -> ${response.status} ${JSON.stringify(response.body)}`);
  return response.body as Body;
};

/** A project in a new folder, with its engine set ('' leaves it unknown) and one member. */
async function project(core: TestCore, name: string, engine: string) {
  const folder = core.makeFolder(name);
  const id = (await ok(core, '/projects', { method: 'POST', body: { folderPath: folder } })).id as string;
  if (engine !== '') await ok(core, `/projects/${id}`, { method: 'PATCH', body: { engine } });
  const member = await addMember(core, id, { name: `${name}的隊員` });
  return { id, folder, member };
}

/** A lesson the user puts (confirmed at once). */
const lesson = async (core: TestCore, projectId: string, claim: string, fields: Record<string, unknown> = {}) =>
  (await ok(core, `/projects/${projectId}/lessons`, { method: 'POST', body: { claim, title: `${claim}的原因與做法`, kind: 'pitfall', situation: '做輸入系統的時候', sources: [{ kind: 'user_said', ref: '老闆說的' }], ...fields } })).lessonId as string;

const place = (core: TestCore, lessonId: string, reach: string) => call(core, `/lessons/${lessonId}/studio`, { method: 'POST', body: { reach } });
const brief = async (core: TestCore, member: string) => (await ok(core, `/members/${member}/opening-brief`)).text as string;
const tool = async (core: TestCore, member: string, name: string, body: Record<string, unknown>) => (await call(core, `/members/${member}/tools/${name}`, { method: 'POST', body })).body as Body;

describe('the studio shelf', () => {
  test('an engine lesson reaches projects of that engine only, marked with where it came from; a project lesson stays home', async () => {
    const core = await startTestCore();
    try {
      const a = await project(core, '城堡遊戲', 'unity-6');
      const b = await project(core, '太空射擊', 'unity-6');
      const c = await project(core, '小鎮故事', 'godot-4');
      const engineOne = await lesson(core, a.id, 'Input System 要先在 Player Settings 切換才讀得到', { reach: 'engine' });
      const allOne = await lesson(core, a.id, 'Commit 前一定要先截圖給老闆看才可以', { kind: 'method', reach: 'all' });
      const homeOne = await lesson(core, a.id, '城堡的城門動畫要等音效載入完才播');
      // Proposed beyond the project: listed for the digest's own section, not placed by being confirmed.
      const proposed = (await ok(core, `/projects/${a.id}/studio-proposals`)).items as Body[];
      assert.deepEqual(proposed.map((one) => [one.lessonId, one.reach, one.refused]).sort(), [[allOne, 'all', null], [engineOne, 'engine', null]].sort());
      assert.equal(((await ok(core, '/studio-lessons')).items as unknown[]).length, 0);
      assert.ok(!(await brief(core, b.member)).includes('Input System'), 'not placed yet: not in B');

      assert.equal((await place(core, engineOne, 'engine')).status, 201);
      assert.equal((await place(core, allOne, 'all')).status, 201);
      assert.equal(((await ok(core, `/projects/${a.id}/studio-proposals`)).items as unknown[]).length, 0, 'placed: no longer proposed');
      // The line atop B's shelf: 2 reach it; 知道了 is kept in the database, C has 1.
      assert.deepEqual(await ok(core, `/projects/${b.id}/studio-line`), { count: 2, seen: false });
      assert.equal((await call(core, `/projects/${b.id}/studio-line/seen`, { method: 'POST', body: {} })).status, 204);
      assert.deepEqual(await ok(core, `/projects/${b.id}/studio-line`), { count: 2, seen: true });
      assert.deepEqual(await ok(core, `/projects/${c.id}/studio-line`), { count: 1, seen: false });

      const inB = await brief(core, b.member);
      assert.ok(inB.includes('Input System 要先在 Player Settings 切換才讀得到的原因與做法 ｜ 做輸入系統的時候 〔來源：城堡遊戲〕'), inB);
      assert.ok(inB.includes('〔來源：城堡遊戲〕'));
      assert.ok(inB.includes('Commit 前一定要先截圖給老闆看才可以的原因與做法'), inB);
      assert.ok(!inB.includes('城門動畫'), 'a project lesson stays in its project');
      const inC = await brief(core, c.member);
      assert.ok(!inC.includes('Input System'), 'Godot 4: the Unity 6 lesson does not reach it');
      assert.ok(inC.includes('Commit 前一定要先截圖給老闆看才可以'), inC);
      // Its own project has the original, not the studio's copy as well.
      const inA = await brief(core, a.member);
      assert.equal(inA.split('Input System').length - 1, 1, inA);
      assert.ok(!inA.includes('〔來源：'), inA);

      // ask_shelf and pull_from_shelf in B: found, said to be the studio's; the project lesson of A is not found.
      const asked = await tool(core, b.member, 'ask_shelf', { question: 'Input System 讀不到' });
      const found = (asked.result.results as Body[]).find((one) => String(one.text).includes('Input System'));
      assert.ok(found, JSON.stringify(asked));
      assert.equal(found.source, 'studio (from 城堡遊戲)');
      assert.ok(String(found.ref).startsWith('lesson:stl_'));
      const pulled = await tool(core, b.member, 'pull_from_shelf', { ref: found.ref });
      assert.equal(pulled.result.source, 'studio');
      assert.equal(pulled.result.claim, 'Input System 要先在 Player Settings 切換才讀得到');
      assert.equal(pulled.result.origin.project, '城堡遊戲');
      const askedHome = await tool(core, b.member, 'ask_shelf', { question: '城門動畫 音效' });
      assert.ok(!JSON.stringify(askedHome).includes('城門動畫'), JSON.stringify(askedHome));
      assert.equal((await tool(core, c.member, 'pull_from_shelf', { ref: found.ref })).ok, false, 'C does not reach it');
      assert.equal((await tool(core, b.member, 'pull_from_shelf', { ref: `lesson:${homeOne}` })).ok, false);
    } finally {
      await core.stop();
    }
  });

  test('a member proposes "all"; it reaches no other project until the user confirms it and places it', async () => {
    const core = await startTestCore();
    try {
      const b = await project(core, '太空射擊', 'unity-6');
      const c = await project(core, '小鎮故事', 'godot-4');
      const put = await tool(core, b.member, 'put_on_shelf', { claim: '每次交差前先跑一次完整建置再交出去', title: '交差前先跑完整建置的原因', kind: 'method', situation: '交差之前', trigger: '要交差的時候', reach: 'all', sources: [{ kind: 'user_said', ref: '老闆說的' }] });
      const lessonId = String(put.result.lessonId ?? put.result.ref ?? '').replace('lesson:', '');
      assert.ok(lessonId.startsWith('lsn_'), JSON.stringify(put));
      // New, not confirmed: it cannot be placed, and it is not proposed yet.
      const early = await place(core, lessonId, 'all');
      assert.deepEqual([early.status, (early.body as Body).code], [409, 'not_confirmed']);
      assert.equal(((await ok(core, `/projects/${b.id}/studio-proposals`)).items as unknown[]).length, 0);
      assert.ok(!(await brief(core, c.member)).includes('完整建置'));
      // Confirmed in its project: proposed, and still not in C (confirming is not placing).
      await ok(core, `/lessons/${lessonId}/trust`, { method: 'POST', body: { trust: 'confirmed' } });
      assert.deepEqual(((await ok(core, `/projects/${b.id}/studio-proposals`)).items as Body[]).map((one) => one.lessonId), [lessonId]);
      assert.ok(!(await brief(core, c.member)).includes('完整建置'));
      // What placing would keep is shown first; placed, it reaches C.
      const snapshot = await ok(core, `/lessons/${lessonId}/studio-snapshot`);
      assert.equal(snapshot.snapshot.claim, '每次交差前先跑一次完整建置再交出去');
      assert.equal((await place(core, lessonId, 'all')).status, 201);
      assert.ok((await brief(core, c.member)).includes('交差前先跑完整建置的原因 ｜ 交差之前 〔來源：太空射擊〕'));
      // Once is enough.
      const again = await place(core, lessonId, 'all');
      assert.deepEqual([again.status, (again.body as Body).code], [409, 'already_in_studio']);
      assert.equal(((await ok(core, `/lessons/${lessonId}`)).studio as Body).reach, 'all');
    } finally {
      await core.stop();
    }
  });

  test('placing: the snapshot keeps the origin path@commit and the quoted lines; an engine reach needs a known engine', async () => {
    const core = await startTestCore();
    try {
      const a = await project(core, '城堡遊戲', 'unity-6');
      mkdirSync(path.join(a.folder, 'Assets'), { recursive: true });
      writeFileSync(path.join(a.folder, 'Assets', 'Input.cs'), 'line one\nvar input = new PlayerInput();\nline three\n');
      const git = (...args: string[]) => execFileSync('git', args, { cwd: a.folder, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
      git('init', '-q');
      git('add', '.');
      git('commit', '-q', '-m', 'first');
      const head = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: a.folder, encoding: 'utf8' }).trim();
      const id = await lesson(core, a.id, 'PlayerInput 要在 Awake 裡建立，不能在 Start', { sources: [{ kind: 'file', ref: 'Assets/Input.cs', range: { from: 2, to: 2 } }] });
      const shown = await ok(core, `/lessons/${id}/studio-snapshot`);
      assert.deepEqual([shown.snapshot.sources[0].origin, shown.snapshot.sources[0].quote], [`城堡遊戲: Assets/Input.cs#L2-L2@${head}`, 'var input = new PlayerInput();']);
      assert.equal(shown.engine, 'unity-6');
      assert.equal((await place(core, id, 'engine')).status, 201);
      const kept = ((await ok(core, '/studio-lessons')).items as Body[])[0]!;
      assert.equal(kept.engine, 'unity-6');
      assert.equal(kept.sources[0].quote, 'var input = new PlayerInput();');
      // A project with no engine known: engine reach refused, all reach fine.
      const plain = await project(core, '沒有引擎', '');
      const other = await lesson(core, plain.id, '美術資源一律用小寫檔名才不會出錯');
      const refused = await place(core, other, 'engine');
      assert.deepEqual([refused.status, (refused.body as Body).code], [409, 'engine_unknown']);
      assert.equal((await place(core, other, 'all')).status, 201);
      assert.equal((await place(core, other, 'project')).status, 422);
    } finally {
      await core.stop();
    }
  });

  test('the origin removed, the studio lesson stays and says so; an archive brought back points at it again', async () => {
    const core = await startTestCore();
    try {
      const a = await project(core, '城堡遊戲', 'unity-6');
      const b = await project(core, '太空射擊', 'unity-6');
      const id = await lesson(core, a.id, 'Input System 要先在 Player Settings 切換才讀得到', { reach: 'engine' });
      await place(core, id, 'engine');
      // Archived (not ticked): the lesson stays on the studio shelf, its origin removed.
      assert.equal((await call(core, `/projects/${a.id}`, { method: 'DELETE' })).status, 200);
      let kept = ((await ok(core, '/studio-lessons')).items as Body[])[0]!;
      assert.deepEqual([kept.origin.removed, kept.origin.lessonId], [true, id]);
      assert.ok((await brief(core, b.member)).includes('〔來源：城堡遊戲・已移除〕'));
      // Added again and brought back: its origin is the new project, not removed.
      const again = await ok(core, '/projects', { method: 'POST', body: { folderPath: a.folder } });
      await ok(core, `/projects/${again.id}/archive-restore`, { method: 'POST', body: { archiveId: a.id } });
      kept = ((await ok(core, '/studio-lessons')).items as Body[])[0]!;
      assert.deepEqual([kept.origin.projectId, kept.origin.removed, kept.origin.lessonId], [again.id, false, id]);
      // Deleted with what it learned: the studio's lesson is still there, its link to the original gone.
      assert.equal((await call(core, `/projects/${again.id}?knowledge=delete`, { method: 'DELETE' })).status, 204);
      kept = ((await ok(core, '/studio-lessons')).items as Body[])[0]!;
      assert.deepEqual([kept.origin.removed, kept.origin.lessonId, kept.claim], [true, null, 'Input System 要先在 Player Settings 切換才讀得到']);
      assert.ok((await brief(core, b.member)).includes('Input System'));
      const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'), { readOnly: true });
      try {
        assert.equal((db.prepare('SELECT COUNT(*) AS n FROM lessons WHERE id = ?').get(id) as { n: number }).n, 0, 'the original is gone');
      } finally {
        db.close();
      }
    } finally {
      await core.stop();
    }
  });

  test('doubted in B it stops reaching B only; doubted in two projects, the desk asks', async () => {
    const core = await startTestCore();
    try {
      const a = await project(core, '城堡遊戲', 'unity-6');
      const b = await project(core, '太空射擊', 'unity-6');
      const c = await project(core, '小鎮故事', 'unity-6');
      const id = await lesson(core, a.id, 'Input System 要先在 Player Settings 切換才讀得到', { reach: 'engine' });
      const placed = (await place(core, id, 'engine')).body as Body;
      const doubted = await tool(core, b.member, 'raise_doubt', { ref: `lesson:${placed.id}`, reason: '這個專案用的是舊的輸入系統' });
      assert.equal(doubted.ok, true, JSON.stringify(doubted));
      assert.ok(!(await brief(core, b.member)).includes('Input System'), 'doubted in B: not in B');
      assert.ok((await brief(core, c.member)).includes('Input System'), 'C as before');
      const desk = () => ok(core, '/shelf/desk').then((body) => (body.items as Body[]).filter((line) => line.kind === 'studio_doubted'));
      assert.equal((await desk()).length, 0, 'one project: no desk line yet');
      await tool(core, c.member, 'raise_doubt', { ref: `lesson:${placed.id}`, reason: '這裡也不適用' });
      assert.deepEqual((await desk()).map((line) => [line.lessonId, line.count]), [[placed.id, 2]]);
      // A doubt from a project it does not reach is refused.
      const wrong = await tool(core, a.member, 'raise_doubt', { ref: `lesson:${placed.id}`, reason: '不在這裡' });
      assert.equal(wrong.ok, false);
    } finally {
      await core.stop();
    }
  });

  test('the original edited, the studio lesson says so and stays as it was until the user follows or keeps it', async () => {
    const core = await startTestCore();
    try {
      const a = await project(core, '城堡遊戲', 'unity-6');
      const b = await project(core, '太空射擊', 'unity-6');
      const id = await lesson(core, a.id, 'Commit 前一定要先截圖給老闆看才可以', { reach: 'all' });
      const placed = (await place(core, id, 'all')).body as Body;
      await ok(core, `/lessons/${id}`, { method: 'PATCH', body: { claim: 'Commit 前一定要先截圖給老闆看，這款只要截主畫面' } });
      let view = await ok(core, `/studio-lessons/${placed.id}`);
      assert.deepEqual([view.originChanged, view.claim], [2, 'Commit 前一定要先截圖給老闆看才可以']);
      assert.equal((await tool(core, b.member, 'pull_from_shelf', { ref: `lesson:${placed.id}` })).result.claim, 'Commit 前一定要先截圖給老闆看才可以');
      // Kept as it was: the mark goes, the words stay.
      view = await ok(core, `/studio-lessons/${placed.id}`, { method: 'PATCH', body: { originChange: 'keep' } });
      assert.deepEqual([view.originChanged, view.claim], [null, 'Commit 前一定要先截圖給老闆看才可以']);
      // Edited again and followed: the new words.
      await ok(core, `/lessons/${id}`, { method: 'PATCH', body: { claim: 'Commit 前一定要先截圖給老闆看，每一款都一樣' } });
      view = await ok(core, `/studio-lessons/${placed.id}`, { method: 'PATCH', body: { originChange: 'follow' } });
      assert.deepEqual([view.originChanged, view.claim, view.snapshotVersion], [null, 'Commit 前一定要先截圖給老闆看，每一款都一樣', 3]);
      const nothing = await call(core, `/studio-lessons/${placed.id}`, { method: 'PATCH', body: { originChange: 'follow' } });
      assert.deepEqual([nothing.status, (nothing.body as Body).code], [409, 'origin_not_changed']);
      // Its reach changed and retired by the user: retired, it reaches nobody.
      await ok(core, `/studio-lessons/${placed.id}`, { method: 'PATCH', body: { reach: 'engine' } });
      assert.equal((await ok(core, `/studio-lessons/${placed.id}`)).engine, 'unity-6');
      await ok(core, `/studio-lessons/${placed.id}`, { method: 'PATCH', body: { state: 'retired' } });
      assert.ok(!(await brief(core, b.member)).includes('Commit 前'));
    } finally {
      await core.stop();
    }
  });

  test('rules: the project\'s own first; studio rules that do not fit are counted in one last line', async () => {
    const core = await startTestCore();
    try {
      const a = await project(core, '城堡遊戲', 'unity-6');
      const b = await project(core, '太空射擊', 'unity-6');
      const long = '這是一條很長的規矩，用來把規矩區的額度填滿，'.repeat(6);
      for (let index = 0; index < 4; index++) {
        const id = await lesson(core, a.id, `工作室規矩第${index + 1}條：${long}`.slice(0, 190), { kind: 'rule', reach: 'all', title: `工作室規矩第${index + 1}條的完整內容` });
        assert.equal((await place(core, id, 'all')).status, 201);
      }
      for (let index = 0; index < 12; index++) await lesson(core, b.id, `專案規矩第${index + 1}條：${long}`.slice(0, 190), { kind: 'rule', title: `專案規矩第${index + 1}條的完整內容說明` });
      const text = await brief(core, b.member);
      const rules = text.split('\n\n').find((part) => part.startsWith('Rules ⟦user⟧ set'))!;
      const firstStudio = rules.indexOf('工作室規矩');
      const lastOwn = rules.lastIndexOf('專案規矩');
      assert.ok(firstStudio === -1 || firstStudio > lastOwn, 'the project\'s own rules come first');
      assert.match(rules, /還有 \d+ 條工作室規矩沒放進來，用 `ask_shelf` 找。/);
      const left = Number(/還有 (\d+) 條工作室規矩/.exec(rules)![1]);
      const shown = rules.split('\n').filter((line) => line.includes('工作室規矩第')).length;
      assert.equal(left + shown, 4);
      assert.ok(!text.split('\n\n').some((part) => part.startsWith('Catalog') && part.includes('工作室規矩第')), 'studio rules that did not fit are not in the catalog');
    } finally {
      await core.stop();
    }
  });
});

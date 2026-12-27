import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { ARCHIVED_TABLES, ProjectArchive } from '../../src/core/projects/archive.ts';
import { detectEngine, validEngine } from '../../src/core/projects/engine.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// Removing a project archives what it learned; adding the folder again brings it back. Stand-ins only: no CLI.

const folders: string[] = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** A project with two lessons (one edited, so two versions), a wiki page with a block, and a lesson followed in a quest the boss accepted. */
async function filled(core: TestCore, folder: string) {
  const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
  const member = await addMember(core, project, { name: '程式' });
  const tool = async (name: string, body: Record<string, unknown>) => (await call(core, `/members/${member}/tools/${name}`, { method: 'POST', body })).body;
  const put = async (claim: string) =>
    (await call(core, `/projects/${project}/lessons`, { method: 'POST', body: { claim, title: `${claim}的做法與原因`, kind: 'method', situation: '做存檔的時候', sources: [{ kind: 'user_said', ref: '老闆說的' }] } })).body.lessonId as string;
  const x = await put('讀檔前先檢查存檔的版本');
  const z = await put('存檔要分批寫進硬碟');
  assert.equal((await call(core, `/lessons/${z}`, { method: 'PATCH', body: { claim: '存檔要分批寫進硬碟，每批不超過 1 MB' } })).status, 200);
  const page = (await call(core, `/projects/${project}/wiki`, { method: 'POST', body: { title_zh: '存檔格式' } })).body.id as string;
  assert.equal((await call(core, `/wiki/${page}/blocks`, { method: 'POST', body: { kind: 'text', content: '存檔是一個壓縮過的 JSON 檔，開頭有版本號。' } })).status, 201);
  // Followed in a quest the boss accepted: a result of 1 of 1.
  const quest = (await call(core, `/members/${member}/quests`, { method: 'POST', body: { title: '修存檔', text: '存檔會卡' } })).body.id as string;
  await tool('pull_from_shelf', { ref: `lesson:${x}` });
  const done = await tool('hand_over', { quest_id: quest, kind: 'done', files: [makePicture(folder)], note: '好了', learned: '沒有', lesson_report: [{ ref: `lesson:${x}`, outcome: 'followed' }] });
  assert.equal(done.result.result, 'on_boss_desk');
  const item = ((await call(core, '/desk')).body.items as Array<{ id: string; questId: string }>).find((one) => one.questId === quest)!;
  assert.ok((await call(core, `/desk/${item.id}/accept`, { method: 'POST', body: {} })).status < 300);
  return { project, lessons: [x, z], page };
}

/** What is compared before and after: lessons, versions, uses and results. */
async function state(core: TestCore, project: string, lessons: string[]) {
  const shelf = (await call(core, `/projects/${project}/shelf`)).body.items as unknown[];
  const each = [];
  for (const id of lessons) {
    const lesson = (await call(core, `/lessons/${id}`)).body as { claim: string; versions: unknown[]; results: unknown };
    const uses = (await call(core, `/lessons/${id}/uses`)).body.items as Array<{ way: string; report: string | null; outcome: string | null }>;
    each.push({ id, claim: lesson.claim, versions: lesson.versions.length, results: lesson.results, uses: uses.map((use) => [use.way, use.report, use.outcome]) });
  }
  return { count: shelf.length, each };
}

const studio = (core: TestCore) => path.join(core.dataDir, 'state', 'studio.sqlite');
const archiveFolder = (core: TestCore) => path.join(core.dataDir, 'state', 'archive');

describe('removing a project archives what it learned', () => {
  test('removed without ticking, it is on no list and in no database table; added again, the same lessons, versions, uses and results come back', async () => {
    const core = await startTestCore();
    try {
      const folder = core.makeFolder('castle');
      const { project, lessons, page } = await filled(core, folder);
      const before = await state(core, project, lessons);
      assert.deepEqual(before.each[0]!.results, { followed: 1, accepted: 1, score: 2 / 3 });
      assert.equal(before.each[1]!.versions, 2);

      const removed = await call(core, `/projects/${project}`, { method: 'DELETE' });
      assert.equal(removed.status, 200);
      assert.equal(removed.body.archived.lessons, 2);
      assert.ok(existsSync(path.join(archiveFolder(core), `${project}.sqlite`)));
      assert.deepEqual(((await call(core, '/projects')).body.items as unknown[]).length, 0);
      assert.equal((await call(core, `/lessons/${lessons[0]}`)).status, 404);
      // Nothing of it is left in the database: not the lessons, not their versions, uses or search entries.
      const db = new DatabaseSync(studio(core), { readOnly: true });
      for (const [table, where] of ARCHIVED_TABLES) assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get({ p: project }) as { n: number }).n, 0, table);
      assert.equal((db.prepare("SELECT COUNT(*) AS n FROM revisions WHERE entity_id IN (?, ?, ?)").get(lessons[0]!, lessons[1]!, page) as { n: number }).n, 0);
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM search_index WHERE project_id = ?').get(project) as { n: number }).n, 0);
      db.close();
      const listed = (await call(core, '/archived-projects')).body.items as Array<{ id: string; name: string; lessons: number; wikiPages: number }>;
      assert.deepEqual(listed.map((one) => [one.id, one.name, one.lessons, one.wikiPages]), [[project, 'castle', 2, 1]]);

      // The same folder again: offered, and brought back.
      const again = await call(core, '/projects', { method: 'POST', body: { folderPath: folder } });
      assert.equal(again.status, 201);
      assert.equal(again.body.archived.id, project);
      const fresh = again.body.id as string;
      const restored = await call(core, `/projects/${fresh}/archive-restore`, { method: 'POST', body: { archiveId: project } });
      assert.equal(restored.status, 200, JSON.stringify(restored.body));
      const now = await state(core, fresh, lessons);
      assert.deepEqual(now, before, 'lessons, versions, uses and the result score are as they were');
      assert.equal(((await call(core, `/wiki/${page}`)).body as { id: string }).id, page);
      // Searchable again, in the new project.
      const found = (await call(core, `/projects/${fresh}/shelf?q=${encodeURIComponent('存檔的版本')}`)).body.items as Array<{ id: string }>;
      assert.ok(found.some((one) => one.id === lessons[0]), JSON.stringify(found));
      assert.ok(!existsSync(path.join(archiveFolder(core), `${project}.sqlite`)), 'the archive is gone once back');
      assert.deepEqual((await call(core, '/archived-projects')).body.items, []);
      // The archive is gone, so a second time finds nothing.
      assert.equal((await call(core, `/projects/${fresh}/archive-restore`, { method: 'POST', body: { archiveId: project } })).status, 404);
    } finally {
      await core.stop();
    }
  });

  test('the old delete runs only when the box is ticked: no archive, nothing left', async () => {
    const core = await startTestCore();
    try {
      const { project, lessons } = await filled(core, core.makeFolder('tower'));
      const removed = await call(core, `/projects/${project}?knowledge=delete`, { method: 'DELETE' });
      assert.equal(removed.status, 204);
      assert.ok(!existsSync(path.join(archiveFolder(core), `${project}.sqlite`)));
      assert.deepEqual((await call(core, '/archived-projects')).body.items, []);
      const db = new DatabaseSync(studio(core), { readOnly: true });
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM lessons WHERE id IN (?, ?)').get(lessons[0]!, lessons[1]!) as { n: number }).n, 0);
      assert.equal((db.prepare("SELECT COUNT(*) AS n FROM revisions WHERE entity = 'lesson' AND entity_id IN (?, ?)").get(lessons[0]!, lessons[1]!) as { n: number }).n, 0);
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM lesson_uses WHERE project_id = ?').get(project) as { n: number }).n, 0);
      db.close();
      // Anything else in the query is not the box: archived.
      const other = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('gate') } })).body.id as string;
      assert.equal((await call(core, `/projects/${other}/lessons`, { method: 'POST', body: { claim: '城門要先關再存檔', title: '城門要先關好再存檔的原因與做法', kind: 'method', situation: '做存檔的時候', sources: [{ kind: 'user_said', ref: '老闆說的' }] } })).status, 201);
      assert.equal((await call(core, `/projects/${other}?knowledge=yes`, { method: 'DELETE' })).status, 200);
      assert.ok(existsSync(path.join(archiveFolder(core), `${other}.sqlite`)));
      // A project that learned nothing leaves no archive (and no question when added again).
      const empty = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('empty') } })).body.id as string;
      assert.equal((await call(core, `/projects/${empty}`, { method: 'DELETE' })).status, 204);
      assert.ok(!existsSync(path.join(archiveFolder(core), `${empty}.sqlite`)));
      assert.equal((await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('empty') } })).body.archived, undefined);
    } finally {
      await core.stop();
    }
  });

  test('從空的開始 (not brought back): the archive stays, listed with where it can go back; once the project learned, refused and kept', async () => {
    const core = await startTestCore();
    try {
      const folder = core.makeFolder('harbour');
      const { project } = await filled(core, folder);
      assert.equal((await call(core, `/projects/${project}`, { method: 'DELETE' })).status, 200);
      type Listed = { id: string; lessons: number; restoreInto: string | null; restoreBlocked: string | null };
      const listedNow = async () => (await call(core, '/archived-projects')).body.items as Listed[];
      // While the folder is not a project, there is nowhere to bring it back to.
      assert.deepEqual((await listedNow()).map((one) => [one.restoreInto, one.restoreBlocked]), [[null, 'no_project']]);
      // Added again; the window asks, the user starts fresh: nothing is sent about the archive at all.
      const again = await call(core, '/projects', { method: 'POST', body: { folderPath: folder } });
      assert.equal(again.body.archived.id, project);
      const fresh = again.body.id as string;
      assert.ok(existsSync(path.join(archiveFolder(core), `${project}.sqlite`)), 'the archive is still there');
      assert.deepEqual((await listedNow()).map((one) => [one.id, one.lessons, one.restoreInto, one.restoreBlocked]), [[project, 2, fresh, null]], 'the empty project of the same folder');
      // The fresh project learns something; bringing the archive back into it now is refused, and nothing is lost.
      assert.equal((await call(core, `/projects/${fresh}/lessons`, { method: 'POST', body: { claim: '港口的船要先排隊再存檔', title: '港口的船要先排好隊再存檔的原因與做法', kind: 'method', situation: '做存檔的時候', sources: [{ kind: 'user_said', ref: '老闆說的' }] } })).status, 201);
      const refused = await call(core, `/projects/${fresh}/archive-restore`, { method: 'POST', body: { archiveId: project } });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, 'project_not_empty');
      assert.ok(existsSync(path.join(archiveFolder(core), `${project}.sqlite`)), 'refused: the archive is kept');
      assert.deepEqual((await listedNow()).map((one) => [one.id, one.restoreInto, one.restoreBlocked]), [[project, null, 'project_not_empty']]);
    } finally {
      await core.stop();
    }
  });

  test('an archive that cannot be written: the project is not removed, and the reason is given', async () => {
    const core = await startTestCore();
    try {
      const { project, lessons } = await filled(core, core.makeFolder('keep'));
      // The archive folder cannot be made: a file has its name (as a full or broken disk would fail the write).
      mkdirSync(path.dirname(archiveFolder(core)), { recursive: true });
      writeFileSync(archiveFolder(core), 'not a folder');
      const removed = await call(core, `/projects/${project}`, { method: 'DELETE' });
      assert.equal(removed.status, 500);
      assert.equal(removed.body.code, 'archive_failed');
      assert.ok(String(removed.body.details?.reason ?? '').length > 0, JSON.stringify(removed.body));
      assert.equal(((await call(core, '/projects')).body.items as unknown[]).length, 1);
      assert.equal(((await call(core, `/projects/${project}/shelf`)).body.items as unknown[]).length, 2);
      assert.equal(((await call(core, `/lessons/${lessons[0]}`)).body as { results: { followed: number } }).results.followed, 1);
      assert.equal(((await call(core, `/projects/${project}/members`)).body.items as unknown[]).length, 1, 'the members are not removed either');
    } finally {
      await core.stop();
    }
  });

  test('a moved folder with the same first git commit is still recognised; the archive holds no boss words', async () => {
    const core = await startTestCore();
    try {
      const folder = core.makeFolder('moving');
      const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid' }, stdio: 'pipe' });
      git('init', '-q');
      writeFileSync(path.join(folder, 'readme.txt'), 'a game');
      git('add', '.');
      git('commit', '-q', '-m', 'first');
      const { project } = await filled(core, folder);
      // What the boss said is in the database, never in the archive.
      const db = new DatabaseSync(studio(core));
      db.prepare("INSERT INTO boss_words (project_id, member_id, source, text, at) VALUES (?, 'm', 'box', '以後一律先截圖', ?)").run(project, new Date().toISOString());
      db.close();
      assert.equal((await call(core, `/projects/${project}`, { method: 'DELETE' })).status, 200);
      const archived = new DatabaseSync(path.join(archiveFolder(core), `${project}.sqlite`), { readOnly: true });
      const tables = (archived.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name);
      assert.ok(!tables.includes('boss_words'), tables.join());
      assert.ok(!JSON.stringify(archived.prepare('SELECT * FROM lessons').all()).includes('以後一律先截圖'));
      archived.close();
      const moved = path.join(path.dirname(folder), 'moved-away');
      renameSync(folder, moved);
      const again = await call(core, '/projects', { method: 'POST', body: { folderPath: moved } });
      assert.equal(again.status, 201);
      assert.equal(again.body.archived?.id, project, JSON.stringify(again.body));
      // Starting empty leaves the archive where it is; it can be deleted for good.
      assert.equal(((await call(core, `/projects/${again.body.id}/shelf`)).body.items as unknown[]).length, 0);
      assert.equal((await call(core, `/archived-projects/${project}`, { method: 'DELETE' })).status, 204);
      assert.deepEqual((await call(core, '/archived-projects')).body.items, []);
    } finally {
      await core.stop();
    }
  });
});

describe('the archive is read back before anything is removed', () => {
  test('a table whose rows do not all come back: archive_failed, and no file is left', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-archive-'));
    folders.push(dir);
    const db = openDatabase(path.join(dir, 'studio.sqlite'));
    try {
      db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p1', '城堡', ?, ?, 't', 't')").run(dir, dir);
      db.prepare("INSERT INTO lessons (id, project_id, version, author_kind, created_at) VALUES ('l1', 'p1', 1, 'user', 't'), ('l2', 'p1', 1, 'user', 't')").run();
      const folder = path.join(dir, 'archive');
      const lossy = new ProjectArchive({
        db,
        folder,
        standing: () => new Map(),
        afterWrite: (file) => {
          const written = new DatabaseSync(file, { enableForeignKeyConstraints: false });
          try {
            written.prepare("DELETE FROM lessons WHERE id = 'l2'").run();
          } finally {
            written.close();
          }
        },
      });
      assert.throws(() => lossy.write('p1'), (error: { code?: string; message?: string }) => error.code === 'archive_failed' && /lessons: 1 rows written, 2/.test(error.message ?? ''));
      assert.deepEqual(readdirSync(folder), []);
      // Without the loss it is written, under the project's id.
      const archive = new ProjectArchive({ db, folder, standing: () => new Map() });
      assert.equal(archive.write('p1')?.lessons, 2);
      assert.deepEqual(readdirSync(folder), ['p1.sqlite']);
    } finally {
      db.close();
    }
  });
});

describe('an archive from an older version', () => {
  test('tables made the same: brought back; a table changed since: refused, nothing moved, the archive kept', async () => {
    const core = await startTestCore();
    try {
      const older = async (name: string, change: (archive: DatabaseSync) => void) => {
        const folder = core.makeFolder(name);
        const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
        assert.equal((await call(core, `/projects/${project}/lessons`, { method: 'POST', body: { claim: '存檔前先關掉自動存檔', title: '存檔前先關掉自動存檔的原因與做法', kind: 'method', situation: '做存檔的時候', sources: [{ kind: 'user_said', ref: '老闆說的' }] } })).status, 201);
        assert.equal((await call(core, `/projects/${project}`, { method: 'DELETE' })).status, 200);
        const file = path.join(archiveFolder(core), `${project}.sqlite`);
        const archive = new DatabaseSync(file, { enableForeignKeyConstraints: false });
        archive.prepare("UPDATE archive_meta SET value = '98' WHERE key = 'schemaVersion'").run();
        change(archive);
        archive.close();
        const again = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body;
        assert.equal(again.archived?.id, project);
        return { project, fresh: again.id as string, file };
      };
      // Written by version 98, its tables made as now: brought back.
      const same = await older('same-shape', () => undefined);
      assert.equal((await call(core, `/projects/${same.fresh}/archive-restore`, { method: 'POST', body: { archiveId: same.project } })).status, 200);
      assert.equal(((await call(core, `/projects/${same.fresh}/shelf`)).body.items as unknown[]).length, 1);
      // Only the comments kept with a table differ: that is the same table.
      const reworded = await older('reworded', (archive) => {
        const texts = () => (archive.prepare("SELECT sql FROM sqlite_master WHERE name = 'lessons'").get() as { sql: string }).sql;
        archive.enableDefensive(false);
        archive.exec("PRAGMA writable_schema = ON; UPDATE sqlite_master SET sql = replace(sql, '--', '-- worded otherwise once:') WHERE name = 'lessons'; PRAGMA writable_schema = OFF;");
        assert.match(texts(), /worded otherwise once/);
      });
      assert.equal((await call(core, `/projects/${reworded.fresh}/archive-restore`, { method: 'POST', body: { archiveId: reworded.project } })).status, 200);
      // Written before lessons had a column they have now: refused before anything is moved.
      const changed = await older('old-shape', (archive) => archive.exec('ALTER TABLE lessons DROP COLUMN boss_words'));
      const refused = await call(core, `/projects/${changed.fresh}/archive-restore`, { method: 'POST', body: { archiveId: changed.project } });
      assert.deepEqual([refused.status, refused.body.code], [409, 'archive_too_old']);
      assert.match(refused.body.message, /lessons/);
      assert.equal(((await call(core, `/projects/${changed.fresh}/shelf`)).body.items as unknown[]).length, 0);
      assert.ok(existsSync(changed.file), 'the archive is kept');
      // Written by a newer version: refused too.
      const archive = new DatabaseSync(changed.file, { enableForeignKeyConstraints: false });
      archive.prepare("UPDATE archive_meta SET value = '100000' WHERE key = 'schemaVersion'").run();
      archive.close();
      assert.equal((await call(core, `/projects/${changed.fresh}/archive-restore`, { method: 'POST', body: { archiveId: changed.project } })).body.code, 'archive_too_new');
    } finally {
      await core.stop();
    }
  });
});

describe("a project's engine", () => {
  const folderWith = (files: Record<string, string>) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-engine-'));
    folders.push(dir);
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    }
    return dir;
  };

  test('read from the files each engine names', () => {
    assert.equal(detectEngine(folderWith({ 'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 6000.0.23f1\nm_EditorVersionWithRevision: 6000.0.23f1 (1c4764c07fb4)\n' })), 'unity-6');
    assert.equal(detectEngine(folderWith({ 'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 2022.3.12f1\n' })), 'unity-2022');
    assert.equal(detectEngine(folderWith({ 'project.godot': 'config_version=5\n\n[application]\nconfig/name="Castle"\nconfig/features=PackedStringArray("4.3", "Forward Plus")\n' })), 'godot-4');
    assert.equal(detectEngine(folderWith({ 'project.godot': 'config_version=4\n' })), 'godot-3');
    assert.equal(detectEngine(folderWith({ 'Castle.uproject': '{ "FileVersion": 3, "EngineAssociation": "5.3" }' })), 'unreal-5');
    assert.equal(detectEngine(folderWith({ 'package.json': '{ "name": "castle", "creator": { "version": "3.8.2" } }' })), 'cocos-3');
    assert.equal(detectEngine(folderWith({ 'project.json': '{ "engine": "cocos-creator-js", "version": "2.4.11" }' })), 'cocos-2');
    assert.equal(detectEngine(folderWith({ 'package.json': '{ "name": "a-web-page" }' })), '');
    assert.equal(validEngine('unity-6'), 'unity-6');
    assert.equal(validEngine(''), '');
    assert.equal(validEngine('unity'), null);
  });

  test('shown on the project; the user may choose one, and go back to what the folder says', async () => {
    const core = await startTestCore();
    try {
      const folder = core.makeFolder('engine');
      mkdirSync(path.join(folder, 'ProjectSettings'));
      writeFileSync(path.join(folder, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.1.0f1\n');
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body;
      assert.deepEqual([project.engine, project.engineChosen], ['unity-6', false]);
      const chosen = (await call(core, `/projects/${project.id}`, { method: 'PATCH', body: { engine: 'godot-4' } })).body;
      assert.deepEqual([chosen.engine, chosen.engineChosen], ['godot-4', true]);
      assert.equal((await call(core, `/projects/${project.id}`, { method: 'PATCH', body: { engine: 'godot' } })).body.code, 'invalid_engine');
      assert.equal((await call(core, `/projects/${project.id}`, { method: 'PATCH', body: { engine: null } })).body.engineChosen, false);
    } finally {
      await core.stop();
    }
  });
});

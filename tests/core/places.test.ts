import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { migrate } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { openDatabase } from '../../src/core/db/database.ts';
import { ApiError } from '../../src/core/errors.ts';
import { EventHub } from '../../src/core/events.ts';
import { ProjectPlaces } from '../../src/core/places/places.ts';
import { ProjectFiles } from '../../src/core/project-files/project-files.ts';
import { tickedFirst, type PlaceKind } from '../../src/shared/places.ts';
import { removeFolder } from './helpers.ts';

// Where LUDYN keeps what it makes for a project, and moving what an earlier one left there.

const STAMP = '2026-12-24T00:00:00.000Z';

describe("where a project's things are kept", () => {
  let dir: string;
  let home: string;
  let project: string;
  let db: DatabaseSync;
  let places: ProjectPlaces;
  let moved: PlaceKind[][];

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-places-'));
    home = path.join(dir, 'home');
    project = path.join(dir, '遊戲');
    mkdirSync(project);
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    migrate(db, migrations);
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', '遊戲', project, project, STAMP, STAMP);
    places = new ProjectPlaces({ db, home, folderOf: (id) => (id === 'prj_a' ? project : undefined) });
    const files = new ProjectFiles(db, new EventHub(), () => project);
    places.exclude = { add: (id, line) => files.keepOut(id, line), remove: (id, line) => files.letIn(id, line), share: (id, folders) => files.shareLudyn(id, folders) };
    moved = [];
    places.onMoved = (_id, kinds) => void moved.push(kinds);
  });
  afterEach(() => {
    db.close();
    removeFolder(dir);
  });

  const put = (file: string, text = file) => {
    const full = path.join(project, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  };
  const refused = (work: () => unknown, code: string) => assert.throws(work, (error: unknown) => error instanceof ApiError && error.code === code);
  const one = (kind: PlaceKind) => places.view('prj_a').places.find((each) => each.kind === kind)!;
  const doc = (folder = 'design-doc') => db.prepare('INSERT INTO design_docs (project_id, folder, created_at) VALUES (?, ?, ?)').run('prj_a', folder, STAMP);
  /** The project was in LUDYN before it kept its things outside. */
  const earlier = () => db.prepare("INSERT INTO project_places (project_id, kind, in_project) VALUES ('prj_a', 'earlier', 1)").run();
  const inHome = (...parts: string[]) => path.join(home, 'projects', 'prj_a', ...parts);

  test('a new project: everything goes to the profile, and nothing is made in the project', () => {
    for (const kind of ['design-doc', 'gdd', 'game-text', 'art-reference', 'skills', 'own-tools', 'inbox'] as const) assert.ok(places.base('prj_a', kind)!.startsWith(home), kind);
    assert.deepEqual(readdirSync(project), []);
    assert.equal(places.view('prj_a').places.some((each) => each.earlier), false);
    assert.equal(places.base('prj_gone', 'gdd'), undefined);
  });

  test('the user may keep the doc in the project; what came with the repository stays there', () => {
    places.choose('prj_a', 'design-doc', true);
    assert.equal(places.base('prj_a', 'design-doc'), project);
    refused(() => places.choose('prj_a', 'inbox', true), 'place_not_allowed');
    put('game-text/game-text.json', '{}');
    assert.equal(places.inProject('prj_a', 'game-text'), true);
    // A folder that only has the same name is not LUDYN's.
    put('gdd/mine.txt');
    assert.equal(places.inProject('prj_a', 'gdd'), false);
  });

  test("an earlier LUDYN's files: listed, moved when asked, checked, and the user's own left alone", () => {
    execFileSync('git', ['init', '-q'], { cwd: project });
    writeFileSync(path.join(project, '.git', 'info', 'exclude'), '# mine\n*.log\n/message-pictures/\n/.ludyn/\n');
    writeFileSync(path.join(project, '.gitignore'), 'node_modules/\n/gdd/.obsidian/\n/art-reference/\n');
    doc();
    put('design-doc/README.md');
    put('design-doc/商店.md');
    put('design-doc/筆記/我的.txt');
    put('message-pictures/20261201120000-abcdef.png');
    put('message-pictures/vacation.png');
    put('.ludyn/team/roster.md');
    put('.ludyn/own-tools/a1b2c3.json', '{}');
    db.prepare('INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').run('mbr_1', 'prj_a', 'engineer', 'claude-code', '栩行', STAMP, STAMP);
    db.prepare('INSERT INTO drafts (member_id, text, send_after_turn, updated_at) VALUES (?, ?, 0, ?)').run('mbr_1', '看圖', STAMP);
    db.prepare('INSERT INTO draft_pictures (member_id, position, path, name) VALUES (?, 0, ?, ?)').run('mbr_1', path.join(project, 'message-pictures', '20261201120000-abcdef.png'), '圖');

    assert.deepEqual(places.view('prj_a').places.filter((each) => each.earlier).map((each) => each.kind), ['pictures', 'team'], 'a project new to LUDYN: the doc may be a teammate\'s');
    earlier();
    const view = places.view('prj_a');
    assert.deepEqual(view.places.filter((each) => each.earlier).map((each) => [each.kind, each.files]), [['design-doc', 2], ['own-tools', 1], ['pictures', 1], ['team', 1]]);
    assert.deepEqual(tickedFirst(view.places.filter((each) => each.earlier)), ['design-doc', 'pictures', 'team'], 'the tools are how teammates have them: not ticked');
    assert.deepEqual(one('design-doc').others, ['design-doc/筆記/我的.txt']);
    assert.deepEqual(view.gitignore, ['/gdd/.obsidian/', '/art-reference/']);

    const result = places.move('prj_a', ['design-doc', 'own-tools', 'pictures', 'team'], 'ludyn');
    assert.deepEqual(result, { files: 5, left: [] });
    assert.equal(readFileSync(inHome('files', 'design-doc', '商店.md'), 'utf8'), 'design-doc/商店.md');
    assert.ok(existsSync(inHome('shared', 'message-pictures', '20261201120000-abcdef.png')));
    assert.deepEqual(readdirSync(project).sort(), ['.git', '.gitignore', 'design-doc', 'message-pictures']);
    assert.deepEqual([readdirSync(path.join(project, 'design-doc')), readdirSync(path.join(project, 'message-pictures'))], [['筆記'], ['vacation.png']]);
    assert.equal((db.prepare('SELECT path FROM draft_pictures').get() as { path: string }).path, inHome('shared', 'message-pictures', '20261201120000-abcdef.png'));
    // The pictures' folder still has a file, so its line stays; the user's lines are never touched.
    assert.equal(readFileSync(path.join(project, '.git', 'info', 'exclude'), 'utf8'), '# mine\n*.log\n/message-pictures/\n');
    assert.match(readFileSync(path.join(project, '.gitignore'), 'utf8'), /art-reference/);
    assert.equal(places.base('prj_a', 'design-doc'), inHome('files'));
    assert.deepEqual(moved, [['design-doc', 'own-tools', 'pictures', 'team']]);
    assert.equal(places.view('prj_a').places.some((each) => each.earlier), false);

    // And back, for sharing.
    places.move('prj_a', ['design-doc'], 'project');
    assert.ok(existsSync(path.join(project, 'design-doc', '商店.md')) && !existsSync(inHome('files', 'design-doc')));
    assert.equal(one('design-doc').earlier, false, 'the user put it there');
    refused(() => places.move('prj_a', ['pictures'], 'project'), 'place_not_allowed');
  });

  test('a different file in the way: nothing moves; left where it was, it is not asked about again', () => {
    earlier();
    doc();
    put('design-doc/README.md', 'old');
    mkdirSync(inHome('files', 'design-doc'), { recursive: true });
    assert.equal(one('design-doc').earlier, true, 'a folder of that name in the profile does not hide the doc');
    places.keep('prj_a', ['design-doc']);
    assert.equal(one('design-doc').earlier, false);
    writeFileSync(inHome('files', 'design-doc', 'README.md'), 'another');
    refused(() => places.move('prj_a', ['design-doc'], 'ludyn'), 'place_taken');
    assert.equal(readFileSync(path.join(project, 'design-doc', 'README.md'), 'utf8'), 'old');
    assert.equal(places.base('prj_a', 'design-doc'), project);
  });

  test('Codex: nothing in the project until the user agreed; one line keeps the copies out of git; taken out again whole', () => {
    execFileSync('git', ['init', '-q'], { cwd: project });
    const status = () => execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: project, encoding: 'utf8' });
    assert.equal(places.sharedWith('prj_a', 'claude-code'), inHome('shared'));
    refused(() => places.sharedWith('prj_a', 'codex'), 'codex_files_needed');
    assert.deepEqual(readdirSync(project), ['.git']);
    places.answerCodex('prj_a', true);
    const folder = places.sharedWith('prj_a', 'codex');
    assert.equal(folder, path.join(project, '.ludyn', 'shared'));
    writeFileSync(path.join(folder, 'x.png'), 'x');
    assert.equal(status(), '');
    places.answerCodex('prj_a', false);
    assert.deepEqual(readdirSync(project), ['.git']);
    assert.doesNotMatch(readFileSync(path.join(project, '.git', 'info', 'exclude'), 'utf8'), /ludyn/i);
    refused(() => places.sharedWith('prj_a', 'codex'), 'codex_files_needed');
  });

  test('the upgrade marks the projects that were there', () => {
    const old = new DatabaseSync(path.join(dir, 'old.sqlite'));
    migrate(old, migrations.filter((one) => one.version < 126));
    old.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_old', '舊', project, project, STAMP, STAMP);
    migrate(old, migrations);
    assert.deepEqual(old.prepare('SELECT project_id, kind FROM project_places').all().map((row) => ({ ...row })), [{ project_id: 'prj_old', kind: 'earlier' }]);
    old.close();
  });

  test('cards and tools into the project: git sees them although .ludyn was left out; that line of old stays as it is', () => {
    execFileSync('git', ['init', '-q'], { cwd: project });
    const exclude = path.join(project, '.git', 'info', 'exclude');
    const text = () => readFileSync(exclude, 'utf8');
    const seen = () => execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: project, encoding: 'utf8' }).trim().split('\n').filter(Boolean).sort();
    writeFileSync(exclude, '# mine\n/.ludyn/\n');
    places.choose('prj_a', 'own-tools', true);
    put('.ludyn/own-tools/a1b2c3.json', '{}');
    put('.ludyn/team/roster.md');
    put('.ludyn/skills/x/card.md');
    assert.deepEqual(seen(), ['?? .ludyn/own-tools/a1b2c3.json'], 'the tools only');
    assert.ok(text().startsWith('# mine\n/.ludyn/\n# LUDYN: '), 'the unmarked line is not touched');
    // With the copies for Codex in it as well, those stay out.
    places.answerCodex('prj_a', true);
    put('.ludyn/shared/x.png');
    assert.deepEqual(seen(), ['?? .ludyn/own-tools/a1b2c3.json']);
    places.answerCodex('prj_a', false);
    places.move('prj_a', ['own-tools'], 'ludyn');
    assert.deepEqual(seen(), []);
    assert.equal(text(), '# mine\n/.ludyn/\n', 'as it was');
    // Nothing of .ludyn was left out: nothing has to be let in.
    writeFileSync(exclude, '# mine\n');
    places.choose('prj_a', 'skills', true);
    assert.equal(text(), '# mine\n');
  });

  test('a project removed from LUDYN: what the user made is set aside, never deleted', () => {
    assert.equal(places.setAside('prj_a', '遊戲'), null);
    doc();
    places.choose('prj_a', 'design-doc', false);
    mkdirSync(inHome('files', 'design-doc'), { recursive: true });
    writeFileSync(inHome('files', 'design-doc', '商店.md'), '商店');
    const at = places.setAside('prj_a', '遊戲:一?', new Date(STAMP))!;
    assert.equal(at, path.join(home, 'removed-projects', '遊戲_一_ 2026-12-24'));
    assert.equal(readFileSync(path.join(at, 'design-doc', '商店.md'), 'utf8'), '商店');
  });
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { memberFileMarks } from '../../src/core/db/migrations/0045-member-file-marks.ts';
import { fileMarkBaseline } from '../../src/core/db/migrations/0047-file-mark-baseline.ts';
import { commitOrigins } from '../../src/core/db/migrations/0073-commit-origins.ts';
import { FileMarks, touchedBetween } from '../../src/core/version-control/file-marks.ts';
import { VersionControl } from '../../src/core/version-control/version-control.ts';
import { removeFolder } from './helpers.ts';

// Who changed which file and "commit this group" (priority 2-2).

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let folder: string;
let db: DatabaseSync;
let marks: FileMarks;
let control: VersionControl;
let trailerOn = true;
const roster = [
  { id: 'm-a', name: '燈籠', position: 0 },
  { id: 'm-b', name: '紙鶴', position: 1 },
];
const write = (file: string, text: string) => writeFileSync(path.join(folder, file), text);

before(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'file-marks-'));
  gitIn(folder, 'init', '-q', '-b', 'main');
  gitIn(folder, 'config', 'user.name', 'Test Person');
  gitIn(folder, 'config', 'user.email', 'person@example.invalid');
  for (const file of ['a.txt', 'b.txt', 'e.txt', 'r.txt']) write(file, `${file}\n`);
  gitIn(folder, 'add', '.');
  gitIn(folder, 'commit', '-q', '-m', 'start');
  db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE projects (id TEXT PRIMARY KEY) STRICT;');
  db.exec("INSERT INTO projects (id) VALUES ('p');");
  db.exec(memberFileMarks.sql);
  db.exec(fileMarkBaseline.sql);
  db.exec(commitOrigins.sql);
  marks = new FileMarks({ db, folderOf: () => folder, projectOf: () => 'p', rosterOf: () => roster });
  control = new VersionControl(() => folder, () => roster.map((one) => one.name), {
    marks,
    trailerOn: () => trailerOn,
    memberName: (_, id) => roster.find((one) => one.id === id)?.name,
  });
});

after(() => {
  db.close();
  removeFolder(folder);
});

test('a file counts as touched when its content differs between the two lists, a file changed back included', () => {
  const before = new Map([['x', 'h1'], ['back', 'h2']]);
  const after = new Map([['x', 'h3'], ['same', 'h4']]);
  // x changed; back was changed and is now as committed; same is newly changed.
  assert.deepEqual(touchedBetween(before, after), ['back', 'same', 'x']);
  assert.deepEqual(touchedBetween(new Map([['x', 'h1']]), new Map([['x', 'h1']])), []);
});

test('one turn: its member; overlapping turns: not sure; nobody: not sure; the user assigns', async () => {
  // r.txt is already changed before 燈籠's turn and put back during it: it counts.
  write('r.txt', 'changed before\n');
  await marks.turnBegan('m-a');
  write('a.txt', 'by 燈籠\n');
  write('r.txt', 'r.txt\n');
  await marks.turnEnded('m-a');
  // 紙鶴 and 燈籠 at the same time: c.txt is both.
  await marks.turnBegan('m-b');
  await marks.turnBegan('m-a');
  write('c.txt', 'new, by one of them\n');
  await marks.turnEnded('m-a');
  await marks.turnEnded('m-b');
  // The user, with no turn running.
  write('d.txt', 'by the user\n');
  let groups = await control.groups('p');
  assert.deepEqual(groups.members, [{ memberId: 'm-a', name: '燈籠', paths: ['a.txt'] }]);
  // c.txt: both members (worked on by more than one); d.txt: nobody's record (the user's own).
  assert.deepEqual(groups.several, [{ path: 'c.txt', names: ['燈籠', '紙鶴'], you: false }]);
  assert.deepEqual(groups.unrecorded, ['d.txt']);
  // r.txt is no longer changed: its mark is gone with it.
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM member_file_marks WHERE path = 'r.txt'").get() as { n: number }).n, 0);
  control.assign('p', { path: 'd.txt', memberId: 'm-b' });
  groups = await control.groups('p');
  assert.deepEqual(groups.members.map((one) => [one.name, one.paths]), [['燈籠', ['a.txt']], ['紙鶴', ['d.txt']]]);
  assert.throws(() => control.assign('p', { path: 'd.txt', memberId: 'someone-else' }));
});

test('commit this group: only its files, the rest staged stays staged; the last line names the member', async () => {
  gitIn(folder, 'add', 'c.txt');
  const done = await control.commitGroup('p', { paths: ['a.txt'], memberId: 'm-a', message: '燈籠：the menu' });
  assert.equal(done.ok, true, done.output);
  assert.deepEqual(gitIn(folder, 'show', '--name-only', '--format=', 'HEAD').split('\n'), ['a.txt']);
  assert.equal(gitIn(folder, 'log', '-1', '--format=%(trailers:key=LUDYN-Member,valueonly)'), '燈籠');
  assert.equal(gitIn(folder, 'log', '-1', '--format=%an'), 'Test Person', 'the author is the user');
  assert.match(gitIn(folder, 'status', '--porcelain'), /^A  c\.txt$/m, 'c.txt is still staged, not committed');
  // Committed: a.txt's marks go at the next read.
  await control.groups('p');
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM member_file_marks WHERE path = 'a.txt'").get() as { n: number }).n, 0);
});

test('a rename takes its old name along; a name with a line break stays one line; off: no trailer', async () => {
  gitIn(folder, 'mv', 'e.txt', 'f.txt');
  roster[1]!.name = '紙\n鶴';
  const renamed = await control.commitGroup('p', { paths: ['f.txt'], memberId: 'm-b', message: 'rename' });
  assert.equal(renamed.ok, true, renamed.output);
  assert.deepEqual(gitIn(folder, 'show', '--name-status', '--format=', 'HEAD').split(/\s+/), ['R100', 'e.txt', 'f.txt']);
  assert.equal(gitIn(folder, 'log', '-1', '--format=%(trailers:key=LUDYN-Member,valueonly)'), '紙 鶴');
  roster[1]!.name = '紙鶴';
  trailerOn = false;
  const plain = await control.commitGroup('p', { paths: ['d.txt'], memberId: 'm-b', message: 'plain' });
  assert.equal(plain.ok, true, plain.output);
  assert.equal(gitIn(folder, 'log', '-1', '--format=%(trailers:key=LUDYN-Member,valueonly)'), '');
  trailerOn = true;
});

test('a deleted file can be committed as a group', async () => {
  renameSync(path.join(folder, 'b.txt'), path.join(os.tmpdir(), `gone-${Date.now()}.txt`));
  const done = await control.commitGroup('p', { paths: ['b.txt'], memberId: null, message: 'remove b' });
  assert.equal(done.ok, true, done.output);
  assert.deepEqual(gitIn(folder, 'show', '--name-status', '--format=', 'HEAD').split(/\s+/), ['D', 'b.txt']);
});

test('a file the user had changed before LUDYN recorded, then a member changed too: worked on by more than one, "you" included; committing that group adds no trailer', async () => {
  const own = mkdtempSync(path.join(os.tmpdir(), 'file-marks-before-'));
  gitIn(own, 'init', '-q', '-b', 'main');
  gitIn(own, 'config', 'user.name', 'Test Person');
  gitIn(own, 'config', 'user.email', 'person@example.invalid');
  for (const file of ['A.txt', 'B.txt']) writeFileSync(path.join(own, file), file + ' first\n');
  gitIn(own, 'add', '.');
  gitIn(own, 'commit', '-q', '-m', 'start');
  // The user's own work, before LUDYN records this project.
  writeFileSync(path.join(own, 'A.txt'), 'A.txt by the user\n');
  writeFileSync(path.join(own, 'B.txt'), 'B.txt by the user\n');
  const store = new DatabaseSync(':memory:');
  store.exec("CREATE TABLE projects (id TEXT PRIMARY KEY) STRICT; INSERT INTO projects (id) VALUES ('q');");
  store.exec(memberFileMarks.sql);
  store.exec(fileMarkBaseline.sql);
  store.exec(commitOrigins.sql);
  const recorder = new FileMarks({ db: store, folderOf: () => own, projectOf: () => 'q', rosterOf: () => roster });
  const git = new VersionControl(() => own, () => roster.map((one) => one.name), { marks: recorder, trailerOn: () => true, memberName: (_, id) => roster.find((one) => one.id === id)?.name });
  // 燈籠 changes A too.
  await recorder.turnBegan('m-a');
  writeFileSync(path.join(own, 'A.txt'), 'A.txt by the user, then by 燈籠\n');
  await recorder.turnEnded('m-a');
  const groups = await git.groups('q');
  assert.deepEqual(groups.several, [{ path: 'A.txt', names: ['燈籠'], you: true }]);
  assert.deepEqual(groups.members, [], "A is not 燈籠's alone");
  assert.deepEqual(groups.unrecorded, ['B.txt']);
  // Committing "worked on by more than one" as it is: no member is named.
  const done = await git.commitGroup('q', { paths: ['A.txt'], memberId: null, message: 'menu, both of us' });
  assert.equal(done.ok, true, done.output);
  assert.equal(gitIn(own, 'log', '-1', '--format=%(trailers:key=LUDYN-Member,valueonly)'), '');
  store.close();
  removeFolder(own);
});

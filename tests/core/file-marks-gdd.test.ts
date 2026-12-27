import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { memberFileMarks } from '../../src/core/db/migrations/0045-member-file-marks.ts';
import { fileMarkBaseline } from '../../src/core/db/migrations/0047-file-mark-baseline.ts';
import { commitOrigins } from '../../src/core/db/migrations/0073-commit-origins.ts';
import { FileMarks } from '../../src/core/version-control/file-marks.ts';
import { removeFolder } from './helpers.ts';

// The file marks before any commit, for the GDD reading back (precondition): during a member's turn, whether a gdd page
// changed in that turn; and LUDYN's own writes of a page are never marked as the member's.

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test('during a turn: the members running, and those in whose turn the file changed; LUDYN\'s own write is left out at the end', async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'file-marks-gdd-'));
  try {
    gitIn(folder, 'init', '-q', '-b', 'main');
    gitIn(folder, 'config', 'user.name', 'Test Person');
    gitIn(folder, 'config', 'user.email', 'person@example.invalid');
    mkdirSync(path.join(folder, 'gdd', '企劃書'), { recursive: true });
    const page = path.join(folder, 'gdd', '企劃書', '核心循環.md');
    const own = path.join(folder, 'gdd', '首頁.md');
    writeFileSync(page, 'LUDYN 寫的\n');
    writeFileSync(own, '首頁\n');
    writeFileSync(path.join(folder, 'README.md'), 'x\n');
    gitIn(folder, 'add', 'README.md');
    gitIn(folder, 'commit', '-q', '-m', 'start');
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE projects (id TEXT PRIMARY KEY) STRICT;');
    db.exec("INSERT INTO projects (id) VALUES ('p');");
    db.exec(memberFileMarks.sql);
    db.exec(fileMarkBaseline.sql);
    db.exec(commitOrigins.sql);
    // LUDYN's own text of the home page: what it wrote last.
    let ludynText = '首頁\n';
    const roster = [
      { id: 'm-a', name: '燈籠', position: 0 },
      { id: 'm-b', name: '紙鶴', position: 1 },
    ];
    const marks = new FileMarks({
      db,
      folderOf: () => folder,
      projectOf: (id) => (id.startsWith('m-') ? 'p' : undefined),
      rosterOf: () => roster,
      ludynsOwn: (_, file, absolute) => file === 'gdd/首頁.md' && readFileSync(absolute, 'utf8') === ludynText,
    });
    const file = 'gdd/企劃書/核心循環.md';
    assert.deepEqual(await marks.touchedNow('p', file), { memberIds: [], running: [] }, 'no turn running');
    await marks.turnBegan('m-a');
    assert.deepEqual(await marks.touchedNow('p', file), { memberIds: [], running: ['m-a'] }, 'running, the page unchanged');
    writeFileSync(page, 'LUDYN 寫的\n隊員加的\n');
    assert.deepEqual(await marks.touchedNow('p', file), { memberIds: ['m-a'], running: ['m-a'] }, 'changed in m-a\'s turn, before the turn ended');
    await marks.turnBegan('m-b');
    assert.deepEqual(await marks.touchedNow('p', file), { memberIds: ['m-a'], running: ['m-a', 'm-b'] }, 'm-b began after the change: only m-a');
    // LUDYN writes the home page during m-a's turn; at the end it is not marked as m-a's.
    ludynText = '首頁（新）\n';
    writeFileSync(own, ludynText);
    const since = new Date(Date.now() - 1000).toISOString();
    await marks.turnEnded('m-a');
    assert.deepEqual(marks.ofFile('p', file).memberIds, ['m-a']);
    assert.deepEqual(marks.ofFile('p', 'gdd/首頁.md').memberIds, [], 'LUDYN\'s own write is nobody\'s');
    assert.deepEqual(marks.touchedSince('p', file, since), ['m-a']);
    assert.deepEqual(marks.touchedSince('p', file, new Date(Date.now() + 60_000).toISOString()), []);
    await marks.turnEnded('m-b');
    db.close();
  } finally {
    removeFolder(folder);
  }
});

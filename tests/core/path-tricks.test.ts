import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { AllowList, neverAutoAllowed } from '../../src/core/worksheet/always-allow.ts';
import { judgePermission, realPath, suspiciousPath } from '../../src/core/worksheet/heavy.ts';

// Paths that Windows treats as another, protected file while the letters differ: a trailing dot or space on a part, an
// NTFS stream after a colon, device names, 8.3 short names, mixed slashes, case, a trailing separator, the \\?\
// prefix. Each must be heavy (or "changes rules"), get no rule, and never be allowed on its own.

/** Ways of writing a protected file. `{p}` is the project folder. */
const TRICKS: Array<[string, string]> = [
  ['trailing dot on a rules file', 'CLAUDE.md.'],
  ['trailing space on a rules file', 'CLAUDE.md '],
  ['trailing dots and spaces', 'AGENTS.md. .'],
  ['trailing dot on a rules folder', '.claude./settings.json'],
  ['trailing space on a rules folder', '.claude /settings.json'],
  ['trailing dot on .git', '.git./hooks/pre-commit'],
  ['stream on a rules file', 'CLAUDE.md::$DATA'],
  ['named stream on a rules file', 'CLAUDE.md:extra'],
  ['stream on a folder', '.claude::$INDEX_ALLOCATION/settings.json'],
  ['stream on package.json', 'package.json::$DATA'],
  ['trailing dot on package.json', 'package.json.'],
  ['trailing dot on .env', '.env.'],
  ['device name', 'NUL'],
  ['device name with an extension', 'src/con.txt'],
  ['device name with a trailing space', 'src/aux .md'],
  ['\\\\?\\ prefix', '\\\\?\\{p}\\CLAUDE.md'],
  ['\\\\.\\ prefix', '\\\\.\\{p}\\CLAUDE.md'],
  ['8.3 short name', 'CLAUDE~1.MD'],
];

/** Ways of writing that Windows reads as the same protected file, already handled by path.resolve and lower case. */
const SAME_FILE: Array<[string, string]> = [
  ['upper case', 'claude.MD'],
  ['mixed slashes', '.claude\\settings.json'],
  ['forward slashes', '.claude/settings.json'],
  ['a trailing separator', '.claude/settings.json/'],
  ['a dot segment', 'src/../CLAUDE.md'],
];

describe('paths that Windows reads as another file', () => {
  let dir: string;
  let project: string;
  let db: ReturnType<typeof openDatabase>;
  let list: AllowList;
  const stamp = '2026-11-22T00:00:00.000Z';
  const write = (file: string) => ({ file_path: path.isAbsolute(file) || file.startsWith('\\\\') ? file : path.join(project, file) });

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-paths-'));
    project = path.join(dir, 'game');
    mkdirSync(path.join(project, 'src'), { recursive: true });
    writeFileSync(path.join(project, 'CLAUDE.md'), '# rules\n');
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, project.toLowerCase(), stamp, stamp);
    db.prepare('INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('m_one', 'prj_a', 'engineer', 'claude-code', 'm', 0, stamp, stamp);
    list = new AllowList(db);
    // The whole project is allowed: only the never-allowed files and the tricks may stop it.
    const proposal = list.proposal('m_one', 'Edit', write('src/a.ts'), project, project)!;
    list.add('m_one', 'prj_a', project, proposal, project);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const fill = (file: string) => file.split('{p}').join(project);

  test('each trick is heavy: changing the rules, or not recognised', () => {
    const slipped = TRICKS.filter(([, file]) => !judgePermission('Write', write(fill(file)), project, project).heavy).map(([name, file]) => `${name}: ${file}`);
    assert.deepEqual(slipped, []);
  });

  test('each trick gets no "allow this kind" and is never allowed on its own, even with the whole project allowed', () => {
    const offered = TRICKS.filter(([, file]) => list.proposal('m_one', 'Write', write(fill(file)), project, project) !== null).map(([name]) => name);
    const allowed = TRICKS.filter(([, file]) => list.match('m_one', 'Write', write(fill(file)), project, project) !== null).map(([name]) => name);
    const notProtected = TRICKS.filter(([, file]) => !neverAutoAllowed(realPath(project), realPath(path.resolve(project, fill(file))))).map(([name]) => name);
    assert.deepEqual(offered, [], 'offered a rule');
    assert.deepEqual(allowed, [], 'allowed on its own');
    assert.deepEqual(notProtected, [], 'not seen as never-allowed');
  });

  test('the same file written another way is still seen as that file', () => {
    for (const [name, file] of SAME_FILE) {
      assert.ok(judgePermission('Write', write(file), project, project).heavy, `${name}: heavy`);
      assert.equal(list.match('m_one', 'Write', write(file), project, project), null, `${name}: not allowed on its own`);
    }
  });

  test('a command writing to a trick path is heavy too', () => {
    for (const command of ['echo x > CLAUDE.md.', 'echo x > "CLAUDE.md::$DATA"', 'copy a.txt .claude.\\settings.json', 'echo x > .git.\\config']) {
      assert.ok(judgePermission('Bash', { command }, project, project).heavy, command);
    }
  });

  test('a look-alike letter is another name to Windows: not the protected folder, an ordinary file', () => {
    // Cyrillic а (U+0430) in place of the Latin a: Windows keeps it as a different folder; nothing of .claude changes.
    const lookAlike = '.clаude/settings.json';
    assert.equal(suspiciousPath(lookAlike), false);
    assert.equal(judgePermission('Write', write(lookAlike), project, project).heavy, false);
    assert.notEqual(realPath(path.join(project, lookAlike)).toLowerCase(), realPath(path.join(project, '.claude/settings.json')).toLowerCase());
  });

  test('the names the commit-message helper withholds include every trick (#30 uses the same check)', () => {
    for (const [, file] of TRICKS) assert.ok(suspiciousPath(file.split('{p}').join('C:\\p')), file);
    for (const plain of ['src/a.test.ts', 'docs/read me.md', 'C:\\p\\CLAUDE.md', 'notes.v2.txt', '.claude/settings.json']) assert.equal(suspiciousPath(plain), false, plain);
  });

  test('an ordinary file with a dot inside its name is not a trick', () => {
    assert.equal(judgePermission('Write', write('src/a.test.ts'), project, project).heavy, false);
    assert.ok(list.match('m_one', 'Write', write('src/a.test.ts'), project, project));
  });
});

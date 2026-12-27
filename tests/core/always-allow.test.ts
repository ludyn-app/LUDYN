import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { AllowList, neverAutoAllowed } from '../../src/core/worksheet/always-allow.ts';
import { realPath } from '../../src/core/worksheet/heavy.ts';

// The always-allow list's own rules (the six conditions and the implementation note), on a real database and real
// folders, without terminals. The worksheet tests check it through a stand-in CLI's hook.

describe('the always-allow list', () => {
  let dir: string;
  let project: string;
  let db: ReturnType<typeof openDatabase>;
  let list: AllowList;
  const stamp = '2026-11-22T00:00:00.000Z';

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-allow-'));
    project = path.join(dir, 'game');
    for (const folder of ['src/ui', 'tools', '.claude', '.git/hooks', 'docs']) mkdirSync(path.join(project, folder), { recursive: true });
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, project.toLowerCase(), stamp, stamp);
    for (const id of ['m_one', 'm_two']) db.prepare('INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, 'prj_a', 'engineer', 'claude-code', id, 0, stamp, stamp);
    list = new AllowList(db);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const edit = (file: string) => ({ file_path: path.join(project, file) });
  const addFolderRule = (memberId: string, file: string, folder?: string) => {
    const proposal = list.proposal(memberId, 'Edit', edit(file), project, project);
    assert.ok(proposal, `a rule can be made from ${file}`);
    return list.add(memberId, 'prj_a', project, proposal, folder);
  };
  const addCommandRule = (memberId: string, command: string, cwd = project) => {
    const proposal = list.proposal(memberId, 'Bash', { command }, cwd, project);
    assert.ok(proposal);
    return list.add(memberId, 'prj_a', project, proposal);
  };

  test('an edit-folder rule allows files under its folder only, and only for its member', () => {
    addFolderRule('m_one', 'src/ui/button.ts');
    assert.ok(list.match('m_one', 'Edit', edit('src/ui/menu.ts'), project, project));
    assert.ok(list.match('m_one', 'Write', edit('src/ui/deep/new.ts'), project, project));
    assert.equal(list.match('m_one', 'Edit', edit('src/save.ts'), project, project), null, 'the folder above is not in it');
    assert.equal(list.match('m_two', 'Edit', edit('src/ui/menu.ts'), project, project), null, 'rules do not cross members');
  });

  test('a rule may be widened to a folder above, inside the project, never outside it', () => {
    addFolderRule('m_one', 'src/ui/button.ts', path.join(project, 'src'));
    assert.ok(list.match('m_one', 'Edit', edit('src/save.ts'), project, project));
    const proposal = list.proposal('m_one', 'Edit', edit('src/ui/x.ts'), project, project)!;
    assert.throws(() => list.add('m_one', 'prj_a', project, proposal, dir));
  });

  test('condition 1: a command rule is word for word (npm test and npm test -- --x are two rules)', () => {
    addCommandRule('m_one', 'npm test');
    assert.ok(list.match('m_one', 'Bash', { command: 'npm test' }, project, project));
    assert.equal(list.match('m_one', 'Bash', { command: 'npm test -- --x' }, project, project), null);
    assert.equal(list.match('m_one', 'Bash', { command: 'npm  test' }, project, project), null);
    assert.equal(list.match('m_one', 'Bash', { command: 'npm test && rm -rf src' }, project, project), null);
  });

  test('condition 2: the same command in another working folder is another thing; no working folder, no match', () => {
    addCommandRule('m_one', 'npm test');
    assert.equal(list.match('m_one', 'Bash', { command: 'npm test' }, path.join(project, 'docs'), project), null);
    assert.equal(list.match('m_one', 'Bash', { command: 'npm test' }, null, project), null);
    assert.equal(list.proposal('m_one', 'Bash', { command: 'npm test' }, null, project), null, 'no rule without a working folder');
    assert.equal(list.proposal('m_one', 'Bash', { command: 'npm test' }, dir, project), null, 'no rule for a folder outside the project');
  });

  test('condition 3: files never allowed on their own, even in an allowed folder', () => {
    addFolderRule('m_one', 'docs/readme.md', project);
    const top = realPath(project);
    for (const file of [
      '.git/hooks/pre-commit', '.git/config', '.env', '.env.local', 'config/secret.json', 'id_rsa', 'keys/server.pem',
      '.claude/settings.json', 'CLAUDE.md', 'sub/AGENTS.md', '.codex/hooks.json', '.gemini/settings.json', 'GEMINI.md', '.agents/x.md', '.ludyn/state.json', '.mcp.json',
      'package.json', 'web/package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', '.npmrc', 'tsconfig.json', 'tsconfig.build.json', 'web/tsconfig.json',
      'Makefile', 'justfile', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'requirements-dev.txt', 'vite.config.ts', 'eslint.config.mjs', 'run.ps1', 'tools/go.cmd', 'b.bat', 'x.sh',
    ]) {
      assert.ok(neverAutoAllowed(top, realPath(path.join(project, file))), file);
      assert.equal(list.match('m_one', 'Edit', edit(file), project, project), null, file);
      assert.equal(list.proposal('m_one', 'Edit', edit(file), project, project), null, `no rule offered for ${file}`);
    }
    // Only at the top: these names deeper down are ordinary files.
    for (const file of ['src/vite.config.ts', 'docs/Makefile']) assert.ok(list.match('m_one', 'Edit', edit(file), project, project), file);
  });

  test('condition 3, last part: a file an allowed command runs directly is never allowed on its own', () => {
    writeFileSync(path.join(project, 'tools', 'build.mjs'), '');
    addFolderRule('m_one', 'tools/other.mjs');
    assert.ok(list.match('m_one', 'Edit', edit('tools/build.mjs'), project, project), 'allowed before the command rule');
    addCommandRule('m_one', 'node tools/build.mjs');
    assert.equal(list.match('m_one', 'Edit', edit('tools/build.mjs'), project, project), null, 'protected once a rule runs it');
    assert.ok(list.match('m_one', 'Edit', edit('tools/other.mjs'), project, project));
    assert.ok(list.hasBothKinds('m_one'), 'both kinds: the warning applies');
  });

  test('condition 5: a moved project leaves its rules inactive; they do not follow it', () => {
    addFolderRule('m_one', 'src/ui/button.ts');
    addCommandRule('m_one', 'npm test');
    const moved = path.join(dir, 'game-moved');
    db.close();
    renameSync(project, moved);
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    list = new AllowList(db);
    assert.equal(list.match('m_one', 'Edit', { file_path: path.join(moved, 'src/ui/menu.ts') }, moved, moved), null);
    assert.equal(list.match('m_one', 'Bash', { command: 'npm test' }, moved, moved), null);
    assert.deepEqual(list.list('m_one', moved).map((rule) => rule.inactive), [true, true], 'shown as inactive');
  });

  test('every automatic allow is recorded, and the record stays when the rule is removed', () => {
    const rule = addCommandRule('m_one', 'npm test');
    list.used(rule, 'itm_1', 'npm test');
    list.remove(rule.id);
    assert.equal(list.list('m_one', project).length, 0);
    const uses = list.usesSince('m_one', '2000-01-01T00:00:00.000Z');
    assert.equal(uses.length, 1);
    assert.match(uses[0]!.ruleText, /^command npm test @ /);
    assert.equal(uses[0]!.itemId, 'itm_1');
  });

  test('when the project is removed its rules go, but the record of what was allowed stays, with the project id', () => {
    const rule = addCommandRule('m_one', 'npm test');
    list.used(rule, 'itm_2', 'npm test');
    db.prepare('DELETE FROM projects WHERE id = ?').run('prj_a');
    assert.equal(list.list('m_one', project).length, 0, 'the rules went with the project');
    const uses = list.usesSince('m_one', '2000-01-01T00:00:00.000Z');
    assert.equal(uses.length, 1);
    assert.equal(uses[0]!.projectId, 'prj_a');
  });

  test('pausing a member: kept per member, undone by unpausing', () => {
    assert.equal(list.paused('m_one'), false);
    list.setPaused('m_one', true);
    assert.equal(list.paused('m_one'), true);
    assert.equal(list.paused('m_two'), false);
    list.setPaused('m_one', false);
    assert.equal(list.paused('m_one'), false);
  });

  test('tools that are neither a file change nor a command get no rule and no match', () => {
    assert.equal(list.proposal('m_one', 'WebFetch', { url: 'https://example.invalid' }, project, project), null);
    assert.equal(list.match('m_one', 'WebFetch', { url: 'https://example.invalid' }, project, project), null);
  });
});

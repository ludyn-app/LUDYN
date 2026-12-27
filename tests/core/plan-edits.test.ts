import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { planCovers, type PlanPart } from '../../src/core/worksheet/plan-edits.ts';
import { Worksheet } from '../../src/core/worksheet/worksheet.ts';

// The user agreed to a plan: which file changes that covers, and everything it does not.

let dir: string;
let project: string;
let branch: string;
let part: PlanPart;

before(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-plan-edits-'));
  project = path.join(dir, 'game');
  branch = path.join(dir, 'branch');
  for (const one of ['src/shop', 'src/shop-old', 'docs', '.git', '.claude']) mkdirSync(path.join(project, one), { recursive: true });
  for (const one of [path.join(dir, 'outside'), path.join(branch, 'src', 'shop')]) mkdirSync(one, { recursive: true });
  writeFileSync(path.join(project, 'src/shop/a long name of a file.js'), '');
  symlinkSync(path.join(dir, 'outside'), path.join(project, 'src/shop/linked'), 'junction');
  symlinkSync(path.join(dir, 'outside'), path.join(project, 'elsewhere'), 'junction');
  part = { title: '商店', base: project, folders: ['src/shop'] };
});
after(() => rmSync(dir, { recursive: true, force: true }));

const covers = (file: string, folders = part.folders, tool = 'Edit', cwd: string | null = project) => planCovers({ ...part, folders }, tool, { file_path: file }, cwd);

describe('what a yes to a plan covers', () => {
  test('files in the folders it names, new ones too, by any of Claude Code\'s file tools', () => {
    for (const tool of ['Edit', 'Write', 'MultiEdit']) assert.equal(covers(path.join(project, 'src/shop/buy.js'), ['src/shop'], tool), true, tool);
    assert.equal(planCovers(part, 'NotebookEdit', { notebook_path: path.join(project, 'src/shop/n.ipynb') }, project), true);
    for (const file of ['src/shop/new/deep.js', 'SRC/Shop/buy.js', './src/shop/buy.js']) assert.equal(covers(file), true, file);
    assert.equal(covers('buy.js', ['src/shop'], 'Edit', path.join(project, 'src/shop')), true, 'from where the CLI stands');
    assert.equal(covers(path.join(project, 'index.html'), ['']), true, 'the whole project');
    assert.equal(planCovers({ ...part, base: branch }, 'Edit', { file_path: path.join(branch, 'src/shop/buy.js') }, branch), true, 'the quest\'s own branch folder');
  });

  test('nothing outside those folders, however it is written', () => {
    for (const file of [
      path.join(project, 'src/other.js'), path.join(project, 'src/shop-old/a.js'), path.join(dir, 'outside/x.js'), 'src/shop/../other.js', '../outside/x.js', path.join(project, 'src/shop/linked/x.js'),
      'src/shop/buy.js:hidden', 'src/shop/buy.js.', 'src/shop/buy.js ', 'src/shop/ALONGN~1.JS', 'src/shop/NUL', '\\\\?\\C:\\Windows\\win.ini', '',
    ]) assert.equal(covers(file), false, file);
    assert.equal(covers(path.join(project, 'src/shop/buy.js'), []), false, 'a part that names no folder');
    assert.equal(covers(path.join(project, 'index.html'), ['src/..']), false, 'a folder that climbs out of itself');
    assert.equal(covers(path.join(project, 'elsewhere/x.js'), ['elsewhere']), false, 'a named folder that is a way out');
    assert.equal(planCovers({ ...part, base: branch }, 'Edit', { file_path: path.join(project, 'src/shop/buy.js') }, branch), false, 'the project itself, while the work is on a branch');
  });

  test('settings, keys, instructions and what other programs run are asked about even with the whole project named', () => {
    for (const file of [
      '.env', '.env.local', 'src/.ENV', 'src/shop/server.key', '.git/config', '.claude/settings.json', '.codex/config.toml', '.gemini/settings.json', '.agents/x.md', 'CLAUDE.md', 'src/AGENTS.md', 'GEMINI.md', '.mcp.json',
      '.github/workflows/build.yml', '.vscode/tasks.json', '.husky/pre-commit', '.idea/x.xml', '.devcontainer/devcontainer.json', '.gitmodules', '.envrc', 'package.json', 'src/package.json', '.npmrc', 'vite.config.js',
      'src/build.sh', 'src/build.bat', 'src/build.cmd', 'src/build.ps1',
    ]) assert.equal(covers(path.join(project, file), ['']), false, file);
  });

  test('commands never, even one that only writes there; nor any other tool', () => {
    for (const command of ['cp a.js src/shop/b.js', 'sed -i s/a/b/ src/shop/buy.js', 'npm test']) assert.equal(planCovers({ ...part, folders: [''] }, 'Bash', { command }, project), false, command);
    for (const tool of ['WebFetch', 'mcp__other__write', 'PowerShell']) assert.equal(planCovers({ ...part, folders: [''] }, tool, { file_path: path.join(project, 'src/shop/buy.js') }, project), false, tool);
  });
});

test('on the worksheet: allowed at once and written down with the plan; without a plan the same change waits for the user', async () => {
  const db = openDatabase(path.join(dir, 'sheet.sqlite'));
  try {
    const sheet = new Worksheet(db, new EventHub(), () => project);
    const change = () => sheet.ask('ses_1', 'mbr_x', 'claude-code', 'permission', { tool_name: 'Edit', tool_input: { file_path: path.join(project, 'src/shop/buy.js') }, cwd: project });
    let now: PlanPart | null = part;
    sheet.planPart = () => now;
    const covered = change();
    assert.deepEqual(await covered.output, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
    const written = db.prepare('SELECT state, data FROM sheet_items WHERE id = ?').get(covered.itemId) as { state: string; data: string };
    assert.equal(written.state, 'answered');
    assert.equal((JSON.parse(written.data) as { allowedByPlan: { title: string } }).allowedByPlan.title, '商店');
    now = null; // paused, stopped, turned in: the next change is asked about again
    const asked = change();
    assert.equal((db.prepare('SELECT state FROM sheet_items WHERE id = ?').get(asked.itemId) as { state: string }).state, 'waiting');
  } finally {
    db.close();
  }
});

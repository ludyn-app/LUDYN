import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { readBranchTree, simulateMerge } from '../../src/core/version-control/branch-tree.ts';
import { removeFolder } from './helpers.ts';

// The branch tree (priority 2-1), against a repository in a temporary folder.

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let folder: string;
/** The object files right after the repository was built, before any simulation ran. */
let objectsAtStart: string[];

/** Every file under .git/objects (loose objects and packs): what the simulation must not add to. */
function objectFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(path.relative(folder, full));
    }
  };
  walk(path.join(folder, '.git', 'objects'));
  return out.sort();
}

before(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'branch-tree-'));
  gitIn(folder, 'init', '-q', '-b', 'main');
  gitIn(folder, 'config', 'user.name', 'Test Person');
  gitIn(folder, 'config', 'user.email', 'person@example.invalid');
  writeFileSync(path.join(folder, 'game.txt'), 'speed = 1\nlives = 3\n');
  gitIn(folder, 'add', '.');
  gitIn(folder, 'commit', '-q', '-m', 'start');
  // clean: a new file only; its commit names Amy (on the roster) and then Ghost (not on it).
  gitIn(folder, 'switch', '-q', '-c', 'clean');
  writeFileSync(path.join(folder, 'menu.txt'), 'menu\n');
  gitIn(folder, 'add', '.');
  gitIn(folder, 'commit', '-q', '-m', 'menu', '--trailer', 'LUDYN-Member: Amy');
  writeFileSync(path.join(folder, 'menu2.txt'), 'more\n');
  gitIn(folder, 'add', '.');
  gitIn(folder, 'commit', '-q', '-m', 'menu 2', '--trailer', 'LUDYN-Member: Ghost');
  // clash: changes the line main changes too.
  gitIn(folder, 'switch', '-q', 'main');
  gitIn(folder, 'switch', '-q', '-c', 'clash');
  writeFileSync(path.join(folder, 'game.txt'), 'speed = 5\nlives = 3\n');
  gitIn(folder, 'commit', '-q', '-am', 'faster');
  // done: merged back with a merge commit.
  gitIn(folder, 'switch', '-q', 'main');
  gitIn(folder, 'switch', '-q', '-c', 'done');
  writeFileSync(path.join(folder, 'sound.txt'), 'beep\n');
  gitIn(folder, 'add', '.');
  gitIn(folder, 'commit', '-q', '-m', 'sound');
  gitIn(folder, 'switch', '-q', 'main');
  writeFileSync(path.join(folder, 'game.txt'), 'speed = 2\nlives = 3\n');
  gitIn(folder, 'commit', '-q', '-am', 'a bit faster');
  gitIn(folder, 'merge', '-q', '--no-ff', '-m', 'merge done', 'done');
  // gh-pages: no history in common.
  gitIn(folder, 'switch', '-q', '--orphan', 'gh-pages');
  writeFileSync(path.join(folder, 'index.html'), '<p>site</p>\n');
  gitIn(folder, 'add', 'index.html');
  gitIn(folder, 'commit', '-q', '-m', 'site');
  gitIn(folder, 'switch', '-q', '-f', 'main');
  gitIn(folder, 'clean', '-qfd');
  objectsAtStart = objectFiles();
});

after(() => removeFolder(folder));

test('the main branch, each branch against it, merged ones joined back, unrelated ones listed apart', async () => {
  const tree = await readBranchTree(folder, ['Amy'], new Map());
  assert.equal(tree.main?.name, 'main');
  assert.equal(tree.commits[0]?.subject, 'merge done');
  const by = Object.fromEntries(tree.branches.map((one) => [one.name, one]));
  assert.deepEqual(Object.keys(by).sort(), ['clash', 'clean', 'done']);
  assert.deepEqual(tree.unrelated, ['gh-pages']);
  assert.deepEqual([by.clean!.ahead, by.clean!.behind, by.clean!.conflict.state], [2, 3, 'clean']);
  assert.deepEqual([by.clash!.conflict.state, by.clash!.conflict.files], ['conflict', ['game.txt']]);
  assert.equal(by.done!.merged, true);
  assert.equal(by.done!.mergedInto, gitIn(folder, 'rev-parse', 'main'), 'joined back at the merge commit');
  // The trailer counts only when it names someone on the roster: Amy yes, Ghost no.
  assert.equal(by.clean!.member, 'Amy');
  assert.deepEqual(by.clean!.commits.map((one) => one.member), [null, 'Amy']);
  assert.equal(by.clash!.member, null);
  assert.equal(tree.mainDirty, false);
});

test('the merge simulation leaves the repository with not one object more', async () => {
  // Compared with the files from before any test ran: an earlier test's simulation counts too.
  await readBranchTree(folder, [], new Map());
  await readBranchTree(folder, [], new Map());
  assert.deepEqual(objectFiles(), objectsAtStart);
});

// (A branch with no history in common never reaches the simulation: merge-base finds none and it is listed apart.)
test('any exit code but 0 and 1 is "cannot tell", with git\'s message', async () => {
  const commonDir = path.join(folder, '.git');
  const missing = await simulateMerge(folder, commonDir, 'main', 'no-such-branch');
  assert.equal(missing.state, 'unknown');
  assert.notEqual(missing.detail, '');
});

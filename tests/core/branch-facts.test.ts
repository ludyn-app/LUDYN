import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { branchFacts } from '../../src/core/people/git.ts';
import { branchesNow } from '../../src/core/people/git-mark.ts';

test('the branch and what it has that the main branch has not; no answer from git is no answer, not an empty one', async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-facts-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: folder, windowsHide: true, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  assert.deepEqual(await branchFacts(folder), { unmerged: [], branch: 'main' }, 'no commit yet');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  git('checkout', '-q', '-b', 'work');
  writeFileSync(path.join(folder, 'new.txt'), 'x');
  git('add', '.');
  git('commit', '-q', '-m', 'two');
  assert.deepEqual(await branchFacts(folder), { unmerged: ['new.txt'], branch: 'work' });
  git('checkout', '-q', '--detach');
  assert.deepEqual(await branchFacts(folder), { unmerged: ['new.txt'], branch: 'HEAD' });
  renameSync(path.join(folder, '.git', 'objects'), path.join(folder, '.git', 'objects-away'));
  assert.deepEqual(await branchFacts(folder), { unmerged: null, branch: null }, 'what the branches hold cannot be read');
  renameSync(path.join(folder, '.git', 'objects-away'), path.join(folder, '.git', 'objects'));
  git('checkout', '-q', '--orphan', 'alone');
  git('commit', '-q', '-m', 'three');
  assert.deepEqual(await branchFacts(folder), { unmerged: [], branch: 'alone' }, 'GM-02: nothing in common with main');
});

test('no answer is not remembered: what was known stays, and it is asked again though the mark is the same', async () => {
  let asked = 0;
  const none = { unmerged: null, branch: null };
  const answer = (facts: { unmerged: string[] | null; branch: string | null }) => async () => {
    asked += 1;
    return facts;
  };
  const first = await branchesNow(null, 'm1', answer({ unmerged: ['a'], branch: 'work' }));
  assert.equal(await branchesNow(first, 'm1', answer(none)), first);
  assert.equal(asked, 1, 'the same mark: not asked');
  const failed = await branchesNow(first, 'm2', answer(none));
  assert.deepEqual(failed, { mark: '', unmerged: ['a'], branch: 'work' });
  const again = await branchesNow(failed, 'm2', answer({ unmerged: ['a', 'b'], branch: 'work' }));
  assert.deepEqual(again, { mark: 'm2', unmerged: ['a', 'b'], branch: 'work' });
  assert.equal(asked, 3);
  const moved = await branchesNow(again, 'm3', answer({ unmerged: null, branch: 'other' }));
  assert.deepEqual(moved, { mark: '', unmerged: [], branch: 'other' }, 'GM-02: the branch is the one git named, without the files of the one before');
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { commitTree, deleteRefIf, readRef, updateRefIf, writeBlob, writeTree } from '../../src/core/people/git.ts';
import { removeFolder } from './helpers.ts';

// The old-value checked ref helpers in a SHA-1 and a SHA-256 repository: "must not exist yet" does not depend on the
// length of the ids.

const root = mkdtempSync(path.join(os.tmpdir(), 'git-refs-'));
after(() => removeFolder(root));

for (const format of ['sha1', 'sha256'] as const) {
  test(`${format}: create only when missing, move only from the old value, delete only when unchanged`, async () => {
    const folder = path.join(root, format);
    execFileSync('git', ['init', '-q', `--object-format=${format}`, folder]);
    const tree = await writeTree(folder, new Map([['a.txt', await writeBlob(folder, 'a')]]));
    const first = await commitTree(folder, tree, [], 'first');
    const second = await commitTree(folder, tree, [first], 'second');
    assert.equal(first.length, format === 'sha1' ? 40 : 64);
    const ref = 'refs/ludyn/closing-notes';

    assert.equal(await updateRefIf(folder, ref, first, undefined), true, 'created when missing');
    assert.equal(await updateRefIf(folder, ref, second, undefined), false, 'not created again over an existing ref');
    assert.equal(await readRef(folder, ref), first);
    assert.equal(await updateRefIf(folder, ref, second, second), false, 'not moved from a value it does not have');
    assert.equal(await updateRefIf(folder, ref, second, first), true, 'moved from the value it has');
    assert.equal(await deleteRefIf(folder, ref, first), false, 'not deleted when it changed');
    assert.equal(await deleteRefIf(folder, ref, second), true, 'deleted when unchanged');
    assert.equal(await readRef(folder, ref), undefined);
  });
}

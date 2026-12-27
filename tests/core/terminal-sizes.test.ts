import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepLast, MOST_SIZES, printedPieces, readSizes, withSize, type SizeFrom } from '../../src/shared/terminal-sizes.ts';

test('what was printed comes back in pieces, each with the size it was printed at', () => {
  let sizes = withSize([], 0, 80, 24);
  sizes = withSize(withSize(sizes, 3, 90, 24), 3, 100, 5);
  assert.deepEqual(printedPieces('onetwo', sizes), [{ size: { columns: 80, rows: 24 }, data: 'one' }, { size: { columns: 100, rows: 5 }, data: 'two' }]);
  assert.deepEqual(printedPieces('plain', []), [{ size: null, data: 'plain' }]);
});

test('cut to its last part, the sizes move along', () => {
  const kept = 'old\n'.repeat(50) + 'new\n'.repeat(50);
  const cut = keepLast(kept, [{ at: 0, columns: 80, rows: 24 }, { at: 200, columns: 100, rows: 5 }, { at: 396, columns: 90, rows: 9 }], 40);
  assert.deepEqual(cut, { kept: 'new\n'.repeat(9), sizes: [{ at: 0, columns: 100, rows: 5 }, { at: 32, columns: 90, rows: 9 }] });
  assert.equal(printedPieces(cut.kept, cut.sizes).map((piece) => piece.data).join(''), cut.kept);
});

test('however often the size changed, only the last ones are kept, and not a character is lost', () => {
  let sizes: SizeFrom[] = [];
  let kept = '';
  for (let n = 0; n < 2000; n++) {
    sizes = withSize(sizes, kept.length, 80 + (n % 2), 24);
    kept += 'x';
  }
  assert.equal(sizes.length, MOST_SIZES);
  assert.equal(printedPieces(kept, sizes).map((piece) => piece.data).join(''), kept);
});

test('sizes from a file count only for the text they were kept with', () => {
  const good = { length: 10, sizes: [{ at: 0, columns: 80, rows: 24 }, { at: 4, columns: 90, rows: 24 }] };
  assert.equal(readSizes(JSON.stringify(good), 10).length, 2);
  assert.deepEqual(readSizes(JSON.stringify(good), 11), []);
  for (const bad of ['', '{', '[]', JSON.stringify({ length: 10, sizes: [{ at: 99, columns: 80, rows: 24 }] }), JSON.stringify({ length: 10, sizes: [{ at: 0, columns: 1, rows: 24 }] }), JSON.stringify({ length: 10, sizes: [null] })]) assert.deepEqual(readSizes(bad, 10), [], bad);
});

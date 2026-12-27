import assert from 'node:assert/strict';
import { test } from 'node:test';
import { secretRows } from '../../src/renderer/own-tools-fields.ts';

test('what each variable gets, marked when it is not what the user last agreed to', () => {
  assert.deepEqual(secretRows({ A: 'one', B: 'two', D: 'same' }, { A: 'other', C: 'three', D: 'same' }), [
    { field: 'A', secret: 'one', was: 'other', changed: true },
    { field: 'B', secret: 'two', was: null, changed: true },
    { field: 'C', secret: null, was: 'three', changed: true },
    { field: 'D', secret: 'same', was: 'same', changed: false },
  ]);
  assert.deepEqual(secretRows({ A: 'one' }, null), [{ field: 'A', secret: 'one', was: null, changed: false }], 'the first time nothing is marked');
});

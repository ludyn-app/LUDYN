import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sameAsBuiltin } from '../../src/renderer/role-same.ts';

test('only a role of the user\'s own with the title of one of LUDYN\'s is marked as the user\'s', () => {
  const builtin = { kind: 'builtin', title: '音效' } as const;
  const english = { kind: 'builtin', title: 'Sound' } as const;
  const mine = { kind: 'custom', title: ' 音效 ' } as const;
  const other = { kind: 'custom', title: '配樂' } as const;
  const roles = [builtin, english, mine, other];
  assert.equal(sameAsBuiltin(mine, roles), true);
  assert.equal(sameAsBuiltin({ kind: 'custom', title: 'sound' }, roles), true, 'in English, capitals do not tell them apart');
  assert.equal(sameAsBuiltin(builtin, roles), false, 'LUDYN\'s own is never marked');
  assert.equal(sameAsBuiltin(other, roles), false, 'nobody else has this title');
  assert.equal(sameAsBuiltin(mine, [mine, { kind: 'custom', title: '音效' }]), false, 'two of the user\'s own');
});

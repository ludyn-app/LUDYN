import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ROLE_CATALOGS } from '../../src/core/roles/role-store.ts';
import { EXPRESSIONS, expressionShown, headSet } from '../../src/renderer/head-set.ts';

// Which pictures count as a member's head, and which one is shown.

const files = (role: string, names: readonly string[], sizes = ['safe', 'full']) =>
  Object.fromEntries(sizes.flatMap((size) => names.map((name) => [`/assets/heads/${size}/${role}/${name}.png`, `${size}-${role}-${name}`])));
const shown = (set: ReturnType<typeof headSet>, role: string) => [...EXPRESSIONS, 'away', undefined].map((wanted) => expressionShown(set, role, wanted));

test('only fresh: it is a head, and every expression shows fresh', () => {
  const set = headSet(files('writer', ['fresh']));
  assert.deepEqual(set, { writer: { safe: { fresh: 'safe-writer-fresh' }, full: { fresh: 'full-writer-fresh' } } });
  assert.deepEqual(shown(set, 'writer'), Array(8).fill('fresh'));
});

test('some expressions: those show their own picture, the others fresh', () => {
  const set = headSet(files('writer', ['fresh', 'working', 'crashed']));
  assert.deepEqual(shown(set, 'writer'), ['fresh', 'working', 'fresh', 'fresh', 'crashed', 'fresh', 'fresh', 'fresh']);
  assert.equal(set['writer']!.full.working, 'full-writer-working');
});

test('all six: each shows its own; away shows fresh', () => {
  assert.deepEqual(shown(headSet(files('writer', EXPRESSIONS)), 'writer'), [...EXPRESSIONS, 'fresh', 'fresh']);
});

test('what does not count: no fresh, an expression in one size only, a name that is no expression', () => {
  assert.deepEqual(headSet(files('writer', ['working'])), {});
  assert.deepEqual(headSet(files('writer', ['fresh'], ['full'])), {});
  const set = headSet({ ...files('writer', ['fresh', 'sleeping']), ...files('writer', ['working'], ['safe']) });
  assert.deepEqual(Object.keys(set['writer']!.safe), ['fresh']);
  assert.equal(expressionShown(set, 'writer', 'working'), 'fresh');
});

test('the pictures shipped: every preset has a head, and the manifest lists exactly the files that are there', () => {
  const there = readdirSync('assets/heads', { recursive: true }).map((file) => String(file).replaceAll('\\', '/')).filter((file) => file.endsWith('.png')).sort();
  const set = headSet(Object.fromEntries(there.map((file) => [file, file])));
  assert.deepEqual(Object.keys(set).sort(), Object.keys(ROLE_CATALOGS['zh-TW'].roles).filter((id) => id !== 'custom').sort());
  const manifest = JSON.parse(readFileSync('assets/heads/manifest.json', 'utf8')) as { roles: Record<string, { name: string; files: Record<string, Record<string, string>> }> };
  assert.deepEqual(Object.values(manifest.roles).flatMap((role) => Object.values(role.files).flatMap((sizes) => Object.values(sizes))).sort(), there);
  for (const [id, role] of Object.entries(manifest.roles)) assert.equal(role.name, ROLE_CATALOGS['zh-TW'].roles[id]!.memberName);
  assert.ok(existsSync('assets/heads/safe/writer/fresh.png'));
});

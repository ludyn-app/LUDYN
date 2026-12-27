import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builtinRole, ROLE_CATALOGS } from '../../src/core/roles/role-store.ts';
import { applicantRoles, castRow, cliFor, portraitToCome } from '../../src/renderer/cast-pick.ts';
import type { CliInfo, Role } from '../../src/shared/api-types.ts';

// The cast screen's choices.

const presets = Object.entries(ROLE_CATALOGS['zh-TW'].roles).map(([id, entry]) => builtinRole(id, entry));
const mine = (id: string, listed: boolean): Role => ({ ...presets[0]!, id, kind: 'custom', title: id, listed, basedOn: 'assistant' });
const cli = (id: CliInfo['id'], available: boolean) => ({ id, available }) as CliInfo;

test('the row: the presets, then my saved presets, then the blank one last; adjusted-only roles are not in it', () => {
  const row = castRow([...presets, mine('rol_saved', true), mine('rol_hidden', false)]);
  assert.deepEqual(row.map((role) => role.id), ['assistant', 'designer', 'engineer', 'tech-artist', 'artist', 'balancer', 'tester', 'sound-designer', 'writer', 'localizer', 'producer', 'rol_saved', 'custom']);
});

test('every preset has a portrait and may turn up at the door by chance; one still without never does; a custom role without a name may', () => {
  const nameless: Role = { ...mine('rol_nameless', true), memberName: null };
  const all = ['assistant', 'designer', 'engineer', 'tech-artist', 'artist', 'balancer', 'tester', 'sound-designer', 'writer', 'localizer', 'producer', 'rol_nameless'];
  assert.deepEqual(presets.filter(portraitToCome), []);
  assert.deepEqual(applicantRoles([...presets, nameless]).map((role) => role.id), all);
  const without = presets.map((role): Role => (role.id === 'writer' ? { ...role, pending: ['avatar'] } : role));
  assert.deepEqual(applicantRoles([...without, nameless]).map((role) => role.id), all.filter((id) => id !== 'writer'));
});

test('the suggested CLI when installed; otherwise the first installed one with its own defaults, said so; none: null', () => {
  const engineer = presets.find((role) => role.id === 'engineer')!;
  assert.deepEqual(cliFor(engineer, [cli('claude-code', true), cli('codex', true)]), { cli: 'claude-code', model: engineer.suggested.model, effort: engineer.suggested.effort, instead: false });
  assert.deepEqual(cliFor(engineer, [cli('claude-code', false), cli('codex', true)]), { cli: 'codex', model: '', effort: '', instead: true });
  assert.equal(cliFor(engineer, [cli('claude-code', false), cli('codex', false)]), null);
});

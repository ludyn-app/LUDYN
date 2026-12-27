import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { Helpers } from '../../src/core/helpers/helpers.ts';

test('a helper that cannot be started, or given its work, does not stay; the slip still waits', () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-helpers-'));
  const db = openDatabase(path.join(folder, 'x.sqlite'), migrations);
  db.exec("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_a', 'A', 'C:/a', 'c:/a', 't', 't')");
  const asker = { id: 'mbr_a', project_id: 'prj_a', role_id: 'tester', cli: 'codex' as const, name: 'A', model: '', effort: '', fast_mode: 0, extra_instructions: '', sign_in: '' };
  const left: string[] = [];
  let broken: 'start' | 'part' | null = 'start';
  const helpers = new Helpers({
    db,
    member: (id) => (id === 'mbr_a' ? asker : undefined),
    namesIn: () => ['A'],
    languageOf: () => 'en',
    questOf: () => null,
    create: () => ({ id: 'mbr_h', name: "A's helper" }) as never,
    start: () => {
      if (broken === 'start') throw new Error('no CLI');
    },
    givePart: () => {
      if (broken === 'part') throw new Error('no part');
      return 'qst_p';
    },
    part: () => undefined,
    busy: () => false,
    leave: (id) => left.push(id),
    tell: () => undefined,
    changed: () => undefined,
  });
  helpers.ask('mbr_a', { task: 't', note: 'n' });
  const id = helpers.waitingCards()[0]!.helper!.id;
  assert.throws(() => helpers.answer(id, true), /no CLI/);
  broken = 'part';
  assert.throws(() => helpers.answer(id, true), /no part/);
  assert.deepEqual([left, helpers.waitingCards().length, helpers.isHelper('mbr_h')], [['mbr_h', 'mbr_h'], 1, false]);
  broken = null;
  assert.equal(helpers.answer(id, true).helperId, 'mbr_h');
  assert.equal(helpers.isHelper('mbr_h'), true);
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

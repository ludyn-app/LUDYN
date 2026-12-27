import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { Costs } from '../../src/core/service/costs.ts';
import { AssetOrigins } from '../../src/core/service/origins.ts';

// What finished work cost, and where it came from (points 5 and 8 of 11 A).

describe('what asset work cost and where it came from', () => {
  let dir: string;
  let db: ReturnType<typeof openDatabase>;
  let now: number;
  let costs: Costs;
  let origins: AssetOrigins;
  const work = (workId: string, questId: string | null = 'qst_a') => ({ workId, questId, serviceId: 'svc_a' });

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-costs-'));
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    const t = '2026-12-19T00:00:00.000Z';
    for (const id of ['prj_a', 'prj_b']) db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, id, t, t);
    db.prepare("INSERT INTO quests (id, project_id, title, origin, created_at, held_since) VALUES ('qst_a', 'prj_a', '低模角色', 'assigned', ?, ?)").run(t, t);
    db.prepare("INSERT INTO service_members (id, project_id, name, role, server_id, call_tool, cost_mode, terms_agreed_at, out_folder, position, created_at) VALUES ('svc_a', 'prj_a', 'Tri', '3D', 'own', 'make', 'own', ?, 'assets', 0, ?)").run(t, t);
    now = new Date(2026, 11, 19, 12).getTime();
    costs = new Costs(db, () => now);
    origins = new AssetOrigins(db, new EventHub(), () => now);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('every piece of work counts, units are never mixed, and "not known" is not zero', () => {
    costs.typed(work('w1'), { amount: 30, unit: ' credits ' });
    now += 1000;
    costs.typed(work('w2'), { amount: 0.1, unit: 'credits' });
    costs.typed(work('w3'), { amount: 0.2, unit: 'credits' });
    costs.reported(work('w4'), { amount: 0.4, unit: 'US$' });
    costs.typed(work('w5'), 'unknown');
    costs.typed(work('w6', null), { amount: 5, unit: 'credits' });
    assert.deepEqual(costs.ofQuest('qst_a'), [
      { source: 'typed', unit: 'credits', amount: 30.3, count: 3 },
      { source: 'reported', unit: 'USD', amount: 0.4, count: 1 },
      { source: 'unknown', unit: '', amount: null, count: 1 },
    ]);
    assert.equal(costs.lastUnit('svc_a'), 'credits');
    // Corrected: the same piece of work, not another.
    costs.typed(work('w5'), { amount: 0, unit: 'credits' });
    assert.deepEqual(costs.ofWork('w5'), { source: 'typed', unit: 'credits', amount: 0, count: 1, over: false });
    for (const bad of [-1, NaN, Infinity, 1e12]) assert.throws(() => costs.typed(work('w7'), { amount: bad, unit: 'credits' }), { code: 'cost_amount_invalid' });
    for (const bad of ['', 'x'.repeat(21), 'a\u202Eb']) assert.throws(() => costs.typed(work('w7'), { amount: 1, unit: bad }), { code: 'cost_unit_invalid' });
    assert.equal(costs.ofWork('w7'), null);
  });

  test('limits: exactly at it fits, over it does not, two at once do not share one room, and nothing is sent without limits set', () => {
    const usd = (amount: number) => ({ amount, unit: 'USD' });
    assert.throws(() => costs.reserve(work('w1'), usd(0.4)), { code: 'spend_limit_unset' });
    costs.setLimits('svc_a', { unit: 'USD', each: 1, month: 1.2 });
    assert.deepEqual(costs.limits('svc_a'), { unit: 'USD', each: 1, month: 1.2 });
    assert.throws(() => costs.reserve(work('w1'), usd(1.01)), { code: 'spend_limit_each' });
    assert.throws(() => costs.reserve(work('w1'), { amount: 1, unit: 'credits' }), { code: 'spend_limit_unset' });
    costs.reserve(work('w1'), usd(1));
    assert.throws(() => costs.reserve(work('w2'), usd(0.4)), { code: 'spend_limit_month' });
    assert.equal(costs.ofWork('w2'), null);
    costs.reserve(work('w2'), usd(0.2));
    assert.deepEqual(costs.spentThisMonth('svc_a', 'USD'), { unit: 'USD', amount: 1.2, estimated: 1.2, unknown: 0 });

    // The real cost takes the estimate's place; a failed one gives its room back.
    costs.reported(work('w1'), usd(1.1));
    assert.equal(costs.ofWork('w1')!.over, true);
    costs.free('w2');
    costs.free('w1');
    assert.deepEqual(costs.spentThisMonth('svc_a', 'USD'), { unit: 'USD', amount: 1.1, estimated: 0, unknown: 0 });
    // The next month starts at zero, by the user's own calendar.
    now = new Date(2027, 0, 1, 0, 0, 1).getTime();
    assert.equal(costs.spentThisMonth('svc_a', 'USD').amount, 0);
    costs.setLimits('svc_a', { unit: 'USD', each: null, month: null });
    costs.reserve(work('w3'), usd(500));
  });

  test('reported in points only: the dollars put down for it stay and go on counting, and the points are noted beside them', () => {
    const usd = (amount: number) => ({ amount, unit: 'USD' });
    costs.setLimits('svc_a', { unit: 'USD', each: 1, month: 1 });
    costs.reserve(work('w1'), usd(0.6));
    costs.reported(work('w1'), { amount: 45, unit: 'credits' });
    assert.deepEqual(costs.ofWork('w1'), { source: 'estimated', unit: 'USD', amount: 0.6, count: 1, over: false, also: { unit: 'credits', amount: 45 } });
    assert.deepEqual(costs.spentThisMonth('svc_a', 'USD'), { unit: 'USD', amount: 0.6, estimated: 0.6, unknown: 0 });
    assert.throws(() => costs.reserve(work('w2'), usd(0.5)), { code: 'spend_limit_month' }, 'the room is still taken');
    costs.reserve(work('w2'), usd(0.4));
    costs.reported(work('w2'), { amount: 30, unit: 'credits' });
    assert.deepEqual(costs.ofQuest('qst_a'), [
      { source: 'estimated', unit: 'USD', amount: 1, count: 2 },
      { source: 'reported', unit: 'credits', amount: 75, count: 2 },
    ]);
    // The service's real dollars, or the user's own, take the estimate's place as before; the points stay noted.
    costs.reported(work('w1'), usd(0.7));
    assert.deepEqual(costs.ofWork('w1'), { source: 'reported', unit: 'USD', amount: 0.7, count: 1, over: true, also: { unit: 'credits', amount: 45 } });
    costs.typed(work('w2'), usd(0.3));
    assert.deepEqual(costs.spentThisMonth('svc_a', 'USD'), { unit: 'USD', amount: 1, estimated: 0, unknown: 0 });
    // Nothing was put down for it: the points are what is known.
    costs.reported(work('w3'), { amount: 5, unit: 'credits' });
    assert.deepEqual(costs.ofWork('w3'), { source: 'reported', unit: 'credits', amount: 5, count: 1, over: false });
  });

  test('a record for each accepted work: found by file, by content after a move, and by quest; unknown licenses first', () => {
    const add = (workId: string, input: Record<string, unknown>, files = [{ path: `assets/${workId}.glb`, sha256: workId, size: 1 }]) =>
      origins.add({ projectId: 'prj_a', workId, questId: 'qst_a', questTitle: '低模角色', serviceName: 'Tri', received: 'folder', files, pictures: [{ name: 'ref.png', license: 'ccby', licenseNote: '', author: 'Ann', url: '' }] }, input);
    const first = add('w1', {});
    assert.deepEqual([first.license, first.plan, first.byAi, first.termsOn], ['unknown', 'unknown', 'unknown', null]);
    now += 1000;
    const second = add('w2', { tool: 'Blender', license: 'own', byAi: 'no' });
    now += 1000;
    const third = add('w3', { tool: 'Maker', license: 'terms', plan: 'free', termsUrl: 'https://example.com/terms', byAi: 'yes' });
    assert.equal(third.termsOn, '2026-12-19');
    assert.deepEqual(origins.list('prj_a').map((one) => one.id), [first.id, third.id, second.id]);
    assert.deepEqual(origins.list('prj_b'), []);
    assert.deepEqual(origins.ofQuest('qst_a').length, 3);
    assert.equal(origins.ofFile('prj_a', { path: 'Assets\\w2.glb' })!.id, second.id);
    assert.equal(origins.ofFile('prj_a', { path: 'moved/elsewhere.glb', sha256: 'w3' })!.id, third.id);
    assert.equal(origins.ofFile('prj_b', { path: 'assets/w2.glb' }), null);

    const changed = origins.change(first.id, { license: 'cc0' });
    assert.deepEqual([changed.license, changed.files, changed.pictures[0]!.author], ['cc0', first.files, 'Ann']);
    for (const [input, code] of [
      [{ license: 'mine' }, 'invalid_license'],
      [{ license: 'terms' }, 'terms_url_required'],
      [{ license: 'custom' }, 'license_note_required'],
      [{ plan: 'x' }, 'invalid_plan'],
      [{ byAi: true }, 'invalid_by_ai'],
      [{ termsUrl: 'javascript:alert(1)' }, 'terms_url_invalid'],
    ] as const) {
      assert.throws(() => origins.check(input), { code });
      assert.throws(() => add('w9', input), { code });
    }
    assert.throws(() => add('w1', {}), 'one record per piece of work');

    // Both stay when the quest and the service member are gone; the project takes its records with it.
    db.prepare('DELETE FROM quests').run();
    db.prepare('DELETE FROM service_members').run();
    assert.deepEqual([origins.get(first.id).questId, origins.get(first.id).questTitle], [null, '低模角色']);
    db.prepare("DELETE FROM projects WHERE id = 'prj_a'").run();
    assert.throws(() => origins.get(first.id), { code: 'asset_origin_not_found' });
  });
});

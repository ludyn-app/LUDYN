import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { picturesDir, placesIn, removeOldPictures, resolveProfile } from '../../src/core/config.ts';
import { openDatabase } from '../../src/core/db/database.ts';
import {
  currentSchemaVersion,
  MigrationMismatchError,
  SchemaTooNewError,
  type Migration,
} from '../../src/core/db/migrate.ts';
import { migrations as shipped } from '../../src/core/db/migrations/index.ts';

const addNotes: Migration = {
  version: shipped.length + 1,
  name: 'test-add-notes',
  sql: 'ALTER TABLE projects ADD COLUMN notes TEXT;',
};

describe('database migrations', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-migrate-'));
    file = placesIn(path.join(dir, 'nested', 'home')).database;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const columns = (db: ReturnType<typeof openDatabase>, table: string) =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
      (column) => column.name,
    );

  test('shipped migrations are numbered 1, 2, 3 … with unique names', () => {
    shipped.forEach((migration, index) => assert.equal(migration.version, index + 1));
    assert.equal(new Set(shipped.map((migration) => migration.name)).size, shipped.length);
  });

  test('a new database file is created, with its folder, at the newest schema', () => {
    const db = openDatabase(file);
    assert.ok(existsSync(file));
    assert.equal(path.basename(file), 'studio.sqlite');
    assert.equal(currentSchemaVersion(db), shipped.length);
    assert.deepEqual(columns(db, 'projects'), [
      'sequence',
      'id',
      'name',
      'folder_path',
      'folder_key',
      'last_opened_at',
      'is_open',
      'focused_member_id',
      'crew_view',
      'created_at',
      'updated_at',
      'engine',
      'engine_chosen',
      'first_commit',
    ]);
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>
    ).map((table) => table.name);
    assert.deepEqual(tables, [
      'allow_pauses',
      'allow_rules',
      'allow_uses',
      'art_board_notes',
      'art_boards',
      'art_directions',
      'art_ignore_hints',
      'art_last_used',
      'art_last_used_by_project',
      'art_refs',
      'art_suggestions',
      'asset_orders',
      'asset_origin_files',
      'asset_origins',
      'away_spells',
      'bench_tags',
      'boss_words',
      'browser_pairings',
      'call_copies',
      'carry_over_notes',
      'chapters_without_work',
      'check_recipes',
      'cli_servers',
      'cli_skills',
      'commit_origins',
      'custom_roles',
      'decision_wall',
      'deliveries',
      'design_chapters',
      'design_docs',
      'design_links',
      'design_questions',
      'design_redrafts',
      'design_reports',
      'design_rounds',
      'design_scrap_sources',
      'design_templates',
      'desk_items',
      'draft_pictures',
      'drafts',
      'drawer_notes',
      'embedding_queue',
      'embeddings',
      'engine_links',
      'engine_shots',
      'engine_turns',
      'estimate_actuals',
      'file_mark_baseline',
      'file_mark_projects',
      'fold_proposals',
      'game_text_exports',
      'game_text_history',
      'game_text_quests',
      'game_text_source_edits',
      'gdd_changes',
      'gdd_folders',
      'gdd_pages',
      'graph_positions',
      'handover_pictures',
      'helpers',
      'intakes',
      'knowledge_marks',
      'knowledge_uses',
      'launch_scraps',
      'launches',
      'lesson_doubts',
      'lesson_map_places',
      'lesson_shape_asks',
      'lesson_uses',
      'lessons',
      'lines',
      'map_changes',
      'map_edges',
      'map_groups',
      'map_node_talk',
      'map_node_votes',
      'map_nodes',
      'map_terms',
      'market_games',
      'market_names',
      'market_notes',
      'market_pauses',
      'market_reads',
      'market_values',
      'member_file_marks',
      'members',
      'milestone_items',
      'milestones',
      'model_names',
      'napkin_notes',
      'napkins',
      'number_goals',
      'outside_cards',
      'overturn_slips',
      'own_tool_calls',
      'own_tool_grants',
      'own_tool_secrets',
      'own_tool_servers',
      'own_tools',
      'phone_desk',
      'phone_devices',
      'phone_drawer_notes',
      'phone_keys_to_remove',
      'phone_left',
      'phone_offers',
      'phone_seen',
      'picture_refusals',
      'piles',
      'play_actions',
      'play_allowed_sites',
      'play_shots',
      'play_sign_ins',
      'play_tabs',
      'play_taints',
      'project_file_consents',
      'project_files',
      'project_places',
      'projects',
      'proof_exhibits',
      'proof_items',
      'proof_slips',
      'proposals',
      'quest_branches',
      'quest_drafts',
      'quest_estimates',
      'quest_findings',
      'quest_simulations',
      'quest_style_checks',
      'quest_style_refs',
      'quests',
      'revisions',
      'round_table_chimes',
      'round_table_points',
      'round_table_seats',
      'round_table_slips',
      'round_table_turns',
      'round_tables',
      'run_sheet_entries',
      'schedules',
      'schema_migrations',
      'scrap_pictures',
      'scrap_tags',
      'scraps',
      'search_index',
      'search_index_config',
      'search_index_content',
      'search_index_data',
      'search_index_docsize',
      'search_index_idx',
      'service_calls',
      'service_members',
      'sessions',
      'sheet_items',
      'sheet_turns',
      'sign_ins',
      'sign_ins_moved',
      'simulation_runs',
      'simulation_sources',
      'simulations',
      'skill_card_sources',
      'skill_cards',
      'skill_defaults',
      'skill_mounts',
      'skill_opens',
      'skill_proposals',
      'skipped_steps',
      'spend_limits',
      'stamps',
      'store_asset_sources',
      'store_drafts',
      'store_items',
      'store_shots',
      'store_texts',
      'studio_doubts',
      'studio_lessons',
      'style_book_versions',
      'style_books',
      'synonyms',
      'system_maps',
      'tidy_proposals',
      'topics',
      'triage_matters',
      'triage_projects',
      'tripo_jobs',
      'tripo_keys',
      'turns',
      'usage_turns',
      'wiki_blocks',
      'wiki_pages',
      'window_passes',
      'work_costs',
      'work_items',
      'work_proposals',
      'work_run_items',
      'work_run_log',
      'work_runs',
      'work_waits',
      'workspace',
      'write_ups',
      'yolo_runs',
    ]);

    const log = db.prepare('SELECT version, name, applied_at FROM schema_migrations').all() as Array<{
      version: number;
      name: string;
      applied_at: string;
    }>;
    assert.deepEqual(
      log.map((row) => [row.version, row.name]),
      shipped.map((migration) => [migration.version, migration.name]),
    );
    assert.ok(!Number.isNaN(Date.parse(log[0]!.applied_at)));
    db.close();
  });

  test("what an art quest cites and its check go with the quest (0059)", () => {
    const db = openDatabase(file);
    db.exec(`
      INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_s', 'S', 'C:/s', 'c:/s', 't', 't');
      INSERT INTO art_boards (id, project_id, name, position, created_at, updated_at) VALUES ('abd_s', 'prj_s', 'B', 0, 't', 't');
      INSERT INTO style_books (id, board_id, created_at) VALUES ('sbk_s', 'abd_s', 't');
      INSERT INTO quests (id, project_id, title, origin, held_since, created_at) VALUES ('qst_a', 'prj_s', 'a', 'assigned', 't', 't'), ('qst_b', 'prj_s', 'b', 'assigned', 't', 't');
      INSERT INTO quest_style_refs (quest_id, book_id, version, created_at) VALUES ('qst_a', 'sbk_s', 1, 't'), ('qst_b', 'sbk_s', 1, 't');
      INSERT INTO quest_style_checks (quest_id, book_id, version, member_id, member_name, created_at) VALUES ('qst_a', 'sbk_s', 1, 'm', 'm', 't'), ('qst_b', 'sbk_s', 1, 'm', 'm', 't');
      DELETE FROM quests WHERE id = 'qst_a';
    `);
    const left = (table: string) => (db.prepare(`SELECT quest_id FROM ${table}`).all() as Array<{ quest_id: string }>).map((one) => one.quest_id);
    assert.deepEqual([left('quest_style_refs'), left('quest_style_checks')], [['qst_b'], ['qst_b']]);
    db.exec("DELETE FROM projects WHERE id = 'prj_s'");
    assert.deepEqual([left('quest_style_refs'), left('quest_style_checks')], [[], []]);
    db.close();
  });

  test("stickies members put up before 0072 become suggestions; the person's stay ordinary", () => {
    const before = openDatabase(file, shipped.slice(0, 71));
    before.exec(`
      INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_m', 'M', 'C:/m', 'c:/m', 't', 't');
      INSERT INTO system_maps (id, project_id, name, version, created_at) VALUES ('smp_m', 'prj_m', 'M', 0, 't');
      INSERT INTO map_nodes (id, map_id, label, created_by_kind, kind) VALUES ('n_ms', 'smp_m', 'a', 'member', 'sticky'), ('n_us', 'smp_m', 'b', 'user', 'sticky'), ('n_mn', 'smp_m', 'c', 'member', 'node');
    `);
    before.close();
    const after = openDatabase(file);
    const rows = after.prepare('SELECT id, suggested, icon FROM map_nodes ORDER BY id').all() as Array<{ id: string; suggested: number; icon: string | null }>;
    assert.deepEqual(rows.map((row) => [row.id, row.suggested, row.icon]), [['n_mn', 0, null], ['n_ms', 1, null], ['n_us', 0, null]]);
    after.close();
  });

  test('opening again applies nothing and keeps the data', () => {
    const first = openDatabase(file);
    first
      .prepare(
        `INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at)
         VALUES ('prj_x', 'X', 'C:\\x', 'c:\\x', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run();
    first.close();

    const second = openDatabase(file);
    assert.equal(currentSchemaVersion(second), shipped.length);
    const count = second.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number };
    assert.equal(count.n, shipped.length);
    const row = second.prepare('SELECT name FROM projects WHERE id = ?').get('prj_x') as { name: string };
    assert.equal(row.name, 'X');
    second.close();
  });

  test('a newer build upgrades an existing database and keeps its rows', () => {
    const old = openDatabase(file);
    old
      .prepare(
        `INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at)
         VALUES ('prj_y', 'Y', 'C:\\y', 'c:\\y', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run();
    old.close();

    const upgraded = openDatabase(file, [...shipped, addNotes]);
    assert.equal(currentSchemaVersion(upgraded), shipped.length + 1);
    assert.ok(columns(upgraded, 'projects').includes('notes'));
    const row = upgraded.prepare('SELECT name, notes FROM projects WHERE id = ?').get('prj_y') as {
      name: string;
      notes: string | null;
    };
    assert.equal(row.name, 'Y');
    assert.equal(row.notes, null);
    upgraded.close();
  });

  test('0018: a database made with the old table name (dev_commands) comes up with its rows in run_sheet_entries', () => {
    const old = openDatabase(file, shipped.filter((step) => step.version <= 17));
    const stamp = '2026-11-22T00:00:00.000Z';
    old.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_r', 'R', 'C:/r', 'c:/r', stamp, stamp);
    old.prepare('INSERT INTO dev_commands (id, project_id, name, command, folder, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('dev_old1', 'prj_r', 'dev server', 'npm run dev', 'web', 1, stamp, stamp);
    old.close();
    const upgraded = openDatabase(file);
    assert.equal(currentSchemaVersion(upgraded), shipped.length);
    const row = upgraded.prepare('SELECT id, project_id, name, command, folder, position FROM run_sheet_entries').get() as Record<string, unknown>;
    assert.deepEqual({ ...row }, { id: 'dev_old1', project_id: 'prj_r', name: 'dev server', command: 'npm run dev', folder: 'web', position: 1 });
    const names = (upgraded.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'dev_commands%' OR name LIKE 'run_sheet_entries%' ORDER BY name").all() as Array<{ name: string }>).map((one) => one.name);
    assert.deepEqual(names, ['run_sheet_entries', 'run_sheet_entries_by_project'], 'the old table and index are gone');
    upgraded.close();
  });

  test('a failing migration is rolled back and leaves the previous version intact', () => {
    openDatabase(file).close();
    const broken: Migration = {
      version: shipped.length + 1,
      name: 'test-broken',
      sql: 'ALTER TABLE projects ADD COLUMN half_done TEXT; SELECT * FROM table_that_is_missing;',
    };
    assert.throws(() => openDatabase(file, [...shipped, broken]), /test-broken/);

    const db = openDatabase(file);
    assert.equal(currentSchemaVersion(db), shipped.length);
    assert.ok(!columns(db, 'projects').includes('half_done'));
    db.close();
  });

  test('an older build refuses a database written by a newer one', () => {
    openDatabase(file, [...shipped, addNotes]).close();
    assert.throws(
      () => openDatabase(file),
      (error: unknown) =>
        error instanceof SchemaTooNewError &&
        error.databaseVersion === shipped.length + 1 &&
        error.supportedVersion === shipped.length,
    );
  });

  test('a version applied under another name is refused, not skipped (two builds numbered different steps the same)', () => {
    openDatabase(file, [...shipped, addNotes]).close();
    const other: Migration = { version: shipped.length + 1, name: 'test-other-step', sql: 'ALTER TABLE projects ADD COLUMN other TEXT;' };
    assert.throws(
      () => openDatabase(file, [...shipped, other]),
      (error: unknown) =>
        error instanceof MigrationMismatchError &&
        error.version === shipped.length + 1 &&
        error.appliedName === 'test-add-notes' &&
        error.expectedName === 'test-other-step',
    );
    const db = openDatabase(file, [...shipped, addNotes]);
    assert.ok(!columns(db, 'projects').includes('other'));
    db.close();
  });

  test('a database that ran round 4\'s migration 94 (phone-box-lost, since rewritten) is refused, not left without columns', () => {
    const roundFour: Migration = { version: 94, name: 'phone-box-lost', sql: 'ALTER TABLE phone_desk ADD COLUMN box_lost_at TEXT;' };
    openDatabase(file, [...shipped.slice(0, 93), roundFour]).close();
    assert.equal(shipped[93]!.name, 'phone-box-state');
    assert.throws(
      () => openDatabase(file),
      (error: unknown) => error instanceof MigrationMismatchError && error.version === 94 && error.appliedName === 'phone-box-lost' && error.expectedName === 'phone-box-state',
    );
  });

  test('a migration list with a gap is rejected before anything runs', () => {
    const gap: Migration = { ...addNotes, version: shipped.length + 5 };
    assert.throws(() => openDatabase(file, [...shipped, gap]), /expected/);
  });

  test('the same folder key cannot be stored twice', () => {
    const db = openDatabase(file);
    const insert = db.prepare(
      `INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at)
       VALUES (?, 'N', 'C:\\Same', 'c:\\same', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    );
    insert.run('prj_a');
    assert.throws(() => insert.run('prj_b'), /UNIQUE/);
    db.close();
  });
});

describe('where LUDYN keeps things', () => {
  test('the profile is LUDYN inside the local (not roaming) app-data folder; --profile= on the command line names another', () => {
    const local = path.join('C:', 'Users', 'someone', 'AppData', 'Local');
    assert.equal(resolveProfile(['LUDYN.exe'], local), path.join(local, 'LUDYN'));
    const custom = path.join(os.tmpdir(), 'elsewhere');
    assert.equal(resolveProfile(['LUDYN.exe', '--other', `--profile=${custom}`], 'ignored'), custom);
    assert.equal(resolveProfile(['LUDYN.exe', '--profile=   '], local), path.join(local, 'LUDYN'));
  });

  test('inside home: settings at the top, what must be kept under state, the rest disposable', () => {
    const home = path.join('C:', 'h');
    const places = placesIn(home);
    assert.deepEqual(
      [places.settingsFile, places.database, places.screenFile('ses_1'), places.handoffDir('mbr_1'), places.browserDir, places.projectSettingsFile('prj_1')].map((place) =>
        path.relative(home, place).replaceAll('\\', '/'),
      ),
      ['settings.jsonc', 'state/studio.sqlite', 'state/screens/ses_1.txt', 'handoff/mbr_1', 'browser', 'projects/prj_1/settings.jsonc'],
    );
  });

  test('message pictures: a plainly named folder; older than a month they go', async () => {
    const { mkdirSync, writeFileSync, mkdtempSync: makeTemp, rmSync: remove, utimesSync, readdirSync } = await import('node:fs');
    const project = makeTemp(path.join(os.tmpdir(), 'ludyn-pictures-'));
    try {
      assert.equal(path.relative(project, picturesDir(project)), 'message-pictures');

      // Pictures older than a month go; newer ones stay.
      mkdirSync(picturesDir(project));
      const old = path.join(picturesDir(project), 'old.png');
      const recent = path.join(picturesDir(project), 'recent.png');
      writeFileSync(old, 'x');
      writeFileSync(recent, 'x');
      const now = Date.now();
      utimesSync(old, new Date(now - 31 * 86_400_000), new Date(now - 31 * 86_400_000));
      utimesSync(recent, new Date(now - 29 * 86_400_000), new Date(now - 29 * 86_400_000));
      assert.equal(removeOldPictures(project, now), 1);
      assert.deepEqual(readdirSync(picturesDir(project)), ['recent.png']);
    } finally {
      remove(project, { recursive: true, force: true });
    }
  });
});

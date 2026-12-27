import type { DatabaseSync } from 'node:sqlite';

export interface Migration {
  /** 1, 2, 3 … with no gaps. */
  version: number;
  name: string;
  sql: string;
  /** What SQL alone cannot work out, in the same transaction, after `sql`. */
  run?(db: DatabaseSync): void;
  /**
   * The database is copied before this step too (only one that already holds something); no copy, no migration. The
   * first step of every upgrade needs no mark: a copy is always made before it.
   */
  backup?: boolean;
}

export class SchemaTooNewError extends Error {
  readonly databaseVersion: number;
  readonly supportedVersion: number;

  constructor(databaseVersion: number, supportedVersion: number) {
    super(
      `The database is at schema version ${databaseVersion}, but this build only knows up to ` +
        `${supportedVersion}. It was written by a newer LUDYN, or by a development build from ` +
        'before the first release. Start LUDYN with another profile folder (--profile=<folder>).',
    );
    this.name = 'SchemaTooNewError';
    this.databaseVersion = databaseVersion;
    this.supportedVersion = supportedVersion;
  }
}

/**
 * A version the database already applied is, in this build, another migration (its name differs): the two builds
 * numbered different steps the same, so skipping it would leave the database without this build's step.
 */
export class MigrationMismatchError extends Error {
  readonly version: number;
  readonly appliedName: string;
  readonly expectedName: string;

  constructor(version: number, appliedName: string, expectedName: string) {
    super(
      `The database applied migration ${version} as "${appliedName}", but in this build migration ${version} is ` +
        `"${expectedName}". It was written by another development build. Start LUDYN with another profile folder ` +
        '(--profile=<folder>).',
    );
    this.name = 'MigrationMismatchError';
    this.version = version;
    this.appliedName = appliedName;
    this.expectedName = expectedName;
  }
}

function assertWellFormed(list: readonly Migration[]): void {
  list.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(
        `Migration "${migration.name}" has version ${migration.version}, expected ${index + 1}.`,
      );
    }
  });
}

export function currentSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as
    | { version: number | null }
    | undefined;
  return row?.version ?? 0;
}

/**
 * Brings the database up to the newest known schema. Each migration runs in its own
 * transaction, so a failure leaves the database at the last version that fully applied.
 * `copyFirst` runs before the first step of every upgrade, whichever version it starts from, so that the LUDYN that wrote
 * the database can open the copy; and before each later step marked `backup`. When it throws, no further step runs. The
 * database is found to be one this build can upgrade before any copy. A new database, or one up to date, is not copied.
 * Returns the versions applied by this call.
 */
export function migrate(db: DatabaseSync, list: readonly Migration[], copyFirst: (version: number) => void = () => {}): number[] {
  assertWellFormed(list);

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      applied_at TEXT NOT NULL
    ) STRICT;
  `);

  const current = currentSchemaVersion(db);
  if (current > list.length) throw new SchemaTooNewError(current, list.length);
  // The versions already applied must be this build's steps by name too, not only by number.
  const done = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all() as Array<{ version: number; name: string }>;
  for (const row of done) {
    const expected = list[row.version - 1];
    if (expected && expected.name !== row.name) throw new MigrationMismatchError(row.version, row.name, expected.name);
  }

  const record = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
  );
  const applied: number[] = [];

  for (const migration of list.slice(current)) {
    if (current > 0 && (applied.length === 0 || migration.backup)) copyFirst(migration.version);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(migration.sql);
      migration.run?.(db);
      record.run(migration.version, migration.name, new Date().toISOString());
      db.exec('COMMIT');
    } catch (cause) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${migration.version} (${migration.name}) failed.`, { cause });
    }
    applied.push(migration.version);
  }
  return applied;
}

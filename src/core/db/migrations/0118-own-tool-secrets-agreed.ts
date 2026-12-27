import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Migration } from '../migrate.ts';

// What the user agreed to when letting an own tool start now takes in which secret goes into which variable, and the
// plain values. A registration the user made on the page was seen with all of that, so its hash is written again the
// new way. One a project's file brought in was shown without it: looked at once more. The hashes here are this step's
// own copies, so a later change to commandHash() does not change what this step does.

type Values = Record<string, string>;
interface Row {
  id: string;
  kind: string;
  connection: string;
  secret_fields: string;
  origin: string;
  confirmed_hash: string | null;
  state: string;
}
const hashOf = (seen: unknown): string => createHash('sha256').update(JSON.stringify(seen)).digest('hex');
const names = (values: Values | undefined): string[] => Object.keys(values ?? {}).sort();

function agreeAgain(db: DatabaseSync): void {
  const write = db.prepare('UPDATE own_tool_servers SET confirmed_hash = ?, agreed_fields = ?, state = ? WHERE id = ?');
  for (const row of db.prepare('SELECT id, kind, connection, secret_fields, origin, confirmed_hash, state FROM own_tool_servers').all() as unknown as Row[]) {
    const at = JSON.parse(row.connection) as { command?: string; args?: string[]; cwd?: string; env?: Values; url?: string; headers?: Values };
    const secrets = JSON.parse(row.secret_fields) as Values;
    const before = row.kind === 'command' ? { command: at.command ?? '', args: at.args ?? [], cwd: at.cwd ?? '', env: names(at.env) } : { url: at.url ?? '', headers: names(at.headers) };
    // Changed by a project's file since the user last looked: that waits, as it did.
    if (row.origin !== 'registered' || row.state === 'needs_confirmation' || row.confirmed_hash !== hashOf(before)) {
      write.run(null, null, 'needs_confirmation', row.id);
      continue;
    }
    const pairs = (values: Values | undefined) => names(values).map((name) => [name, Object.hasOwn(secrets, name) ? '' : values![name]]);
    const given = names(secrets).map((name) => [name, secrets[name]]);
    const now = row.kind === 'command' ? { command: at.command ?? '', args: at.args ?? [], cwd: at.cwd ?? '', env: pairs(at.env), secrets: given } : { url: at.url ?? '', headers: pairs(at.headers), secrets: given };
    write.run(hashOf(now), row.secret_fields, row.state, row.id);
  }
}

export const ownToolSecretsAgreed: Migration = {
  version: 118,
  name: 'own-tool-secrets-agreed',
  // It rewrites what the user agreed to: the database is copied first (studio-before-118).
  backup: true,
  sql: 'ALTER TABLE own_tool_servers ADD COLUMN agreed_fields TEXT;  -- JSON: field name -> secret name, as last agreed to; NULL: never',
  run: agreeAgain,
};

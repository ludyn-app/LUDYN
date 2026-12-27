// A profile whose user has already signed in to Claude Code and Codex inside LUDYN, with the stand-in CLIs: what a test or a
// smoke that is not about signing in begins with. The stand-ins count as signed in where fake-signed-in.json is.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openDatabase } from '../../src/core/db/database.ts';

export const SIGNED_IN = { 'claude-code': 'sin_testclaude', codex: 'sin_testcodex' };
export const signedInFolder = (home, cli) => path.join(home, 'sign-ins', SIGNED_IN[cli]);

export function signedIn(home) {
  mkdirSync(path.join(home, 'state'), { recursive: true });
  const db = openDatabase(path.join(home, 'state', 'studio.sqlite'));
  try {
    if (db.prepare('SELECT 1 FROM sign_ins LIMIT 1').get() !== undefined) return;
    for (const [cli, id] of Object.entries(SIGNED_IN)) {
      const folder = path.join(home, 'sign-ins', id);
      mkdirSync(folder, { recursive: true });
      if (!existsSync(path.join(folder, 'fake-signed-in.json'))) writeFileSync(path.join(folder, 'fake-signed-in.json'), '{}');
      if (cli === 'codex') writeFileSync(path.join(folder, 'config.toml'), 'cli_auth_credentials_store = "file"\n');
      db.prepare('INSERT INTO sign_ins (id, cli, name, created_at) VALUES (?, ?, ?, ?)').run(id, cli, 'LUDYN 專用', '2026-01-01T00:00:00.000Z');
    }
  } finally {
    db.close();
  }
}

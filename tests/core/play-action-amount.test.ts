import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { PlayLog } from '../../src/core/play/log.ts';

// The side column says how many characters were typed (migration 0040): the row keeps the count; other actions keep
// none.

test('a typing row keeps its count, read back by the list; an action without one reads null', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-play-amount-'));
  const db = openDatabase(path.join(dir, 'studio.sqlite'));
  try {
    db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run('x');
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', dir, 'k', 'x', 'x');
    const log = new PlayLog(db, path.join(dir, 'shots'));
    log.record({ projectId: 'prj_a', tabId: 'tab_a', memberId: 'mbr_a', action: 'type', target: '名字', url: 'http://localhost:1/?token=x', result: 'ok', amount: 2 });
    log.record({ projectId: 'prj_a', tabId: 'tab_a', memberId: 'mbr_a', action: 'click', target: '開始', url: 'http://localhost:1/', result: 'ok' });
    const rows = log.list('prj_a', { tabId: 'tab_a' });
    assert.deepEqual(rows.map((row) => [row.action, row.amount, row.url]), [['type', 2, 'http://localhost:1/'], ['click', null, 'http://localhost:1/']]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

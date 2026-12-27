import assert from 'node:assert/strict';
import { NOTHING_AROUND } from '../../src/core/play/fence.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { ApiError, unprocessable } from '../../src/core/errors.ts';
import { PlayDesk } from '../../src/core/play/desk.ts';
import { PlayLog } from '../../src/core/play/log.ts';
import { WindowPasses } from '../../src/core/play/passes.ts';
import { PlayTools, playToolList, type PlayWindow } from '../../src/core/play/tools.ts';
import { ToolServer } from '../../src/core/teamwork/tools.ts';

// The tool server's error replies carry the error's code next to its message: added, nothing changed.

const tool = (name: string, run: () => unknown) => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, run });

test('an ApiError comes back with its code; the message is unchanged', async () => {
  const server = new ToolServer([tool('refuses', () => {
    throw unprocessable('text_too_long', 'The text is too long.');
  })]);
  const outcome = await server.call('mbr_x', 'refuses', {});
  assert.deepEqual(outcome, { ok: false, value: { error: 'The text is too long.', code: 'text_too_long' } });
});

test('an error that is not an ApiError is thrown as before; an unknown tool still answers without a code', async () => {
  const server = new ToolServer([tool('breaks', () => {
    throw new Error('something broke');
  })]);
  await assert.rejects(server.call('mbr_x', 'breaks', {}), /something broke/);
  const missing = await server.call('mbr_x', 'no_such_tool', {});
  assert.deepEqual(missing, { ok: false, value: { error: 'There is no tool called "no_such_tool".' } });
});

test('over MCP, a play tool refusal can be read by its code (play_taken_over)', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-tool-code-'));
  const db = openDatabase(path.join(dir, 'studio.sqlite'));
  try {
    const at = '2026-11-28T00:00:00.000Z';
    db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', 'C:\\game', 'c:\\game', at, at);
    const passes = new WindowPasses(db);
    const log = new PlayLog(db, path.join(dir, 'play-shots'));
    const desk = new PlayDesk(db, passes, log);
    const window = { open: async (_tab: string, url: string) => ({ url, title: '' }) } as unknown as PlayWindow;
    const tools = new PlayTools({
      desk, log, window, passes,
      placeOf: () => ({ projectId: 'prj_a', around: NOTHING_AROUND, place: 'prj_a' }),
      contextOf: () => ({ questId: null, turnId: null }),
      languageOf: () => 'en',
      nameOf: (id) => id,
    });
    const server = new ToolServer(playToolList(tools));
    const opened = (await server.call('mbr_x', 'play_open', { url: 'http://localhost:5173/' })).value as { tab: string };
    desk.takeOver('prj_a', opened.tab);
    const reply = await server.answer('mbr_x', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'play_click', arguments: { target: { text: 'Start' } } } });
    const result = reply!['result'] as { content: Array<{ text: string }>; isError: boolean };
    assert.equal(result.isError, true);
    const said = JSON.parse(result.content[0]!.text) as { error: string; code: string };
    assert.equal(said.code, 'play_taken_over');
    assert.equal(said.error, '⟦User⟧ has taken over, so this action was not done. Wait until ⟦user⟧ hands it back.');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ApiError is the class the server checks (sanity)', () => {
  assert.ok(unprocessable('x', 'y') instanceof ApiError);
});

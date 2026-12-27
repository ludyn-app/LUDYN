import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { Worksheet } from '../../src/core/worksheet/worksheet.ts';

// One operating action on a payment or account page is one heavy slip that names the action, the page and what it acts
// on. Other heavy slips (own tools) carry no play action.

let dir: string;
let db: ReturnType<typeof openDatabase>;
let sheet: Worksheet;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-pay-slip-'));
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  sheet = new Worksheet(db, new EventHub());
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const waiting = () => sheet.waitingCards().map((card) => card.item);

describe('payment or account page slips', () => {
  test('a play-sensitive slip is heavy and names the action, the page and the target (untrimmed odd input kept as text)', () => {
    sheet.ask('ses_1', 'mbr_x', 'claude-code', 'permission', { tool_name: 'play_click', tool_input: { url: 'https://shop.example/checkout', target: '付款 ' }, cwd: '' }, undefined, ['play-sensitive']);
    const [item] = waiting();
    assert.deepEqual(item!.heavy?.reasons, ['play-sensitive']);
    assert.deepEqual(item!.playAction, { action: 'play_click', url: 'https://shop.example/checkout', target: '付款 ' });
  });

  test('missing or non-text fields become empty text, not a crash', () => {
    sheet.ask('ses_1', 'mbr_x', 'claude-code', 'permission', { tool_name: 'play_key', tool_input: { url: 42, target: null }, cwd: '' }, undefined, ['play-sensitive']);
    assert.deepEqual(waiting()[0]!.playAction, { action: 'play_key', url: '', target: '' });
  });

  test('an own tool\'s heavy slip carries no play action', () => {
    sheet.ask('ses_1', 'mbr_x', 'claude-code', 'permission', { tool_name: 'Engine / wipe', tool_input: { url: 'https://x.example/' }, cwd: '' }, undefined, ['own-tool']);
    const [item] = waiting();
    assert.deepEqual(item!.heavy?.reasons, ['own-tool']);
    assert.equal(item!.playAction, undefined);
  });
});

// The sending loop (src/link/sync.ts) against a stand-in for the link: a note goes out once, the answer stamps it, the
// network label follows what failed, and leaving keeps the notes that never left.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Link } from '../src/link/link.ts';
import { MailboxUnreachable } from '../src/link/mailbox.ts';
import { Sync } from '../src/link/sync.ts';
import { NotesDb, type Sql } from '../src/notes-db.ts';

function openDb(): NotesDb {
  const db = new DatabaseSync(':memory:');
  const sql: Sql = {
    exec: (text) => db.exec(text),
    run: (text, params = []) => void db.prepare(text).run(...params),
    all: <T>(text: string, params: (string | number | null)[] = []) => db.prepare(text).all(...params) as T[],
    tx: (work) => {
      db.exec('BEGIN');
      try {
        work();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return new NotesDb(sql);
}

let ids = 0;
const newId = () => `id-${String(++ids).padStart(6, '0')}`;

/** What Sync uses of Link; the computer answers each ask on the next poll. */
class FakeLink {
  device: string | null = 'device-1';
  desk = { key: 'desk-key', name: 'Studio PC' };
  asks: { ask: string; method: string; path: string; body?: unknown }[] = [];
  answers: { ask: string; status: number; body: unknown }[] = [];
  failPoll: Error | null = null;
  told = true;
  onAnswer: (ask: string, status: number, body: unknown) => void = () => undefined;

  async poll(seconds: number, signal: AbortSignal): Promise<void> {
    if (this.failPoll) throw this.failPoll;
    if (this.answers.length === 0 && seconds > 0) await new Promise((resolve) => setTimeout(resolve, 20));
    if (signal.aborted) return;
    for (const one of this.answers.splice(0)) this.onAnswer(one.ask, one.status, one.body);
  }

  async ask(ask: string, method: string, path: string, body?: unknown): Promise<void> {
    this.asks.push({ ask, method, path, body });
    if (method === 'POST' && path === '/phone/notes') this.answers.push({ ask, status: 200, body: { id: (body as { id: string }).id, stamp: 'arrived', textRev: 1 } });
    else if (method === 'GET') this.answers.push({ ask, status: 200, body: { notes: [], more: false } });
  }

  async computerTook(): Promise<number | null> {
    return Date.now();
  }

  async leave(): Promise<boolean> {
    this.device = null;
    return this.told;
  }
}

function setUp() {
  const notes = openDb();
  const link = new FakeLink();
  const sync = new Sync({ link: link as unknown as Link, notes, newId, lookMs: 50 });
  link.onAnswer = (ask, status, body) => sync.answered(ask, status, body);
  return { notes, link, sync };
}

async function until(what: string, check: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`still not: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const T = { timeout: 15_000 };

test('a note written while paired goes out once, and the answer stamps it 到電腦了', T, async () => {
  const { notes, link, sync } = setUp();
  sync.start();
  const now = new Date().toISOString();
  notes.add({ id: 'note-0001', text: 'boss intro too long', writtenAt: now, editedAt: now, base: 0, fromApp: null }, true);
  sync.kick();
  await until('stamped', () => notes.get('note-0001')?.stamp === 'pc');
  assert.equal(link.asks.filter((one) => one.path === '/phone/notes').length, 1);
  assert.equal(sync.net, 'ok');
  await sync.stop();
});

test('nothing answers at all: 連不上 (no network or no mailbox); a mailbox that answers badly: 信箱連不上', T, async () => {
  const { link, sync } = setUp();
  link.failPoll = new MailboxUnreachable('fetch failed', true);
  sync.start();
  await until('offline', () => sync.net === 'none');
  await sync.stop();
  link.failPoll = new MailboxUnreachable('HTTP 503');
  sync.start();
  await until('mailbox down', () => sync.net === 'box');
  link.failPoll = null;
  await until('back', () => sync.net === 'ok');
  await sync.stop();
});

test('leaving without telling the computer keeps the unsent notes on the phone and says the computer was not told', T, async () => {
  const { notes, link, sync } = setUp();
  link.told = false;
  notes.settle('device-1', link.desk);
  const now = new Date().toISOString();
  notes.add({ id: 'note-0002', text: 'not sent yet', writtenAt: now, editedAt: now, base: 0, fromApp: null }, true);
  assert.equal(await sync.unpair(), false);
  assert.equal(notes.get('note-0002')?.stamp, 'solo');
  assert.equal(notes.notice(), 'untold');
  assert.equal(link.asks.length, 0, 'it never started sending');
});

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mock, test } from 'node:test';
import { Drafts } from '../../src/core/messages/drafts.ts';
import { EventHub } from '../../src/core/events.ts';

// A draft set to go out when the member's turn ends is never sent while LUDYN is closing: the CLI is about to be
// ended, so whatever reached it would be lost. It stays in the database and is back in the box after the restart.
// Timers are mocked: nothing here depends on how fast this computer is.

function drafts() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE drafts (member_id TEXT PRIMARY KEY, text TEXT NOT NULL, send_after_turn INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, ludyn_parts TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE draft_pictures (member_id TEXT NOT NULL, position INTEGER NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (member_id, position));
  `);
  const state = { canTake: false };
  const delivered: string[] = [];
  const subject = new Drafts({
    db,
    events: new EventHub(),
    pictureFolders: () => ({ known: [], to: () => 'C:\\pictures' }),
    isRunning: () => true,
    canTake: () => state.canTake,
    canReceive: () => state.canTake,
    deliver: (_memberId, text) => delivered.push(text),
  });
  return { subject, state, delivered, db };
}

test('without closing: a waiting draft goes out after the turn ends (the behavior that stays)', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { subject, state, delivered } = drafts();
    subject.save('m1', { text: 'after this turn', sendAfterTurn: true });
    state.canTake = true;
    subject.turnFinished('m1');
    mock.timers.tick(10_000);
    assert.deepEqual(delivered, ['after this turn']);
  } finally {
    mock.timers.reset();
  }
});

test('a turn that ends while LUDYN is closing does not send the waiting draft; it stays', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { subject, state, delivered, db } = drafts();
    subject.save('m1', { text: '重開後還要在', sendAfterTurn: true });
    subject.close();
    state.canTake = true;
    subject.turnFinished('m1');
    mock.timers.tick(10_000);
    assert.deepEqual(delivered, [], 'nothing typed into a CLI that is being ended');
    const row = db.prepare('SELECT text FROM drafts WHERE member_id = ?').get('m1') as { text: string };
    assert.equal(row.text, '重開後還要在', 'still in the database for the restart');
  } finally {
    mock.timers.reset();
  }
});

test('a timer that was already running when closing began does not send either', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { subject, state, delivered } = drafts();
    subject.save('m1', { text: 'almost sent', sendAfterTurn: true });
    state.canTake = true;
    subject.turnFinished('m1');
    subject.close();
    mock.timers.tick(10_000);
    assert.deepEqual(delivered, []);
  } finally {
    mock.timers.reset();
  }
});

test('saving a waiting draft while closing, with the member free, does not send it', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { subject, state, delivered } = drafts();
    subject.close();
    state.canTake = true;
    subject.save('m1', { text: 'saved as the window closes', sendAfterTurn: true });
    mock.timers.tick(10_000);
    assert.deepEqual(delivered, []);
    assert.equal(subject.get('m1').text, 'saved as the window closes');
  } finally {
    mock.timers.reset();
  }
});

// The notes and their outbox (src/notes-db.ts) on node:sqlite: stamps, what can be taken off the phone, and what a note
// is once the pairing ends, by the phone or by the computer, and after pairing with the same or another computer.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { NotesDb, type Desk, type Sql } from '../src/notes-db.ts';
import type { Note } from '../src/notes.ts';
import { stampWords } from '../src/words.ts';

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
const note = (text: string): Note => {
  const now = new Date(2026, 11, 26, 10, ids).toISOString();
  return { id: newId(), text, writtenAt: now, editedAt: now, base: 0, fromApp: null };
};
const studio: Desk = { key: 'desk-key-studio', name: 'Studio PC' };
const laptop: Desk = { key: 'desk-key-laptop', name: 'Laptop' };

/** Puts the note's write in the mailbox and has the computer answer it. */
function sendAndAnswer(notes: NotesDb, id: string, answer: Record<string, unknown> = {}): void {
  const row = notes.next(newId);
  assert.ok(row && row.noteId === id && row.kind === 'write', 'the write is next');
  notes.tried(row.seq);
  notes.mailed(row.seq, Date.now());
  assert.equal(notes.get(id)!.stamp, 'box');
  assert.equal(notes.answered(row.ask, 200, { id, stamp: 'arrived', textRev: 1, ...answer }, newId), 'ok');
}

test('a note only on this phone can be deleted; one on the computer can be taken off, the computer keeps it', () => {
  const notes = openDb();
  const solo = note('only here');
  notes.add(solo, false);
  assert.equal(notes.get(solo.id)!.stamp, 'solo');
  assert.equal(notes.get(solo.id)!.takeOff, 'delete');

  notes.settle('device-1', studio);
  const sent = note('to the studio');
  notes.add(sent, true);
  assert.equal(notes.get(sent.id)!.stamp, 'phone');
  assert.equal(notes.get(sent.id)!.takeOff, 'delete', 'never left: deleting it is true everywhere');
  sendAndAnswer(notes, sent.id);
  assert.equal(notes.get(sent.id)!.stamp, 'pc');
  assert.equal(notes.get(sent.id)!.takeOff, 'remove');

  assert.equal(notes.remove(sent.id), 'remove');
  assert.equal(notes.get(sent.id), null, 'hidden at once');
  const forget = notes.next(newId)!;
  assert.equal(forget.kind, 'forget');
});

test('on the computer with a change not yet sent, or on its way, nothing takes the note off the phone', () => {
  const notes = openDb();
  notes.settle('device-1', studio);
  const one = note('first words');
  notes.add(one, true);
  const row = notes.next(newId)!;
  notes.tried(row.seq);
  assert.equal(notes.get(one.id)!.takeOff, null, 'it may have arrived');
  notes.answered(row.ask, 200, { id: one.id, stamp: 'arrived', textRev: 1 }, newId);
  notes.edit(one.id, 'second words', new Date().toISOString());
  const view = notes.get(one.id)!;
  assert.equal(view.stamp, 'phone');
  assert.equal(view.takeOff, null, 'the computer has the first words, not these');
  assert.equal(notes.remove(one.id), null);
  assert.notEqual(notes.get(one.id), null, 'still there');
});

test('the phone leaves with a note sent and not answered: 「送出了，沒收到確認」, which can become only this phone’s', () => {
  const notes = openDb();
  notes.settle('device-1', studio);
  const asked = note('sent, no answer');
  const never = note('never left');
  notes.add(asked, true);
  notes.add(never, true);
  const row = notes.next(newId)!;
  assert.equal(row.noteId, asked.id);
  notes.tried(row.seq);
  notes.mailed(row.seq, Date.now());

  notes.leaving();
  notes.settle(null);
  const lost = notes.get(asked.id)!;
  assert.equal(lost.stamp, 'lost');
  assert.equal(stampWords('zh', lost.stamp), '送出了，沒收到確認');
  assert.equal(lost.takeOff, null, 'it may be on the computer: neither 刪掉 nor 從手機拿掉 would be true');
  assert.equal(notes.get(never.id)!.stamp, 'solo', 'unsent notes stay on the phone, not deleted');
  assert.equal(notes.notice(), null, 'the phone left by itself: no notice');

  notes.makeSolo(asked.id);
  const solo = notes.get(asked.id)!;
  assert.equal(solo.stamp, 'solo');
  assert.equal(solo.takeOff, 'delete');
});

test('the computer removes the phone: what waited in the mailbox is only on this phone, and a notice says so', () => {
  const notes = openDb();
  notes.settle('device-1', studio);
  const waiting = note('in the mailbox');
  notes.add(waiting, true);
  const row = notes.next(newId)!;
  notes.tried(row.seq);
  notes.mailed(row.seq, Date.now());
  notes.settle(null);
  assert.equal(notes.get(waiting.id)!.stamp, 'solo');
  assert.equal(notes.notice(), 'removed');
});

test('paired with another computer, a note on the first says which; changed, it goes to the new one as a new note', () => {
  const notes = openDb();
  notes.settle('device-1', studio);
  const one = note('on the studio');
  notes.add(one, true);
  sendAndAnswer(notes, one.id);
  notes.leaving();
  notes.settle(null);
  assert.equal(notes.get(one.id)!.stamp, 'pc');
  assert.equal(notes.get(one.id)!.elsewhere, null, 'not paired: nothing to tell apart');

  notes.settle('device-2', laptop);
  const there = notes.get(one.id)!;
  assert.equal(there.stamp, 'pc');
  assert.equal(there.elsewhere, 'Studio PC');
  assert.equal(stampWords('zh', there.stamp, there.elsewhere), '到「Studio PC」了');
  assert.equal(there.takeOff, 'remove', 'the studio keeps it');
  assert.equal(notes.next(newId), null, 'nothing goes to the laptop by itself');

  notes.edit(one.id, 'changed on the phone', new Date().toISOString());
  const moved = notes.get(one.id)!;
  assert.equal(moved.stamp, 'phone');
  assert.equal(moved.elsewhere, null);
  const write = notes.next(newId)!;
  assert.equal(write.noteId, one.id);
  assert.equal((write.body as { base: number }).base, 0, 'no revision of the studio’s goes to the laptop');
});

test('paired again with the same computer, a note it has keeps its stamp', () => {
  const notes = openDb();
  notes.settle('device-1', studio);
  const one = note('on the studio');
  notes.add(one, true);
  sendAndAnswer(notes, one.id);
  notes.leaving();
  notes.settle(null);
  notes.settle('device-3', studio);
  const back = notes.get(one.id)!;
  assert.equal(back.stamp, 'pc');
  assert.equal(back.elsewhere, null);
  assert.equal(notes.next(newId), null);
});

test('a computer that gave no name is 「另一台電腦」', () => {
  const notes = openDb();
  notes.settle('device-1', { key: 'nameless', name: '' });
  const one = note('somewhere');
  notes.add(one, true);
  sendAndAnswer(notes, one.id);
  notes.leaving();
  notes.settle(null);
  notes.settle('device-2', laptop);
  const view = notes.get(one.id)!;
  assert.equal(view.elsewhere, '');
  assert.equal(stampWords('zh', view.stamp, view.elsewhere), '到另一台電腦了');
});

test('the app stopped while leaving: still paired with the same device, the flag goes and the notes stay', () => {
  const notes = openDb();
  notes.settle('device-1', studio);
  const one = note('kept');
  notes.add(one, true);
  notes.leaving();
  notes.settle('device-1', studio);
  assert.equal(notes.get(one.id)!.stamp, 'phone');
  assert.equal(notes.device(), 'device-1');
  assert.deepEqual(notes.desk(), studio);
});

test('a long computer name is cut to 12 characters on the stamp, and said whole', () => {
  const name = '工作室的桌上型電腦（三樓靠窗那台）';
  assert.equal(stampWords('zh', 'pc', name, true), '到「工作室的桌上型電腦（三樓…」了');
  assert.equal(stampWords('zh', 'pc', name), `到「${name}」了`);
  assert.equal(stampWords('zh', 'pc', 'Studio PC', true), '到「Studio PC」了');
});

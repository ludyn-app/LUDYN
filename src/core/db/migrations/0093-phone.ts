import type { Migration } from '../migrate.ts';

// The phone.
// - phone_desk: this computer's side, one row: its static X25519 key pair and its box at the mailbox.
// - phone_offers: pairing codes (10 minutes, once, void after 5 handshakes that did not finish). The code's slot is put up
//   at the mailbox; its secret part is the Noise psk and is wiped when the code ends. Kept in the database so the code's
//   drop key and slot at the mailbox can be removed after a restart too.
// - phone_devices: phones that finished the handshake. 'waiting' until the user says yes on this computer's screen
//   (until approve_by, the code's end), then 'paired'. approved_by says who pressed it: 'person', or 'session' when a
//   session did on the user's yes in the conversation. Removing a phone deletes its row and its keys.
// - phone_seen: the counters of sealed letters already opened, per phone (replays are refused).
// - phone_drawer_notes: the phone side of a note in the drawer: which phone sent it and under which id, a revision per
//   field (text, project, to, remind), the phone's text while both sides changed it, whether the phone took it off its
//   own list, and a change the phone sent after the note was handed on (late_text: kept, never applied, and the phone
//   is told it did not get there). The note itself is a drawer_notes row with source 'phone'; it stays when the phone
//   is removed (device_id then names no row).
export const phone: Migration = {
  version: 93,
  name: 'phone',
  sql: `
    CREATE TABLE phone_desk (
      id           INTEGER PRIMARY KEY CHECK (id = 1),
      private_key  BLOB NOT NULL,
      public_key   BLOB NOT NULL,
      mailbox      TEXT NOT NULL,
      box          TEXT NOT NULL,
      read_key     TEXT NOT NULL,
      created_at   TEXT NOT NULL
    );
    CREATE TABLE phone_offers (
      id           TEXT PRIMARY KEY,
      slot         TEXT NOT NULL,
      -- the code's last 16 symbols; '' once the code has ended
      secret       TEXT NOT NULL,
      drop_key_id  TEXT NOT NULL,
      expires_at   INTEGER NOT NULL,
      tries        INTEGER NOT NULL DEFAULT 0,
      -- open | used | void (too many tries) | ended (expired, replaced or cancelled); all but open lose their drop key and slot
      state        TEXT NOT NULL DEFAULT 'open',
      key_removed  INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE phone_devices (
      id            TEXT PRIMARY KEY,
      name          TEXT NOT NULL,
      public_key    BLOB NOT NULL,
      words         TEXT NOT NULL,
      state         TEXT NOT NULL,
      reply_box     TEXT NOT NULL,
      reply_key     TEXT NOT NULL,
      drop_key_id   TEXT,
      key_in        BLOB NOT NULL,
      key_out       BLOB NOT NULL,
      next_out      INTEGER NOT NULL DEFAULT 1,
      highest_in    INTEGER NOT NULL DEFAULT 0,
      asked_at      TEXT NOT NULL,
      approve_by    INTEGER NOT NULL,
      paired_at     TEXT,
      approved_by   TEXT,
      last_seen_at  TEXT
    );
    CREATE TABLE phone_seen (
      device_id  TEXT NOT NULL REFERENCES phone_devices (id) ON DELETE CASCADE,
      counter    INTEGER NOT NULL,
      PRIMARY KEY (device_id, counter)
    ) WITHOUT ROWID;
    -- A drop key at the mailbox that still has to be removed (the phone was removed while the mailbox was away).
    CREATE TABLE phone_keys_to_remove (
      key_id  TEXT PRIMARY KEY
    );
    CREATE TABLE phone_drawer_notes (
      note_id        TEXT PRIMARY KEY REFERENCES drawer_notes (id) ON DELETE CASCADE,
      device_id      TEXT NOT NULL,
      phone_note_id  TEXT NOT NULL,
      written_at     TEXT NOT NULL,
      arrived_at     TEXT NOT NULL,
      text_rev       INTEGER NOT NULL DEFAULT 1,
      project_rev    INTEGER NOT NULL DEFAULT 1,
      target_rev     INTEGER NOT NULL DEFAULT 1,
      remind_rev     INTEGER NOT NULL DEFAULT 1,
      phone_text     TEXT,
      conflict_at    TEXT,
      forgotten_at   TEXT,
      late_text      TEXT,
      late_at        TEXT,
      UNIQUE (device_id, phone_note_id)
    );
  `,
};

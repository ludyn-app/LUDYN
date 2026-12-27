import type { Migration } from '../migrate.ts';

// A phone that cancelled its pairing itself (the phone's 取消配對, a sealed `leave` letter; docs/api/phone.md §3): the
// computer forgets the phone at once, as when the user removes it, and keeps one line for My Desk 「『{name}』取消了配對。」
// until the user puts it away. Only a new table: nothing the user has is rewritten.
//
// phone_left: the phone's name as it was kept (outside text, possibly empty), when the letter came, and when the user put
// the line away (null while it is on the desk).
export const phoneLeft: Migration = {
  version: 102,
  name: 'phone-left',
  sql: `
    CREATE TABLE phone_left (
      id          TEXT PRIMARY KEY,
      device_name TEXT NOT NULL DEFAULT '',
      left_at     TEXT NOT NULL,
      seen_at     TEXT
    ) STRICT;
  `,
};

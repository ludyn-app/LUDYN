import type { Migration } from '../migrate.ts';

// The phone: what this computer knows about its box when the mailbox no longer finds it. Nothing is removed because
// of these: they are shown in Settings › 手機, and only the user's new QR code resets the box and removes the phones.
// - box_missing_at: when the mailbox first answered 401 wrong_key for this computer's box (the box may be gone, or the
//   mailbox set up wrong). Cleared when the box answers again.
// - mailbox_id: the id GET /v1/up gave when this computer last knew its box was there.
// - mailbox_changed_at: when /v1/up first gave another id (another mailbox's storage behind the same address), or the
//   build's mailbox address is another one. Cleared when the box answers again (its storage is there after all) or at
//   the reset.
export const phoneBoxState: Migration = {
  version: 94,
  name: 'phone-box-state',
  sql: `
    ALTER TABLE phone_desk ADD COLUMN box_missing_at TEXT;
    ALTER TABLE phone_desk ADD COLUMN mailbox_id TEXT;
    ALTER TABLE phone_desk ADD COLUMN mailbox_changed_at TEXT;
  `,
};

// Every number of the receiving service in one place. The largest note is FEEDBACK_MAX_BYTES in
// src/shared/fix-note-sent.ts, as both ends need it.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface FeedbackLimits {
  /** Notes taken from one address in an hour, and from everyone in a day. */
  notesPerAddressPerHour: number;
  notesPerDay: number;
  /** Questions (is it done? delete it) from one address in an hour. */
  asksPerAddressPerHour: number;
  /** Notes asked about in one request. */
  statesPerAsk: number;
  /** Notes waiting to be fetched, all together. */
  waitingBytes: number;
  /** A note that is not fetched goes after this, everything of it. */
  keepNoteMs: number;
  /** Its number, the hash of its receipt code and the version it is done in. */
  keepRecordMs: number;
}
export const LIMITS: FeedbackLimits = {
  notesPerAddressPerHour: 20,
  notesPerDay: 500,
  asksPerAddressPerHour: 120,
  statesPerAsk: 50,
  waitingBytes: 1024 * 1024 * 1024,
  keepNoteMs: 90 * DAY,
  keepRecordMs: 365 * DAY,
};

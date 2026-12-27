// The mailbox's numbers (docs/api/phone.md section 5). A deployment can change none of them without a new build: they
// are not read from the environment.

export interface MailboxLimits {
  /** Letters older than this are dropped, taken or not (30 days while the computer is off). */
  keepMs: number;
  letterMaxBytes: number;
  lettersPerBox: number;
  bytesPerBox: number;
  dropKeysPerBox: number;
  /**
   * The longest a GET of letters waits for one, in seconds. A waiting GET keeps the box's Durable Object awake, so the
   * computer does not wait this way: it holds a watch (a hibernating WebSocket) and takes with no wait when told. The
   * wait stays for the phone until it is settled how the phone waits.
   */
  waitMaxSeconds: number;
  takeAtOnce: number;
  /** A pairing code's slot is up for at most this long (the code's 10 minutes). */
  slotMaxMs: number;
  /** last-take is rounded down to this before it leaves the mailbox. */
  lastTakeStepMs: number;
  /** Slot lookups (each one a pairing attempt) per address. */
  lookupsPerAddressPerMinute: number;
  lookupsPerAddressPerHour: number;
  /**
   * The whole mailbox, per minute. Not a hard cap: past it each address gets only `lookupsPerAddressWhenBusy` a
   * minute, so someone filling the mailbox cannot stop everyone else from pairing.
   */
  lookupsPerMinute: number;
  lookupsPerAddressWhenBusy: number;
  /** The same lookups counted by an IPv6 address's /48 (one site). */
  lookupsPerWidePerMinute: number;
  lookupsPerWidePerHour: number;
  /** New boxes per address per hour (a computer opens one, again after a restore), and per /48. */
  boxesPerAddressPerHour: number;
  boxesPerWidePerHour: number;
  /**
   * Watches opened per box per hour (opening a connection counts too). Counted by the box itself, in its storage: a
   * watch is how a paired computer gets its letters, and that never goes through the gate.
   */
  watchesPerBoxPerHour: number;
  /**
   * Requests to a box's routes per address (and per /48) per minute, counted by each Worker instance on its own, so
   * only roughly: a box's routes never go through the gate. The WAF rule of the deploy list is the limit over the
   * whole mailbox.
   */
  boxRequestsPerAddressPerMinute: number;
  boxRequestsPerWidePerMinute: number;
  /** A box never taken from (no take, no watch) since it was opened is removed after this long. */
  neverTakenMs: number;
}

export const LIMITS: MailboxLimits = {
  keepMs: 30 * 24 * 60 * 60_000,
  letterMaxBytes: 64 * 1024,
  lettersPerBox: 500,
  bytesPerBox: 8 * 1024 * 1024,
  dropKeysPerBox: 32,
  waitMaxSeconds: 25,
  takeAtOnce: 50,
  slotMaxMs: 10 * 60_000,
  lastTakeStepMs: 5 * 60_000,
  lookupsPerAddressPerMinute: 10,
  lookupsPerAddressPerHour: 60,
  lookupsPerMinute: 1000,
  lookupsPerAddressWhenBusy: 2,
  lookupsPerWidePerMinute: 30,
  lookupsPerWidePerHour: 180,
  boxesPerAddressPerHour: 10,
  boxesPerWidePerHour: 30,
  watchesPerBoxPerHour: 120,
  boxRequestsPerAddressPerMinute: 300,
  boxRequestsPerWidePerMinute: 1200,
  neverTakenMs: 7 * 24 * 60 * 60_000,
};

// Where new versions come from: the Releases of LUDYN's public repo on GitHub. LUDYN asks without any account. A newer
// version is told of first, with what it changes; it is downloaded only once the user says so, and installed only by
// "Restart and update".

/**
 * Why LUDYN cannot say what the newest version is. Never shown as "this is the newest version". `not_there`: GitHub
 * answered that there is nothing at that address; `not_usable`: what is there is not signed for this LUDYN, or not whole.
 */
export type UpdateProblem = 'offline' | 'not_there' | 'not_usable';

export interface UpdateCheck {
  checking: boolean;
  problem: UpdateProblem | null;
  /** The last time GitHub said what the newest version is; null: never on this computer. */
  at: string | null;
  /** That last answer came since LUDYN started, and it was: this one. */
  newest: boolean;
  /** A newer version that is neither offered nor ready: on its way, stopped half way, or one that did not start here before. */
  newer: { version: string; why: 'downloading' | 'stopped' | 'failed_before' } | null;
  /** The setting 自動檢查更新. */
  auto: boolean;
}

export type UpdateNotes = { 'zh-TW'?: string; en?: string };
export type FailedApplyReason = 'rolled-back' | 'no-app' | 'stuck' | 'in-use';

/**
 * A newer version. `notes`: what it changes, from its signed facts; plain text. `yours`: the user's own fix notes the
 * developer marked as done in it.
 */
export interface NewVersion {
  version: string;
  notes: UpdateNotes | null;
  yours: Array<{ n: number; words: string }>;
}

export interface UpdateState {
  /** Found and not downloaded: the user is asked. `later`: 先不要 was pressed for it, so My Desk does not ask again. */
  offer: (NewVersion & { later: boolean }) | null;
  /** Downloaded and checked, waiting for "Restart and update". */
  ready: NewVersion | null;
  /** A newer version that needs a fresh download, and the page it is on. */
  reinstall: { version: string; page: string } | null;
  /**
   * The last "Restart and update" was not applied (read from what the update program wrote), until 知道了:
   * rolled-back (the new version did not start; the old one is back), no-app, stuck, or in-use (nothing changed).
   */
  failedApply: { version: string; reason: FailedApplyReason } | null;
  /** The version to tell of with one Windows notification; null once told. */
  tell: string | null;
  /** Null: this build has nowhere to get new versions from, and nothing about it is shown. */
  check: UpdateCheck | null;
}

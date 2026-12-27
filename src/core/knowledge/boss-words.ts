import type { DatabaseSync } from 'node:sqlite';

// What the boss said to each member, for 7 days. A member's rule is in force by itself only when its claim is most of
// one sentence the boss said to that member: a page or file the member read may also say "the boss said", and only
// words LUDYN itself received from the boss can make a rule the boss's.
//
// The table is never copied or backed up (db/database.ts NOT_COPIED_TABLES): it may hold what the boss typed.

export type BossWordsSource = 'assigned' | 'replied' | 'sent-back' | 'box' | 'prompt' | 'typed';

/** How long the words are kept (7 days). */
export const KEEP_DAYS = 7;
/** A quote shorter than this, once spaces and marks are taken out, proves nothing ("好" is in everything). */
export const MIN_QUOTE = 4;
/** How much of the sentence the claim must be, or of the claim the sentence (eight tenths). */
export const MOST_OF = 0.8;
/** Purged this often besides on every read and write and at start (hourly). */
export const PURGE_EVERY_MS = 3_600_000;
/** What a key-like string is replaced with before the words are kept. */
export const MASK = '[masked]';
/** The same words from two places (a box message the hook carries back, say) within this long are kept once. */
const SAME_WITHIN_MS = 60_000;
const MAX_TEXT = 4000;

/** Spaces and punctuation out, lower case: how a quote and the boss's words are compared. */
export function plain(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** The boss's words in sentences: cut after 。！？!?；; and a full stop before a space, and at every line break. */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[。！？!?；;])|(?<=\.)\s+|\n+/u)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

/** Whether a claim is most of a sentence, or the sentence most of the claim, spaces and marks not counted. */
export function mostOf(claim: string, sentence: string): boolean {
  const a = plain(claim);
  const s = plain(sentence);
  const length = (text: string) => [...text].length;
  if (length(a) < MIN_QUOTE || length(s) < MIN_QUOTE) return false;
  return (s.includes(a) && length(a) >= MOST_OF * length(s)) || (a.includes(s) && length(s) >= MOST_OF * length(a));
}

// Key-like strings: known key shapes, a value after a secret's name, and any long run of letters and digits mixed.
// Masked before anything is kept; a word the boss meant can be lost, a key is never kept.
const KEY_SHAPES: RegExp[] = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];
// After a secret's name: with ":" or "=" any value of 6 or more visible ASCII characters; after a space only one with a
// digit or a symbol in it, so "以後 token 過期要先通知我" and "the token expires" stay as they are.
const AFTER_NAME = /(bearer|token|password|passwd|pwd|secret|api[_-]?key|access[_-]?key|密碼|金鑰|權杖)(\s*[:=：]\s*|\s+)([\x21-\x7e]{6,})/giu;
const LONG_RUN = /[A-Za-z0-9+/_=-]{32,}/g;

/** The words with key-like strings replaced by MASK. */
export function maskKeys(text: string): string {
  let masked = text;
  for (const shape of KEY_SHAPES) masked = masked.replace(shape, MASK);
  masked = masked.replace(AFTER_NAME, (all: string, name: string, between: string, value: string) =>
    between.trim() !== '' || /[^A-Za-z]/.test(value) ? `${name}${between}${MASK}` : all);
  return masked.replace(LONG_RUN, (run) => (/[A-Za-z]/.test(run) && /[0-9]/.test(run) ? MASK : run));
}

export class BossWords {
  #db: DatabaseSync;
  #now: () => number;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  /** Purges now (at start) and every hour until closed. */
  start(): void {
    this.#prune();
    if (this.#timer) return;
    this.#timer = setInterval(() => this.#prune(), PURGE_EVERY_MS);
    this.#timer.unref?.();
  }

  close(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  #prune(): void {
    this.#db.prepare('DELETE FROM boss_words WHERE at < ?').run(new Date(this.#now() - KEEP_DAYS * 86_400_000).toISOString());
  }

  /** Keeps what the boss said to a member, keys masked. Empty text is nothing; the same words twice within a minute are kept once. */
  record(projectId: string, memberId: string, source: BossWordsSource, text: string): void {
    const words = maskKeys(text.trim().slice(0, MAX_TEXT));
    if (plain(words) === '') return;
    this.#prune();
    const since = new Date(this.#now() - SAME_WITHIN_MS).toISOString();
    const recent = this.#db.prepare('SELECT text FROM boss_words WHERE member_id = ? AND at >= ?').all(memberId, since) as Array<{ text: string }>;
    if (recent.some((row) => plain(row.text) === plain(words))) return;
    this.#db.prepare('INSERT INTO boss_words (project_id, member_id, source, text, at) VALUES (?, ?, ?, ?, ?)').run(projectId, memberId, source, words, new Date(this.#now()).toISOString());
  }

  #rows(memberId: string): Array<{ text: string; source: BossWordsSource; at: string }> {
    this.#prune();
    return this.#db.prepare('SELECT text, source, at FROM boss_words WHERE member_id = ? ORDER BY at DESC, id DESC').all(memberId) as Array<{ text: string; source: BossWordsSource; at: string }>;
  }

  /** The boss's words to this member that contain the quote, newest first, or null (spaces and marks do not count). */
  find(memberId: string, quote: string): { text: string; source: BossWordsSource; at: string } | null {
    const wanted = plain(quote);
    if ([...wanted].length < MIN_QUOTE) return null;
    return this.#rows(memberId).find((row) => plain(row.text).includes(wanted)) ?? null;
  }

  /**
   * The one sentence the boss said to this member that the claim is most of (or that is most of the claim), newest
   * first, or null. Only that sentence is given back: it is all a lesson keeps of the boss's words.
   */
  sentenceFor(memberId: string, claim: string): { text: string; source: BossWordsSource; at: string } | null {
    for (const row of this.#rows(memberId)) {
      const sentence = sentences(row.text).find((one) => mostOf(claim, one));
      if (sentence) return { text: sentence, source: row.source, at: row.at };
    }
    return null;
  }
}

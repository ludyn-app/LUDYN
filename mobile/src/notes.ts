// The notebook's own logic, with nothing from React Native in it, so Node's test runner can check it
//.

/**
 * A note as this phone keeps it. The fields match PhoneNoteRecord in src/shared/phone.ts (phone.md 7.1: the same
 * format the computer takes, so nothing is converted once the phone is paired). "Only on this phone" is just how a note
 * looks before pairing, not another kind of record.
 */
export interface Note {
  id: string;
  text: string;
  /** ISO time it was first written here. */
  writtenAt: string;
  /** ISO time of the last change. */
  editedAt: string;
  /** The computer's text revision this text is based on: 0 until the note has reached the computer. */
  base: number;
  /**
   * Typed here: null. Shared in from another app: that app's display name, or "" when it is not known. Shown on the
   * card only; never put into shared text.
   */
  fromApp: string | null;
}

/** The first line is the title, the rest the body (ph.note.hint). */
export function titleAndBody(text: string): { title: string; body: string } {
  const trimmed = text.trim();
  const cut = trimmed.indexOf('\n');
  if (cut < 0) return { title: trimmed, body: '' };
  return { title: trimmed.slice(0, cut).trim(), body: trimmed.slice(cut + 1).trim() };
}

const two = (n: number): string => String(n).padStart(2, '0');

/** A local calendar day, for grouping. */
export function dayKey(at: Date): string {
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** 「M/D」. */
export function monthDay(at: Date): string {
  return `${at.getMonth() + 1}/${at.getDate()}`;
}

/** 24-hour 「HH:MM」. */
export function clock(at: Date): string {
  return `${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** Newest first. */
export function newestFirst<T extends Note>(notes: readonly T[]): T[] {
  return [...notes].sort((a, b) => Date.parse(b.writtenAt) - Date.parse(a.writtenAt) || b.id.localeCompare(a.id));
}

export type DayLabel = { kind: 'today' } | { kind: 'yesterday' } | { kind: 'date'; text: string };

export interface Section<T extends Note = Note> {
  key: string;
  label: DayLabel;
  notes: T[];
}

/**
 * The list on the home screen: today and yesterday, then, once 「更早的 n 張」 is pressed, the earlier notes in the
 * same list grouped by date with 「M/D」 headings. `earlier` is how many are still folded away.
 */
export function listSections<T extends Note>(notes: readonly T[], now: Date, showEarlier: boolean): { sections: Section<T>[]; earlier: number } {
  const today = dayKey(now);
  const yesterdayAt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterday = dayKey(yesterdayAt);
  const sections: Section<T>[] = [];
  let earlier = 0;
  for (const note of newestFirst(notes)) {
    const at = new Date(note.writtenAt);
    const key = dayKey(at);
    const recent = key === today || key === yesterday;
    if (!recent && !showEarlier) {
      earlier += 1;
      continue;
    }
    let section = sections.at(-1);
    if (!section || section.key !== key) {
      const label: DayLabel = key === today ? { kind: 'today' } : key === yesterday ? { kind: 'yesterday' } : { kind: 'date', text: monthDay(at) };
      section = { key, label, notes: [] };
      sections.push(section);
    }
    section.notes.push(note);
  }
  return { sections, earlier };
}

/** One note is shared as its whole text, the first line being the title. */
export function shareOne(note: Note): string {
  return note.text.trim();
}

/**
 * All notes: a heading line (ph.out.head), an empty line, then each note newest first as a 「M/D HH:MM」 line and its whole text,
 * with an empty line between notes. No stamps, labels, ids or source app.
 */
export function shareAll(notes: readonly Note[], heading: string): string {
  const parts = newestFirst(notes).map((note) => {
    const at = new Date(note.writtenAt);
    return `${monthDay(at)} ${clock(at)}\n${note.text.trim()}`;
  });
  return [heading, ...parts].join('\n\n');
}

/**
 * The note a share becomes. A browser sends the page's title as the subject and the link as the text; the title
 * then goes first, as the note's title line, unless the text already holds it. Cut to `max` characters, the most the
 * computer takes (PHONE_NOTE_TEXT_MAX), so a long share is still kept; `cut` says so (the sheet tells the user,
 * ph.share.cut). Empty text when there is nothing to keep.
 */
export function sharedText(text: string, subject: string, max: number): { text: string; cut: boolean } {
  const body = text.trim();
  const title = subject.trim();
  const whole = title !== '' && !body.includes(title) ? (body === '' ? title : `${title}\n${body}`) : body;
  const chars = [...whole];
  return chars.length > max ? { text: chars.slice(0, max).join('').trimEnd(), cut: true } : { text: whole, cut: false };
}

/** A share as it arrives from Android (modules/ludyn-android Shared). */
export interface Incoming {
  text: string;
  subject: string;
  fromApp: string;
}

/** A short fingerprint of a share (FNV-1a, 32 bits, over text, subject and source), so it can be told apart. */
export function shareKey(share: Incoming): string {
  let hash = 0x811c9dc5;
  for (const ch of `${share.text}\u0000${share.subject}\u0000${share.fromApp}`) {
    hash ^= ch.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** The same share within this long of the last one is Android handing it over again, not a new share. */
export const REPEAT_MS = 10_000;

export function isRepeat(last: { key: string; at: number } | null, key: string, now: number): boolean {
  return last !== null && last.key === key && now - last.at >= 0 && now - last.at < REPEAT_MS;
}

/**
 * Closing the share sheet (「好了」, back, a tap outside, or a second share arriving): the change to keep, if 「補一句」 has words.
 * Null when there is nothing to change.
 */
export function closeShare(open: { note: Note; added: string } | null): { id: string; text: string } | null {
  if (!open) return null;
  const text = withAddedLine(open.note.text, open.added);
  return text === open.note.text ? null : { id: open.note.id, text };
}

/** 「補一句」 goes after the note's text, on a line of its own. */
export function withAddedLine(text: string, added: string): string {
  const line = added.trim();
  return line === '' ? text : `${text}\n${line}`;
}

/** How many characters 「補一句」 may still take before the note reaches `max` (one goes to the line break). */
export function roomToAdd(text: string, max: number): number {
  return Math.max(0, max - [...text].length - 1);
}

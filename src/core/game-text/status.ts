import { createHash } from 'node:crypto';
import { sameText, type TextStatus } from '../../shared/game-text.ts';
import type { TextRecord } from './format.ts';

// Where a translation stands, worked out from the files each time and never kept: nobody marks a line "outdated".

const hash = (text: string, length: number) => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex').slice(0, length);

/** A translation's fingerprint in based-on (16 hexadecimal characters). */
export const fingerprint = (text: string): string => hash(text, 16);

/** What a reader saw of a line, sent back with a write: half for the source, half for the text (6 + 6). */
export const revOf = (source: string, text: string): string => hash(source, 6) + hash(text, 6);
/** Whether a rev was given for this source, whatever the text was. */
export const sawSource = (rev: string, source: string): boolean => rev.length === 12 && rev.startsWith(hash(source, 6));

export function statusOf(source: string, text: string, record: TextRecord | undefined): TextStatus {
  if (source === '') return 'blank';
  if (text === '') return 'missing';
  if (!record) return 'unconfirmed';
  if (sameText(record.from, source)) return 'done';
  return record.text === fingerprint(text) ? 'outdated' : 'unconfirmed';
}

/**
 * Before LUDYN changes a source or a translation: a translation changed outside is settled against the source as it
 * stands now. Same source as its record: the new text is recorded. Another source: nobody knows which one the writer
 * saw, so the record goes and the line stays "unconfirmed" even if the source comes back later. Returns whether
 * anything changed.
 */
export function settle(source: ReadonlyMap<string, string>, texts: ReadonlyMap<string, string>, records: Map<string, TextRecord>): boolean {
  let changed = false;
  for (const [key, record] of [...records]) {
    const text = texts.get(key) ?? '';
    const from = source.get(key);
    if (text === '' || from === undefined || record.text === fingerprint(text)) continue;
    if (sameText(record.from, from)) records.set(key, { from: record.from, text: fingerprint(text) });
    else records.delete(key);
    changed = true;
  }
  return changed;
}

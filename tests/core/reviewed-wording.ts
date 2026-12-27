import { readFileSync } from 'node:fs';
import path from 'node:path';
import { USER, USER_AT_START } from '../../src/shared/user-name.ts';

const list = readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'reviewed-wording.md'), 'utf8').replaceAll('\r\n', '\n');

/** One part of tests/fixtures/reviewed-wording.md, by its heading. */
export function reviewed(name: string): string {
  const at = list.indexOf(`\n## ${name}\n`);
  if (at < 0) throw new Error(`reviewed-wording.md has no "${name}"`);
  const next = list.indexOf('\n## ', at + 4);
  return list.slice(at + 1, next < 0 ? undefined : next + 1);
}

/** The cells of a part's rows, without the table's head. */
/** The record calls the user what LUDYN did when the words were reviewed; the source has its mark for the name there. */
export const asInSource = (words: string): string => words.replaceAll('老闆', USER).replace(/\bThe boss\b/g, USER_AT_START).replace(/\bthe boss\b/g, USER);
export const reviewedRows = (name: string): string[][] => rowsOfRecord(name).map((row) => row.map(asInSource));
/** The same as they stand in the record. */
export const rowsOfRecord = (name: string): string[][] =>
  reviewed(name)
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .slice(2)
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));

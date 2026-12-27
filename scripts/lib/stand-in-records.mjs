// The stand-in CLI (tests/fixtures/fake-cli.mjs) writes one record per start, <FAKECLI_RECORD>.<when>-<pid>.json;
// <when> is zero-padded, so the names sort in the order of the starts. The smoke scripts give FAKECLI_RECORD as
// started-<cli>.json and read the records through these.
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

/** Every record of starts given this FAKECLI_RECORD, oldest first. */
export function startRecords(record) {
  const folder = path.dirname(record);
  const prefix = `${path.basename(record)}.`;
  return readdirSync(folder)
    .filter((file) => file.startsWith(prefix) && file.endsWith('.json'))
    .sort()
    .map((file) => path.join(folder, file));
}

export const anyStart = (record) => startRecords(record).length > 0;

/** The latest start's record; throws when there was none (as reading the one file used to). */
export function latestStart(record) {
  const latest = startRecords(record).at(-1);
  if (!latest) throw new Error(`no start recorded as ${path.basename(record)}.<when>-<pid>.json`);
  return JSON.parse(readFileSync(latest, 'utf8'));
}

/** Forgets the starts so far (to wait for the next one). */
export function clearStarts(record) {
  for (const file of startRecords(record)) rmSync(file, { force: true });
}

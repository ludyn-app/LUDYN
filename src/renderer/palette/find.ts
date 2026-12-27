// The command palette's finding: where to go and what to do, by name only, never by contents.

export type PaletteKind = 'page' | 'member' | 'quest' | 'chapter' | 'lesson' | 'action';

export interface PaletteEntry {
  id: string;
  kind: PaletteKind;
  text: string;
  /** Which project, when more than one has it. */
  where?: string;
  run(): void;
}

/** The most shown in each of the two groups. */
export const PER_GROUP = 8;

const plain = (text: string) => text.normalize('NFKC').toLowerCase();

/** Entries whose name has every word written, those that begin with it first; nothing written: the first of each group. */
export function findEntries(entries: readonly PaletteEntry[], written: string): { go: PaletteEntry[]; act: PaletteEntry[] } {
  const words = plain(written).split(/\s+/).filter(Boolean);
  const whole = words.join(' ');
  const ranked = entries
    .map((entry, index) => ({ entry, index, name: plain(entry.text) }))
    .filter(({ name }) => words.every((word) => name.includes(word)))
    .sort((a, b) => Number(b.name.startsWith(whole)) - Number(a.name.startsWith(whole)) || a.index - b.index)
    .map(({ entry }) => entry);
  const isAction = (entry: PaletteEntry) => entry.kind === 'action';
  return { go: ranked.filter((entry) => !isAction(entry)).slice(0, PER_GROUP), act: ranked.filter(isAction).slice(0, PER_GROUP) };
}

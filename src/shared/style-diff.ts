// A style book's content and how two versions differ (art references, third version). Shared: core checks and
// compares drafts, the window compares taken versions (版本 → 看和上一版的差異) with the same rules.

export interface StyleColour {
  /** #RRGGBB, upper case. */
  hex: string;
  /** What the member calls it, e.g. 暖橘・光. */
  label: string;
}

export interface StyleItem {
  text: string;
  /** A reference on the board this item points at, or null. */
  refId: string | null;
}

export interface StyleTake {
  refId: string;
  text: string;
}

export interface StyleContent {
  colours: StyleColour[];
  keywords: string[];
  dos: StyleItem[];
  donts: StyleItem[];
  takes: StyleTake[];
}

export type Mark = 'same' | 'changed' | 'added' | 'removed';

export interface StyleDiff {
  colours: Array<{ hex: string; label: string; mark: Mark; was?: string }>;
  keywords: Array<{ text: string; mark: Mark }>;
  dos: Array<StyleItem & { mark: Mark }>;
  donts: Array<StyleItem & { mark: Mark }>;
  takes: Array<StyleTake & { mark: Mark; was?: string }>;
  counts: { changed: number; added: number; removed: number };
}

/**
 * How `next` differs from `before` (the version in effect). Colours line up by place: the same place with another
 * colour or name is changed (with what it was), extra places added, missing ones removed. Keywords and do / don't by
 * their words: new ones added, gone ones removed (shown after, struck). Takes by reference: another sentence is
 * changed. Without `before` (the first version) everything is "same" and nothing is counted (no marks on a first
 * version).
 */
export function diffContent(before: StyleContent | null, next: StyleContent): StyleDiff {
  const counts = { changed: 0, added: 0, removed: 0 };
  const count = (mark: Mark) => {
    if (mark !== 'same') counts[mark] += 1;
    return mark;
  };
  if (!before) {
    return {
      colours: next.colours.map((one) => ({ ...one, mark: 'same' })),
      keywords: next.keywords.map((text) => ({ text, mark: 'same' })),
      dos: next.dos.map((one) => ({ ...one, mark: 'same' })),
      donts: next.donts.map((one) => ({ ...one, mark: 'same' })),
      takes: next.takes.map((one) => ({ ...one, mark: 'same' })),
      counts,
    };
  }
  const colours: StyleDiff['colours'] = next.colours.map((one, index) => {
    const old = before.colours[index];
    if (!old) return { ...one, mark: count('added') };
    if (old.hex === one.hex && old.label === one.label) return { ...one, mark: 'same' };
    return { ...one, mark: count('changed'), was: old.hex === one.hex ? old.label : old.hex };
  });
  for (const old of before.colours.slice(next.colours.length)) colours.push({ ...old, mark: count('removed') });
  const byText = <T>(old: T[], now: T[], key: (one: T) => string): Array<T & { mark: Mark }> => {
    const had = new Set(old.map(key));
    const has = new Set(now.map(key));
    return [...now.map((one) => ({ ...one, mark: count(had.has(key(one)) ? 'same' : 'added') })), ...old.filter((one) => !has.has(key(one))).map((one) => ({ ...one, mark: count('removed') }))];
  };
  const keywords = byText(
    before.keywords.map((text) => ({ text })),
    next.keywords.map((text) => ({ text })),
    (one) => one.text,
  );
  const dos = byText(before.dos, next.dos, (one) => one.text);
  const donts = byText(before.donts, next.donts, (one) => one.text);
  const takes: StyleDiff['takes'] = next.takes.map((one) => {
    const old = before.takes.find((take) => take.refId === one.refId);
    if (!old) return { ...one, mark: count('added') };
    return old.text === one.text ? { ...one, mark: 'same' } : { ...one, mark: count('changed'), was: old.text };
  });
  for (const old of before.takes) if (!next.takes.some((take) => take.refId === old.refId)) takes.push({ ...old, mark: count('removed') });
  return { colours, keywords, dos, donts, takes, counts };
}

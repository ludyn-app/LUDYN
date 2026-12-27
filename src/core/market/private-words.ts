import { findSecret } from '../people/secrets.ts';

// What never goes outside in a game's title: a project's name, a teammate's name, this Windows account or
// computer, something shaped like a key, and anything longer than a title.

/** Longest title sent outside. */
export const TITLE_MAX = 80;
/** A project's name inside a longer title counts from this length; the same name always counts. */
export const PROJECT_NAME_PART = 6;

export interface PrivateNames {
  projects: readonly string[];
  /** Teammates, the Windows account, the computer. */
  people: readonly string[];
}

export type TitleProblem = 'empty' | 'too_long' | 'private_name' | 'secret_like';

const fold = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const isWordLetter = (char: string | undefined) => char !== undefined && /[\p{Script=Latin}\p{N}]/u.test(char);

/** The name stands in the text by itself: "ann" is in "by ann", not in "cannon". Chinese has no such edges. */
function standsIn(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const before = isWordLetter(name[0]) && isWordLetter(text[at - 1]);
    const after = isWordLetter(name.at(-1)) && isWordLetter(text[at + name.length]);
    if (!before && !after) return true;
  }
  return false;
}

/** Why this title is not sent, or null when it may be. */
export function titleProblem(title: string, names: PrivateNames): TitleProblem | null {
  if (title.trim() === '') return 'empty';
  // eslint-disable-next-line no-control-regex
  if (title.length > TITLE_MAX || /[\u0000-\u001f\u007f\u2028\u2029]/.test(title.trim())) return 'too_long';
  if (findSecret(title) !== null) return 'secret_like';
  const text = fold(title);
  for (const raw of names.projects) {
    const name = fold(raw);
    if (name !== '' && (text === name || ([...name].length >= PROJECT_NAME_PART && text.includes(name)))) return 'private_name';
  }
  for (const raw of names.people) {
    const name = fold(raw);
    if ([...name].length >= 2 && standsIn(text, name)) return 'private_name';
  }
  return null;
}

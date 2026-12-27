import { unprocessable } from '../errors.ts';

// A style book's content and how two versions differ (art references, third version). Pure: no database, no
// files.

export type { StyleColour, StyleItem, StyleTake, StyleContent, Mark, StyleDiff } from '../../shared/style-diff.ts';
export { diffContent } from '../../shared/style-diff.ts';
import type { StyleContent, StyleItem } from '../../shared/style-diff.ts';

export const LIMITS = { colours: 12, keywords: 24, keyword: 24, items: 12, item: 200, label: 40, take: 200 } as const;

const HEX = /^#?([0-9a-fA-F]{6})$/;

const words = (value: unknown, max: number, what: string): string => {
  if (typeof value !== 'string' || value.trim() === '' || value.trim().length > max) throw unprocessable('invalid_style_book', `${what} must be 1 to ${max} characters.`);
  return value.trim();
};

/**
 * Checks a member's draft: shapes, counts and lengths, and that every reference named is one the member was given
 * (the direction's references not marked as no AI use). Returns it cleaned (trimmed, colours upper case).
 */
export function checkContent(input: Record<string, unknown>, given: ReadonlySet<string>): StyleContent {
  const list = (value: unknown, min: number, max: number, what: string): unknown[] => {
    const items = value === undefined ? [] : value;
    if (!Array.isArray(items) || items.length < min || items.length > max) throw unprocessable('invalid_style_book', `${what} must be a list of ${min} to ${max}.`);
    return items;
  };
  const ref = (value: unknown, what: string): string => {
    if (typeof value !== 'string' || !given.has(value)) throw unprocessable('invalid_style_book', `${what}: "${String(value)}" is not one of the references you were given.`);
    return value;
  };
  const colours = list(input['colours'], 1, LIMITS.colours, 'colours').map((one, index) => {
    const entry = (one ?? {}) as Record<string, unknown>;
    const match = typeof entry['hex'] === 'string' ? HEX.exec(entry['hex'].trim()) : null;
    if (!match) throw unprocessable('invalid_style_book', `colours[${index}].hex must be a colour like #E39A3F.`);
    return { hex: `#${match[1]!.toUpperCase()}`, label: words(entry['label'], LIMITS.label, `colours[${index}].label`) };
  });
  const keywords = list(input['keywords'], 1, LIMITS.keywords, 'keywords').map((one, index) => words(one, LIMITS.keyword, `keywords[${index}]`));
  if (new Set(keywords).size !== keywords.length) throw unprocessable('invalid_style_book', 'keywords must not repeat.');
  const items = (value: unknown, what: string): StyleItem[] =>
    list(value, 0, LIMITS.items, what).map((one, index) => {
      const entry = (typeof one === 'string' ? { text: one } : (one ?? {})) as Record<string, unknown>;
      const refId = entry['ref'] === undefined || entry['ref'] === null || entry['ref'] === '' ? null : ref(entry['ref'], `${what}[${index}].ref`);
      return { text: words(entry['text'], LIMITS.item, `${what}[${index}].text`), refId };
    });
  const dos = items(input['do'], 'do');
  const donts = items(input['dont'], 'dont');
  const takes = list(input['takes'], 0, given.size, 'takes').map((one, index) => {
    const entry = (one ?? {}) as Record<string, unknown>;
    return { refId: ref(entry['ref'], `takes[${index}].ref`), text: words(entry['text'], LIMITS.take, `takes[${index}].text`) };
  });
  if (new Set(takes.map((one) => one.refId)).size !== takes.length) throw unprocessable('invalid_style_book', 'takes name each reference once.');
  return { colours, keywords, dos, donts, takes };
}


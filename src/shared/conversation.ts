// The conversation page and what the member has on hand. What core answers, and the sums the window shows; nothing here
// touches the screen. The estimate is LUDYN's own, from the length of what was written down: the total is always the
// CLI's number, and what the estimate cannot explain is said to be unseen, never shared out.
import type { MessageImage, SheetItem } from './api-types.ts';

interface Entry {
  id: string;
  turnId: string;
  /** Which round of the list it belongs to, counted from 1. */
  round: number;
  at: string;
}
/** A picture LUDYN put under a message: the window gets it with ApiClient.imageUrl. */
export type TalkPicture = MessageImage;
export type TalkEntry =
  | (Entry & { kind: 'said'; who: 'user' | 'member' | 'ludyn'; text: string; pictures?: TalkPicture[]; /** The CLI kept only part of it. */ cut?: boolean })
  | (Entry & { kind: 'quest'; questId: string; title: string; about: string })
  | (Entry & { kind: 'brief'; text: string })
  /** What was done between two things said; the steps and failures of one round add up to the round's own (Worksheet). */
  | (Entry & { kind: 'did'; steps: number; changed: number; failed: number })
  /** A slip that was answered: one line where it was. */
  | (Entry & { kind: 'ruling'; item: SheetItem })
  /** A round nothing tells of (an older conversation the CLI has cleared). */
  | (Entry & { kind: 'unread' });

export interface Conversation {
  /** terminal: nothing to read; the window says so and shows the way to the terminal. */
  source: 'read' | 'terminal';
  entries: TalkEntry[];
  /** How many rounds there are before the first one given here. */
  earlier: number;
}
/** How many rounds come at once. */
export const TALK_ROUNDS = 50;

export const HAND_KINDS = ['mine', 'member', 'file', 'output', 'tool', 'brief', 'summary'] as const;
export type HandKind = (typeof HAND_KINDS)[number];

/** One thing in the member's context, in the order it was put in. */
export interface HandItem {
  id: string;
  turnId: string;
  round: number;
  kind: HandKind;
  /** The file, the command, the tool, or the first words. */
  name: string;
  /** LUDYN's estimate. */
  tokens: number;
  /** From before the last time the CLI compacted: no longer in the context. */
  gone: boolean;
  /** Where it was said, for what is in the conversation; null for what is on the work page. */
  entryId: string | null;
}
export interface HandView {
  /** Why there is nothing to show: the CLI's record cannot be read, or the member has not started. */
  unread: 'terminal' | 'not-started' | null;
  usedPercent: number | null;
  usedTokens: number | null;
  windowTokens: number | null;
  /** It was compacted, and the summary cannot be read: it is part of what cannot be seen. */
  summaryUnread: boolean;
  items: HandItem[];
}

/** One token per Chinese, Japanese or Korean character, one per four of anything else. */
export function estimateTokens(text: string): number {
  const wide = text.match(/[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/g)?.length ?? 0;
  return Math.ceil(wide + (text.length - wide) / 4);
}

export interface HandFit {
  /** The size to show for each, by id. */
  sizes: ReadonlyMap<string, number>;
  /** What the estimates do not explain; null when the CLI gave no total. */
  unseen: number | null;
  /** The estimates came to more than the total and were brought down to it. */
  scaled: boolean;
}
/** The sizes of what is still in, and the unseen part, always add up to the total. What was compacted away counts nowhere. */
export function fitToTotal(items: readonly HandItem[], total: number | null): HandFit {
  const sizes = new Map(items.map((one) => [one.id, one.tokens]));
  if (total === null) return { sizes, unseen: null, scaled: false };
  const live = items.filter((one) => !one.gone);
  const all = live.reduce((sum, one) => sum + one.tokens, 0);
  if (all <= total) return { sizes, unseen: total - all, scaled: false };
  let left = total;
  for (const one of live) {
    const size = Math.floor((one.tokens * total) / all);
    sizes.set(one.id, size);
    left -= size;
  }
  // Rounding down leaves a few over: they go to the largest, so the sizes still add up.
  const most = live.reduce((a, b) => (b.tokens > a.tokens ? b : a));
  sizes.set(most.id, sizes.get(most.id)! + left);
  return { sizes, unseen: 0, scaled: true };
}

/** A single thing over this share of the window is a big one; what was compacted away is not. */
export const BIG_SHARE = 0.05;
export const isBig = (item: HandItem, size: number, window: number | null): boolean => !item.gone && window !== null && size > window * BIG_SHARE;

/** What was said is found in the conversation; what was read, run or used, on the work page. */
export const saidInTalk = (kind: HandKind): boolean => kind === 'mine' || kind === 'member' || kind === 'brief';

export interface HandAsk {
  kinds: ReadonlySet<HandKind>;
  words: string;
  /** The ones whose text has the words, as core found them; null while it looks. The names are searched here. */
  found: ReadonlySet<string> | null;
}
export function matches(item: HandItem, ask: HandAsk): boolean {
  const words = ask.words.trim().toLowerCase();
  return (ask.kinds.size === 0 || ask.kinds.has(item.kind)) && (words === '' || item.name.toLowerCase().includes(words) || ask.found?.has(item.id) === true);
}

/** The stack with its dividers: the rounds in order, and in each what it put in. */
export function handRounds(items: readonly HandItem[]): Array<{ turnId: string; number: number; items: HandItem[] }> {
  const rounds: Array<{ turnId: string; number: number; items: HandItem[] }> = [];
  for (const item of items) {
    const last = rounds.at(-1);
    if (last?.turnId === item.turnId) last.items.push(item);
    else rounds.push({ turnId: item.turnId, number: item.round, items: [item] });
  }
  return rounds;
}

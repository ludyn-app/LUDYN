import { useSyncExternalStore } from 'react';
import type { Expression } from './heads.tsx';

// The development build's expression switch: a default member's head can be made to show one expression everywhere it
// is drawn, to look at every expression in the real places without making a member do anything. Only the picture
// changes: the sentence, the stamp and the state behind them stay the member's own. A formal build has no switch:
// __LUDYN_DEV_SWITCHES__ is false there, so nothing here is ever set and the panel is not built.

declare const __LUDYN_DEV_SWITCHES__: boolean;
export const HEAD_TEST_AVAILABLE: boolean = __LUDYN_DEV_SWITCHES__;

let forced: Readonly<Record<string, Expression>> = {};
const listeners = new Set<() => void>();

/** The expression a head is held at by the switch, if any. */
export const forcedExpression = (avatar: string | undefined): Expression | undefined => (HEAD_TEST_AVAILABLE && avatar ? forced[avatar] : undefined);

/** Holds one head (or, with null, lets it follow its member again). */
export function forceExpression(avatar: string, expression: Expression | null): void {
  if (!HEAD_TEST_AVAILABLE) return;
  const next = { ...forced };
  if (expression) next[avatar] = expression;
  else delete next[avatar];
  forced = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const read = () => forced;

/** Re-draws a face when the switch changes. */
export const useForcedExpressions = (): Readonly<Record<string, Expression>> => useSyncExternalStore(subscribe, read, read);

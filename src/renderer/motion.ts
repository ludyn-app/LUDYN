import { useEffect, useRef, useState } from 'react';

// Reward motion: a stamp lands when a state changes, with a small thud of the screen. Off when the user
// turns "motion" off in the settings, or the system asks for reduced motion; then only fading is left (the
// CSS in look.css does that part).

export const motionOff = () =>
  document.documentElement.dataset['motion'] === 'off' || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);

/** A small thud of the whole screen, as a stamp lands. */
export function thud(): void {
  if (motionOff()) return;
  const root = document.documentElement;
  root.dataset['thud'] = 'on';
  window.setTimeout(() => delete root.dataset['thud'], 240);
}

/**
 * True for a moment after `value` changes (not when it first appears), so a stamp lands only when a state
 * really changes, not every time a page opens. `withThud` also shakes the screen.
 */
export function useFresh(value: string | number | null, withThud = true): boolean {
  const previous = useRef(value);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (previous.current === value) return;
    previous.current = value;
    if (value === null || value === 0) return;
    setFresh(true);
    if (withThud) thud();
    const timer = window.setTimeout(() => setFresh(false), 700);
    return () => window.clearTimeout(timer);
  }, [value, withThud]);
  return fresh;
}

/** Ids seen before: anything not in it is new on screen (a new card pops in). */
export function useNewIds(ids: string[]): Set<string> {
  const seen = useRef<Set<string> | null>(null);
  const fresh = new Set(seen.current ? ids.filter((id) => !seen.current!.has(id)) : []);
  useEffect(() => {
    seen.current = new Set(ids);
  });
  return fresh;
}

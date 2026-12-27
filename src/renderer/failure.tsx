import { useState, useSyncExternalStore } from 'react';
import { ApiCallError, PutOff } from './api.ts';
import { hasMessage, t } from './i18n.ts';

// What the window says when something went wrong (the common rule): never a code, an id or a program's own words in the
// sentence. What has no sentence of its own gets one general sentence, and the words behind it wait in a line that
// opens (FailureDetails), so they can still be read and passed on.

/** An error whose message is already a sentence for the user, in the window's language. */
export class SaidError extends Error {}

/** How many are kept to look at; the oldest goes first. */
const KEPT = 5;
interface Kept {
  id: number;
  at: Date;
  text: string;
}
let kept: Kept[] = [];
let next = 1;
const listeners = new Set<() => void>();
const set = (list: Kept[]) => {
  kept = list;
  for (const listener of listeners) listener();
};

/** Keeps the words behind a general sentence. Safe while drawing: the line is told afterwards. */
export function keepFailure(text: string): void {
  queueMicrotask(() => {
    // The same one again (a page drawn twice, or the button pressed again) stays one.
    if (kept.at(-1)?.text === text) return;
    set([...kept, { id: next++, at: new Date(), text }].slice(-KEPT));
  });
}

const shown: Array<{ code: string; at: number }> = [];
/** The codes of what went wrong in the last `ms`, for a fix note (codes only, never the sentence's details). */
export const recentFailures = (ms: number): string[] => [...new Set(shown.filter((one) => Date.now() - one.at <= ms).map((one) => one.code))];

/** The sentence for a code of the core; without one, the general sentence, the code kept for the details. */
export function codeText(code: string, details?: Record<string, string | number>, words?: string): string {
  shown.push({ code, at: Date.now() });
  if (shown.length > 50) shown.shift();
  const key = `fail.${code}`;
  if (hasMessage(key)) return t(key, details);
  keepFailure(words ? `${code}: ${words}` : code);
  return t('fail.other');
}

/** The sentence to show for something that went wrong. */
export function failureText(error: unknown): string {
  // The user put it off themselves: nothing went wrong, and nothing is kept.
  if (error instanceof PutOff) return '';
  if (error instanceof SaidError) return error.message;
  if (error instanceof ApiCallError) return codeText(error.code, error.details, error.message);
  keepFailure(error instanceof Error ? error.message : String(error));
  return t('fail.other');
}

/** The line under the top bar with what is kept, folded; nothing while there is nothing. */
export function FailureDetails() {
  const list = useSyncExternalStore(
    (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    () => kept,
  );
  const [open, setOpen] = useState(false);
  if (list.length === 0) return null;
  return (
    <div className="failure-details" data-testid="failure-details">
      <button type="button" className="failure-details__open" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="failure-details-open">
        {t('name.failure.details')}
      </button>
      <button type="button" className="failure-details__open" onClick={() => (setOpen(false), set([]))} data-testid="failure-details-close">
        {t('do.dismiss')}
      </button>
      {open && (
        <ul className="failure-details__list">
          {list.map((one) => (
            <li key={one.id}>
              {one.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}　<code>{one.text}</code>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

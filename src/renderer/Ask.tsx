import { useEffect, useRef, useState } from 'react';
import { t } from './i18n.ts';
import { useCoversPlay } from './play-cover.ts';
import './ask.css';

/**
 * LUDYN's own "are you sure?" card, in place of the system's confirm box. One card at a time, the others wait; ask()
 * answers true only on the yes button. The text's first paragraph is the question, what follows a blank line is the small
 * print under it.
 */
export interface AskOptions {
  /** The yes button's words: what happens when it is pressed. */
  yes: string;
  /** Something is removed, cut off or cannot be undone: the card is red and the keyboard starts on cancel. */
  danger?: boolean;
}

interface Waiting extends AskOptions {
  text: string;
  done(answer: boolean): void;
}

let show: ((one: Waiting | null) => void) | null = null;
const queue: Waiting[] = [];

export function ask(text: string, options: AskOptions): Promise<boolean> {
  return new Promise((done) => {
    queue.push({ ...options, text, done });
    if (queue.length === 1) show?.(queue[0]!);
  });
}

/** Asks, and does it only on a yes. */
export function askFirst(text: string, options: AskOptions, act: () => unknown): void {
  void ask(text, options).then((yes) => {
    if (yes) act();
  });
}

function answer(value: boolean): void {
  queue.shift()?.done(value);
  show?.(queue[0] ?? null);
}

/** Where the card is drawn: once, beside the app, over everything in it. */
export function AskHost() {
  const [one, setOne] = useState<Waiting | null>(null);
  const card = useRef<HTMLDivElement>(null);
  useCoversPlay(one !== null);
  useEffect(() => {
    show = setOne;
    if (queue[0]) setOne(queue[0]);
    return () => {
      show = null;
    };
  }, []);
  useEffect(() => {
    if (!one) return;
    const back = document.activeElement as HTMLElement | null;
    card.current?.querySelector<HTMLButtonElement>(one.danger ? '[data-ask="no"]' : '[data-ask="yes"]')?.focus();
    // Before anything else hears the key: Escape closes this card, not the dialog under it.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        answer(false);
      } else if (event.key === 'Tab') {
        const buttons = [...(card.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        event.preventDefault();
        buttons[(at + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      back?.focus?.();
    };
  }, [one]);
  if (!one) return null;
  const [question, ...rest] = one.text.split(/\n\s*\n/);
  const small = rest.join('\n\n').trim();
  return (
    <div className="askveil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && answer(false)}>
      <div ref={card} className="ask" data-danger={one.danger || undefined} role="alertdialog" aria-modal="true" aria-labelledby="ask-q" aria-describedby={small ? 'ask-small' : undefined} data-testid="ask">
        <span className="ask__tag" aria-hidden="true">
          <span className="ask__mark">!</span>
          {t('name.ask.tag')}
        </span>
        <p className="ask__q" id="ask-q">
          {question}
        </p>
        {small && (
          <p className="ask__small" id="ask-small">
            {small}
          </p>
        )}
        <div className="ask__end">
          <button type="button" className="button ask__no" data-ask="no" data-testid="ask-no" onClick={() => answer(false)}>
            {t('do.cancel')}
          </button>
          <button type="button" className="ask__yes" data-ask="yes" data-testid="ask-yes" onClick={() => answer(true)}>
            {one.yes}
          </button>
        </div>
      </div>
    </div>
  );
}

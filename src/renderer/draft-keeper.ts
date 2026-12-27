/**
 * What the message box saves when it goes away (the draft is there again after switching members or restarting
 * LUDYN). Kept apart from the component so the order of events can be tested without a screen.
 *
 * The box reads the member's draft from core once. Until that answer is in, nothing is saved (the box would store
 * its initial empty text over the draft). The answer arrives in a promise callback; the text it brings is shown by
 * the next render. The box can be taken away in between (four panes side by side: the shared box changes member as
 * the keyboard moves), so the draft that arrived is what the unmount save stores, not the empty text of the last
 * render (the draft lost after a restart).
 */
export class DraftKeeper<T> {
  #loaded = false;
  #latest: T;

  constructor(initial: T) {
    this.#latest = initial;
  }

  /** Core's answer has arrived: from now on the box saves. */
  get loaded(): boolean {
    return this.#loaded;
  }

  /** What the box holds now: the last render's, or the draft that arrived after it. */
  get latest(): T {
    return this.#latest;
  }

  /** Every render: what the box shows. */
  rendered(state: T): void {
    this.#latest = state;
  }

  /** Core's draft arrived (before the render that shows it). */
  arrived(draft: T): void {
    this.#latest = draft;
    this.#loaded = true;
  }

  /** The box goes away: what to save, or null when core's draft never arrived. */
  onUnmount(): T | null {
    return this.#loaded ? this.#latest : null;
  }
}

/** The saved draft arrives where something has been typed or added already: nothing is lost, the draft comes first. */
export function joinDraft<I>(saved: { text: string; images: I[]; waiting: boolean }, typed: { text: string; images: I[] }): { text: string; images: I[]; waiting: boolean } {
  const text = saved.text !== '' && typed.text !== '' ? `${saved.text}\n${typed.text}` : saved.text + typed.text;
  return { text, images: [...saved.images, ...typed.images], waiting: saved.waiting };
}

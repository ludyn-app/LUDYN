// Where the user was typing before My Desk covered it: the box or the terminal that had the keyboard. It gets the
// keyboard back when the desk is left; before, what was typed next went nowhere.

const FIELD = 'input, textarea, [contenteditable="true"]';

/** The last field of the page that had the keyboard, also once the rail's button was pressed straight from it. */
let last: HTMLElement | null = null;
let covered: HTMLElement | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener(
    'focusin',
    (event) => {
      const on = event.target as HTMLElement;
      if (on.closest('.shell__main')) last = on.matches(FIELD) ? on : null;
      else if (!on.closest('.rail')) last = null;
    },
    true,
  );
}

/** As the desk opens, before what it covers loses the keyboard. */
export function keepTypingPlace(): void {
  covered = last?.isConnected ? last : null;
}

/** The field under the desk, while there is one. */
export const typingPlace = (): HTMLElement | null => (covered?.isConnected ? covered : null);

/**
 * As the desk is left. Only when nothing else took the keyboard (the button the desk was opened with does not count),
 * and once the page is drawn without the desk.
 */
export function backToTyping(): void {
  const to = typingPlace();
  covered = null;
  requestAnimationFrame(() => {
    const on = document.activeElement;
    if (to?.isConnected && (on === null || on === document.body || on.matches('[data-testid="open-desk"]'))) to.focus({ preventScroll: true });
  });
}

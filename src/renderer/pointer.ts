import { useEffect, useState } from 'react';

// Nothing under the pointer moves between press and release because of LUDYN's own layout. A layout change that
// follows a press (giving a pane the keyboard unfolds its message box) waits for the release.

let pressed = false;
const waiting = new Set<() => void>();

function release(): void {
  if (!pressed) return;
  pressed = false;
  for (const run of [...waiting]) run();
  waiting.clear();
}

if (typeof window !== 'undefined') {
  // Capture, so a press that a pane handles in its own capture phase is already counted when the pane reacts to it.
  window.addEventListener('pointerdown', (event) => {
    if (event.button === 0) pressed = true;
  }, true);
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
  // Released outside the window, or the window lost the focus mid-press: the next sign that no button is held counts.
  window.addEventListener('blur', release);
  window.addEventListener('pointermove', (event) => {
    if (pressed && event.buttons === 0) release();
  }, true);
}

/** Whether the main mouse button is held down right now. */
export const pointerPressed = () => pressed;

/** Runs `then` once the main mouse button is released; at once if it is not held. Returns a cancel function. */
export function afterRelease(then: () => void): () => void {
  if (!pressed) {
    then();
    return () => {};
  }
  waiting.add(then);
  return () => waiting.delete(then);
}

/**
 * The value to lay things out by: it follows `value`, but a change that happens while the mouse button is held takes
 * effect when it is released. A change made with the keyboard (no button held) takes effect at once.
 */
export function useSettledAfterRelease<T>(value: T): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (Object.is(value, settled)) return;
    return afterRelease(() => setSettled(value));
  }, [value, settled]);
  return Object.is(value, settled) || !pressed ? value : settled;
}

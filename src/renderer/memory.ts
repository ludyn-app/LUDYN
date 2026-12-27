// Small things this window remembers between runs (which tool was used last, whether the
// first-time hint has been read). They live in the browser engine's storage inside the profile
// folder. Losing them costs nothing, so every access may fail quietly.

const PREFIX = 'ludyn.';

export function recall(key: string): string | null {
  try {
    return window.localStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

export function remember(key: string, value: string): void {
  try {
    window.localStorage.setItem(PREFIX + key, value);
  } catch {
    // Nothing depends on it.
  }
}

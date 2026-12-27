import { useEffect, useSyncExternalStore } from 'react';

// The play window's page is a native view that lies over LUDYN's screen; nothing LUDYN draws can go over it. While
// any dialog, menu or other layer is open, the play window is paused (the view hidden, the page still running). Each
// such layer says so here while it is open; the play window page listens.

let open = 0;
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

/** While `active`, this layer covers the play window. */
export function useCoversPlay(active = true): void {
  useEffect(() => {
    if (!active) return;
    open += 1;
    tell();
    return () => {
      open -= 1;
      tell();
    };
  }, [active]);
}

/** Whether some layer covers the play window now. */
export function usePlayCovered(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open > 0,
  );
}

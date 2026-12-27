import { useSyncExternalStore } from 'react';

// The one way to hand something over: whoever wants to assign asks here, and the panel beside the page (AssignPanel.tsx)
// opens with what is already known filled in.

export interface AssignAsk {
  projectId: string;
  /** Where it was opened: said in the panel's head. */
  from: 'member' | 'roster' | 'board' | 'drag' | 'log' | 'numbers';
  memberId?: string;
  /** A card of the work board. */
  workId?: string;
  /** Words to start from, for the user to change. */
  initial?: { title: string; text: string };
  onSent?(): void;
}
interface Open {
  ask: AssignAsk;
  /** The card picked in the panel now: the board marks it. */
  workId: string | null;
  /** The keyboard goes back here. */
  opener: Element | null;
}

let open: Open | null = null;
const listeners = new Set<() => void>();
const set = (next: Open | null) => {
  open = next;
  for (const listener of listeners) listener();
};
const listen = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Opens the panel; open already, what is given now takes the place of what was there, and the rest stays. */
export function openAssign(ask: AssignAsk): void {
  set({ ask, workId: ask.workId ?? null, opener: open?.opener ?? document.activeElement });
}
export function closeAssign(): void {
  const opener = open?.opener;
  if (!open) return;
  set(null);
  if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
}
export function pickAssignWork(workId: string | null): void {
  if (open && open.workId !== workId) set({ ...open, workId });
}
export const useAssignAsk = (): AssignAsk | null => useSyncExternalStore(listen, () => open?.ask ?? null);
export const useAssignWork = (): string | null => useSyncExternalStore(listen, () => open?.workId ?? null);

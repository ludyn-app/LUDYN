// The play window's address box and the tab shown (PlayPage): when the box follows the tab's address, and when it keeps
// what the boss is typing. The boss types for one tab (typingFor); a page report of that same tab must not wipe it (a
// new tab reports about:blank a moment after it opens). Any other tab shown, the box follows that tab and the typing
// ends, so coming back to the first tab shows its own address again (type in A, show B, show A again). Called where the
// box is synced, with the value read at that moment (a ref), so typing right after a tab is shown is kept even when the
// sync for that tab runs a moment later (smoke-art-pin's case).

import { shownAddress } from '../shared/play-places.ts';

export interface AddressSync {
  /** Whether the box takes the shown tab's address now. */
  follow: boolean;
  /** Who is being typed for after this. */
  typingFor: string | null;
}

export function syncAddress(typingFor: string | null, shownId: string | null): AddressSync {
  if (typingFor !== null && typingFor === shownId) return { follow: false, typingFor };
  return { follow: true, typingFor: null };
}

/** What the box shows for a page's address: a blank page has none, a page of the project its path in the folder. */
export const addressShown = (url: string | undefined): string => (url === undefined || url === 'about:blank' ? '' : shownAddress(url));

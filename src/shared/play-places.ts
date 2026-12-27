// Addresses in the play window that core, main and the screen all have to read the same way.

/**
 * The scheme of the project's own pages: ludyn-play://<place>/<path in that folder>. A place is one folder: the
 * project's, or the folder of one quest's own branch. Each is an origin of its own, so they share no storage.
 */
export const OWN_PAGE_SCHEME = 'ludyn-play';

/** The place's name in an address: the project's folder, or the branch folder of one of its quests. */
export const ownPlace = (projectId: string, questId?: string): string => (questId === undefined ? projectId : `${projectId}--${questId}`).toLowerCase();

const read = (address: string): URL | null => {
  try {
    return new URL(address);
  } catch {
    return null;
  }
};

/** localhost, *.localhost, 127.0.0.0/8 and [::1]. A LAN address is not local. */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) && host.split('.').every((part) => Number(part) <= 255);
}

/** The place of one of the project's own pages, or null for any other address. */
export function ownPlaceOf(address: string): string | null {
  const url = read(address);
  return url?.protocol === `${OWN_PAGE_SCHEME}:` ? url.host.toLowerCase() : null;
}

/**
 * Whether members may operate a page here while no screen shows it: the project's own pages and local addresses. On any
 * other site the user is to see what is done there.
 */
export function mayWorkUnseen(address: string): boolean {
  const url = read(address);
  if (!url) return false;
  if (url.protocol === `${OWN_PAGE_SCHEME}:`) return true;
  return (url.protocol === 'http:' || url.protocol === 'https:') && isLocalHost(url.hostname);
}

/** An address without its query and fragment. The scheme and host are kept as written: `origin` is "null" for LUDYN's own scheme. */
export function withoutQuery(address: string): string {
  const url = read(address);
  return url === null || url.host === '' ? address : `${url.protocol}//${url.host}${url.pathname}`;
}

/** How an address is shown to the user: one of the project's own pages by its path in the folder. */
export function shownAddress(address: string): string {
  if (ownPlaceOf(address) === null) return address;
  const url = new URL(address);
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Not readable as text: as it is written.
  }
  return `${path.replace(/^\/+/, '') || 'index.html'}${url.search}${url.hash}`;
}

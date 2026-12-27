import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OWN_PAGE_SCHEME } from '../../shared/play-places.ts';
import { suspiciousPath } from '../worksheet/heavy.ts';

// The project's own pages in the play window. A page asks for ludyn-play://<place>/<path>; what it gets is a file of
// that place's folder, looked up by its real place on the disk, or nothing. A page therefore reaches no other file of
// this computer, and not the project's git folder or its .env files either: a page may send what it reads anywhere.

/** One folder members may open pages from, and its name in an address. */
export interface OwnFolder {
  place: string;
  folder: string;
}

export type OwnFile = { file: string } | { refused: 'missing' | 'outside' | 'kept' };

const within = (folder: string, inner: string): boolean => {
  const relative = path.relative(folder, inner);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/** Never served: git's own folder (a file of that name in a branch folder) and .env, .env.local, … at any depth. */
const kept = (relative: string): boolean => relative.split(/[\\/]/).some((part) => part.toLowerCase() === '.git' || /^\.env/i.test(part));

/**
 * The file an address's path means. The path is refused when Windows could read it as another file (a stream after ":",
 * a dot or space at the end, a short name with "~1", a device), before the disk is asked; then the real place decides,
 * so links and junctions out of the folder do not count. A folder means its index.html.
 */
export function ownFile(folder: string, pathname: string): OwnFile {
  let relative: string;
  try {
    relative = pathname.split('/').map((part) => decodeURIComponent(part)).filter((part) => part !== '').join('/');
  } catch {
    return { refused: 'missing' };
  }
  if (relative.includes('\\') || suspiciousPath(relative) || relative.split('/').includes('..')) return { refused: 'outside' };
  if (kept(relative)) return { refused: 'kept' };
  let root: string;
  let real: string;
  try {
    root = realpathSync.native(folder);
    real = realpathSync.native(path.join(root, relative));
    if (within(root, real) && statSync(real).isDirectory()) real = realpathSync.native(path.join(real, 'index.html'));
    if (!statSync(real).isFile()) return { refused: 'missing' };
  } catch {
    return { refused: 'missing' };
  }
  if (!within(root, real)) return { refused: 'outside' };
  return kept(path.relative(root, real)) ? { refused: 'kept' } : { file: real };
}

/** The address of a file in a place. */
export const ownAddress = (place: string, relative: string): string =>
  `${OWN_PAGE_SCHEME}://${place}/${relative.split(/[\\/]/).filter((part) => part !== '').map(encodeURIComponent).join('/')}`;

/**
 * What someone wrote for play_open, as an address: a path in the folder ("index.html", "levels/1.html?hard=1"), a whole
 * path or a file: address inside one of the folders. Anything with another scheme comes back as it was written. Null: a
 * path that names no file there.
 */
export function asAddress(written: string, folders: readonly OwnFolder[], place: string): string | null {
  const whole = /^[a-z]:[\\/]/i.test(written) ? written : /^file:/i.test(written) ? pathOf(written) : null;
  if (whole !== null) {
    if (suspiciousPath(whole)) return written;
    for (const one of folders) {
      try {
        const root = realpathSync.native(one.folder);
        const real = realpathSync.native(whole);
        if (within(root, real)) return ownAddress(one.place, path.relative(root, real)) + rest(written);
      } catch {
        // Not there, or not in this one.
      }
    }
    return written;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(written)) return written;
  const folder = folders.find((one) => one.place === place)?.folder;
  const tail = /[?#].*$/s.exec(written)?.[0] ?? '';
  const relative = path.posix.normalize(written.slice(0, written.length - tail.length).replaceAll('\\', '/')).replace(/^\/+/, '');
  if (folder === undefined || !('file' in ownFile(folder, relative === '.' ? '' : relative.split('/').map(encodeURIComponent).join('/')))) return null;
  return ownAddress(place, relative === '.' ? '' : relative) + tail;
}

const pathOf = (address: string): string | null => {
  try {
    return fileURLToPath(address);
  } catch {
    return null;
  }
};
/** The query and fragment of a file: address (a whole path has none). */
const rest = (written: string): string => {
  if (!/^file:/i.test(written)) return '';
  const url = new URL(written);
  return url.search + url.hash;
};

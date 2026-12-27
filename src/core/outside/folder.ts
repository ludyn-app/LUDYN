import { realpathSync } from 'node:fs';
import path from 'node:path';

// Which folder the member outside every project may work in: never a project's, and never one whose files decide how
// the CLI or LUDYN runs. Compared by real path, so a link, a junction or a short (8.3) name counts as where it leads.

export type FolderProblem = 'network' | 'drive_root' | 'home' | 'cli_settings' | 'ludyn_data' | 'app_data' | 'settings_folder' | 'documents' | 'project';

/** The real path of a folder that may not be there yet: of its nearest existing parent, with the rest put back on. */
export function realFolder(folder: string): string {
  let at = path.resolve(folder);
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync.native(at), ...rest);
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return path.resolve(folder);
      rest.unshift(path.basename(at));
      at = parent;
    }
  }
}

const key = (folder: string) => realFolder(folder).toLowerCase().replace(/[\\/]+$/, '');
const within = (inner: string, outer: string) => inner === outer || inner.startsWith(outer + path.sep);

export interface FolderPlaces {
  projectFolders: readonly string[];
  home: string;
  /** The folders Claude Code keeps its settings and conversations in. */
  cliSettings: readonly string[];
  ludynHome: string;
  /** Where the user keeps documents, when Windows says it is somewhere else. */
  documents?: string;
}

/** Why she may not work in this folder, or null when she may. */
export function folderProblem(folder: string, places: FolderPlaces): FolderProblem | null {
  if (/^[\\/]{2}/.test(folder)) return 'network';
  const wanted = key(folder);
  if (/^[\\/]{2}/.test(wanted)) return 'network';
  if (/^[a-z]:$/.test(wanted)) return 'drive_root';
  // Either way round: inside it, or with it inside.
  const meets = (other: string) => within(wanted, key(other)) || within(key(other), wanted);
  if (within(key(places.home), wanted)) return 'home';
  if (places.cliSettings.some(meets)) return 'cli_settings';
  if (meets(places.ludynHome)) return 'ludyn_data';
  // Where programs keep their own things, and everything the user keeps (a folder inside Documents is fine).
  const home = key(places.home);
  if (within(wanted, path.join(home, 'appdata'))) return 'app_data';
  if (within(wanted, home) && path.relative(home, wanted).startsWith('.')) return 'settings_folder';
  if ([path.join(home, 'documents'), ...(places.documents ? [key(places.documents)] : [])].includes(wanted)) return 'documents';
  if (places.projectFolders.some(meets)) return 'project';
  return null;
}

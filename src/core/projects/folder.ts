import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { unprocessable } from '../errors.ts';

export interface ResolvedFolder {
  /** Canonical absolute path, with the casing the file system reports. */
  folderPath: string;
  /** Comparison key: two inputs that mean the same folder produce the same key. */
  folderKey: string;
}

/**
 * Turns whatever the caller sent into the canonical folder path, or throws a 422.
 * Windows paths are case-insensitive, so the key is lower-cased there.
 */
export function resolveProjectFolder(input: unknown): ResolvedFolder {
  if (typeof input !== 'string' || input.trim() === '') {
    throw unprocessable('invalid_folder_path', 'folderPath must be a non-empty string.');
  }
  if (!path.isAbsolute(input)) {
    throw unprocessable('invalid_folder_path', 'folderPath must be an absolute path.');
  }

  let folderPath: string;
  try {
    folderPath = realpathSync.native(path.resolve(input));
  } catch {
    throw unprocessable('folder_not_found', 'The folder does not exist or cannot be opened.');
  }
  if (!statSync(folderPath).isDirectory()) {
    throw unprocessable('folder_not_directory', 'folderPath points to a file, not a folder.');
  }

  const folderKey = process.platform === 'win32' ? folderPath.toLowerCase() : folderPath;
  return { folderPath, folderKey };
}

/** The default project name: the last segment of the folder, or the whole path for a drive root. */
export function defaultProjectName(folderPath: string): string {
  return path.basename(folderPath) || folderPath;
}

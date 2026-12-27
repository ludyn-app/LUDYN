import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { notFound, unprocessable } from '../errors.ts';

// 第三方素材的出處 (store preparation). The project's asset files with the source recorded for each: an art reference with the
// same content (its board and licence), or what the user filled in here with 補出處 (the same four fields as an art
// reference's source). The rest are marked as having no source. LUDYN only lists; it never judges commercial use.

/** The kinds of files listed: pictures, sound, fonts, 3D (implementer's list). */
const ASSET = /\.(png|jpe?g|webp|gif|bmp|tga|psd|kra|svg|ogg|wav|mp3|flac|m4a|ttf|otf|woff2?|fbx|glb|gltf|obj|blend)$/i;
/** Folders never looked into (LUDYN's own, version control, packages, engines' caches, builds and temporary files; compared without case). */
const SKIP = new Set(['art-reference', 'design-doc', '.ludyn', '.git', '.svn', '.hg', 'node_modules', 'library', 'temp', 'tmp', '.cache', 'obj', 'bin', 'build', 'builds', 'dist', 'out', 'logs', 'usersettings', '.godot', '.import', '.vs', '.idea', 'intermediate', 'binaries', 'saved', 'deriveddatacache']);
/** How many files are listed at most (the scan stops there), and the largest one whose content is compared (50 MB). */
export const MAX_ASSETS = 2000;
export const MAX_HASHED = 50 * 1024 * 1024;

export type AssetSource =
  | { kind: 'art'; board: string; license: string }
  | { kind: 'manual'; url: string; site: string; author: string; license: string }
  | null;

export interface AssetRow {
  path: string;
  source: AssetSource;
  /** Larger than MAX_HASHED: its content was not compared with the art references. */
  tooBig?: true;
}

export interface ArtFiles {
  /** Each art reference that has a file: its content's SHA-256, its board's name and its licence. */
  (projectId: string): Array<{ sha256: string; board: string; license: string }>;
}

// Read only: the scan and the hashes only read files; nothing is written in the project (補出處 is kept in LUDYN's database).
const sizeOf = (file: string): number | null => {
  try {
    return lstatSync(file).size;
  } catch {
    return null;
  }
};
const hashOf = (file: string): string | null => {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
};

/** Asset files under a folder, relative with forward slashes, in a stable order; at most MAX_ASSETS. */
export function listAssets(root: string): { files: string[]; more: boolean } {
  const files: string[] = [];
  let more = false;
  const walk = (folder: string, relative: string) => {
    if (more) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name.toLowerCase())) walk(path.join(folder, entry.name), rel);
      } else if (entry.isFile() && ASSET.test(entry.name)) {
        if (files.length >= MAX_ASSETS) {
          more = true;
          return;
        }
        files.push(rel);
      }
    }
  };
  walk(root, '');
  return { files, more };
}

export class StoreAssets {
  #db: DatabaseSync;
  #folderOf: (projectId: string) => string | undefined;
  #artFiles: ArtFiles;
  #clock: () => number;

  constructor(db: DatabaseSync, folderOf: (projectId: string) => string | undefined, artFiles: ArtFiles, clock: () => number = Date.now) {
    this.#db = db;
    this.#folderOf = folderOf;
    this.#artFiles = artFiles;
    this.#clock = clock;
  }

  /** The project's assets and their sources; missing ones marked (source null). */
  list(projectId: string): { assets: AssetRow[]; more: boolean; scannedAt: string } {
    const root = this.#folderOf(projectId);
    if (!root) throw notFound('project_not_found', 'No such project.');
    const { files, more } = listAssets(root);
    const manual = new Map((this.#db.prepare('SELECT * FROM store_asset_sources WHERE project_id = ?').all(projectId) as Array<Record<string, string>>).map((row) => [row['path']!, row]));
    const art = new Map<string, { board: string; license: string }>();
    for (const one of this.#artFiles(projectId)) if (!art.has(one.sha256)) art.set(one.sha256, { board: one.board, license: one.license });
    const assets = files.map((rel): AssetRow => {
      const typed = manual.get(rel);
      if (typed) return { path: rel, source: { kind: 'manual', url: typed['url']!, site: typed['site']!, author: typed['author']!, license: typed['license']! } };
      const size = sizeOf(path.join(root, rel));
      if (size !== null && size > MAX_HASHED) return { path: rel, source: null, tooBig: true };
      // Only the same content counts as an art reference's file (no likeness).
      const hash = art.size > 0 ? hashOf(path.join(root, rel)) : null;
      const found = hash ? art.get(hash) : undefined;
      return { path: rel, source: found ? { kind: 'art', board: found.board, license: found.license } : null };
    });
    return { assets, more, scannedAt: new Date(this.#clock()).toISOString() };
  }

  /** 補出處: the four fields of an art reference's source, kept for this file of the project. */
  setSource(projectId: string, input: Record<string, unknown>): { assets: AssetRow[]; more: boolean; scannedAt: string } {
    const root = this.#folderOf(projectId);
    if (!root) throw notFound('project_not_found', 'No such project.');
    const rel = typeof input['path'] === 'string' ? input['path'] : '';
    if (!listAssets(root).files.includes(rel)) throw notFound('asset_not_found', 'No such asset file in the project.');
    const field = (name: string, max: number) => {
      const value = input[name];
      if (value === undefined) return '';
      if (typeof value !== 'string' || value.length > max) throw unprocessable('invalid_source', `${name} is at most ${max} characters.`);
      return value.trim();
    };
    const source = { url: field('url', 2000), site: field('site', 200), author: field('author', 200), license: field('license', 200) };
    if (!source.url && !source.site && !source.author && !source.license) throw unprocessable('invalid_source', 'Fill in at least one of the source fields.');
    this.#db
      .prepare('INSERT INTO store_asset_sources (project_id, path, url, site, author, license, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, path) DO UPDATE SET url = excluded.url, site = excluded.site, author = excluded.author, license = excluded.license, updated_at = excluded.updated_at')
      .run(projectId, rel, source.url, source.site, source.author, source.license, new Date(this.#clock()).toISOString());
    return this.list(projectId);
  }
}

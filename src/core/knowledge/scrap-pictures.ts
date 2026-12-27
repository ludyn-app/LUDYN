import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';
import { EXTENSION, readPictureHeader, type PictureFormat } from '../teamwork/pictures.ts';

// Pictures on scraps. They are LUDYN's own data, in the profile, never in the project's folder. What a file is follows
// from its bytes, not from what it is called. A quest started from a scrap gets copies of its own, so whatever happens
// to the scrap, the quest's pictures stay.

export const SCRAP_PICTURE_LIMITS = { bytes: 10 * 1024 * 1024, perScrap: 12, side: 12_000, pixels: 50_000_000 };
const FOLDER = 'scrap-pictures';
const QUEST_FOLDER = 'quest-pictures';

interface Row {
  id: string;
  scrap_id: string;
  format: PictureFormat;
  width: number;
  height: number;
  cover: number;
}

export interface ScrapPicture {
  id: string;
  width: number;
  height: number;
  cover: boolean;
  animated: boolean;
  /** Chosen as the cover by the user. */
  chosen: boolean;
}

export class ScrapPictures {
  #db: DatabaseSync;
  #home: string;

  constructor(db: DatabaseSync, home: string) {
    this.#db = db;
    this.#home = home;
  }

  #file(row: Row): string {
    return path.join(this.#home, FOLDER, `${row.id}.${EXTENSION[row.format]}`);
  }

  #rows(scrapId: string): Row[] {
    return this.#db.prepare('SELECT * FROM scrap_pictures WHERE scrap_id = ? ORDER BY sequence').all(scrapId) as unknown as Row[];
  }

  #row(id: string): Row {
    const row = this.#db.prepare('SELECT * FROM scrap_pictures WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw notFound('picture_not_found', 'No such picture.');
    return row;
  }

  /** A scrap's pictures, in the order they came; the first is the cover until the user chose another. */
  of(scrapId: string): ScrapPicture[] {
    const rows = this.#rows(scrapId);
    const chosen = rows.find((row) => row.cover === 1) ?? rows[0];
    return rows.map((row) => ({ id: row.id, width: row.width, height: row.height, cover: row === chosen, animated: row.format === 'gif', chosen: row.cover === 1 }));
  }

  scrapOf(id: string): string {
    return this.#row(id).scrap_id;
  }

  add(scrapId: string, input: Record<string, unknown>): ScrapPicture {
    const encoded = input['data'];
    if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(encoded)) throw unprocessable('picture_kind', 'data must be a picture, base64-encoded.');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > SCRAP_PICTURE_LIMITS.bytes) throw unprocessable('picture_too_large', 'A picture can be at most 10 MB.');
    const header = readPictureHeader(bytes);
    if (!header) throw unprocessable('picture_kind', 'Only PNG, JPEG, WebP and GIF pictures.');
    if (header.width > SCRAP_PICTURE_LIMITS.side || header.height > SCRAP_PICTURE_LIMITS.side || header.width * header.height > SCRAP_PICTURE_LIMITS.pixels) {
      throw unprocessable('picture_too_wide', `A picture can be at most ${SCRAP_PICTURE_LIMITS.side} pixels on a side and ${SCRAP_PICTURE_LIMITS.pixels / 1e6} million in all.`);
    }
    if (this.#rows(scrapId).length >= SCRAP_PICTURE_LIMITS.perScrap) throw conflict('too_many_pictures', `A scrap can have at most ${SCRAP_PICTURE_LIMITS.perScrap} pictures.`);
    const row: Row = { id: newId('spc'), scrap_id: scrapId, format: header.format, width: header.width, height: header.height, cover: 0 };
    mkdirSync(path.join(this.#home, FOLDER), { recursive: true });
    writeFileSync(this.#file(row), bytes);
    this.#db.prepare('INSERT INTO scrap_pictures (id, scrap_id, format, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(row.id, scrapId, row.format, row.width, row.height, new Date().toISOString());
    return this.of(scrapId).find((picture) => picture.id === row.id)!;
  }

  read(id: string): { contentType: string; bytes: Buffer } {
    const row = this.#row(id);
    try {
      return { contentType: `image/${row.format}`, bytes: readFileSync(this.#file(row)) };
    } catch {
      throw notFound('picture_not_found', 'This picture is no longer there.');
    }
  }

  /** The cover, out of the pictures of these scraps (one, and the ones merged into it). */
  cover(id: string, scrapIds: string[]): void {
    for (const scrapId of scrapIds) this.#db.prepare('UPDATE scrap_pictures SET cover = (id = ?) WHERE scrap_id = ?').run(id, scrapId);
  }

  remove(id: string): void {
    const row = this.#row(id);
    this.#db.prepare('DELETE FROM scrap_pictures WHERE id = ?').run(id);
    rmSync(this.#file(row), { force: true });
  }

  /** The scrap is going: its pictures go with it (a quest's copies stay). */
  removeAll(scrapId: string): void {
    for (const row of this.#rows(scrapId)) this.remove(row.id);
  }

  /** At start: files of scraps and starts of work that are gone (their project was removed). Only names LUDYN gives. */
  sweep(): void {
    const each = (folder: string, name: RegExp, kept: (id: string) => boolean) => {
      let found: string[] = [];
      try {
        found = readdirSync(path.join(this.#home, folder));
      } catch {
        return;
      }
      for (const one of found) {
        const id = name.exec(one)?.[1];
        if (id === undefined || kept(id)) continue;
        try {
          rmSync(path.join(this.#home, folder, one), { recursive: true, force: true });
        } catch {
          // Open somewhere: tried again at the next start.
        }
      }
    };
    const there = (sql: string) => (id: string) => this.#db.prepare(sql).get(id) !== undefined;
    each(FOLDER, /^(spc_[0-9a-z]+)[.](?:png|jpg|gif|webp)$/, there('SELECT 1 FROM scrap_pictures WHERE id = ?'));
    each(QUEST_FOLDER, /^(lch_[0-9a-f]+)$/, there('SELECT 1 FROM launches WHERE id = ?'));
  }

  /** Copies of these scraps' pictures for one start of work; their paths, in order. */
  copyFor(launchId: string, scrapIds: string[]): string[] {
    const rows = scrapIds.flatMap((scrapId) => this.#rows(scrapId)).filter((row) => existsSync(this.#file(row)));
    if (rows.length === 0) return [];
    const folder = path.join(this.#home, QUEST_FOLDER, launchId);
    mkdirSync(folder, { recursive: true });
    return rows.map((row, index) => {
      const to = path.join(folder, `${index + 1}.${EXTENSION[row.format]}`);
      copyFileSync(this.#file(row), to);
      return to;
    });
  }
}

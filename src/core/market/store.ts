import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { MarketField, MarketSource } from '../../shared/market.ts';
import { newId } from '../ids.ts';
import type { Pauses } from './fetcher.ts';
import type { ReadField } from './sources.ts';

// What was read from outside and what a person registered by hand, on this computer. A read is never changed: reading
// again adds one. The chapter's own footnote carries the fact too, so a doc opened on another computer does not need
// this.

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
/** A footnote: m… was looked up, h… was entered by hand. */
export const CITE = /^[mh][0-9a-hjkmnp-tv-z]{7}$/;
const newCite = (kind: 'm' | 'h') => kind + [...randomBytes(7)].map((byte) => ALPHABET[byte & 31]).join('');

/** Reads that no chapter uses go after this long. */
const KEEP_UNUSED_MS = 30 * 86_400_000;

export interface Who {
  memberId: string | null;
  memberName: string | null;
}

export interface GameRow {
  id: string;
  wikidataId: string | null;
  /** '' once the user said none of CheapShark's games is this one. */
  steamAppId: string | null;
  name: string;
  nameEn: string | null;
  matchedBy: 'source' | 'user';
}

export interface ReadRow {
  cite: string;
  gameId: string;
  source: MarketSource;
  readAt: string;
  url: string;
  memberName: string | null;
  fields: ReadField[];
}

export interface NoteRow {
  cite: string;
  projectId: string;
  game: string;
  field: MarketField | 'other';
  value: string;
  url: string;
  place: string;
  memberName: string | null;
  createdAt: string;
  seenAt: string | null;
}

type Row = Record<string, string | number | null>;

export class MarketStore implements Pauses {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  #all(sql: string, ...values: Array<string | number | null>): Row[] {
    return this.#db.prepare(sql).all(...values) as Row[];
  }
  #run(sql: string, ...values: Array<string | number | null>): number {
    return Number(this.#db.prepare(sql).run(...values).changes);
  }
  #together<T>(work: () => T): T {
    this.#db.exec('SAVEPOINT market');
    try {
      const done = work();
      this.#db.exec('RELEASE market');
      return done;
    } catch (error) {
      this.#db.exec('ROLLBACK TO market');
      this.#db.exec('RELEASE market');
      throw error;
    }
  }

  // ---- games -------------------------------------------------------------------------------

  #game(row: Row | undefined): GameRow | null {
    if (!row) return null;
    return { id: String(row['id']), wikidataId: row['wikidata_id'] as string | null, steamAppId: row['steam_app_id'] as string | null, name: String(row['name']), nameEn: row['name_en'] as string | null, matchedBy: row['matched_by'] as 'source' | 'user' };
  }

  game(id: string): GameRow | null {
    return this.#game(this.#all('SELECT * FROM market_games WHERE id = ?', id)[0]);
  }
  byWikidata(wikidataId: string): GameRow | null {
    return this.#game(this.#all('SELECT * FROM market_games WHERE wikidata_id = ?', wikidataId)[0]);
  }
  bySteam(steamAppId: string): GameRow | null {
    return this.#game(this.#all('SELECT * FROM market_games WHERE steam_app_id = ? ORDER BY wikidata_id IS NULL, created_at LIMIT 1', steamAppId)[0]);
  }

  /** The games read before whose name (or the title it was asked by) is exactly this one, letter case aside. */
  named(title: string): GameRow[] {
    const fold = (text: unknown) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
    const wanted = fold(title);
    return this.#all('SELECT * FROM market_games ORDER BY created_at').filter((row) => [row['name'], row['name_en'], row['asked_as']].some((name) => fold(name) === wanted)).map((row) => this.#game(row)!);
  }

  saveGame(input: { wikidataId: string | null; steamAppId: string | null; name: string; nameEn: string | null; askedAs: string; at: string }): GameRow {
    const known = (input.wikidataId && this.byWikidata(input.wikidataId)) || (input.steamAppId && this.#steamOnly(input.steamAppId)) || null;
    if (!known) {
      const id = newId('mkg');
      this.#run("INSERT INTO market_games (id, wikidata_id, steam_app_id, name, name_en, asked_as, matched_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 'source', ?)", id, input.wikidataId, input.steamAppId, input.name, input.nameEn, input.askedAs, input.at);
      return this.game(id)!;
    }
    // What the user tied together stays; a Steam number the source gives fills an empty place only.
    const steam = known.matchedBy === 'user' ? known.steamAppId : (input.steamAppId ?? known.steamAppId);
    this.#run("UPDATE market_games SET wikidata_id = COALESCE(wikidata_id, ?), steam_app_id = ?, name = ?, name_en = ?, asked_as = CASE WHEN ? = '' THEN asked_as ELSE ? END WHERE id = ?", input.wikidataId, steam, input.name, input.nameEn ?? known.nameEn, input.askedAs, input.askedAs, known.id);
    return this.game(known.id)!;
  }

  /** A game known only by its Steam number: it becomes the Wikidata game once that one is read. */
  #steamOnly(steamAppId: string): GameRow | null {
    return this.#game(this.#all('SELECT * FROM market_games WHERE steam_app_id = ? AND wikidata_id IS NULL', steamAppId)[0]);
  }

  /** The user says which of CheapShark's games this is ('' for none of them). */
  match(gameId: string, steamAppId: string): void {
    this.#run("UPDATE market_games SET steam_app_id = ?, matched_by = 'user' WHERE id = ?", steamAppId, gameId);
  }

  // ---- reads -------------------------------------------------------------------------------

  saveRead(input: { gameId: string; source: MarketSource; at: string; url: string; revision: string | null; who: Who; fields: readonly ReadField[] }): ReadRow {
    const cite = newCite('m');
    this.#together(() => {
      this.#run('INSERT INTO market_reads (cite, game_id, source, read_at, url, revision, member_id, member_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', cite, input.gameId, input.source, input.at, input.url, input.revision, input.who.memberId, input.who.memberName);
      const add = (field: ReadField, position: number, value: string | null, valueEn: string | null, raw: string) => this.#run('INSERT INTO market_values (cite, field, position, value, value_en, raw_field, raw) VALUES (?, ?, ?, ?, ?, ?, ?)', cite, field.field, position, value, valueEn, field.rawField, raw);
      for (const field of input.fields) {
        if (field.values.length === 0) add(field, 0, null, null, '');
        field.values.forEach((one, position) => add(field, position, one.value, one.valueEn ?? null, one.raw));
      }
    });
    return this.read(cite)!;
  }

  #read(row: Row | undefined): ReadRow | null {
    if (!row) return null;
    const fields = new Map<string, ReadField>();
    for (const one of this.#all('SELECT * FROM market_values WHERE cite = ? ORDER BY rowid', row['cite']!)) {
      const name = String(one['field']);
      const field = fields.get(name) ?? { field: name as MarketField, rawField: String(one['raw_field']), values: [] };
      fields.set(name, field);
      if (one['value'] !== null) field.values.push({ value: String(one['value']), raw: String(one['raw']), ...(one['value_en'] !== null ? { valueEn: String(one['value_en']) } : {}) });
    }
    return { cite: String(row['cite']), gameId: String(row['game_id']), source: row['source'] as MarketSource, readAt: String(row['read_at']), url: String(row['url']), memberName: row['member_name'] as string | null, fields: [...fields.values()] };
  }

  read(cite: string): ReadRow | null {
    return this.#read(this.#all('SELECT * FROM market_reads WHERE cite = ?', cite)[0]);
  }
  latest(gameId: string, source: MarketSource): ReadRow | null {
    return this.#read(this.#all('SELECT * FROM market_reads WHERE game_id = ? AND source = ? ORDER BY read_at DESC, rowid DESC LIMIT 1', gameId, source)[0]);
  }

  /** Forgets reads nobody put into a chapter for 30 days, and the games left without any. Returns how many reads went. */
  prune(now: number, used: (cite: string) => boolean): number {
    const before = new Date(now - KEEP_UNUSED_MS).toISOString();
    const gone = this.#all('SELECT cite FROM market_reads WHERE read_at < ?', before).map((row) => String(row['cite'])).filter((cite) => !used(cite));
    for (const cite of gone) this.#run('DELETE FROM market_reads WHERE cite = ?', cite);
    if (gone.length > 0) this.#run("DELETE FROM market_games WHERE matched_by = 'source' AND created_at < ? AND id NOT IN (SELECT game_id FROM market_reads)", before);
    return gone.length;
  }

  // ---- names of genres, platforms, companies -----------------------------------------------

  nameOf(wikidataId: string): { name: string; nameEn: string | null } | null {
    const row = this.#all('SELECT name, name_en FROM market_names WHERE wikidata_id = ?', wikidataId)[0];
    return row ? { name: String(row['name']), nameEn: row['name_en'] as string | null } : null;
  }
  saveName(wikidataId: string, name: string, nameEn: string | null, at: string): void {
    this.#run('INSERT INTO market_names (wikidata_id, name, name_en, read_at) VALUES (?, ?, ?, ?) ON CONFLICT (wikidata_id) DO UPDATE SET name = excluded.name, name_en = excluded.name_en, read_at = excluded.read_at', wikidataId, name, nameEn, at);
  }

  // ---- entered by hand ---------------------------------------------------------------------

  addNote(input: { projectId: string; game: string; field: MarketField | 'other'; value: string; url: string; place: string; who: Who; at: string }): NoteRow {
    const cite = newCite('h');
    this.#run('INSERT INTO market_notes (cite, project_id, game, field, value, url, place, member_id, member_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', cite, input.projectId, input.game, input.field, input.value, input.url, input.place, input.who.memberId, input.who.memberName, input.at);
    return this.note(cite)!;
  }
  note(cite: string): NoteRow | null {
    const row = this.#all('SELECT * FROM market_notes WHERE cite = ?', cite)[0];
    if (!row) return null;
    return { cite, projectId: String(row['project_id']), game: String(row['game']), field: row['field'] as MarketField | 'other', value: String(row['value']), url: String(row['url']), place: String(row['place']), memberName: row['member_name'] as string | null, createdAt: String(row['created_at']), seenAt: row['seen_at'] as string | null };
  }
  noteSeen(cite: string, at: string): void {
    this.#run('UPDATE market_notes SET seen_at = COALESCE(seen_at, ?) WHERE cite = ?', at, cite);
  }

  // ---- pauses ------------------------------------------------------------------------------

  get(source: MarketSource): { until: string; why: 'slow_down' | 'hourly' } | null {
    const row = this.#all('SELECT until, why FROM market_pauses WHERE source = ?', source)[0];
    return row ? { until: String(row['until']), why: row['why'] as 'slow_down' | 'hourly' } : null;
  }
  set(source: MarketSource, until: string, why: 'slow_down' | 'hourly'): void {
    this.#run('INSERT INTO market_pauses (source, until, why) VALUES (?, ?, ?) ON CONFLICT (source) DO UPDATE SET until = excluded.until, why = excluded.why', source, until, why);
  }
}

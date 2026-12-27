import type { DatabaseSync } from 'node:sqlite';
import { trustOf } from '../../shared/market-cite.ts';
import { MARKET_FIELDS, MARKET_SOURCES, type MarketCandidate, type MarketCite, type MarketFact, type MarketField, type MarketGame, type MarketNote, type MarketRead, type MarketSearchResult, type MarketSource, type MarketState, type MarketTrouble, type MarketTroubleView } from '../../shared/market.ts';
import { notFound, unprocessable } from '../errors.ts';
import { MarketFetcher, type Answer } from './fetcher.ts';
import { titleProblem, type PrivateNames } from './private-words.ts';
import { askDeals, askGame, askNames, askSearch, askTitles, CHEAPSHARK_FIELDS, cleanText, FormatChanged, FRESH_MS, GAMES_PER_PICK, isSteamId, isWikidataId, readDeals, readGame, readNames, readSearch, readTitles, WIKIDATA_FIELDS, wikidataUrl, type ReadField } from './sources.ts';
import { MarketStore, type GameRow, type ReadRow, type Who } from './store.ts';

// Looking up released games. Something goes outside only when somebody asks: no timer, nothing while typing. What this
// computer read before is used while it is fresh, and shown with its own date when a source cannot be read. The two
// sources stand apart: one failing leaves the other.

export type Language = 'zh-TW' | 'en';
export type Asker = { kind: 'user' } | { kind: 'member'; memberId: string; name: string; questId: string | null };

/** A member's lookups outside in one quest: this many titles and this many games. */
export const PER_QUEST = 10;

export interface MarketOptions {
  db: DatabaseSync;
  fetch: typeof fetch;
  contact(): string;
  cheapshark: boolean;
  version: string;
  names(): PrivateNames;
  agreed(): boolean;
  /** Whether a footnote stands in any chapter, its history included. */
  used(cite: string): boolean;
  now?(): number;
  wait?(ms: number): Promise<void>;
  log?(line: string): void;
}

type Troubles = Map<MarketSource, MarketTroubleView>;
type Unread = Extract<Answer, { ok: false }>;

export class Market {
  readonly store: MarketStore;
  readonly #options: MarketOptions;
  readonly #fetcher: MarketFetcher;
  readonly #spent = new Map<string, { titles: Set<string>; games: Set<string> }>();

  constructor(options: MarketOptions) {
    this.#options = options;
    this.store = new MarketStore(options.db);
    this.#fetcher = new MarketFetcher({
      fetch: options.fetch,
      contact: options.contact,
      version: options.version,
      off: options.cheapshark ? [] : ['cheapshark'],
      pauses: this.store,
      now: () => this.#now(),
      wait: options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      agreed: options.agreed,
      log: options.log,
    });
    this.prune();
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }
  #at(ms = this.#now()): string {
    return new Date(ms).toISOString();
  }
  prune(): void {
    this.store.prune(this.#now(), this.#options.used);
  }

  state(): MarketState {
    return {
      agreed: this.#options.agreed(),
      sources: MARKET_SOURCES.map((source) => {
        const closed = this.#fetcher.closed(source, true);
        const state = closed?.trouble === 'off' || closed?.trouble === 'no_contact' ? closed.trouble : 'on';
        return { source, state, ...(closed?.until ? { pausedUntil: closed.until } : {}) };
      }),
    };
  }

  // ---- finding a game ----------------------------------------------------------------------

  /** `outside`: ask the sources even when this computer knows a game of that name. */
  async search(title: string, asker: Asker, options: { language: Language; outside?: boolean; retry?: boolean }): Promise<MarketSearchResult> {
    const asked = title.trim();
    const problem = titleProblem(asked, this.#options.names());
    if (problem !== null) throw unprocessable(problem === 'private_name' ? 'private_name' : 'invalid_title', problem === 'private_name' ? 'This contains the name of a project or a person on this computer, so LUDYN does not send it.' : problem === 'secret_like' ? 'This looks like a key or a password.' : 'Type the title of one game, at most 80 characters.', { why: problem });
    this.prune();

    const local = this.store.named(asked);
    const fresh = local.some((game) => [this.store.latest(game.id, 'wikidata'), this.store.latest(game.id, 'cheapshark')].some((read) => read !== null && !this.#old(read)));
    if (fresh && options.outside !== true) return { candidates: local.map((game) => this.#known(game, options.language)), local: true, troubles: [] };

    const troubles: Troubles = new Map();
    const candidates = new Map<string, MarketCandidate>();
    if (!this.#spend(asker, 'titles', asked)) {
      this.#trouble(troubles, 'wikidata', { ok: false, trouble: 'quest_limit' });
    } else {
      const ids = await this.#ask(troubles, 'wikidata', askSearch(asked), readSearch, options.retry);
      if (ids && ids.length > 0) {
        const names = new Map<string, ReturnType<typeof readNames> extends Map<string, infer N> ? N : never>();
        for (const ask of askNames(ids)) for (const [id, one] of (await this.#ask(troubles, 'wikidata', ask, readNames)) ?? []) names.set(id, one);
        for (const id of ids) {
          const one = names.get(id);
          if (one) candidates.set(id, { key: id, name: this.#in(options.language, one.name, one.nameEn), note: this.#in(options.language, one.note, one.noteEn), source: 'wikidata', known: this.store.byWikidata(id) !== null });
        }
      }
      // Wikidata has nothing under that title, or could not be read: CheapShark's own list, so a price can be found.
      if (candidates.size === 0) {
        const others = await this.#ask(troubles, 'cheapshark', askTitles(asked), readTitles, options.retry);
        for (const one of others ?? []) candidates.set(`steam:${one.steamAppId}`, { key: `steam:${one.steamAppId}`, name: one.name, note: '', source: 'cheapshark', known: this.store.bySteam(one.steamAppId) !== null });
      }
    }
    // What was read before is still there when the sources gave nothing.
    if (candidates.size === 0) for (const game of local) candidates.set(keyOf(game), this.#known(game, options.language));
    return { candidates: [...candidates.values()], local: false, troubles: [...troubles.values()] };
  }

  #known(game: GameRow, language: Language): MarketCandidate {
    return { key: keyOf(game), name: this.#in(language, game.name, game.nameEn), note: '', source: game.wikidataId ? 'wikidata' : 'cheapshark', known: true };
  }

  // ---- reading games -----------------------------------------------------------------------

  /** `again`: read the sources again although what is here is fresh. `askedAs`: the title the user typed. */
  async facts(keys: readonly string[], asker: Asker, options: { language: Language; again?: boolean; retry?: boolean; askedAs?: string }): Promise<MarketGame[]> {
    const wanted = [...new Set(keys)];
    if (wanted.length === 0 || wanted.length > GAMES_PER_PICK || !wanted.every(isGameKey)) throw unprocessable('invalid_games', `Pick 1 to ${GAMES_PER_PICK} games from a search.`);
    const askedAs = options.askedAs !== undefined && titleProblem(options.askedAs, this.#options.names()) === null ? options.askedAs.trim() : '';
    const who: Who = asker.kind === 'member' ? { memberId: asker.memberId, memberName: asker.name } : { memberId: null, memberName: null };
    const due = (read: ReadRow | null) => read === null || options.again === true || this.#old(read);

    const open: Array<{ key: string; game: GameRow | null; troubles: Troubles; allowed: boolean; gone: boolean; choices: MarketGame['steamChoices'] }> = [];
    for (const key of wanted) {
      const troubles: Troubles = new Map();
      let game = key.startsWith('steam:') ? this.store.bySteam(key.slice('steam:'.length)) : this.store.byWikidata(key);
      const reads = { wikidata: game && this.store.latest(game.id, 'wikidata'), cheapshark: game && this.store.latest(game.id, 'cheapshark') };
      const allowed = (!(isWikidataId(key) && due(reads.wikidata)) && !due(reads.cheapshark)) || this.#spend(asker, 'games', key);
      let gone = false;
      if (isWikidataId(key) && due(reads.wikidata)) {
        if (!allowed) this.#trouble(troubles, 'wikidata', { ok: false, trouble: 'quest_limit' });
        else {
          const done = await this.#readWikidata(key, troubles, who, askedAs, options.retry);
          if (done === 'gone') gone = true;
          else if (done) game = done;
        }
      }
      open.push({ key, game, troubles, allowed, gone, choices: null });
    }

    // Prices and reviews: one request for all the games whose Steam number is known.
    const steamOf = (one: (typeof open)[number]) => one.game?.steamAppId ?? (one.key.startsWith('steam:') ? one.key.slice('steam:'.length) : null);
    const priced = open.filter((one) => one.allowed && isSteamId(steamOf(one)) && due(one.game && this.store.latest(one.game.id, 'cheapshark')));
    const notThere = new Set<string>();
    if (priced.length > 0) {
      const troubles: Troubles = new Map();
      const names = new Map(priced.flatMap((one) => (one.game ? [[steamOf(one)!, one.game.nameEn ?? one.game.name] as const] : [])));
      const deals = await this.#ask(troubles, 'cheapshark', askDeals([...new Set(priced.map((one) => steamOf(one)!))]), (json) => readDeals(json, names), options.retry);
      for (const one of priced) {
        const trouble = troubles.get('cheapshark');
        if (trouble) one.troubles.set('cheapshark', trouble);
        if (!deals) continue;
        const found = deals.get(steamOf(one)!);
        if (!found) {
          notThere.add(one.key);
          continue;
        }
        one.game ??= this.store.saveGame({ wikidataId: null, steamAppId: found.steamAppId, name: found.name, nameEn: found.name, askedAs, at: this.#at() });
        this.store.saveRead({ gameId: one.game.id, source: 'cheapshark', at: this.#at(), url: found.url, revision: null, who, fields: found.fields });
      }
    }
    // Without a Steam number LUDYN does not guess: the games of that name are offered for the user to choose from.
    for (const one of open) {
      if (!one.game || one.game.steamAppId !== null || !one.allowed) continue;
      const name = one.game.nameEn ?? one.game.name;
      if (titleProblem(name.slice(0, 80), this.#options.names()) !== null) continue;
      one.choices = (await this.#ask(one.troubles, 'cheapshark', askTitles(name.slice(0, 80)), readTitles, options.retry)) ?? null;
      if (one.choices?.length === 0) {
        one.choices = null;
        notThere.add(one.key);
      }
    }
    return open.map((one) => this.#view(one, notThere.has(one.key), options.language));
  }

  /** The user says which Steam game this is; null: none of them. */
  match(key: string, steamAppId: string | null): void {
    const game = isWikidataId(key) ? this.store.byWikidata(key) : null;
    if (!game) throw notFound('market_game_not_found', 'No such game was looked up on this computer.');
    if (steamAppId !== null && !isSteamId(steamAppId)) throw unprocessable('invalid_games', 'Not a Steam number.');
    this.store.match(game.id, steamAppId ?? '');
  }

  // ---- behind a footnote -------------------------------------------------------------------

  /** A note belongs to its project; reads are this computer's and belong to none. */
  cite(cite: string, projectId: string, language: Language): MarketCite {
    const note = this.store.note(cite);
    if (note && note.projectId === projectId) return { known: true, kind: 'manual', game: note.game, field: note.field, value: note.value, url: note.url, place: note.place, memberName: note.memberName, createdAt: note.createdAt, seenAt: note.seenAt };
    const read = this.store.read(cite);
    const game = read && this.store.game(read.gameId);
    if (!read || !game) return { known: false };
    const values = read.fields.filter((one) => one.values.length > 0).map((one) => ({ field: one.field, values: (one.field === 'released' ? one.values.slice(0, 1) : one.values).map((item) => this.#in(language, item.value, item.valueEn ?? null)), raw: { field: one.rawField, value: one.values.map((item) => item.raw).join(', ') } }));
    return { known: true, kind: 'looked_up', key: keyOf(game), game: this.#in(language, game.name, game.nameEn), source: read.source, readAt: read.readAt, url: read.url, old: this.#old(read), memberName: read.memberName, values };
  }

  /** A number somebody read elsewhere: where it was seen is needed; a member must give a page. */
  note(projectId: string, asker: Asker, input: { game: string; field: string; value: string; url: string; place: string }): MarketNote {
    const [game, value, place] = [cleanText(input.game), cleanText(input.value), cleanText(input.place)];
    const field = ([...MARKET_FIELDS, 'other'] as const).find((one) => one === input.field);
    const url = input.url.trim();
    if (field === undefined || value === '' || (asker.kind === 'member' && game === '')) throw unprocessable('invalid_note', 'A game, a field and a value are needed.');
    if (url !== '' ? url.length > 500 || trustOf('manual', null, url).trust !== 'ok' : asker.kind === 'member' || place === '') throw unprocessable('invalid_note_source', 'Say where the number was read: an https:// page address, or (for the user) how they know.');
    const who: Who = asker.kind === 'member' ? { memberId: asker.memberId, memberName: asker.name } : { memberId: null, memberName: null };
    const { cite, memberName, createdAt } = this.store.addNote({ projectId, game, field, value, url, place, who, at: this.#at() });
    return { cite, game, field, value, url, place, memberName, createdAt };
  }

  noteSeen(cite: string): void {
    this.store.noteSeen(cite, this.#at());
  }

  async #readWikidata(id: string, troubles: Troubles, who: Who, askedAs: string, retry?: boolean): Promise<GameRow | 'gone' | null> {
    const found = await this.#ask(troubles, 'wikidata', askGame(id), (json) => ({ game: readGame(json, id) }), retry);
    if (!found) return null;
    const { game } = found;
    if (!game) return 'gone';
    // Names of its genres, platforms and companies: only those this computer has not read before.
    const missing = [...new Set(game.items.flatMap((item) => item.ids))].filter((item) => this.store.nameOf(item) === null);
    for (const ask of askNames(missing)) {
      const names = await this.#ask(troubles, 'wikidata', ask, readNames);
      // Half of a game is not kept: the old read stays, or the fields are to be checked.
      if (!names) return null;
      for (const [item, one] of names) this.store.saveName(item, one.name, one.nameEn, this.#at());
    }
    const fields: ReadField[] = game.items.map(({ field, rawField, ids }) => ({
      field,
      rawField,
      values: ids.flatMap((item) => {
        const name = this.store.nameOf(item);
        return name ? [{ value: name.name, raw: item, ...(name.nameEn ? { valueEn: name.nameEn } : {}) }] : [];
      }),
    }));
    fields.push(game.released);
    const row = this.store.saveGame({ wikidataId: id, steamAppId: game.steamAppId, name: game.name, nameEn: game.nameEn, askedAs, at: this.#at() });
    this.store.saveRead({ gameId: row.id, source: 'wikidata', at: this.#at(), url: wikidataUrl(id, game.revision), revision: game.revision, who, fields });
    return row;
  }

  // ---- what is shown -----------------------------------------------------------------------

  #view(one: { key: string; game: GameRow | null; troubles: Troubles; gone: boolean; choices: MarketGame['steamChoices'] }, notThere: boolean, language: Language): MarketGame {
    const { key, game } = one;
    const reads: Record<MarketSource, ReadRow | null> = { wikidata: game && this.store.latest(game.id, 'wikidata'), cheapshark: game && this.store.latest(game.id, 'cheapshark') };
    const none = (field: MarketField, state: 'missing' | 'to_check', source: MarketSource | null): MarketFact => ({ field, state, values: [], source, raw: null, cite: null, readAt: null });
    const facts = (source: MarketSource, fields: readonly MarketField[], known: boolean) =>
      fields.map((field): MarketFact => {
        const read = reads[source];
        const value = read?.fields.find((other) => other.field === field);
        if (!read || !value) return none(field, known ? 'missing' : 'to_check', source);
        if (value.values.length === 0) return { ...none(field, 'missing', source), readAt: read.readAt };
        // Several dates: the earliest is the one shown; the raw text lists them all.
        const shown = field === 'released' ? value.values.slice(0, 1) : value.values;
        return { field, state: 'value', values: shown.map((item) => this.#in(language, item.value, item.valueEn ?? null)), source, raw: { field: value.rawField, value: value.values.map((item) => item.raw).join(', ') }, cite: read.cite, readAt: read.readAt };
      });
    const steamOnly = key.startsWith('steam:');
    return {
      key,
      name: game ? this.#in(language, game.name, game.nameEn) : '',
      facts: [...facts('wikidata', WIKIDATA_FIELDS, one.gone || (steamOnly && reads.wikidata === null)), ...facts('cheapshark', CHEAPSHARK_FIELDS, notThere || game?.steamAppId === ''), none('tags', 'to_check', null)],
      reads: MARKET_SOURCES.flatMap((source): MarketRead[] => {
        const read = reads[source];
        return read ? [{ cite: read.cite, source, readAt: read.readAt, url: read.url, old: this.#old(read) }] : [];
      }),
      troubles: [...one.troubles.values()],
      steamChoices: one.choices,
    };
  }

  #in(language: Language, text: string, en: string | null): string {
    return language === 'en' ? (en ?? text) : text;
  }
  #old(read: ReadRow): boolean {
    return this.#now() - Date.parse(read.readAt) > FRESH_MS[read.source];
  }

  // ---- asking ------------------------------------------------------------------------------

  async #ask<T>(troubles: Troubles, source: MarketSource, ask: { path: string; query: Record<string, string> }, read: (json: unknown) => T, retry = false): Promise<T | null> {
    // A source that just failed is not asked again for the next step of the same press.
    if (troubles.has(source)) return null;
    const answer = await this.#fetcher.get(source, ask.path, ask.query, retry);
    if (!answer.ok) {
      this.#trouble(troubles, source, answer);
      return null;
    }
    try {
      return read(answer.json);
    } catch (error) {
      if (!(error instanceof FormatChanged)) throw error;
      this.#options.log?.(`market: ${source} changed its format (${error.where})`);
      this.#trouble(troubles, source, { ok: false, trouble: 'format_changed' });
      return null;
    }
  }

  #trouble(troubles: Troubles, source: MarketSource, unread: Unread): void {
    troubles.set(source, { source, trouble: unread.trouble satisfies MarketTrouble, ...(unread.until ? { until: unread.until } : {}) });
  }

  /** Counts a member's lookup on its quest; false when the quest has used them up. The user's own are not counted. */
  #spend(asker: Asker, kind: 'titles' | 'games', what: string): boolean {
    if (asker.kind === 'user') return true;
    const key = asker.questId ?? asker.memberId;
    const spent = this.#spent.get(key) ?? { titles: new Set<string>(), games: new Set<string>() };
    this.#spent.set(key, spent);
    if (spent[kind].has(what)) return true;
    if (spent[kind].size >= PER_QUEST) return false;
    spent[kind].add(what);
    return true;
  }
}

const isGameKey = (key: string) => (key.startsWith('steam:') ? isSteamId(key.slice('steam:'.length)) : isWikidataId(key));
const keyOf = (game: GameRow) => game.wikidataId ?? `steam:${game.steamAppId}`;

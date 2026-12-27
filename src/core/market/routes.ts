import { footnotesOf, LUDYN_CITE, readFootnote } from '../../shared/market-cite.ts';
import type { MarketSearchResult, MarketState } from '../../shared/market.ts';
import { insertIntoChapter } from '../design/passages.ts';
import type { DesignStore } from '../design/store.ts';
import { ApiError, notFound, unprocessable } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { Language, Market } from './market.ts';

// The window's routes for looking up released games (docs/api/market.md). Only LUDYN's own window may make LUDYN ask
// outside or change a chapter; members have their own tools with their own limits.

export interface MarketRouteDeps {
  market: Market;
  design: DesignStore;
  /** Throws not found for an unknown project. */
  projectId(id: string): string;
  interfaceLanguage(): Language;
}

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can look up games.");
}

const str = (value: unknown) => (typeof value === 'string' ? value : '');
/** The longest table put into a chapter at once: five games with their footnotes are far below it. */
const INSERT_MAX = 20_000;

export function registerMarketRoutes(router: Router, deps: MarketRouteDeps): void {
  const { market, design } = deps;
  const pid = (request: ApiRequest) => deps.projectId(request.params['projectId']!);

  router.add('GET', '/market', () => ({ status: 200, body: market.state() satisfies MarketState }));

  router.add('POST', '/market/search', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const result: MarketSearchResult = await market.search(str(body['title']), { kind: 'user' }, { language: deps.interfaceLanguage(), outside: body['outside'] === true, retry: body['retry'] === true });
    return { status: 200, body: result };
  });

  router.add('POST', '/market/games', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const games = Array.isArray(body['games']) ? body['games'].map(str) : [];
    return { status: 200, body: { games: await market.facts(games, { kind: 'user' }, { language: deps.interfaceLanguage(), again: body['again'] === true, retry: body['retry'] === true, askedAs: str(body['title']) }) } };
  });

  router.add('POST', '/market/match', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    market.match(str(body['game']), body['steamAppId'] === null ? null : str(body['steamAppId']));
    return { status: 204 };
  });

  // What this computer knows behind a footnote; a doc made on another computer has footnotes it does not know.
  router.add('GET', '/projects/:projectId/market/cites/:cite', (request) => ({ status: 200, body: market.cite(request.params['cite']!, pid(request), deps.interfaceLanguage()) }));

  router.add('POST', '/projects/:projectId/market/cites/:cite/seen', (request) => {
    windowOnly(request);
    const cite = request.params['cite']!;
    const known = LUDYN_CITE.test(cite) ? market.cite(cite, pid(request), deps.interfaceLanguage()) : { known: false as const };
    if (!known.known || known.kind !== 'manual') throw notFound('market_note_not_found', 'No such number entered by hand on this computer.');
    market.noteSeen(cite);
    return { status: 204 };
  });

  router.add('POST', '/projects/:projectId/market/notes', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 201, body: market.note(pid(request), { kind: 'user' }, { game: str(body['game']), field: str(body['field']), value: str(body['value']), url: str(body['url']), place: str(body['place']) }) };
  });

  // The table the user saw in the preview, put into the chapter as the user's own change, as a scrap is.
  router.add('POST', '/projects/:projectId/design-doc/chapters/:chapterId/market', async (request) => {
    windowOnly(request);
    const projectId = pid(request);
    const chapterId = request.params['chapterId']!;
    const body = await request.readJsonObject();
    const text = str(body['text']).trim();
    const under = Array.isArray(body['under']) ? body['under'].map(str) : null;
    const accepted = design.accepted(projectId, chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'No such chapter.');
    if (text === '' || text.length > INSERT_MAX) throw unprocessable('empty_text', 'There is nothing to put in.');
    // A read already cited in this chapter keeps the one footnote it has.
    const whole = design.diskTextWhenSame(projectId, chapterId) ?? accepted.text;
    const there = footnotesOf(whole);
    const added = text.split('\n').filter((line) => !there.has(readFootnote(line)?.cite ?? '')).join('\n');
    const next = insertIntoChapter(whole, under, added);
    if (next === null) throw unprocessable('heading_not_found', 'There is no such heading in this chapter.');
    if (next === 'open_block') throw unprocessable('open_code_block', 'That place is inside a code block or comment that is never closed; close it first.');
    const wrote = design.write(projectId, chapterId, accepted.file, next, 'user', { kind: 'user', id: '' });
    return { status: 200, body: wrote.written ? { written: true, revision: wrote.revision } : { written: false } };
  });
}

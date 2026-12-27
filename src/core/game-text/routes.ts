import { TEXT_STATUSES, type ImportChoice, type TextExport, type TextStatus } from '../../shared/game-text.ts';
import { ApiError, badRequest } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { GameTextExports } from './export.ts';
import { exportOf } from './format.ts';
import { IMPORT_MAX_BYTES, type GameTextImports } from './import.ts';
import type { GameTextQuests } from './quests.ts';
import { USER, type GameTextStore, type WriteItem } from './store.ts';

// The game text's routes for LUDYN's window (docs/api/game-text.md). Reads are open to the app's token; changes answer
// only LUDYN's own window. Members use their tools, which go through the same store.

/** Lines in one answer. */
export const LINES_PER_PAGE = 200;

export function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can change the game text.");
}

export const textIn = (body: Record<string, unknown>, name: string): string => {
  const value = body[name];
  if (typeof value !== 'string') throw badRequest('bad_body', `${name} must be text.`);
  return value;
};
export const textsIn = (body: Record<string, unknown>, name: string): string[] => {
  const value = body[name];
  if (!Array.isArray(value) || !value.every((one) => typeof one === 'string')) throw badRequest('bad_body', `${name} must be a list of texts.`);
  return value;
};
const statusesIn = (values: readonly string[]): TextStatus[] => {
  const unknown = values.find((value) => !(TEXT_STATUSES as readonly string[]).includes(value));
  if (unknown !== undefined) throw badRequest('bad_status', `There is no status "${unknown}".`);
  return values as TextStatus[];
};
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0;

function itemOf(value: unknown): WriteItem {
  if (value === null || typeof value !== 'object') throw badRequest('bad_body', 'Each item must be an object.');
  const item = value as Record<string, unknown>;
  return { key: textIn(item, 'key'), language: textIn(item, 'language'), text: textIn(item, 'text'), ...(typeof item['rev'] === 'string' ? { rev: item['rev'] } : {}) };
}

export interface RouteDeps {
  store: GameTextStore;
  imports: GameTextImports;
  exports: GameTextExports;
  quests: GameTextQuests;
  /** A quest's id, checked. */
  quest(id: string): string;
  /** The project's id, checked; the folder its text is kept in; the project's own, for the exports. */
  project(id: string): { id: string; folder: string; project: string };
  /** Which of the two the user chose, as the text is started. */
  chosen(projectId: string, inProject: boolean): void;
}

function choiceIn(body: Record<string, unknown>): ImportChoice {
  return { token: textIn(body, 'token'), roles: textsIn(body, 'roles'), madeFrom: body['madeFrom'] === 'now' ? 'now' : 'unknown' };
}

export function registerGameTextRoutes(router: Router, { store, imports, exports: places, quests, project, quest, chosen }: RouteDeps): void {
  const at = (request: ApiRequest) => project(request.params['projectId']!);
  const base = '/projects/:projectId/game-text';
  const overview = (here: { id: string; folder: string }) => ({ status: 200, body: store.overview(here.folder, here.id) });
  /** A change by the user; answers with the overview after it. */
  const change = (method: 'POST' | 'PUT', path: string, run: (here: { id: string; folder: string }, body: Record<string, unknown>) => void) =>
    router.add(method, `${base}${path}`, async (request) => {
      windowOnly(request);
      const here = at(request);
      run(here, await request.readJsonObject());
      return overview(at(request));
    });

  router.add('GET', base, (request) => overview(at(request)));
  router.add('GET', `${base}/lines`, (request) => {
    const { query } = request;
    const from = Number(query.get('from') ?? 0);
    if (!Number.isInteger(from) || from < 0) throw badRequest('bad_from', 'from must be a whole number from 0.');
    return {
      status: 200,
      body: store.list(at(request).folder, {
        language: query.get('language') ?? '',
        statuses: statusesIn((query.get('status') ?? '').split(',').filter(Boolean)),
        broken: query.get('broken') === '1',
        group: query.get('group') ?? undefined,
        search: query.get('search') ?? undefined,
        from,
        count: LINES_PER_PAGE,
      }),
    };
  });
  // The key is in the query: it may hold a slash.
  router.add('GET', `${base}/line`, (request) => {
    const here = at(request);
    return { status: 200, body: store.detail(here.folder, here.id, request.query.get('key') ?? '') };
  });

  change('POST', '', (given, body) => {
    // Text that is there already is not started a second time somewhere else.
    if (!store.overview(given.folder, given.id).exists) chosen(given.id, body['inProject'] === true);
    const here = project(given.id);
    store.create(here.folder, here.id, { source: textIn(body, 'source'), languages: textsIn(body, 'languages') });
  });
  change('PUT', '/settings', (here, body) =>
    store.setSettings(here.folder, here.id, {
      ...(body['languages'] === undefined ? {} : { languages: textsIn(body, 'languages') }),
      ...(body['variables'] === undefined ? {} : { variables: textsIn(body, 'variables') }),
      ...(body['exports'] === undefined ? {} : { exports: exportsIn(body['exports']) }),
    }),
  );
  router.add('POST', `${base}/lines`, async (request) => {
    windowOnly(request);
    const here = at(request);
    const { items } = await request.readJsonObject();
    if (!Array.isArray(items)) throw badRequest('bad_body', 'items must be a list.');
    return { status: 200, body: { outcomes: store.write(here.folder, here.id, items.map(itemOf), USER) } };
  });
  change('POST', '/confirm', (here, body) => {
    store.confirm(here.folder, here.id, textIn(body, 'language'), { statuses: statusesIn(textsIn(body, 'statuses')), ...(body['keys'] === undefined ? {} : { keys: textsIn(body, 'keys') }) });
  });
  change('POST', '/meant', (here, body) => store.markMeant(here.folder, here.id, textIn(body, 'language'), textIn(body, 'key'), typeof body['why'] === 'string' ? body['why'].slice(0, 500) : ''));
  change('PUT', '/note', (here, body) => {
    const { max, maxBy } = body;
    if (max !== undefined && max !== null && !whole(max)) throw badRequest('bad_max', 'max must be a whole number from 1, or null.');
    if (maxBy !== undefined && (maxBy === null || typeof maxBy !== 'object' || !Object.values(maxBy).every(whole))) throw badRequest('bad_max', 'maxBy must hold whole numbers from 1.');
    store.setNote(here.folder, here.id, textIn(body, 'key'), { ...(body['note'] === undefined ? {} : { note: textIn(body, 'note') }), ...(max === undefined ? {} : { max }), ...(maxBy === undefined ? {} : { maxBy: maxBy as Record<string, number> }) });
  });
  change('POST', '/rename', (here, body) => store.rename(here.folder, here.id, textIn(body, 'from'), textIn(body, 'to')));
  change('POST', '/delete', (here, body) => store.remove(here.folder, here.id, textsIn(body, 'keys')));
  change('POST', '/tidy-records', (here, body) => store.tidyRecords(here.folder, here.id, textIn(body, 'language')));
  change('POST', '/undo', (here) => store.undo(here.folder, here.id));

  // Taking in a file: its bytes, then which column is what, then the lines. Nothing is written before the last.
  router.add('POST', `${base}/import`, async (request) => {
    windowOnly(request);
    if (!request.readBytes) throw new ApiError(415, 'unsupported_media_type', 'Send the file as application/octet-stream.');
    const bytes = await request.readBytes(IMPORT_MAX_BYTES + 1);
    return { status: 200, body: imports.read(at(request).folder, (request.query.get('name') ?? '').slice(0, 260), bytes, request.query.get('encoding') ?? undefined) };
  });
  router.add('POST', `${base}/import/plan`, async (request) => {
    windowOnly(request);
    return { status: 200, body: imports.plan(at(request).folder, choiceIn(await request.readJsonObject())) };
  });
  change('POST', '/import/take', (here, body) => {
    const keep = body['keep'] ?? {};
    if (keep === null || typeof keep !== 'object' || Array.isArray(keep)) throw badRequest('bad_body', 'keep must hold a list of keys for each language.');
    imports.take(here.folder, here.id, choiceIn(body), Object.fromEntries(Object.keys(keep).map((language) => [language, textsIn(keep as Record<string, unknown>, language)])));
  });

  router.add('POST', `${base}/export/preview`, async (request) => {
    windowOnly(request);
    const here = at(request);
    const body = await request.readJsonObject();
    return { status: 200, body: places.preview({ text: here.folder, project: here.project }, here.id, body['exports'] === undefined ? undefined : exportsIn(body['exports'])) };
  });
  router.add('POST', `${base}/export`, async (request) => {
    windowOnly(request);
    const here = at(request);
    return { status: 200, body: places.run({ text: here.folder, project: here.project }, here.id, textsIn(await request.readJsonObject(), 'overwrite')) };
  });

  // 交給隊員: the lines that fit now, as a quest. And what its turn-in shows.
  router.add('POST', `${base}/give`, async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const scope = { language: textIn(body, 'language'), statuses: statusesIn(textsIn(body, 'statuses')), broken: body['broken'] === true, group: textIn(body, 'group'), search: textIn(body, 'search') };
    return { status: 201, body: quests.give(at(request), textIn(body, 'memberId'), scope) };
  });
  router.add('GET', '/quests/:questId/game-text', (request) => ({ status: 200, body: { report: quests.report(quest(request.params['questId']!)) } }));
}

export function exportsIn(value: unknown): TextExport[] {
  if (!Array.isArray(value)) throw badRequest('bad_body', 'exports must be a list.');
  return value.map((one: unknown) => {
    const target = exportOf(one);
    if (!target) throw badRequest('bad_body', 'An export needs a format and a place.');
    return target;
  });
}

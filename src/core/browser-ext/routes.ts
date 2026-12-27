import { ApiError } from '../errors.ts';
import type { EventHub } from '../events.ts';
import type { Router } from '../http/router.ts';
import type { ArtReferences } from '../art/art.ts';
import { GATE_URL_MAX, gateLanguage, showCode, type GateBrowser, type GateLanguage, type GateRefusal } from '../../shared/browser-ext.ts';
import { createBrowserGate, type BrowserGate, type GateAddInput } from './gate.ts';
import type { BrowserPairings } from './pairings.ts';

// The settings tab 瀏覽器插件 and the art page's 改放到…, for LUDYN's own window only, and the glue between the entrance
// and art references.

/** Whether the entrance is listening: on, its port taken by something else, or not opened (tests). */
export type GateState = 'on' | 'port_taken' | 'off';

function windowOnly(request: { fromOwnWindow?: boolean }): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can do this.");
}

const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length <= max ? value : null);

export function registerBrowserExtRoutes(
  router: Router,
  deps: { pairings: BrowserPairings; art: ArtReferences; gateState(): GateState; port: number | null; extensionFolder: string | null; extensionFolderInstalled: boolean },
): void {
  const { pairings, art } = deps;
  router.add('GET', '/browser-extension', (request) => {
    windowOnly(request);
    return { status: 200, body: { pairings: pairings.list(), gate: deps.gateState(), port: deps.port, folder: deps.extensionFolder, folderInstalled: deps.extensionFolderInstalled } };
  });
  // The code dialog: open gives a fresh code (the old one ends); close ends it even before it expires.
  router.add('POST', '/browser-extension/code', (request) => {
    windowOnly(request);
    const code = pairings.openCode();
    return { status: 200, body: { code: showCode(code.code), expiresAt: code.expiresAt } };
  });
  router.add('DELETE', '/browser-extension/code', (request) => {
    windowOnly(request);
    pairings.closeCode();
    return { status: 204 };
  });
  router.add('POST', '/browser-extension/pairings/:pairingId/unpair', (request) => {
    windowOnly(request);
    pairings.unpair(request.params['pairingId']!);
    return { status: 204 };
  });
  // LUDYN's window decodes each picture the extension sent and checks its decoded size, then says so.
  router.add('GET', '/projects/:projectId/art-unchecked', (request) => {
    windowOnly(request);
    return { status: 200, body: { items: art.uncheckedPictures(request.params['projectId']!) } };
  });
  router.add('POST', '/art-refs/:refId/checked', (request) => {
    windowOnly(request);
    art.checkedPicture(request.params['refId']!);
    return { status: 204 };
  });
  router.add('POST', '/art-refs/:refId/refuse', (request) => {
    windowOnly(request);
    art.refusePicture(request.params['refId']!);
    return { status: 204 };
  });
  router.add('POST', '/art-refs/:refId/move', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    if (typeof body['boardId'] !== 'string') throw new ApiError(422, 'invalid_board', 'boardId is required.');
    return { status: 200, body: art.move(request.params['refId']!, body['boardId']) };
  });
}

/**
 * Turns what came through the entrance into one reference (or a refusal). Every field is data: strings checked for
 * type and length here, addresses and the picture in ArtReferences.fromBrowser (its header; LUDYN's window decodes it
 * afterwards).
 */
export function addFromBrowser(
  deps: { art: ArtReferences; openProjectIds(): string[]; added(info: { boardId: string; refId: string; browser: GateBrowser; board: string; linkOnly: boolean }): void },
  input: GateAddInput,
  browser: GateBrowser,
): { board: string } | { refused: GateRefusal } {
  const page = text(input.page, GATE_URL_MAX);
  const picture = input.picture === undefined || input.picture === null ? null : text(input.picture, GATE_URL_MAX);
  if (page === null || (input.picture != null && picture === null)) return { refused: 'invalid' };
  const title = typeof input.title === 'string' ? input.title.slice(0, 4000) : '';
  const take = typeof input.take === 'string' ? input.take : '';
  const robots = Array.isArray(input.robots) ? input.robots.filter((one): one is string => typeof one === 'string').slice(0, 20).map((one) => one.slice(0, 200).toLowerCase()) : [];
  let image: Buffer | null = null;
  let typeName = '';
  if (input.kind === 'picture' && input.image) {
    if (typeof input.image.data !== 'string') return { refused: 'invalid' };
    image = Buffer.from(input.image.data, 'base64');
    typeName = typeof input.image.type === 'string' ? input.image.type : '';
  }
  const board = deps.art.landingBoard(deps.openProjectIds());
  if (!board) return { refused: 'no_project' };
  const result = deps.art.fromBrowser(board.id, { kind: input.kind, page, picture, title, take, robots, tdmReserved: input.tdmReserved === true, image, typeName, browser });
  if ('refused' in result) return result;
  deps.added({ boardId: board.id, refId: result.id, browser, board: board.name, linkOnly: result.kind === 'link' });
  return { board: board.name };
}

/** Opens the entrance at its port; a port already taken leaves LUDYN running with the entrance off and says so. */
export async function openBrowserGate(deps: {
  port: number;
  pairings: BrowserPairings;
  art: ArtReferences;
  events: EventHub;
  openProjectIds(): string[];
  languageSetting(): string | undefined;
}): Promise<{ gate: BrowserGate | null; state: GateState; port: number | null }> {
  const language = (): GateLanguage => gateLanguage(deps.languageSetting(), Intl.DateTimeFormat().resolvedOptions().locale);
  const gate = createBrowserGate({
    port: deps.port,
    pairings: deps.pairings,
    language,
    add: (input, browser) =>
      addFromBrowser(
        { art: deps.art, openProjectIds: deps.openProjectIds, added: (info) => deps.events.publish('art.from_browser', info.boardId, info) },
        input,
        browser,
      ),
  });
  try {
    const port = await gate.listen();
    return { gate, state: 'on', port };
  } catch (error) {
    console.error('[core] the browser extension entrance did not open:', (error as Error).message);
    return { gate: null, state: 'port_taken', port: deps.port };
  }
}

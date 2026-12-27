import { ApiError } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import { PASTE_MAX_BYTES } from '../../shared/art-paste.ts';
import { ART_FILE_MAX_BYTES, type ArtReferences } from './art.ts';
import type { StyleBooks } from './style-book.ts';
import type { ArtWhiteboards } from './whiteboard.ts';

// Art references' routes for LUDYN's window. Everything that changes a board answers only LUDYN's own window: members
// have no route to a board in the first version (their suggestions come in the second, through window passes). Reads
// are open to the app's token.

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can change art references.");
}

const str = (value: unknown) => (typeof value === 'string' ? value : undefined);

export function registerArtRoutes(router: Router, deps: { art: ArtReferences; styleBooks?: StyleBooks; whiteboards?: ArtWhiteboards; projectId(id: string): string }): void {
  const { art } = deps;
  if (deps.styleBooks) registerStyleBookRoutes(router, deps.styleBooks);
  if (deps.whiteboards) registerWhiteboardRoutes(router, art, deps.whiteboards);
  router.add('GET', '/projects/:projectId/art-boards', (request) => ({ status: 200, body: { boards: art.boards(deps.projectId(request.params['projectId']!)) } }));
  router.add('POST', '/projects/:projectId/art-boards', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 201, body: art.createBoard(deps.projectId(request.params['projectId']!), str(body['name']) ?? '', typeof body['inProject'] === 'boolean' ? body['inProject'] : undefined) };
  });
  router.add('GET', '/art-boards/:boardId', (request) => {
    const view = art.view(request.params['boardId']!);
    // The art page showing this board: it becomes the one the browser extension adds to.
    if (request.fromOwnWindow === true && request.query.get('opened') === '1') art.opened(view.board.id);
    return { status: 200, body: view };
  });
  // Where a file dropped on a whiteboard of this project goes: a board of this project only, the one used last,
  // else the first; none, and the page asks to make one first.
  router.add('GET', '/projects/:projectId/art-landing', (request) => ({ status: 200, body: { board: art.landingBoardIn(deps.projectId(request.params['projectId']!)) } }));
  // The hint that reference pictures might be packed into the game: once per project.
  router.add('GET', '/projects/:projectId/art-ignore-hint', (request) => ({ status: 200, body: art.ignoreHint(deps.projectId(request.params['projectId']!)) }));
  router.add('POST', '/projects/:projectId/art-ignore-hint', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const action = body['action'] === 'add' ? 'add' : body['action'] === 'decline' ? 'decline' : null;
    if (!action) throw new ApiError(422, 'invalid_action', 'action must be "add" or "decline".');
    return { status: 200, body: art.settleIgnoreHint(deps.projectId(request.params['projectId']!), { action }) };
  });
  // Part 3: rename, delete (undone with restore), export with sources.
  router.add('PATCH', '/art-boards/:boardId', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 200, body: art.renameBoard(request.params['boardId']!, str(body['name']) ?? '') };
  });
  router.add('POST', '/art-boards/:boardId/delete', (request) => {
    windowOnly(request);
    art.deleteBoard(request.params['boardId']!);
    return { status: 204 };
  });
  router.add('POST', '/art-boards/:boardId/restore', (request) => {
    windowOnly(request);
    return { status: 200, body: art.restoreBoard(request.params['boardId']!) };
  });
  router.add('POST', '/art-boards/:boardId/export', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const format = body['format'] === 'folder' ? 'folder' : body['format'] === 'html' ? 'html' : null;
    if (!format) throw new ApiError(422, 'invalid_format', 'format must be "html" or "folder".');
    return { status: 200, body: art.exportBoard(request.params['boardId']!, { format, onlyChosen: body['onlyChosen'] === true, marked: body['marked'] === true, ...(str(body['folder']) ? { folder: str(body['folder'])! } : {}) }) };
  });
  // A marked copy the window drew for the folder export it just made, as a PNG (raw bytes). Window only.
  router.add('PUT', '/art-exports/:exportId/marked/:refId', async (request) => {
    windowOnly(request);
    if (!request.readBytes) throw new ApiError(415, 'unsupported_media_type', 'Send the picture as application/octet-stream.');
    return { status: 200, body: art.saveMarkedCopy(request.params['exportId']!, request.params['refId']!, await request.readBytes(ART_FILE_MAX_BYTES)) };
  });
  router.add('POST', '/art-boards/:boardId/directions', (request) => {
    windowOnly(request);
    return { status: 201, body: art.addDirection(request.params['boardId']!) };
  });
  // A file the user dropped or picked (its path on this computer, from the window), or a pasted address.
  router.add('POST', '/art-boards/:boardId/refs', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const boardId = request.params['boardId']!;
    if (typeof body['path'] === 'string') return { status: 201, body: art.addFile(boardId, body['path'], { paste: body['paste'] === true }) };
    return { status: 201, body: art.addLink(boardId, str(body['url']) ?? '') };
  });
  // Fourth version (2.1): one picture pasted from the clipboard, its bytes as they are (a 20 MB picture is more than the
  // JSON limit in base64); what the clipboard said about it in the LUDYN-Paste header, JSON in base64url (all data: the
  // addresses are checked, nothing is fetched). Window only.
  router.add('POST', '/art-boards/:boardId/paste', async (request) => {
    windowOnly(request);
    let facts: Record<string, unknown> = {};
    try {
      const raw = request.header?.('LUDYN-Paste') ?? '';
      facts = raw === '' ? {} : (JSON.parse(Buffer.from(raw.slice(0, 16384), 'base64url').toString('utf8')) as Record<string, unknown>);
      if (typeof facts !== 'object' || facts === null || Array.isArray(facts)) facts = {};
    } catch {
      throw new ApiError(400, 'invalid_paste', 'LUDYN-Paste must be a JSON object in base64url.');
    }
    if (!request.readBytes) throw new ApiError(415, 'unsupported_media_type', 'Send the picture as application/octet-stream.');
    const bytes = await request.readBytes(PASTE_MAX_BYTES + 1);
    const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
    return {
      status: 201,
      body: art.pastePicture(request.params['boardId']!, bytes, { typeName: str(facts['typeName']), page: str(facts['page']), picture: str(facts['picture']), title: str(facts['title']), index: num(facts['index']), count: num(facts['count']) }),
    };
  });
  // 補上出處 for a picture pasted with no address.
  router.add('POST', '/art-refs/:refId/source', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 200, body: art.addSource(request.params['refId']!, str(body['url']) ?? '') };
  });
  // The marks on a picture (2.3), the whole list after each change in the mark view. Window only.
  router.add('PUT', '/art-refs/:refId/marks', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 200, body: art.setMarks(request.params['refId']!, body['marks'], body['base_revision']) };
  });
  // Second version: a picture the user pinned from the play window, base64, with its source as the pane left it. Window
  // only, like everything that changes a board: members have no pin tool and no route here.
  router.add('POST', '/art-boards/:boardId/pins', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const picture = str(body['picture']);
    if (!picture || !/^[A-Za-z0-9+/]+=*$/.test(picture)) throw new ApiError(422, 'invalid_picture', 'picture must be the picture in base64.');
    return {
      status: 201,
      body: art.pin(request.params['boardId']!, {
        picture: Buffer.from(picture, 'base64'),
        fileName: str(body['fileName']) ?? '',
        url: str(body['url']) ?? '',
        site: str(body['site']),
        author: str(body['author']),
        license: str(body['license']),
        licenseNote: str(body['licenseNote']),
        take: str(body['take']),
        directionId: body['directionId'] === null ? null : (str(body['directionId']) ?? null),
        noAiPage: body['noAiPage'] === true,
      }),
    };
  });
  // Second version: members' suggestions beside a board. Reading is open to the app's token; taking and not taking
  // answer only LUDYN's own window (the user's act; members suggest through their tool, never here).
  router.add('GET', '/art-boards/:boardId/suggestions', (request) => ({ status: 200, body: { suggestions: art.suggestions(request.params['boardId']!) } }));
  router.add('GET', '/art-suggestions/:suggestionId/picture', (request) => {
    const read = art.suggestionPicture(request.params['suggestionId']!);
    return { status: 200, file: { contentType: read.contentType, bytes: read.bytes } };
  });
  router.add('POST', '/art-suggestions/:suggestionId/take', (request) => {
    windowOnly(request);
    return { status: 201, body: art.takeSuggestion(request.params['suggestionId']!) };
  });
  router.add('POST', '/art-suggestions/:suggestionId/refuse', (request) => {
    windowOnly(request);
    return { status: 200, body: art.refuseSuggestion(request.params['suggestionId']!) };
  });
  router.add('POST', '/art-boards/:boardId/choose', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const directionId = body['directionId'] === null ? null : (str(body['directionId']) ?? null);
    return { status: 200, body: art.choose(request.params['boardId']!, directionId) };
  });
  router.add('PATCH', '/art-refs/:refId', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return {
      status: 200,
      body: art.update(request.params['refId']!, {
        take: str(body['take']),
        license: str(body['license']),
        licenseNote: str(body['licenseNote']),
        usable: typeof body['usable'] === 'boolean' ? body['usable'] : undefined,
        site: str(body['site']),
        author: str(body['author']),
        directionId: body['directionId'] === null ? null : str(body['directionId']),
      }),
    };
  });
  router.add('POST', '/art-refs/:refId/remove', (request) => {
    windowOnly(request);
    art.remove(request.params['refId']!);
    return { status: 204 };
  });
  router.add('POST', '/art-refs/:refId/restore', (request) => {
    windowOnly(request);
    return { status: 200, body: art.restore(request.params['refId']!) };
  });
  router.add('POST', '/art-refs/:refId/copy', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 201, body: art.copy(request.params['refId']!, str(body['boardId']) ?? '') };
  });
  router.add('GET', '/art-refs/:refId/file', (request) => ({ status: 200, file: art.readFile(request.params['refId']!) }));
  router.add('GET', '/art-refs/:refId/angle', (request) => ({ status: 200, file: art.readFile(request.params['refId']!, 'angle') }));
  // "存這個角度": a PNG drawn in the window (data: URL, base64), saved next to the 3D file.
  router.add('POST', '/art-refs/:refId/angle', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const data = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(str(body['dataUrl']) ?? '')?.[1];
    if (!data) throw new ApiError(422, 'not_a_png', 'dataUrl must be a PNG data: URL.');
    return { status: 200, body: art.saveAngle(request.params['refId']!, Buffer.from(data, 'base64')) };
  });
}

// The style book (third version): read by the window; every act is the user's, from LUDYN's own window only.
function registerStyleBookRoutes(router: Router, books: StyleBooks): void {
  router.add('GET', '/art-boards/:boardId/style-book', (request) => ({ status: 200, body: books.view(request.params['boardId']!) }));
  router.add('GET', '/art-boards/:boardId/style-book/ask', (request) => ({ status: 200, body: books.askOptions(request.params['boardId']!) }));
  router.add('POST', '/art-boards/:boardId/style-book/ask', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 201, body: books.ask(request.params['boardId']!, { memberId: str(body['memberId']) ?? '', colours: Array.isArray(body['colours']) ? (body['colours'] as string[]) : [] }) };
  });
  // Which mark a do or don't's reference is cited at (the user's choice). Window only.
  router.add('PUT', '/style-book-versions/:versionId/cite-mark', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const mark = body['mark'] === null ? null : typeof body['mark'] === 'number' ? body['mark'] : NaN;
    if (Number.isNaN(mark)) throw new ApiError(422, 'invalid_mark', 'mark must be a mark number or null.');
    return { status: 200, body: books.citeMark(request.params['versionId']!, { item: str(body['item']) ?? '', mark }) };
  });
  router.add('POST', '/style-book-versions/:versionId/take', async (request) => {
    windowOnly(request);
    return { status: 200, body: await books.take(request.params['versionId']!) };
  });
  router.add('POST', '/style-book-versions/:versionId/send-back', async (request) => {
    windowOnly(request);
    const text = (str((await request.readJsonObject())['text']) ?? '').trim();
    if (text === '') throw new ApiError(422, 'empty_message', 'Say what should be done again.');
    return { status: 200, body: books.sendBack(request.params['versionId']!, text) };
  });
  router.add('GET', '/projects/:projectId/style-books', (request) => ({ status: 200, body: books.forAssign(request.params['projectId']!) }));
  router.add('GET', '/quests/:questId/style-book', (request) => ({ status: 200, body: { boardId: books.boardOfQuest(request.params['questId']!) } }));
}

/**
 * The whiteboard (fourth version, part two). All of them answer only LUDYN's own window: members read the board as tidy
 * text through their tool, never the drawing itself.
 */
function registerWhiteboardRoutes(router: Router, art: ArtReferences, boards: ArtWhiteboards): void {
  router.add('GET', '/art-boards/:boardId/scene', (request) => {
    windowOnly(request);
    return { status: 200, body: boards.scene(request.params['boardId']!) };
  });
  router.add('PUT', '/art-boards/:boardId/scene', async (request) => {
    windowOnly(request);
    return { status: 200, body: boards.saveScene(request.params['boardId']!, await request.readJsonObject()) };
  });
  // The view last used, and the first-time line put away.
  router.add('PUT', '/art-boards/:boardId/view', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 200, body: art.setView(request.params['boardId']!, { view: body['view'], boardIntroSeen: body['boardIntroSeen'] }) };
  });
  // Choice 3: a direction removed, its references kept in Not grouped; and its 復原.
  router.add('POST', '/art-directions/:directionId/remove', (request) => {
    windowOnly(request);
    return { status: 200, body: art.removeDirection(request.params['directionId']!) };
  });
  router.add('POST', '/art-directions/:directionId/restore', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const refIds = Array.isArray(body['refIds']) ? (body['refIds'] as unknown[]).filter((one): one is string => typeof one === 'string') : [];
    return { status: 200, body: art.restoreDirection(request.params['directionId']!, { refIds, wasChosen: body['wasChosen'] === true }) };
  });
  router.add('POST', '/art-board-notes/:noteId/settle', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    boards.settle(request.params['noteId']!, { boardId: str(body['boardId']) ?? '', choice: body['choice'] });
    return { status: 204 };
  });
}

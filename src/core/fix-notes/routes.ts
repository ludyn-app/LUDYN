import { FIX_NOTE_MAX_BYTES, unpackFixNote } from '../../shared/fix-notes.ts';
import { ApiError, unprocessable } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { FixNotes } from './fix-notes.ts';
import type { ReceivedFixNotes } from './received.ts';
import type { FixNoteSending } from './sending.ts';

// Fix notes' routes (docs/api/fix-notes.md), for LUDYN's own window only: they are about LUDYN itself, so neither a member
// nor the phone has anything to do with them.

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can use fix notes.");
}
const numberOf = (request: ApiRequest): number => (/^[1-9]\d{0,8}$/.test(request.params['n'] ?? '') ? Number(request.params['n']) : 0);
async function bodyOf(request: ApiRequest) {
  if (!request.readBytes) throw new ApiError(415, 'unsupported_media_type', 'Send the fix note as application/octet-stream.');
  const body = unpackFixNote(await request.readBytes(FIX_NOTE_MAX_BYTES));
  if (!body) throw unprocessable('invalid_fix_note', 'This is not a fix note.');
  return { ...body, send: (body.draft as { send?: unknown } | null)?.send === true };
}

export function registerFixNoteRoutes(router: Router, { notes, sending, received }: { notes: FixNotes; sending: FixNoteSending; received: ReceivedFixNotes }): void {
  const add = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, work: (request: ApiRequest) => unknown, status = 200) =>
    router.add(method, path, async (request) => {
      windowOnly(request);
      const body = await work(request);
      return body === undefined ? { status: 204 } : { status, body };
    });
  const picture = (path: string, read: (request: ApiRequest) => { contentType: string; bytes: Buffer }) =>
    router.add('GET', path, (request) => {
      windowOnly(request);
      return { status: 200, file: read(request) };
    });

  add('GET', '/fix-notes', () => ({ items: sending.list(), folder: notes.folder }));
  add('GET', '/fix-notes/build', () => notes.build);
  add('GET', '/fix-notes/sending', () => sending.setup());
  add('POST', '/fix-notes/sending/told', () => sending.told());
  add('GET', '/fix-notes/received', () => received.list());
  add('POST', '/fix-notes/received/fetch', async () => {
    await received.fetch();
    return received.list();
  });
  picture('/fix-notes/received/:n/picture', (request) => received.picture(numberOf(request)));
  add('PATCH', '/fix-notes/received/:n', async (request) => received.setFixed(numberOf(request), (await request.readJsonObject())['fixedIn']));
  add('DELETE', '/fix-notes/received/:n', (request) => received.delete(numberOf(request)));

  add(
    'POST',
    '/fix-notes',
    async (request) => {
      const { draft, clean, picture: marked, goes, send } = await bodyOf(request);
      return sending.add(draft, clean, marked, goes, send);
    },
    201,
  );
  add('PUT', '/fix-notes/:n', async (request) => {
    const { draft, clean, picture: marked, goes, send } = await bodyOf(request);
    return sending.change(numberOf(request), draft, clean, marked, goes, send);
  });
  add('POST', '/fix-notes/:n/send', (request) => sending.send(numberOf(request)));
  add('POST', '/fix-notes/:n/withdraw', (request) => sending.withdraw(numberOf(request)));
  add('PATCH', '/fix-notes/:n', async (request) => {
    const { state } = await request.readJsonObject();
    if (state !== 'open' && state !== 'done') throw unprocessable('invalid_fix_note', 'state is "open" or "done".');
    return sending.setState(numberOf(request), state);
  });
  add('DELETE', '/fix-notes/:n', (request) => sending.delete(numberOf(request)));
  picture('/fix-notes/:n/:which', (request) => {
    const which = request.params['which'];
    if (which !== 'clean' && which !== 'picture') throw new ApiError(404, 'fix_note_not_found', 'No such picture.');
    return { contentType: 'image/png', bytes: notes.picture(numberOf(request), which) };
  });
}

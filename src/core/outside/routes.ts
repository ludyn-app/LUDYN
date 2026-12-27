import type { Language } from '../../shared/api-types.ts';
import { ApiError } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { OutsideWiring } from './wiring.ts';

// The window's routes for the member outside every project. Every act is the user's own, from LUDYN's own window: her
// CLI has tokens for its session's four endpoints only, which none of these accept.

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can do this.");
}

const languageOf = (value: unknown): Language => (value === 'en' ? 'en' : 'zh-TW');

/** `ready`: asks whether somebody is signed in to what her CLI would start with. */
export function registerOutsideRoutes(router: Router, wiring: OutsideWiring, ready: () => Promise<void>): void {
  const { outside } = wiring;
  router.add('GET', '/outside', (request) => ({ status: 200, body: wiring.view(languageOf(request.query.get('language'))) }));
  router.add('POST', '/outside/messages', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    await ready();
    return { status: 200, body: wiring.say(typeof body['text'] === 'string' ? body['text'] : '', languageOf(body['language'])) };
  });
  router.add('PATCH', '/outside', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const language = languageOf(body['language']);
    if (typeof body['folder'] === 'string') outside.setFolder(body['folder']);
    if (typeof body['roleId'] === 'string') outside.setRole(body['roleId'], language);
    return { status: 200, body: wiring.view(language) };
  });
  router.add('POST', '/outside/clear', (request) => {
    windowOnly(request);
    outside.clear();
    return { status: 204 };
  });
  router.add('POST', '/outside/cards/:cardId/take-back', (request) => {
    windowOnly(request);
    outside.takeBack(request.params['cardId']!);
    return { status: 204 };
  });
  router.add('POST', '/outside/cards/:cardId/answer', async (request) => {
    windowOnly(request);
    const { allow } = await request.readJsonObject();
    if (typeof allow !== 'boolean') throw new ApiError(422, 'invalid_answer', 'allow must be true or false.');
    outside.answerRead(request.params['cardId']!, allow);
    return { status: 204 };
  });
  // Her drafts, in the quest log of the project they are for.
  router.add('GET', '/projects/:projectId/quest-drafts', (request) => ({ status: 200, body: { items: outside.drafts(request.params['projectId']!) } }));
  router.add('POST', '/quest-drafts/:draftId/make', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 201, body: outside.makeDraft(request.params['draftId']!, typeof body['memberId'] === 'string' ? body['memberId'] : null, typeof body['scopeConfirmed'] === 'boolean' ? body['scopeConfirmed'] : undefined) };
  });
  router.add('POST', '/quest-drafts/:draftId/drop', (request) => {
    windowOnly(request);
    outside.dropDraft(request.params['draftId']!);
    return { status: 204 };
  });
}

import { CHOSEN_KINDS, FOLDER_OF, type ProjectPlaces } from './places.ts';
import type { PlaceKind } from '../../shared/places.ts';
import { ApiError, unprocessable } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';

// Where LUDYN keeps what it makes for a project (docs/api/places.md). Reading is open to the app's token; only LUDYN's
// own window moves anything.

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can change this.");
}
function kindsIn(body: Record<string, unknown>): PlaceKind[] {
  const { kinds } = body;
  if (!Array.isArray(kinds) || kinds.length === 0 || !kinds.every((kind) => typeof kind === 'string' && Object.hasOwn(FOLDER_OF, kind))) throw unprocessable('place_not_allowed', 'kinds lists what is to be moved.');
  return kinds as PlaceKind[];
}

export function registerPlacesRoutes(router: Router, deps: { places: ProjectPlaces; projectId(id: string): string }): void {
  const { places } = deps;
  const pid = (request: ApiRequest) => deps.projectId(request.params['projectId']!);
  router.add('GET', '/projects/:projectId/places', (request) => ({ status: 200, body: places.view(pid(request)) }));
  router.add('POST', '/projects/:projectId/places/move', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 200, body: places.move(pid(request), kindsIn(body), body['to'] === 'project' ? 'project' : 'ludyn') };
  });
  router.add('POST', '/projects/:projectId/places/keep', async (request) => {
    windowOnly(request);
    places.keep(pid(request), kindsIn(await request.readJsonObject()).filter((kind) => CHOSEN_KINDS.includes(kind)));
    return { status: 200, body: places.view(pid(request)) };
  });
  router.add('PUT', '/projects/:projectId/places/codex', async (request) => {
    windowOnly(request);
    const { yes } = await request.readJsonObject();
    if (typeof yes !== 'boolean') throw unprocessable('invalid_answer', 'yes must be true or false.');
    places.answerCodex(pid(request), yes);
    return { status: 200, body: places.view(pid(request)) };
  });
}

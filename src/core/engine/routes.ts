import { ApiError, notFound } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { Engines } from './engines.ts';
import type { EngineTurns } from './turns.ts';

// Settings › Game engine. Connecting is the user's alone, from LUDYN's own window.

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can do this.");
}

export function registerEngineRoutes(router: Router, deps: { engines: Engines; turns: EngineTurns; project(id: string): string }): void {
  const { engines } = deps;
  const view = (projectId: string) => {
    const now = engines.view(projectId);
    if (!now) throw notFound('engine_not_found', 'No game engine was recognised in this project.');
    return { status: 200, body: now };
  };
  router.add('GET', '/projects/:projectId/engine', (request) => view(deps.project(request.params.projectId!)));
  router.add('POST', '/projects/:projectId/engine/check', async (request) => {
    const projectId = deps.project(request.params.projectId!);
    if (engines.linkOf(projectId)) await engines.look(projectId);
    return view(projectId);
  });
  router.add('POST', '/projects/:projectId/engine/connect', async (request) => {
    windowOnly(request);
    return { status: 200, body: await engines.connect(deps.project(request.params.projectId!), String((await request.readJsonObject())['seen'] ?? '')) };
  });
  router.add('POST', '/projects/:projectId/engine/reconnect', async (request) => {
    windowOnly(request);
    const projectId = deps.project(request.params.projectId!);
    await engines.reconnect(projectId);
    return view(projectId);
  });
  const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []);
  router.add('PUT', '/projects/:projectId/engine/roles', async (request) => {
    windowOnly(request);
    const projectId = deps.project(request.params.projectId!);
    engines.setRoles(projectId, names((await request.readJsonObject())['roles']));
    return view(projectId);
  });
  // The user looked at tools whose input changed (what was shown: each name with its definition).
  router.add('POST', '/projects/:projectId/engine/tools/looked', async (request) => {
    windowOnly(request);
    const projectId = deps.project(request.params.projectId!);
    const given = (await request.readJsonObject())['tools'];
    const looked = (Array.isArray(given) ? given : []) as Array<{ name?: unknown; definition?: unknown } | null>;
    engines.toolsLooked(projectId, looked.map((one) => ({ name: String(one?.name ?? ''), definition: String(one?.definition ?? '') })));
    return view(projectId);
  });
  // The user takes the editor back from whoever has it.
  router.add('POST', '/projects/:projectId/engine/take-back', (request) => {
    windowOnly(request);
    const projectId = deps.project(request.params.projectId!);
    deps.turns.recall(projectId);
    return view(projectId);
  });
  // For My Desk: what members wait for the user to do in the editor; for the member cards: who has an editor.
  router.add('GET', '/engines/now', () => ({ status: 200, body: { waits: deps.turns.waits(), holders: deps.turns.holders() } }));
  router.add('DELETE', '/projects/:projectId/engine', (request) => {
    windowOnly(request);
    engines.disconnect(deps.project(request.params.projectId!));
    return { status: 204 };
  });
}

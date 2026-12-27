import { ApiError } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { Gdd } from './gdd.ts';

// The GDD area's routes for LUDYN's window. Making the folder and rewriting it answer only LUDYN's own window; members
// have no route here (their way to change the design doc stays propose_design_edit). Reads are open to the app's
// token.

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can change the GDD.");
}

export function registerGddRoutes(router: Router, deps: { gdd: Gdd; projectId(id: string): string; language(): 'zh-TW' | 'en' }): void {
  const { gdd } = deps;
  router.add('GET', '/projects/:projectId/gdd', (request) => ({ status: 200, body: gdd.view(deps.projectId(request.params['projectId']!)) }));
  router.add('POST', '/projects/:projectId/gdd', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const folder = typeof body['folder'] === 'string' ? body['folder'] : undefined;
    return { status: 201, body: gdd.create(deps.projectId(request.params['projectId']!), { folder, inProject: body['inProject'] === true, language: deps.language() }) };
  });
  router.add('POST', '/projects/:projectId/gdd/rewrite', (request) => {
    windowOnly(request);
    return { status: 200, body: gdd.rewriteAll(deps.projectId(request.params['projectId']!)) };
  });
  router.add('GET', '/projects/:projectId/gdd/pages/:pageId', (request) => ({ status: 200, body: gdd.page(deps.projectId(request.params['projectId']!), request.params['pageId']!) }));
  // Reading back: only the boss confirms or puts back, from LUDYN's own window.
  router.add('POST', '/projects/:projectId/gdd/pages/:pageId/confirm', async (request) => {
    windowOnly(request);
    return { status: 200, body: await gdd.confirm(deps.projectId(request.params['projectId']!), request.params['pageId']!) };
  });
  // 我來合併: the merged text of a page in conflict, then 是我改的.
  router.add('POST', '/projects/:projectId/gdd/pages/:pageId/merge', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    if (typeof body['body'] !== 'string') throw new ApiError(400, 'bad_body', 'body must be text.');
    return { status: 200, body: await gdd.merge(deps.projectId(request.params['projectId']!), request.params['pageId']!, body['body']) };
  });
  router.add('POST', '/projects/:projectId/gdd/pages/:pageId/revert', (request) => {
    windowOnly(request);
    return { status: 200, body: gdd.revert(deps.projectId(request.params['projectId']!), request.params['pageId']!) };
  });
  // A page copied in the folder: 是我加的 / 不要這一頁.
  router.add('POST', '/projects/:projectId/gdd/copies/:copyId/add', async (request) => {
    windowOnly(request);
    return { status: 200, body: await gdd.addCopy(deps.projectId(request.params['projectId']!), request.params['copyId']!) };
  });
  router.add('POST', '/projects/:projectId/gdd/copies/:copyId/drop', (request) => {
    windowOnly(request);
    return { status: 200, body: gdd.dropCopy(deps.projectId(request.params['projectId']!), request.params['copyId']!) };
  });
  router.add('GET', '/projects/:projectId/gdd/pages/:pageId/put-back', (request) => ({ status: 200, body: gdd.putBackText(deps.projectId(request.params['projectId']!), request.params['pageId']!) }));
}

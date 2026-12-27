import { ApiError, unprocessable } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { PassExpiry, WindowPass, WindowPasses } from './passes.ts';
import type { PlaySignIns } from './sign-ins.ts';

// The window passes' routes for LUDYN's window. Only the window: a member never answers a pass, the phone neither.
// The pass id in the path is the only id trusted from a request, and only to find that one pass; the project comes
// from the pass itself.

export interface PlayRouteDeps {
  passes: WindowPasses;
  /** "請你登入" lines on the desk. */
  signIns: PlaySignIns;
  /** The project's id when it exists (throws project_not_found otherwise). */
  projectId(id: string): string;
}

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can answer a window pass.");
}

const LEVELS = new Set(['view', 'operate']);
const EXPIRIES = new Set(['quest_end', '30m', '2h']);

/** The body of "准": level and expires are optional; anything else given for them is an argument error, not a guess. */
function grantInput(input: Record<string, unknown>): { level?: 'view' | 'operate'; expires?: PassExpiry; heldMs?: unknown } {
  const out: { level?: 'view' | 'operate'; expires?: PassExpiry; heldMs?: unknown } = { heldMs: input['heldMs'] };
  if (input['level'] !== undefined) {
    if (typeof input['level'] !== 'string' || !LEVELS.has(input['level'])) throw unprocessable('invalid_argument', 'level is "view" or "operate".');
    out.level = input['level'] as 'view' | 'operate';
  }
  if (input['expires'] !== undefined) {
    if (typeof input['expires'] !== 'string' || !EXPIRIES.has(input['expires'])) throw unprocessable('invalid_argument', 'expires is "quest_end", "30m" or "2h".');
    out.expires = input['expires'] as PassExpiry;
  }
  return out;
}

export function registerPlayRoutes(router: Router, deps: PlayRouteDeps): void {
  // The project's passes that still matter: waiting for an answer, or granted and not ended, oldest first.
  router.add('GET', '/projects/:projectId/window-passes', (request) => {
    windowOnly(request);
    const projectId = deps.projectId(request.params['projectId']!);
    const list: WindowPass[] = deps.passes.current(projectId);
    return { status: 200, body: { items: list } };
  });
  router.add('POST', '/window-passes/:passId/grant', async (request) => {
    windowOnly(request);
    // A heavy item: held long enough (heldMs), then in wet ink before it counts.
    return { status: 200, body: deps.passes.stampGrant(request.params['passId']!, grantInput(await request.readJsonObject())) };
  });
  router.add('POST', '/window-passes/:passId/refuse', (request) => {
    windowOnly(request);
    return { status: 200, body: deps.passes.stampRefuse(request.params['passId']!) };
  });
  // Wet ink: take the answer back, or send it before the ink is dry.
  router.add('POST', '/window-passes/:passId/withdraw', (request) => {
    windowOnly(request);
    return { status: 200, body: deps.passes.withdraw(request.params['passId']!) };
  });
  router.add('POST', '/window-passes/:passId/send-now', (request) => {
    windowOnly(request);
    return { status: 200, body: deps.passes.sendNow(request.params['passId']!) };
  });
  // "請你登入": the open lines for the desk, of one project when ?projectId is given; both only from the window.
  router.add('GET', '/play/sign-ins', (request) => {
    // Only the window, like the window passes' list: a line carries the tab's address.
    windowOnly(request);
    const asked = request.query.get('projectId');
    return { status: 200, body: { items: deps.signIns.open(asked ? deps.projectId(asked) : undefined) } };
  });
  router.add('POST', '/play/sign-ins/:signInId/done', (request) => {
    windowOnly(request);
    deps.signIns.done(request.params['signInId']!);
    return { status: 204 };
  });
  router.add('POST', '/window-passes/:passId/revoke', (request) => {
    windowOnly(request);
    return { status: 200, body: deps.passes.revoke(request.params['passId']!) };
  });
}

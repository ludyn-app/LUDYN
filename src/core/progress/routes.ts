import { ApiError } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { Dispatch } from '../dispatch/dispatch.ts';
import type { Milestones } from './milestones.ts';
import type { NextStepList } from './next-steps.ts';
import type { Progress } from './progress.ts';
import type { WorkBoard } from './work-board.ts';

// The progress page's routes (docs/api/progress.md). Reading is open to the app's token; only LUDYN's own window changes
// anything here.

export interface ProgressRouteDeps {
  progress: Progress;
  next: NextStepList;
  milestones: Milestones;
  board: WorkBoard;
  dispatch: Dispatch;
  /** Throws not found for an unknown project. */
  projectId(id: string): string;
}

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can change this.");
}

export function registerProgressRoutes(router: Router, deps: ProgressRouteDeps): void {
  const { progress, next, milestones } = deps;
  const pid = (request: ApiRequest) => deps.projectId(request.params['projectId']!);

  router.add('GET', '/projects/:projectId/progress', (request) => ({ status: 200, body: progress.of(pid(request)) }));
  router.add('GET', '/projects/:projectId/next-steps', async (request) => ({ status: 200, body: await next.of(pid(request)) }));

  // ---- the work board (docs/api/work-board.md) ----
  const { board } = deps;
  const own = (method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, work: (request: ApiRequest, body: Record<string, unknown>) => unknown) =>
    router.add(method, path, async (request) => {
      windowOnly(request);
      const body = work(request, method === 'DELETE' ? {} : await request.readJsonObject().catch(() => ({})));
      return body === undefined ? { status: 204 } : { status: 200, body };
    });
  const id = (request: ApiRequest) => request.params['id']!;
  router.add('GET', '/projects/:projectId/work-list', (request) => ({ status: 200, body: board.of(pid(request)) }));
  own('POST', '/projects/:projectId/work-items', (request, body) => board.add(pid(request), body));
  own('POST', '/projects/:projectId/work-items/hand-out', (request, body) => board.handOut(pid(request), body));
  own('PATCH', '/work-items/:id', (request, body) => board.change(id(request), body));
  own('DELETE', '/work-items/:id', (request) => board.remove(id(request)));
  own('PUT', '/work-items/:id/waits', (request, body) => board.setWaits(id(request), body));
  own('POST', '/work-items/:id/take-back', (request, body) => board.takeBack(id(request), body));
  own('POST', '/work-items/:id/proposals', (request, body) => board.askProposal(id(request), body));
  own('PATCH', '/work-proposals/:id', (request, body) => board.changeProposal(id(request), body));
  own('POST', '/work-proposals/:id/put-in', (request) => board.putIn(id(request)));
  own('DELETE', '/work-proposals/:id', (request) => board.dropProposal(id(request)));

  // ---- handing out by role (docs/api/work-board.md) ----
  const { dispatch } = deps;
  own('POST', '/work-items/:id/run', (request, body) => dispatch.begin(id(request), body));
  own('POST', '/work-runs/:id/yes', (request, body) => dispatch.yes(id(request), body));
  own('POST', '/work-runs/:id/pause', (request) => dispatch.pause(id(request)));
  own('POST', '/work-runs/:id/go-on', (request, body) => dispatch.goOn(id(request), body));
  own('POST', '/work-runs/:id/stop', (request) => dispatch.stop(id(request)));
  own('POST', '/work-items/:id/again', (request, body) => dispatch.again(id(request), body));
  own('POST', '/work-items/:id/leave-out', (request) => dispatch.leaveOut(id(request)));
  own('POST', '/work-items/:id/test-myself', (request) => dispatch.testMyself(id(request)));

  router.add('POST', '/projects/:projectId/milestones',async (request) => {
    windowOnly(request);
    return { status: 201, body: milestones.create(pid(request), await request.readJsonObject()) };
  });
  router.add('PATCH', '/milestones/:milestoneId', async (request) => {
    windowOnly(request);
    milestones.change(request.params['milestoneId']!, await request.readJsonObject());
    return { status: 204 };
  });
  router.add('DELETE', '/milestones/:milestoneId', (request) => {
    windowOnly(request);
    milestones.remove(request.params['milestoneId']!);
    return { status: 204 };
  });
  for (const [method, without] of [['PUT', true], ['DELETE', false]] as const) {
    router.add(method, '/projects/:projectId/chapters-without-work/:chapterId', (request) => {
      windowOnly(request);
      next.chapterWithoutWork(pid(request), request.params['chapterId']!, without);
      return { status: 204 };
    });
  }
  router.add('PUT', '/projects/:projectId/skipped-steps/:rule', (request) => {
    windowOnly(request);
    next.skip(pid(request), request.params['rule']!);
    return { status: 204 };
  });
  router.add('DELETE', '/projects/:projectId/skipped-steps/:rule', (request) => {
    windowOnly(request);
    next.bringBack(pid(request), request.params['rule']!);
    return { status: 204 };
  });
}

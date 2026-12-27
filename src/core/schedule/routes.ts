import { ApiError } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { Schedules } from './schedules.ts';

// The window's routes for scheduled things. Every act is the user's own, from LUDYN's own window: what runs by itself
// is only what they put there.

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can change the schedule.");
}

export function registerScheduleRoutes(router: Router, schedules: Schedules, projectId: (id: string) => string): void {
  router.add('GET', '/projects/:projectId/schedules', (request) => ({ status: 200, body: { items: schedules.list(projectId(request.params['projectId']!)) } }));
  router.add('POST', '/projects/:projectId/schedules', async (request) => {
    windowOnly(request);
    return { status: 201, body: schedules.create(projectId(request.params['projectId']!), await request.readJsonObject()) };
  });
  router.add('GET', '/schedules/missed', () => ({ status: 200, body: { items: schedules.missed() } }));
  router.add('POST', '/schedules/missed/seen', (request) => {
    windowOnly(request);
    schedules.seen();
    return { status: 204 };
  });
  router.add('PATCH', '/schedules/:scheduleId', async (request) => {
    windowOnly(request);
    return { status: 200, body: schedules.update(request.params['scheduleId']!, await request.readJsonObject()) };
  });
  router.add('DELETE', '/schedules/:scheduleId', (request) => {
    windowOnly(request);
    schedules.remove(request.params['scheduleId']!);
    return { status: 204 };
  });
  router.add('POST', '/schedules/:scheduleId/start', (request) => {
    windowOnly(request);
    return { status: 200, body: schedules.startMissed(request.params['scheduleId']!) };
  });
}

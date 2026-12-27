import { ApiError } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { LessonsFromWork } from '../knowledge/lessons-from-work.ts';
import type { Numbers } from './numbers.ts';

// The numbers page's routes. Goals are the user's alone, so changing one, and running a
// simulation as the user, answer only LUDYN's own window.

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can do this.");
}

export function registerNumberRoutes(router: Router, deps: { numbers: Numbers; fromWork: LessonsFromWork; projectId(id: string): string; questId(id: string): string }): void {
  const { numbers, fromWork } = deps;
  const project = (request: ApiRequest) => deps.projectId(request.params['projectId']!);
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

  router.add('GET', '/projects/:projectId/numbers', (request) => ({ status: 200, body: numbers.page(project(request)) }));
  router.add('POST', '/projects/:projectId/number-goals', async (request) => {
    windowOnly(request);
    return { status: 201, body: numbers.addGoal(project(request), await request.readJsonObject()) };
  });
  router.add('PATCH', '/number-goals/:goalId', async (request) => {
    windowOnly(request);
    return { status: 200, body: numbers.changeGoal(request.params['goalId']!, await request.readJsonObject()) };
  });
  router.add('DELETE', '/number-goals/:goalId', (request) => {
    windowOnly(request);
    numbers.removeGoal(request.params['goalId']!);
    return { status: 204 };
  });
  router.add('POST', '/number-goals/:goalId/restore', (request) => {
    windowOnly(request);
    return { status: 200, body: numbers.restoreGoal(request.params['goalId']!) };
  });
  // The same kind of record as on a quest's estimate: it is kept on the estimate the goal goes by now.
  router.add('POST', '/number-goals/:goalId/actuals', async (request) => {
    const body = await request.readJsonObject();
    return { status: 201, body: fromWork.addActualByBoss(numbers.estimateIdOf(request.params['goalId']!), body) };
  });

  router.add('POST', '/projects/:projectId/simulation-runs', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const input = { example: body['example'] === true, change: body['change'], goals: body['goals'], runs: body['runs'], seed: body['seed'], ...(text(body['forGoal']) ? { forGoal: text(body['forGoal'])! } : {}), ...(text(body['script']) ? { script: text(body['script'])! } : {}), ...(text(body['base']) ? { base: text(body['base'])! } : {}) };
    return { status: 201, body: await numbers.run(project(request), { kind: 'boss', id: 'boss' }, input) };
  });
  router.add('GET', '/simulation-runs/:runId', (request) => ({ status: 200, body: numbers.view(request.params['runId']!) }));
  router.add('GET', '/simulation-runs/:runId/source', (request) => ({ status: 200, body: { text: numbers.source(request.params['runId']!) } }));
  router.add('GET', '/simulation-runs/:runId/source-diff', (request) => ({ status: 200, body: { items: numbers.sourceDiff(request.query.get('from') ?? '', request.params['runId']!) } }));
  router.add('GET', '/simulation-runs/:runId/compare', (request) => ({ status: 200, body: numbers.compare(request.query.get('from') ?? '', request.params['runId']!) }));
  router.add('POST', '/simulation-runs/:runId/recheck', async (request) => {
    windowOnly(request);
    return { status: 200, body: await numbers.recheck(request.params['runId']!) };
  });
  router.add('GET', '/quests/:questId/simulations', (request) => ({ status: 200, body: numbers.ofQuest(deps.questId(request.params['questId']!)) }));
}

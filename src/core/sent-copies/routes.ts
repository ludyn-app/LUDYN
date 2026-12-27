import { ApiError, badRequest } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { SentCopies } from './sent-copies.ts';

// The window's routes for priority 8, "see what they were sent". Every one is for LUDYN's own window only: the copies
// hold the member's code and conversation, and LUDYN hands them to no one else.

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can see what a member was sent.");
}

export interface SentCopyRoutesInput {
  copies: SentCopies;
  /** Throws member_not_found for a member that is not there; the folder the member works in otherwise. */
  memberFolder(memberId: string): string | undefined;
}

export function registerSentCopyRoutes(router: Router, { copies, memberFolder }: SentCopyRoutesInput): void {
  const member = (request: ApiRequest) => {
    windowOnly(request);
    const memberId = request.params['memberId']!;
    return { memberId, folder: memberFolder(memberId) };
  };
  router.add('GET', '/members/:memberId/sent-copies', (request) => {
    const { memberId, folder } = member(request);
    return { status: 200, body: copies.state(memberId, folder) };
  });
  router.add('PUT', '/members/:memberId/sent-copies/keeping', async (request) => {
    const { memberId, folder } = member(request);
    const body = await request.readJsonObject();
    if (typeof body['on'] !== 'boolean') throw badRequest('invalid_keeping', '"on" must be true or false.');
    copies.keep(memberId, body['on'], folder);
    return { status: 200, body: copies.state(memberId, folder) };
  });
  router.add('DELETE', '/members/:memberId/sent-copies', (request) => {
    const { memberId, folder } = member(request);
    copies.deleteAll(memberId);
    return { status: 200, body: copies.state(memberId, folder) };
  });
  router.add('GET', '/members/:memberId/sent-copies/search', async (request) => {
    const { memberId } = member(request);
    return { status: 200, body: await copies.search(memberId, request.query.get('words') ?? '') };
  });
  router.add('GET', '/members/:memberId/sent-copies/requests/:requestId', (request) => {
    const { memberId } = member(request);
    return { status: 200, body: copies.detail(memberId, request.params['requestId']!) };
  });
}

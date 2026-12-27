import type { People } from '../core/people/people.ts';

/** What GET /projects/{id}/team answers: the board of one project (docs/api/people.md). */
export type TeamBoard = ReturnType<People['view']>;

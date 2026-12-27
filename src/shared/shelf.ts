import type { Shelf } from '../core/knowledge/shelf.ts';
import type { StudioShelf } from '../core/knowledge/studio.ts';

// What the Shelf routes answer (docs/api/knowledge.md).
export type LessonView = Awaited<ReturnType<Shelf['list']>>[number];
export type LessonDetail = ReturnType<Shelf['lesson']>;
/** One time a lesson was put in front of a member. */
export type LessonUse = ReturnType<Shelf['uses']>[number];
export type ShelfActivity = Omit<ReturnType<Shelf['activity']>[number], 'entity'> & { entity: string; reverted?: boolean };
export type ShelfDeskLine =
  | ReturnType<Shelf['deskLines']>[number]
  | { kind: 'wiki' | 'roundtable' | 'tidy' | 'fold'; projectId: string; count: number }
  // mapId: a map with a proposal waiting, which the line opens.
  | { kind: 'sysmap'; projectId: string; count: number; mapId: string }
  // A studio lesson doubted in 2 or more projects: not of one project.
  | { kind: 'studio_doubted'; projectId: string; count: number; lessonId: string; claim: string };

// The studio shelf (docs/api/knowledge.md).
export type StudioLessonView = ReturnType<StudioShelf['view']>;
export type StudioSnapshot = Awaited<ReturnType<StudioShelf['snapshotOf']>>;
export type StudioProposal = ReturnType<StudioShelf['proposals']>[number];

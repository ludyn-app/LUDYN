import type { LessonsFromWork } from '../core/knowledge/lessons-from-work.ts';

// What the routes of lessons kept from the work answer (docs/api/knowledge.md).
export type UsedLesson = ReturnType<LessonsFromWork['usedLessons']>[number];
export type QuestFinding = ReturnType<LessonsFromWork['findings']>[number];
export type QuestEstimate = ReturnType<LessonsFromWork['estimates']>[number];
export type EstimateGap = ReturnType<LessonsFromWork['deskLines']>[number];
export type SentBack = Awaited<ReturnType<LessonsFromWork['sendBack']>>;
export type TakenIn = Awaited<ReturnType<LessonsFromWork['accept']>>;

/** A reason kept as a lesson shorter than this gets a hint (6). The same number as the core's. */
export const SHORT_REASON = 6;

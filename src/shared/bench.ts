import type { Bench } from '../core/knowledge/bench.ts';
import type { Intake } from '../core/knowledge/intake.ts';

// What the knowledge routes answer (docs/api/knowledge.md).
export type BenchBoard = ReturnType<Bench['board']>;
export type BenchPile = BenchBoard['piles'][number];
export type BenchScrap = BenchPile['scraps'][number];
export type ScrapDetail = ReturnType<Bench['scrap']>;
export type QuestOrigin = ReturnType<Bench['originsOfQuest']>[number];
export type WokeScrap = ReturnType<Bench['woke']>[number];
export type IntakeSplit = import('./intake.ts').IntakeSplitResult;
export type IntakeRecord = ReturnType<Intake['record']>;
export interface ScrapContentShape {
  body: string;
  checklist: Array<{ text: string; done: boolean }>;
  topics: string[];
  openQuestions: string[];
}

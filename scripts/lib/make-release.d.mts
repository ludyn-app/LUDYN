import type { KeyObject } from 'node:crypto';

export interface ReleaseFile {
  name: string;
  size: number;
  sha256: string;
}
export type ReleaseNotes = Partial<Record<'zh-TW' | 'en', string>>;

export const LANGUAGES: readonly ['zh-TW', 'en'];
export const APP_FOLDER: string;
export function publicHalf(key: KeyObject): string;
export function readSigningKey(file: string): KeyObject;
export function readNotes(folder: string, version: string): { notes: ReleaseNotes; problems: string[] };
export function beforeBuilding(what: { version: string; config: { updatePublicKey: string; feedbackUrl: string }; notesFolder: string; keyFile: string; outFolder: string; changed: string[] }): string[];
export function filesIn(folder: string): Map<string, string>;
export function makeFiles(what: { outFolder: string; version: string; notes: ReleaseNotes; privateKey: KeyObject; updatePublicKey: string; minElectron: string; publishedAt: string }): ReleaseFile[];
export function releasePage(what: { version: string; commit: string; notes: ReleaseNotes; files: ReleaseFile[] }): { page: string; list: string };

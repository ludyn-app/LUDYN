// Types for fake-github.mjs.
import type { KeyObject } from 'node:crypto';
export interface FakeGithub {
  url: string;
  releases: string;
  publicKey: string;
  privateKey: KeyObject;
  offline: boolean;
  trouble: boolean;
  ranges: Array<string | null>;
  asks: string[];
  brought: Set<string>;
  publish(options: { version: string; file: Buffer; minElectron?: string; notes?: { 'zh-TW'?: string; en?: string } | null; name?: string; more?: Record<string, unknown>; key?: KeyObject }): string;
  unpublish(): void;
  tamper(from: string, to: string): void;
  serveFile(bytes: Buffer): void;
  /** The next file is cut off after so many bytes, once `arrived` says that some of them are there. */
  cutAfter(bytes: number, arrived: () => boolean): void;
  close(): Promise<void>;
}
export function startFakeGithub(): Promise<FakeGithub>;

import type { KeyObject } from 'node:crypto';
export const MANIFEST_FILE: string;
export function signedManifest(manifest: Record<string, unknown>, privateKey: KeyObject): string;

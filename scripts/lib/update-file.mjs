// The signed facts of a version, one of the files of its Release (read by src/core/update/update.ts readManifest):
// { "text": "<the manifest as JSON text>", "signature": "<Base64, Ed25519 over that whole text>" }.
// The signature is over the text as it stands, so a field added later is signed too, and an older LUDYN still takes it.

import { sign } from 'node:crypto';

/** The file's name in the Release (MANIFEST_FILE in src/core/update/update.ts). */
export const MANIFEST_FILE = 'ludyn-update.json';

/** `manifest`: { version, file, sha256, size, minElectron, publishedAt, notes: { 'zh-TW', en } | null }. */
export function signedManifest(manifest, privateKey) {
  const text = JSON.stringify(manifest, null, 2);
  return JSON.stringify({ text, signature: sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64') });
}

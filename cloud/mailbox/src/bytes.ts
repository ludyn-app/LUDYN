// Small byte helpers on Web standards only (Web Crypto, typed arrays): the same code runs in a Cloudflare Worker and in
// node (tests, the local server). Nothing here imports a node module.

export function base64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** `bytes` random bytes, base64url without padding (ids and keys). */
export function fresh(bytes: number): string {
  const value = crypto.getRandomValues(new Uint8Array(bytes));
  return base64(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** SHA-256 of a key's UTF-8 text, base64: what the mailbox keeps instead of the key. */
export async function hashOf(key: string): Promise<string> {
  return base64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))));
}

/** Whether `key` hashes to `hash`, comparing every byte (the time does not depend on where they differ). */
export async function matches(key: string | undefined, hash: string): Promise<boolean> {
  if (typeof key !== 'string') return false;
  const a = fromBase64(await hashOf(key));
  const b = fromBase64(hash);
  if (a.length !== b.length) return false;
  let differ = 0;
  for (let i = 0; i < a.length; i++) differ |= a[i]! ^ b[i]!;
  return differ === 0;
}

/** Two strings equal, compared in full (for the proxy's key). */
export function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let differ = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) differ |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return differ === 0;
}

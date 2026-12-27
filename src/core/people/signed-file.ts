import { keyIdOf, sha256Hex, signText, verifyText, type DeviceKeys, type PublicKeys } from './crypto.ts';

// One file of the team data: signed JSON, named by the SHA-256 of its content. The name is worked out again at every
// read, so nobody can put other content under a name that is there already.

export interface Signed {
  body: string;
  sig: string;
}

export interface NamedFile {
  path: string;
  data: string;
  /** The SHA-256 of the content: the file's name, and the id of a record. */
  hash: string;
}

/** Who wrote one record or one line of the team list, as the team sees it now. */
export type Standing = 'member' | 'guest';

const written = (signed: Signed): string => JSON.stringify({ body: signed.body, sig: signed.sig });

/** Signs a body and names the file: `before` is the folder, with the number of a line of the team list. */
export function signedFile(before: string, body: unknown, keys: DeviceKeys): NamedFile {
  const text = JSON.stringify(body);
  const data = written({ body: text, sig: signText(text, keys.signPrivate) });
  const hash = sha256Hex(data);
  return { path: `${before}${hash}.json`, data, hash };
}

/**
 * What a file says, or undefined when its content is not the one it is named after. Only the one way LUDYN writes a file is
 * taken: the same signed text with a space more would otherwise be a second file of the same thing.
 */
export function readNamed<T>(hash: string, data: Buffer): { signed: Signed; body: T } | undefined {
  if (sha256Hex(data) !== hash) return undefined;
  try {
    const value = JSON.parse(data.toString('utf8')) as Partial<Signed>;
    if (typeof value.body !== 'string' || typeof value.sig !== 'string') return undefined;
    const signed: Signed = { body: value.body, sig: value.sig };
    if (written(signed) !== data.toString('utf8') || Buffer.from(signed.sig, 'base64').toString('base64') !== signed.sig) return undefined;
    const body = JSON.parse(signed.body) as unknown;
    return body && typeof body === 'object' ? { signed, body: body as T } : undefined;
  } catch {
    return undefined;
  }
}

export const signedBy = (signed: Signed, keys: PublicKeys): boolean => verifyText(signed.body, signed.sig, keys.sign);
export const keysAre = (keys: PublicKeys | undefined, keyId: string): keys is PublicKeys => !!keys && typeof keys.sign === 'string' && keyIdOf(keys.sign) === keyId;

/** Of the two contents two copies have under one path, the one the path is the name of; undefined when neither is. */
export function rightOne(file: string, contents: readonly Buffer[]): Buffer | undefined {
  const hash = /([0-9a-f]{64})\.json$/.exec(file)?.[1];
  return hash ? contents.find((data) => sha256Hex(data) === hash) : undefined;
}

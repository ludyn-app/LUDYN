// Whether anyone can see the repository. LUDYN asks the same remote the way git begins to read a repository, once, with
// nothing in it that says who asks: not through git, whose settings could add a password (measured: the address, a
// header for one host, the home folder's own files, a program that answers for the user).

/** Three answers. 'unknown' is never taken for "not public". */
export type Publicity = 'public' | 'not-public' | 'unknown';

export interface PlainAnswer {
  status: number;
  /** Where it points to, for a 3xx. */
  location: string | null;
  contentType: string;
  /** The first bytes of the content, as many as came; FIRST_LINE is enough. */
  start: string;
}
/** One GET without a password, a cookie or following anything; throws when there is no answer. */
export type PlainGet = (url: string, signal: AbortSignal) => Promise<PlainAnswer>;

const FIRST_LINE = '001e# service=git-upload-pack\n';
export const ENOUGH = FIRST_LINE.length;
const CONTENT_TYPE = 'application/x-git-upload-pack-advertisement';
const GIVE_UP_MS = 10_000;
const MOST_HOPS = 3;

/** The remote's https address without name, password or anything after it; null when it has none that is known. */
export function httpsOf(remote: string): string | null {
  // git@github.com:owner/repo.git, ssh://git@github.com/owner/repo.git and the one for port 443.
  const ssh = /^(?:ssh:\/\/)?(?:[^@/\s]+@)?(?:ssh\.)?github\.com(?::\d+\/|[:/])\/?([^\s?#]+)$/i.exec(/^(?:https?|git|file):/i.test(remote) ? '' : remote.trim());
  let url: URL;
  try {
    url = new URL(ssh ? `https://github.com/${ssh[1]}` : remote.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname === '') return null;
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

export async function askWhetherPublic(remote: string, get: PlainGet, giveUpMs = GIVE_UP_MS): Promise<Publicity> {
  const address = httpsOf(remote);
  if (!address) return 'unknown';
  const signal = AbortSignal.timeout(giveUpMs);
  const host = new URL(address).host;
  let at = `${address}/info/refs?service=git-upload-pack`;
  try {
    for (let hop = 0; hop <= MOST_HOPS; hop++) {
      const answer = await get(at, signal);
      if (answer.status >= 300 && answer.status < 400 && answer.location) {
        const next = new URL(answer.location, at);
        if (next.protocol !== 'https:' || next.host !== host || next.username !== '' || next.password !== '') return 'unknown';
        at = next.toString();
        continue;
      }
      if (answer.status === 401 || answer.status === 403 || answer.status === 404) return 'not-public';
      // A sign-in page answers 200 too: only what git itself would take counts.
      if (answer.status === 200 && answer.contentType.split(';')[0]!.trim().toLowerCase() === CONTENT_TYPE && answer.start.startsWith(FIRST_LINE)) return 'public';
      return 'unknown';
    }
  } catch {
    // No network, no answer in time, or a certificate that is not right.
  }
  return 'unknown';
}

/** With Node's own fetch: no cookies and no stored names. The core in LUDYN uses plain-get.ts, which knows the system's proxy. */
export const fetchPlainly: PlainGet = async (url, signal) => {
  const response = await fetch(url, { redirect: 'manual', credentials: 'omit', signal });
  let start = '';
  const reader = response.body?.getReader();
  while (reader && start.length < ENOUGH) {
    const { done, value } = await reader.read();
    if (done) break;
    start += Buffer.from(value).toString('latin1');
  }
  await reader?.cancel().catch(() => {});
  return { status: response.status, location: response.headers.get('location'), contentType: response.headers.get('content-type') ?? '', start };
};

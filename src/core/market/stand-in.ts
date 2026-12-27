import { readFileSync } from 'node:fs';

// A source's answers from a file instead of the network, for smokes of a development build (LUDYN_MARKET_FIXTURE,
// read by main only there): with the variable set, nothing here can go outside. The file is read again at every
// request, so a smoke can take the connection away halfway.

export interface StandInFile {
  /** Whether CheapShark counts as switched on. */
  cheapshark: boolean;
  /** "offline" for a computer without a connection. */
  connection?: 'offline';
  /** The first whose every part stands in the decoded address answers; `connection`: only these cannot be reached. */
  answers: Array<{ parts: string[]; connection?: 'offline'; status?: number; headers?: Record<string, string>; body?: unknown }>;
}

export const readStandIn = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as StandInFile;

export function standInFetch(read: () => StandInFile): typeof fetch {
  return (async (input: string | URL | Request) => {
    const address = decodeURIComponent(String(input instanceof Request ? input.url : input).replace(/\+/g, ' '));
    const { answers, connection } = read();
    const answer = answers.find((one) => one.parts.every((part) => address.includes(part)));
    if (connection === 'offline' || answer?.connection === 'offline') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    if (!answer) return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
    const body = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body);
    return new Response(body, { status: answer.status ?? 200, headers: { 'content-type': 'application/json; charset=utf-8', ...answer.headers } });
  }) as typeof fetch;
}

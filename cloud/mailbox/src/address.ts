// Who is asking, for the rate limits.
//
// - Where the address comes from: on Cloudflare, the `CF-Connecting-IP` header, which Cloudflare's edge sets itself (a
//   client cannot choose it). `X-Forwarded-For` is ignored, except from a reverse proxy of our own: a request carrying
//   the proxy's key (`LUDYN-Proxy-Key`, the PROXY_KEY secret) is taken to be from it, and then only the last entry of
//   `X-Forwarded-For` counts, the one our proxy added (earlier entries are whatever the client sent). With no PROXY_KEY
//   set, no request is from our proxy.
// - What is counted, at two widths:
//   - `key`: an IPv4 address as it is; an IPv6 address by its first 64 bits (one home or phone gets a whole /64, so
//     counting single IPv6 addresses would give one person billions of tries); an IPv4 address written as IPv6
//     (::ffff:a.b.c.d) as the IPv4 address.
//   - `wide`: an IPv6 address by its first 48 bits (one site often gets a /48: 65,536 /64s); an IPv4 address as it is.
// - No usable address: nothing is counted for it, the request is refused (400 `no_address`). That covers a header
//   missing or not an address, and Cloudflare's Pseudo IPv4 (240.0.0.0/4), which stands one made-up IPv4 address in
//   for each IPv6 address and so would undo the /64 (keep Pseudo IPv4 off).

import { sameText } from './bytes.ts';

export const PROXY_KEY_HEADER = 'LUDYN-Proxy-Key';

function ipv4(text: string): string | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  return numbers.every((number) => number >= 0 && number <= 255) ? numbers.join('.') : null;
}

/** The 8 groups of an IPv6 address as numbers, or null when it is not one. */
function ipv6Groups(text: string): number[] | null {
  let address = text.toLowerCase();
  const zone = address.indexOf('%');
  if (zone >= 0) address = address.slice(0, zone);
  if (!/^[0-9a-f:.]+$/.test(address) || address.split('::').length > 2) return null;
  // An IPv4 address at the end (::ffff:1.2.3.4) is two groups written another way.
  const lastColon = address.lastIndexOf(':');
  const last = address.slice(lastColon + 1);
  if (last.includes('.')) {
    const four = ipv4(last);
    if (four === null) return null;
    const [a, b, c, d] = four.split('.').map(Number) as [number, number, number, number];
    address = `${address.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = address.split('::');
  const parse = (part: string) => (part === '' ? [] : part.split(':').map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : NaN)));
  const front = parse(halves[0]!);
  const back = halves.length === 2 ? parse(halves[1]!) : [];
  if ([...front, ...back].some(Number.isNaN)) return null;
  const known = front.length + back.length;
  if (halves.length === 1) return known === 8 ? front : null;
  if (known > 7) return null;
  return [...front, ...new Array<number>(8 - known).fill(0), ...back];
}

/** The two counts an address falls in (see above). */
export interface Who {
  key: string;
  wide: string;
}

/** Who an address is for the counts, or null when it is no usable address. */
export function addressOf(text: string | null | undefined): Who | null {
  const address = (text ?? '').trim();
  if (address === '') return null;
  const four = ipv4(address) ?? mappedIpv4(address);
  if (four !== null) return Number(four.split('.')[0]) >= 240 ? null : { key: four, wide: four };
  const groups = ipv6Groups(address.replace(/^\[|\]$/g, ''));
  if (groups === null) return null;
  const hex = (count: number) => groups.slice(0, count).map((group) => group.toString(16)).join(':');
  return { key: `${hex(4)}::/64`, wide: `${hex(3)}::/48` };
}

function mappedIpv4(address: string): string | null {
  const groups = ipv6Groups(address.replace(/^\[|\]$/g, ''));
  if (groups === null || !groups.slice(0, 5).every((group) => group === 0) || groups[5] !== 0xffff) return null;
  return `${groups[6]! >> 8}.${groups[6]! & 255}.${groups[7]! >> 8}.${groups[7]! & 255}`;
}

/** The narrower count alone (tests). */
export function addressKey(text: string | null | undefined): string | null {
  return addressOf(text)?.key ?? null;
}

/** Where a request comes from (see above); null when it has no usable address. */
export function clientAddress(request: Request, proxyKey: string | undefined): Who | null {
  const fromProxy = proxyKey !== undefined && proxyKey !== '' && sameText(request.headers.get(PROXY_KEY_HEADER) ?? '', proxyKey);
  if (fromProxy) {
    const forwarded = (request.headers.get('X-Forwarded-For') ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
    return addressOf(forwarded.at(-1));
  }
  return addressOf(request.headers.get('CF-Connecting-IP'));
}

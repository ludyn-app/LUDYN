import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { BEARER_SUBPROTOCOL_PREFIX } from '../../shared/api-types.ts';
import { ApiError } from '../errors.ts';

// Who gets an answer from the local API (the longer version is docs/security/local-api.md).
//
// LUDYN's own window carries the app token, which main hands it in memory. A CLI that LUDYN
// started carries its session's token, which opens only that session's signal and tool routes.
// Nothing else is meant to be answered.
//
// Two kinds of strangers can still reach the port, and a token alone is not trusted to stop both:
//
// A page open in a browser on this computer. It can make the browser send requests to
// 127.0.0.1, and it does not know any token. But "it has no token" only protects routes that
// remember to ask for one. So before any token is looked at, three things the browser itself
// writes into the request are checked, things a page cannot change:
//   - Host. A site can make its own name resolve to 127.0.0.1 (DNS rebinding). The browser then
//     still sends that site's name as the Host. LUDYN's callers always write 127.0.0.1:<port>,
//     so any other Host is a page that got here by a detour.
//   - Origin. A browser adds it when a page calls another site with fetch, and on every
//     WebSocket handshake. Only the origin of LUDYN's own window is accepted.
//   - Sec-Fetch-Site. Requests that carry no Origin (an image, a form, a link) carry this one.
//     It must say the request did not come from another site.
// A program that is not a browser sends no Origin and no Sec-Fetch-Site, so this check lets it
// through; the next one is for it.
//
// Another program on this computer, which may belong to another user: 127.0.0.1 is shared.
// Once it finds the port it can connect, and only the token stops it. The token is never
// written to disk; it lives in the memory of LUDYN's processes and of the CLI it was given to.
// A program that can read another process's memory is out of reach of anything done here.
//
// Nothing outside the computer can connect: the server listens on 127.0.0.1 only.
//
// The browser check runs first and answers 403 ("this kind of caller is never answered"); the
// token check runs second and answers 401 ("show that you are LUDYN"). Keeping them apart means
// a page is turned away without a token ever being compared.

export interface GuardSettings {
  token: string;
  /** The origin of LUDYN's own window: the only web origin that may call. */
  allowedOrigins: readonly string[];
  /** The port the server is listening on. */
  port: number;
}

export function sameSecret(candidate: string, secret: string): boolean {
  // Hashing first makes both buffers the same length, which timingSafeEqual requires.
  const a = createHash('sha256').update(candidate).digest();
  const b = createHash('sha256').update(secret).digest();
  return timingSafeEqual(a, b);
}

/**
 * Barrier 1. Throws 403 for anything a web page other than LUDYN's window could have sent.
 * Returns LUDYN's origin when the request came from its window, so CORS headers can name it.
 */
export function refuseWebPages(request: IncomingMessage, settings: GuardSettings): string | null {
  if (request.headers.host !== `127.0.0.1:${settings.port}`) {
    throw new ApiError(403, 'host_not_allowed', 'Requests must be addressed to 127.0.0.1 and this port.');
  }

  const origin = request.headers.origin;
  if (origin !== undefined) {
    if (!settings.allowedOrigins.includes(origin)) {
      throw new ApiError(403, 'origin_not_allowed', 'Only the LUDYN window may call from a web page.');
    }
    return origin;
  }

  // No Origin. A browser still labels the request; anything not from the same page is refused.
  // ("none" is a request typed into the address bar: also a browser, also not LUDYN's window.)
  const site = request.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') {
    throw new ApiError(403, 'cross_site_request', 'Requests from other web pages are not accepted.');
  }
  return null;
}

/** The token in "Authorization: Bearer <token>", or null. */
export function bearerOf(request: IncomingMessage): string | null {
  return /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? null;
}

export function unauthorized(): ApiError {
  return new ApiError(401, 'unauthorized', 'A valid bearer token is required.');
}

/** Barrier 2 for ordinary routes: the app token. */
export function requireAppToken(request: IncomingMessage, settings: GuardSettings): void {
  const token = bearerOf(request);
  if (token === null || !sameSecret(token, settings.token)) throw unauthorized();
}

/**
 * Barrier 2 for WebSockets. A browser cannot add headers to a WebSocket handshake, so LUDYN's
 * window sends the token as one of the offered subprotocols instead: "ludyn.bearer.<token>".
 * (Not in the URL: URLs end up in logs.)
 */
export function requireAppTokenForSocket(request: IncomingMessage, settings: GuardSettings): void {
  if (request.headers.authorization !== undefined) {
    requireAppToken(request, settings);
    return;
  }
  const offered = (request.headers['sec-websocket-protocol'] ?? '').split(',').map((entry) => entry.trim());
  const carrier = offered.find((entry) => entry.startsWith(BEARER_SUBPROTOCOL_PREFIX));
  if (!carrier || !sameSecret(carrier.slice(BEARER_SUBPROTOCOL_PREFIX.length), settings.token)) throw unauthorized();
}

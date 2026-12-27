export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface ApiRequest {
  params: Record<string, string>;
  query: URLSearchParams;
  /** Parses the body as a JSON object; throws an ApiError when it is not one. */
  readJsonObject(): Promise<Record<string, unknown>>;
  /**
   * The body as bytes (application/octet-stream), at most `max` bytes: for a route that takes a picture as it is (art
   * references, fourth version: a pasted picture may be 20 MB, more than the JSON limit once in base64).
   */
  readBytes?(max: number): Promise<Buffer>;
  /** A request header, for the one route that sends its facts beside raw bytes (LUDYN-Paste). */
  header?(name: string): string | undefined;
  /** Aborted when the caller goes away before the answer is sent (a hook that LUDYN holds open). */
  closed?: AbortSignal;
  /**
   * True when the request came from LUDYN's own window: it sends no LUDYN-Api-Revision header, a client installed
   * apart from LUDYN (the phone app) always does. A few things only the window may do (waiving a picture).
   */
  fromOwnWindow?: boolean;
  /** Both ends of the connection, for the one route that looks up which program is calling (agy's seat). */
  ports?: { caller: number | undefined; ours: number | undefined };
  /**
   * Set only on a call a paired phone made through the mailbox (src/core/phone/bridge.ts): which phone. Never set for a
   * request that came over HTTP, so the phone's own routes cannot be called from this computer.
   */
  phoneDevice?: string;
}

export interface ApiResult {
  status: number;
  /** Omitted for 204. */
  body?: unknown;
  /** A file's bytes instead of JSON (used for attached images). */
  file?: { contentType: string; bytes: Buffer };
}

export type RouteHandler = (request: ApiRequest) => ApiResult | Promise<ApiResult>;

export interface RouteOptions {
  /**
   * "api" (default): the app's bearer token. "session-signal": also accepts the token handed to the CLI of the
   * session named by the ":sessionId" path parameter. That token opens nothing else. "session-status": also accepts
   * that session's status token, which opens only this. "session-answer": also accepts that session's answer token,
   * which only asks the user and waits. "session-tools": also accepts that session's signal token, or its tools
   * token, which opens only LUDYN's tools (agy's relay). "session-seat": only that session's seat code as it is now,
   * which the route itself uses up (agy-tools-relay.ts).
   */
  access?: 'api' | 'session-signal' | 'session-status' | 'session-answer' | 'session-tools' | 'session-seat';
}

interface Route {
  method: HttpMethod;
  segments: string[];
  handler: RouteHandler;
  access: NonNullable<RouteOptions['access']>;
}

export type RouteMatch =
  | { kind: 'found'; handler: RouteHandler; params: Record<string, string>; access: Route['access'] }
  | { kind: 'wrong-method'; allowed: HttpMethod[] }
  | { kind: 'none' };

function split(pathname: string): string[] {
  return pathname.split('/').filter((segment) => segment !== '');
}

/** Matches a path against a pattern such as "/projects/:projectId". */
export function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  const expected = split(pattern);
  let actual: string[];
  try {
    actual = split(pathname).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (expected.length !== actual.length) return null;
  const params: Record<string, string> = {};
  for (const [index, segment] of expected.entries()) {
    if (segment.startsWith(':')) params[segment.slice(1)] = actual[index]!;
    else if (segment !== actual[index]) return null;
  }
  return params;
}

/** Path patterns use ":name" for a single segment, e.g. "/projects/:projectId". */
export class Router {
  #routes: Route[] = [];

  add(method: HttpMethod, pattern: string, handler: RouteHandler, options: RouteOptions = {}): void {
    this.#routes.push({ method, segments: split(pattern), handler, access: options.access ?? 'api' });
  }

  match(method: string, pathname: string): RouteMatch {
    let segments: string[];
    try {
      segments = split(pathname).map(decodeURIComponent);
    } catch {
      return { kind: 'none' };
    }

    const allowed: HttpMethod[] = [];
    for (const route of this.#routes) {
      if (route.segments.length !== segments.length) continue;
      const params: Record<string, string> = {};
      const fits = route.segments.every((expected, index) => {
        const actual = segments[index]!;
        if (expected.startsWith(':')) {
          params[expected.slice(1)] = actual;
          return true;
        }
        return expected === actual;
      });
      if (!fits) continue;
      if (route.method === method) {
        return { kind: 'found', handler: route.handler, params, access: route.access };
      }
      allowed.push(route.method);
    }
    return allowed.length > 0 ? { kind: 'wrong-method', allowed } : { kind: 'none' };
  }
}

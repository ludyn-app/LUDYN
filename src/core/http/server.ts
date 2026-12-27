import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  API_REVISION,
  EVENTS_SUBPROTOCOL,
  OLDEST_CLIENT_REVISION,
  REVISION_HEADER,
  TERMINAL_SUBPROTOCOL,
  type ErrorResponse,
  type TerminalClientMessage,
  type RunSheetTerminalServerMessage,
  type SignInTerminalServerMessage,
  type TerminalServerMessage,
} from '../../shared/api-types.ts';
import { ApiError, badRequest } from '../errors.ts';
import type { EventHub } from '../events.ts';
import {
  bearerOf,
  refuseWebPages,
  requireAppToken,
  requireAppTokenForSocket,
  sameSecret,
  unauthorized,
  type GuardSettings,
} from './guards.ts';
import { matchPath, type ApiRequest, type Router } from './router.ts';

const EVENTS_PATH = '/events';
const TERMINAL_PATH = '/sessions/:sessionId/terminal';
/** A run sheet entry's terminal: the same messages, with the command in place of the session. */
const RUN_SHEET_TERMINAL_PATH = '/run-sheet/:commandId/terminal';
/** The terminal the user signs a CLI in in: likewise, with the sign-in. */
const SIGN_IN_TERMINAL_PATH = '/sign-ins/:signInId/terminal';

/** What a terminal WebSocket needs from the session manager (or, for run sheet entries, from RunSheet). */
export interface TerminalGateway<M = TerminalServerMessage> {
  exists(sessionId: string): boolean;
  attach(sessionId: string, sink: { send(message: M): void }): () => void;
  input(sessionId: string, data: string, source?: string): void;
  resize(sessionId: string, columns: unknown, rows: unknown): void;
}
// Images attached to messages arrive base64-encoded inside JSON (up to 10 MB each).
const MAX_BODY_BYTES = 16 * 1024 * 1024;
/** How long an idle kept-alive connection to core stays open (Node's default of 5 s led to ECONNRESET). */
export const KEEP_ALIVE_MS = 10 * 60_000;
const HEARTBEAT_MS = 30_000;

export interface ApiServerOptions {
  token: string;
  allowedOrigins: readonly string[];
  router: Router;
  events: EventHub;
  terminal: TerminalGateway;
  runSheetTerminal?: TerminalGateway<RunSheetTerminalServerMessage>;
  signInTerminal?: TerminalGateway<SignInTerminalServerMessage>;
  /** True when `token` is the signal token of the running session `sessionId`. */
  acceptsSignalToken(sessionId: string, token: string): boolean;
  /** A session's status token: only for its status endpoint. */
  acceptsStatusToken?(sessionId: string, token: string): boolean;
  /** A session's answer token: only for asking the user on that session's behalf. */
  acceptsAnswerToken?(sessionId: string, token: string): boolean;
  /** A session's tools token: only for LUDYN's tools as that session's member. */
  acceptsToolsToken?(sessionId: string, token: string): boolean;
  /** A session's seat code as it is now (agy-tools-relay.ts): only to be changed for the tools token. */
  acceptsSeatCode?(sessionId: string, code: string): boolean;
}

export interface ApiServer {
  /** Starts listening on 127.0.0.1 at a port the operating system picks. */
  listen(): Promise<number>;
  close(): Promise<void>;
}

function errorBody(error: ApiError): ErrorResponse {
  return { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
}

/**
 * A client installed apart from LUDYN (the phone app) says which API revision it was built
 * for. When that does not fit this service, it is told so in a way it can show its user,
 * instead of failing later on some field that moved. LUDYN's own window sends nothing: it is
 * always the same build as the service.
 */
function refuseUnfitClient(request: IncomingMessage): void {
  const stated = request.headers[REVISION_HEADER];
  if (stated === undefined) return;
  const revision = Number(stated);
  if (!Number.isInteger(revision) || revision < 1) {
    throw new ApiError(400, 'invalid_api_revision', 'LUDYN-Api-Revision must be a positive whole number.');
  }
  if (revision < OLDEST_CLIENT_REVISION) {
    throw new ApiError(426, 'client_too_old', `This service needs a client built for API revision ${OLDEST_CLIENT_REVISION} or later.`);
  }
  if (revision > API_REVISION) {
    throw new ApiError(426, 'service_too_old', `This service speaks API revision ${API_REVISION}; the client was built for ${revision}.`);
  }
}

function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  console.error('[core] unexpected error', error);
  return new ApiError(500, 'internal_error', 'Something went wrong inside the service.');
}

async function readJsonObject(request: IncomingMessage): Promise<Record<string, unknown>> {
  const contentType = (request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new ApiError(415, 'unsupported_media_type', 'Send the body as application/json.');
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new ApiError(413, 'body_too_large', 'The request body is larger than 16 MiB.');
    }
    chunks.push(chunk);
  }

  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw badRequest('invalid_json', 'The request body is not valid JSON.');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest('invalid_json', 'The request body must be a JSON object.');
  }
  return value as Record<string, unknown>;
}

async function readBytes(request: IncomingMessage, max: number): Promise<Buffer> {
  const contentType = (request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (contentType !== 'application/octet-stream') throw new ApiError(415, 'unsupported_media_type', 'Send the body as application/octet-stream.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) throw new ApiError(413, 'body_too_large', `The request body is larger than ${max} bytes.`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function createApiServer(options: ApiServerOptions): ApiServer {
  const { router, events } = options;
  // Idle kept-alive connections stay open for 10 minutes: with Node's default of 5 s the server closed them while a
  // client whose process was busy could still write a request on one, which came back as ECONNRESET. Only this computer
  // connects, so keeping them costs nothing; closing the server closes them at once (closeAllConnections below).
  // headersTimeout has to be above keepAliveTimeout, and requestTimeout at least headersTimeout.
  const server = http.createServer({ keepAliveTimeout: KEEP_ALIVE_MS, headersTimeout: KEEP_ALIVE_MS + 1000, requestTimeout: KEEP_ALIVE_MS + 1000 });
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 1024 * 1024,
    // Never echo the entry that carries the token.
    handleProtocols: (offered) =>
      [EVENTS_SUBPROTOCOL, TERMINAL_SUBPROTOCOL].find((name) => offered.has(name)) ?? false,
  });
  const alive = new WeakSet<WebSocket>();

  const guardSettings = (): GuardSettings => ({
    token: options.token,
    allowedOrigins: options.allowedOrigins,
    port: (server.address() as AddressInfo).port,
  });

  function send(
    response: ServerResponse,
    status: number,
    body: unknown,
    corsOrigin: string | null,
    extraHeaders: Record<string, string> = {},
  ): void {
    const headers: Record<string, string> = { 'Cache-Control': 'no-store', ...extraHeaders };
    if (corsOrigin !== null) {
      headers['Access-Control-Allow-Origin'] = corsOrigin;
      headers['Vary'] = 'Origin';
    }
    if (body === undefined) {
      response.writeHead(status, headers).end();
      return;
    }
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    headers['Content-Type'] = 'application/json; charset=utf-8';
    headers['Content-Length'] = String(payload.length);
    response.writeHead(status, headers).end(payload);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    let corsOrigin: string | null = null;
    try {
      const settings = guardSettings();
      corsOrigin = refuseWebPages(request, settings);

      // A browser asks first (preflight) before it sends the real request with the token, and
      // the question itself carries no token. Only LUDYN's own window gets this far.
      if (request.method === 'OPTIONS') {
        send(response, 204, undefined, corsOrigin, {
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, LUDYN-Api-Revision, LUDYN-Paste',
          'Access-Control-Max-Age': '600',
        });
        return;
      }

      refuseUnfitClient(request);
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const match = router.match(request.method ?? '', url.pathname);

      if (match.kind === 'found' && match.access === 'session-answer') {
        const token = bearerOf(request);
        const accepted = token !== null && options.acceptsAnswerToken?.(match.params['sessionId'] ?? '', token) === true;
        if (!accepted) throw unauthorized();
      } else if (match.kind === 'found' && match.access === 'session-status') {
        const token = bearerOf(request);
        const accepted = token !== null && (sameSecret(token, settings.token) || options.acceptsStatusToken?.(match.params['sessionId'] ?? '', token) === true);
        if (!accepted) throw unauthorized();
      } else if (match.kind === 'found' && match.access === 'session-tools') {
        const token = bearerOf(request);
        const session = match.params['sessionId'] ?? '';
        const accepted = token !== null && (sameSecret(token, settings.token) || options.acceptsSignalToken(session, token) || options.acceptsToolsToken?.(session, token) === true);
        if (!accepted) throw unauthorized();
      } else if (match.kind === 'found' && match.access === 'session-seat') {
        const code = bearerOf(request);
        if (code === null || options.acceptsSeatCode?.(match.params['sessionId'] ?? '', code) !== true) throw unauthorized();
      } else if (match.kind === 'found' && match.access === 'session-signal') {
        const token = bearerOf(request);
        const accepted =
          token !== null &&
          (sameSecret(token, settings.token) ||
            options.acceptsSignalToken(match.params['sessionId'] ?? '', token));
        if (!accepted) throw unauthorized();
      } else {
        requireAppToken(request, settings);
      }

      if (url.pathname === EVENTS_PATH || matchPath(TERMINAL_PATH, url.pathname)) {
        throw new ApiError(426, 'upgrade_required', 'Open this path as a WebSocket.');
      }

      if (match.kind === 'none') {
        throw new ApiError(404, 'route_not_found', 'There is nothing at this path.');
      }
      if (match.kind === 'wrong-method') {
        send(
          response,
          405,
          errorBody(new ApiError(405, 'method_not_allowed', 'This path does not accept this method.')),
          corsOrigin,
          { Allow: match.allowed.join(', ') },
        );
        return;
      }

      const closed = new AbortController();
      response.on('close', () => {
        if (!response.writableFinished) closed.abort();
      });
      const apiRequest: ApiRequest = {
        params: match.params,
        query: url.searchParams,
        readJsonObject: () => readJsonObject(request),
        readBytes: (max) => readBytes(request, max),
        header: (name) => {
          const value = request.headers[name.toLowerCase()];
          return Array.isArray(value) ? value[0] : value;
        },
        closed: closed.signal,
        fromOwnWindow: request.headers[REVISION_HEADER] === undefined,
        ports: { caller: request.socket.remotePort, ours: request.socket.localPort },
      };
      const result = await match.handler(apiRequest);
      if (result.file) {
        const headers: Record<string, string> = {
          'Cache-Control': 'no-store',
          'Content-Type': result.file.contentType,
          'Content-Length': String(result.file.bytes.length),
          'X-Content-Type-Options': 'nosniff',
        };
        if (corsOrigin !== null) {
          headers['Access-Control-Allow-Origin'] = corsOrigin;
          headers['Vary'] = 'Origin';
        }
        response.writeHead(result.status, headers).end(result.file.bytes);
        return;
      }
      send(response, result.status, result.body, corsOrigin);
    } catch (error) {
      const apiError = toApiError(error);
      if (response.headersSent) {
        response.destroy();
        return;
      }
      send(response, apiError.status, errorBody(apiError), corsOrigin);
    }
  }

  function refuseUpgrade(socket: Duplex, error: ApiError): void {
    const payload = JSON.stringify(errorBody(error));
    socket.end(
      `HTTP/1.1 ${error.status} ${http.STATUS_CODES[error.status] ?? 'Error'}\r\n` +
        'Content-Type: application/json; charset=utf-8\r\n' +
        `Content-Length: ${Buffer.byteLength(payload)}\r\n` +
        'Connection: close\r\n\r\n' +
        payload,
    );
  }

  server.on('request', (request, response) => void handle(request, response));

  server.on('upgrade', (request, socket, head) => {
    let terminalSessionId: string | null = null;
    let gateway: TerminalGateway<any> = options.terminal;
    try {
      const settings = guardSettings();
      refuseWebPages(request, settings);
      requireAppTokenForSocket(request, settings);
      refuseUnfitClient(request);
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== EVENTS_PATH) {
        terminalSessionId = matchPath(TERMINAL_PATH, url.pathname)?.['sessionId'] ?? null;
        const commandId = options.runSheetTerminal ? (matchPath(RUN_SHEET_TERMINAL_PATH, url.pathname)?.['commandId'] ?? null) : null;
        const signInId = options.signInTerminal ? (matchPath(SIGN_IN_TERMINAL_PATH, url.pathname)?.['signInId'] ?? null) : null;
        if (signInId !== null && options.signInTerminal) {
          terminalSessionId = signInId;
          gateway = options.signInTerminal;
          if (!gateway.exists(signInId)) throw new ApiError(404, 'cli_sign_in_not_found', 'No sign-in has this ID.');
        } else if (commandId !== null && options.runSheetTerminal) {
          terminalSessionId = commandId;
          gateway = options.runSheetTerminal;
          if (!gateway.exists(commandId)) throw new ApiError(404, 'run_sheet_entry_not_found', 'No run sheet entry has this ID.');
        } else if (terminalSessionId === null) {
          throw new ApiError(404, 'route_not_found', 'There is no WebSocket at this path.');
        } else if (!options.terminal.exists(terminalSessionId)) {
          throw new ApiError(404, 'session_not_found', 'No session has this ID.');
        }
      }
    } catch (error) {
      refuseUpgrade(socket, toApiError(error));
      return;
    }

    sockets.handleUpgrade(request, socket, head, (socketClient) => {
      alive.add(socketClient);
      socketClient.on('pong', () => alive.add(socketClient));
      socketClient.on('error', () => socketClient.terminate());
      const sendJson = (message: unknown) => {
        if (socketClient.readyState === socketClient.OPEN) socketClient.send(JSON.stringify(message));
      };

      if (terminalSessionId === null) {
        socketClient.on('close', events.subscribe(sendJson));
        return;
      }

      const sessionId = terminalSessionId;
      socketClient.on('message', (raw) => {
        let message: TerminalClientMessage;
        try {
          message = JSON.parse(raw.toString()) as TerminalClientMessage;
        } catch {
          return;
        }
        if (message.type === 'input' && typeof message.data === 'string') {
          gateway.input(sessionId, message.data, typeof message.source === 'string' ? message.source.slice(0, 32) : undefined);
        } else if (message.type === 'resize') {
          gateway.resize(sessionId, message.columns, message.rows);
        }
      });
      socketClient.on('close', gateway.attach(sessionId, { send: sendJson }));
    });
  });

  // Drop connections whose other end went away without closing.
  const heartbeat = setInterval(() => {
    for (const socketClient of sockets.clients) {
      if (!alive.has(socketClient)) {
        socketClient.terminate();
        continue;
      }
      alive.delete(socketClient);
      socketClient.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  return {
    listen: () =>
      new Promise<number>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
          server.off('error', reject);
          resolve((server.address() as AddressInfo).port);
        });
      }),

    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(heartbeat);
        for (const socketClient of sockets.clients) socketClient.close(1001, 'service stopping');
        sockets.close();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

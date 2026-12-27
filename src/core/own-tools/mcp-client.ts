import { spawn, type ChildProcess } from 'node:child_process';

// LUDYN as the client of a user's own MCP server. Written here like the tool server (decision m): the few methods a
// relay needs (initialize, tools/list, tools/call, ping), no SDK.
// - command: the server is a child process LUDYN starts; one JSON-RPC message per line on its stdin/stdout. Ending it
//   ends only that child (the ChildProcess LUDYN holds), never anything found by name.
// - url: Streamable HTTP; each message is a POST, answered with JSON or with an event stream that carries the answer.

const PROTOCOL_VERSION = '2025-06-18';
const REQUEST_TIMEOUT_MS = 60_000;

export interface UpstreamTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** What the server says about itself; only a suggestion for the user's own mark. */
  readOnlyHint: boolean;
  /** Everything the server notes about the tool (its annotations), as JSON; part of what the user's mark was given for. */
  annotations: string;
}

export interface ToolResult {
  content: unknown[];
  isError: boolean;
  /** The tool's structured result, when it gave one (an object). */
  structured?: Record<string, unknown>;
}

export interface UpstreamClient {
  connect(): Promise<void>;
  listTools(): Promise<UpstreamTool[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  ping(): Promise<void>;
  close(): void;
  /** Called once when the connection is lost by itself (the child ended, say). */
  onLost(listener: (why: string) => void): void;
  /** Called each time the server says its tools changed (notifications/tools/list_changed). */
  onToolsChanged(listener: () => void): void;
  /** The last lines the server wrote to its error output (a child's stderr), for the fault slip. */
  lastErrorOutput(): string;
}

export class UpstreamError extends Error {}
/** The server answered, with an error: the connection itself works. */
export class UpstreamAnswerError extends UpstreamError {}

function toolsOf(result: unknown): UpstreamTool[] {
  const list = (result as { tools?: unknown[] } | null)?.tools;
  if (!Array.isArray(list)) throw new UpstreamError('The server did not list its tools.');
  return list
    .filter((tool): tool is Record<string, unknown> => typeof tool === 'object' && tool !== null && typeof (tool as Record<string, unknown>)['name'] === 'string')
    .map((tool) => ({
      name: String(tool['name']),
      description: typeof tool['description'] === 'string' ? tool['description'] : '',
      inputSchema: typeof tool['inputSchema'] === 'object' && tool['inputSchema'] !== null ? (tool['inputSchema'] as Record<string, unknown>) : { type: 'object' },
      readOnlyHint: (tool['annotations'] as { readOnlyHint?: unknown } | undefined)?.readOnlyHint === true,
      annotations: JSON.stringify(tool['annotations'] ?? {}),
    }));
}

function resultOf(result: unknown): ToolResult {
  const value = (result ?? {}) as { content?: unknown; isError?: unknown; structuredContent?: unknown };
  const structured = value.structuredContent;
  return {
    content: Array.isArray(value.content) ? value.content : [],
    isError: value.isError === true,
    ...(structured !== null && typeof structured === 'object' && !Array.isArray(structured) ? { structured: structured as Record<string, unknown> } : {}),
  };
}

const initializeParams = { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'ludyn', version: '1' } };

/** A server LUDYN starts as a child process (stdio). */
export class CommandClient implements UpstreamClient {
  #command: string;
  #args: string[];
  #cwd: string | undefined;
  #env: NodeJS.ProcessEnv;
  #child: ChildProcess | null = null;
  #next = 1;
  #pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  #buffer = '';
  #stderr: string[] = [];
  #lost: Array<(why: string) => void> = [];
  #toolsChanged: Array<() => void> = [];
  #closing = false;

  constructor(options: { command: string; args: string[]; cwd?: string; env: NodeJS.ProcessEnv }) {
    this.#command = options.command;
    this.#args = options.args;
    this.#cwd = options.cwd;
    this.#env = options.env;
  }

  /** The process id of the child this client started (tests check that only this one is ever ended). */
  get pid(): number | undefined {
    return this.#child?.pid;
  }

  async connect(): Promise<void> {
    const child = spawn(this.#command, this.#args, { cwd: this.#cwd, env: this.#env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.#child = child;
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.#read(chunk));
    child.stderr?.on('data', (chunk: string) => {
      this.#stderr.push(...chunk.split(/\r?\n/).filter(Boolean));
      this.#stderr = this.#stderr.slice(-20);
    });
    const ended = (why: string) => {
      for (const [, waiting] of this.#pending) {
        clearTimeout(waiting.timer);
        waiting.reject(new UpstreamError(why));
      }
      this.#pending.clear();
      if (!this.#closing) for (const listener of this.#lost.splice(0)) listener(why);
    };
    child.on('error', (error) => ended(`The server could not be started: ${error.message}`));
    child.on('exit', (code) => ended(`The server ended (exit code ${code ?? 'none'}).`));
    // A write that meets the child ending at that very moment fails on its stdin (EPIPE). Without a listener that error
    // would be thrown outside everything (found in a full run under load); it is the connection being lost.
    child.stdin?.on('error', (error) => ended(`The server stopped reading (${error.message}).`));
    await this.#request('initialize', initializeParams);
    this.#send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }

  #read(chunk: string): void {
    this.#buffer += chunk;
    let newline;
    while ((newline = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      if (!line) continue;
      let message: { id?: unknown; method?: unknown; result?: unknown; error?: { message?: string } };
      try {
        message = JSON.parse(line);
      } catch {
        continue; // Not a protocol message (a server printing to stdout by mistake): ignored.
      }
      if (message.method === 'notifications/tools/list_changed') {
        for (const listener of this.#toolsChanged) listener();
        continue;
      }
      if (typeof message.id !== 'number' || message.method !== undefined) continue; // Another notification, or a request from the server: not relayed.
      const waiting = this.#pending.get(message.id);
      if (!waiting) continue;
      this.#pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.error) waiting.reject(new UpstreamAnswerError(message.error.message ?? 'The server answered with an error.'));
      else waiting.resolve(message.result);
    }
  }

  #send(message: Record<string, unknown>): void {
    const child = this.#child;
    if (!child?.stdin?.writable || child.exitCode !== null || child.signalCode !== null) throw new UpstreamError('The server is not running.');
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #request(method: string, params: unknown): Promise<unknown> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new UpstreamError(`The server did not answer ${method} within ${REQUEST_TIMEOUT_MS / 1000} s.`));
      }, REQUEST_TIMEOUT_MS);
      this.#pending.set(id, { resolve, reject, timer });
      try {
        this.#send({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(error as Error);
      }
    });
  }

  async listTools(): Promise<UpstreamTool[]> {
    return toolsOf(await this.#request('tools/list', {}));
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    return resultOf(await this.#request('tools/call', { name, arguments: args }));
  }

  async ping(): Promise<void> {
    await this.#request('ping', {});
  }

  /** Ends the child this client started, and only that one (its ChildProcess, not a name). */
  close(): void {
    this.#closing = true;
    const child = this.#child;
    this.#child = null;
    if (!child || child.exitCode !== null) return;
    child.stdin?.end();
    child.kill();
  }

  onLost(listener: (why: string) => void): void {
    this.#lost.push(listener);
  }

  onToolsChanged(listener: () => void): void {
    this.#toolsChanged.push(listener);
  }

  lastErrorOutput(): string {
    return this.#stderr.join('\n');
  }
}

/** A server reached at an address (Streamable HTTP). */
export class UrlClient implements UpstreamClient {
  #url: string;
  #headers: Record<string, string>;
  #session: string | null = null;
  #next = 1;
  #lastError = '';

  constructor(options: { url: string; headers: Record<string, string> }) {
    this.#url = options.url;
    this.#headers = options.headers;
  }

  async #post(message: Record<string, unknown>): Promise<unknown> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...this.#headers };
    if (this.#session) headers['Mcp-Session-Id'] = this.#session;
    let response: Response;
    try {
      response = await fetch(this.#url, { method: 'POST', headers, body: JSON.stringify(message), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      this.#lastError = error instanceof Error ? error.message : String(error);
      throw new UpstreamError(`No answer from the server: ${this.#lastError}`);
    }
    const session = response.headers.get('mcp-session-id');
    if (session) this.#session = session;
    if (message['id'] === undefined) return null;
    if (!response.ok) {
      this.#lastError = `HTTP ${response.status}`;
      throw new UpstreamError(`The server answered HTTP ${response.status}.`);
    }
    const type = response.headers.get('content-type') ?? '';
    const text = await response.text();
    let reply: { id?: unknown; result?: unknown; error?: { message?: string } } | undefined;
    if (type.includes('text/event-stream')) {
      // The answer is the data line of the event whose id matches.
      for (const block of text.split(/\r?\n\r?\n/)) {
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('\n');
        if (!data) continue;
        try {
          const parsed = JSON.parse(data);
          if (parsed.id === message['id']) reply = parsed;
        } catch {
          // Not JSON: skipped.
        }
      }
    } else {
      reply = JSON.parse(text);
    }
    if (!reply) throw new UpstreamError('The server did not answer.');
    if (reply.error) throw new UpstreamAnswerError(reply.error.message ?? 'The server answered with an error.');
    return reply.result;
  }

  #request(method: string, params: unknown): Promise<unknown> {
    return this.#post({ jsonrpc: '2.0', id: this.#next++, method, params });
  }

  async connect(): Promise<void> {
    await this.#request('initialize', initializeParams);
    await this.#post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }

  async listTools(): Promise<UpstreamTool[]> {
    return toolsOf(await this.#request('tools/list', {}));
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    return resultOf(await this.#request('tools/call', { name, arguments: args }));
  }

  async ping(): Promise<void> {
    await this.#request('ping', {});
  }

  close(): void {
    this.#session = null;
  }

  onLost(): void {
    // An address has no process to watch: losing it shows up at the next check or call.
  }

  onToolsChanged(): void {
    // Only answers are read from an address, so it has no way to say so.
  }

  lastErrorOutput(): string {
    return this.#lastError;
  }
}

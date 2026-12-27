export interface FakeTripoRequest {
  method: string;
  path: string;
  key: string | null;
  body: Record<string, unknown> | null;
  bytes: number;
}
export interface FakeTripo {
  base: string;
  requests: FakeTripoRequest[];
  /** What a request to this path gets instead of the usual answer, in turn; 'drop' closes the connection after reading it. */
  next: Map<string, Array<'drop' | 'hang' | { status: number; body?: unknown; headers?: Record<string, string> }>>;
  /** What GET /tasks answers, in turn; the last one stays. */
  steps: Array<Record<string, unknown>>;
  files: Map<string, Uint8Array>;
  balance: string;
  usage: Array<Record<string, unknown>>;
  /** Requests to POST /generation/*. */
  orders(): FakeTripoRequest[];
  close(): Promise<void>;
}
export function startFakeTripo(key: string): Promise<FakeTripo>;

// The storage layer: a small key-value interface, the part of a Durable Object's storage the mailbox uses (get, put,
// delete, list by prefix, one alarm). On Cloudflare a Durable Object's `state.storage` is passed as it is
// (src/cloudflare.ts); tests and the local server use MemoryStorage. Values are plain JSON-like data.

export interface KeyValueStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
  getAlarm(): Promise<number | null>;
  setAlarm(time: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

/** Everything in a Map; each value is copied in and out, as a real store would. Lost when the process ends. */
export class MemoryStorage implements KeyValueStorage {
  readonly #values = new Map<string, unknown>();
  #alarm: number | null = null;

  async get<T>(key: string): Promise<T | undefined> {
    const value = this.#values.get(key);
    return value === undefined ? undefined : (structuredClone(value) as T);
  }

  async put<T>(key: string, value: T): Promise<void> {
    this.#values.set(key, structuredClone(value));
  }

  async delete(key: string): Promise<boolean> {
    return this.#values.delete(key);
  }

  async list<T>({ prefix }: { prefix: string }): Promise<Map<string, T>> {
    const found = new Map<string, T>();
    for (const key of [...this.#values.keys()].sort()) if (key.startsWith(prefix)) found.set(key, structuredClone(this.#values.get(key)) as T);
    return found;
  }

  async getAlarm(): Promise<number | null> {
    return this.#alarm;
  }

  async setAlarm(time: number): Promise<void> {
    this.#alarm = time;
  }

  async deleteAlarm(): Promise<void> {
    this.#alarm = null;
  }

  /** For tests: how many keys are kept (to see that nothing is left behind). */
  get size(): number {
    return this.#values.size;
  }
}

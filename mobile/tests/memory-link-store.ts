// A LinkStore in memory for the tests: what the phone keeps in its sealed link table (src/link/link-store.ts).
import type { LinkRecord, LinkStore } from '../src/link/link.ts';

export class MemoryLinkStore implements LinkStore {
  record: LinkRecord | null = null;
  saves = 0;
  load(): LinkRecord | null {
    return this.record ? structuredClone(this.record) : null;
  }
  save(record: LinkRecord): void {
    this.saves++;
    this.record = structuredClone(record);
  }
  clear(): void {
    this.record = null;
  }
}

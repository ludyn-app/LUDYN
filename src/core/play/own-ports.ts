import { BROWSER_GATE_PORT } from '../../shared/browser-ext.ts';

// Every port LUDYN listens on. The play window never opens one, under any host name, and no page in it may send a
// request there. A part of LUDYN that opens a port says so here (tests/core/play-own-ports.test.ts counts them).
export class OwnPorts {
  // The browser extension's entrance is fixed: kept out even while this LUDYN has not opened it (another one may have).
  #ports = new Set<number>([BROWSER_GATE_PORT]);
  /** Told whenever a port is added. */
  onChange: ((ports: number[]) => void) | null = null;

  add(port: number): void {
    if (this.#ports.has(port)) return;
    this.#ports.add(port);
    this.onChange?.(this.list());
  }

  list(): number[] {
    return [...this.#ports];
  }
}

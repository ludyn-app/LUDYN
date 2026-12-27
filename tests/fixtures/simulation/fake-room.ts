import vm from 'node:vm';
import { WORKER_PRELUDE, type RoomAnswer, type RoomJob } from '../../../src/core/simulation/room-code.ts';

// Stands in for main's sealed room in unit tests: the same worker code, in a node:vm context. vm is not a safety
// mechanism, so only this repo's own files are played here; scripts/check-sim-room.mjs tests the real room.
export function fakeRoom(job: RoomJob): Promise<RoomAnswer> {
  return new Promise((resolve) => {
    let listener: ((event: { data: unknown }) => void) | undefined;
    const context = vm.createContext({});
    const scope = vm.runInContext('globalThis', context) as Record<string, unknown>;
    scope['self'] = scope;
    scope['postMessage'] = (text: string) => {
      const answer = JSON.parse(text) as RoomAnswer & { lines?: number[] };
      const before = WORKER_PRELUDE.split('\n').length - 1;
      const { lines, ...rest } = answer;
      const line = lines?.find((one) => one > before);
      resolve((line ? { ...rest, line: line - before } : rest) as RoomAnswer);
    };
    scope['addEventListener'] = (_type: string, given: typeof listener) => void (listener = given);
    try {
      vm.runInContext(WORKER_PRELUDE + job.source, context, { timeout: 10_000 });
    } catch (error) {
      resolve({ ok: false, problem: 'script_error', detail: String(error) });
      return;
    }
    listener!({ data: { change: job.change, seed: job.seed, runs: job.runs } });
  });
}

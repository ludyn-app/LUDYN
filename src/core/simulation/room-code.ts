// What runs inside the sealed room. Two pieces of text, no imports:
// - WORKER_PRELUDE goes in front of the member's simulation file, in one Web Worker. It takes away everything that is
//   not plain JavaScript (an allow list, so a new web API is not let in by itself), gives the seeded random numbers,
//   and afterwards answers one job: play it `runs` times.
// - ROOM_PAGE is LUDYN's own page code around that worker. Main runs it with executeJavaScript; the member's file never
//   runs in the page.
// What keeps the computer safe is the room itself (src/main/sim-room.ts: Chromium's sandbox, no Node, no network). The
// taking away here is for results that come out the same every time, and for an early, readable error.

/** The random numbers' algorithm, kept with every run: a change to it is a new number. */
export const RNG_VERSION = 1;
/** The whole answer of the room, as text; longer is refused in the page, before main sees it. */
export const ANSWER_MAX = 6 * 1024 * 1024;

export interface RoomJob {
  source: string;
  /** Inputs or assumptions to run with instead of the file's own values. */
  change: Record<string, number>;
  seed: number;
  /** 0 only reads what the file says about itself. */
  runs: number;
}

/** Why a run gave no result. `detail` may hold the member's own words: it is cleaned before it is shown or kept. */
export type RoomProblem = 'script_error' | 'no_simulation' | 'unknown_change' | 'run_error' | 'not_a_number' | 'timeout' | 'memory' | 'too_big' | 'room_broke' | 'busy';

export type RoomAnswer =
  /** `definition` is what the file said, unchecked; `samples` holds the outputs of each run, by output name. */
  | { ok: true; definition: unknown; samples: Record<string, number[]> }
  | { ok: false; problem: RoomProblem; detail: string; line?: number; run?: number; output?: string };

/** Plain JavaScript that gives the same answer every time. Not here: Date, Intl, WeakRef, WebAssembly and the web's own. */
const KEPT = [
  'Object', 'Function', 'Array', 'Number', 'parseFloat', 'parseInt', 'Infinity', 'NaN', 'undefined', 'Boolean', 'String', 'Symbol', 'Error', 'AggregateError', 'EvalError', 'RangeError',
  'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'globalThis', 'JSON', 'Math', 'ArrayBuffer', 'Uint8Array', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array',
  'Float32Array', 'Float64Array', 'Uint8ClampedArray', 'BigUint64Array', 'BigInt64Array', 'DataView', 'Map', 'BigInt', 'Set', 'WeakMap', 'WeakSet', 'Iterator', 'Proxy', 'Reflect', 'isFinite', 'isNaN', 'Promise',
];
/** Taken away like the rest, but reaching for one says why instead of "is not defined". */
const EXPLAINED = ['Date', 'performance', 'crypto', 'fetch', 'XMLHttpRequest', 'WebSocket', 'importScripts', 'setTimeout', 'setInterval', 'Intl', 'require', 'process'];

export const WORKER_PRELUDE = `(() => {
  'use strict';
  const scope = self, post = scope.postMessage.bind(scope), listen = scope.addEventListener.bind(scope);
  const kept = new Set(${JSON.stringify(KEPT)});
  for (let at = scope; at && at !== Object.prototype; at = Object.getPrototypeOf(at)) {
    for (const name of Reflect.ownKeys(at)) {
      if (typeof name === 'string' && !kept.has(name) && name !== 'constructor') Reflect.deleteProperty(at, name);
    }
  }
  for (const name of ${JSON.stringify(EXPLAINED)}) {
    Object.defineProperty(scope, name, { configurable: false, get() { throw new Error(name + ' is not available in a simulation: use only input, assume and random().'); } });
  }
  // What a word or number looks like in this computer's language is not the same everywhere.
  for (const type of [Number, BigInt, Array, Object, String, Uint8Array.prototype.__proto__.constructor]) {
    for (const name of ['toLocaleString', 'localeCompare', 'toLocaleLowerCase', 'toLocaleUpperCase']) Reflect.deleteProperty(type.prototype, name);
  }
  // sfc32, started from the seed and the number of the run; the first 15 are thrown away.
  const randomFor = (seed, run) => {
    let a = seed | 0, b = run | 0, c = 0x9e3779b9 | 0, d = 1;
    const next = () => {
      const t = (a + b | 0) + d | 0;
      d = d + 1 | 0;
      a = b ^ b >>> 9;
      b = c + (c << 3) | 0;
      c = c << 21 | c >>> 11;
      c = c + t | 0;
      return (t >>> 0) / 4294967296;
    };
    for (let i = 0; i < 15; i++) next();
    return next;
  };
  let random = () => { throw new Error('random() is only for run().'); };
  Object.defineProperty(Math, 'random', { configurable: false, writable: false, value: () => random() });

  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  let definition = null, times = 0;
  Object.defineProperty(scope, 'simulation', { configurable: false, writable: false, value: (given) => { times += 1; definition = given; } });

  // A text of the file, cut short here already: a huge one never leaves the worker.
  const short = (value) => typeof value === 'string' ? value.slice(0, 2000) : typeof value === 'number' || value === null ? value : undefined;
  const part = (group, fields) => {
    const out = {};
    if (group === null || typeof group !== 'object') return out;
    for (const key of Object.keys(group).slice(0, 100)) {
      const item = group[key], copy = {};
      if (item && typeof item === 'object') for (const field of fields) copy[field] = short(item[field]);
      Object.defineProperty(out, key.slice(0, 200), { value: copy, enumerable: true, configurable: true, writable: true });
    }
    return out;
  };
  // The lines an error went through, innermost first; the page picks the first one in the file itself.
  const linesOf = (error) => {
    try {
      return String(error && error.stack || '').split('\\n').slice(1, 12).map((at) => /:(\\d+):\\d+\\)?\\s*$/.exec(at)).filter(Boolean).map((found) => Number(found[1]));
    } catch {
      return [];
    }
  };
  const words = (error) => { try { return String(error && error.message !== undefined ? error.message : error).slice(0, 2000); } catch { return ''; } };

  const work = (job) => {
    if (times !== 1 || definition === null || typeof definition !== 'object' || typeof definition.run !== 'function') return { ok: false, problem: 'no_simulation', detail: String(times) };
    const read = {
      name: short(definition.name),
      inputs: part(definition.inputs, ['label', 'unit', 'value']),
      assumptions: part(definition.assumptions, ['label', 'unit', 'value', 'why']),
      outputs: part(definition.outputs, ['label', 'unit']),
    };
    const input = {}, assume = {};
    for (const key of Object.keys(read.inputs)) input[key] = read.inputs[key].value;
    for (const key of Object.keys(read.assumptions)) assume[key] = read.assumptions[key].value;
    for (const key of Object.keys(job.change)) {
      if (own(input, key)) { input[key] = job.change[key]; read.inputs[key].value = job.change[key]; }
      else if (own(assume, key)) { assume[key] = job.change[key]; read.assumptions[key].value = job.change[key]; }
      else return { ok: false, problem: 'unknown_change', detail: key.slice(0, 200) };
    }
    const names = Object.keys(read.outputs), samples = {}, run = definition.run;
    for (const name of names) samples[name] = [];
    for (let k = 0; k < job.runs; k++) {
      random = randomFor(job.seed, k);
      let out;
      try {
        out = run({ input: Object.freeze({ ...input }), assume: Object.freeze({ ...assume }), random });
        // Read here once, so a getter that throws is this run's error.
        out = out && typeof out === 'object' ? Object.fromEntries(names.map((name) => [name, own(out, name) ? out[name] : undefined])) : {};
      } catch (error) {
        return { ok: false, problem: 'run_error', detail: words(error), lines: linesOf(error), run: k + 1 };
      }
      for (const name of names) {
        const value = out[name];
        if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false, problem: 'not_a_number', detail: typeof value === 'number' ? String(value) : typeof value, run: k + 1, output: name };
        samples[name].push(value);
      }
    }
    return { ok: true, definition: read, samples };
  };
  listen('message', (event) => {
    let answer;
    try {
      answer = work(event.data);
    } catch (error) {
      answer = { ok: false, problem: 'script_error', detail: words(error), lines: linesOf(error) };
    }
    post(JSON.stringify(answer));
  });
})();
`;

const PRELUDE_LINES = WORKER_PRELUDE.split('\n').length - 1;

/**
 * The page's side, as one expression for executeJavaScript: gives the answer as text. `bare` leaves the prelude out:
 * only the check of the room itself (scripts/check-sim-room.mjs) uses it, where the file answers with postMessage.
 */
export function roomPage(job: RoomJob, timeoutMs: number, bare = false): string {
  return `(${pageSide})(${JSON.stringify(bare ? '' : WORKER_PRELUDE)}, ${bare ? 0 : PRELUDE_LINES}, ${JSON.stringify(job)}, ${timeoutMs}, ${ANSWER_MAX})`;
}

const pageSide = `(prelude, preludeLines, job, timeoutMs, answerMax) => new Promise((resolve) => {
  const url = URL.createObjectURL(new Blob([prelude, job.source], { type: 'text/javascript' }));
  let worker, timer;
  const end = (answer) => {
    clearTimeout(timer);
    if (worker) worker.terminate();
    URL.revokeObjectURL(url);
    resolve(typeof answer === 'string' ? answer : JSON.stringify(answer));
  };
  const inFile = (line) => (typeof line === 'number' && line > preludeLines ? { line: line - preludeLines } : {});
  timer = setTimeout(() => end({ ok: false, problem: 'timeout', detail: '' }), timeoutMs);
  try {
    worker = new Worker(url);
  } catch (error) {
    end({ ok: false, problem: 'room_broke', detail: String(error).slice(0, 2000) });
    return;
  }
  worker.onerror = (event) => {
    event.preventDefault();
    end({ ok: false, problem: 'script_error', detail: String(event.message || '').slice(0, 2000), ...inFile(event.lineno) });
  };
  worker.onmessage = (event) => {
    if (typeof event.data !== 'string') return end({ ok: false, problem: 'room_broke', detail: 'answer' });
    if (event.data.length > answerMax) return end({ ok: false, problem: 'too_big', detail: '' });
    const answer = JSON.parse(event.data);
    if (answer.ok) return end(event.data);
    const { lines, ...rest } = answer;
    end({ ...rest, ...inFile((lines || []).find((line) => line > preludeLines)) });
  };
  worker.postMessage({ change: job.change, seed: job.seed, runs: job.runs });
})`;

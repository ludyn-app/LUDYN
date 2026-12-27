import { Script } from 'node:vm';

// play_script takes the code a member writes, however it is written: an expression, statements whose last value counts,
// or the inside of a function with `return` or `await` at the top. Which one it is comes from compiling it here, without
// running it; what does not compile in any of them comes back with the reason.

/** The page answers with an object holding only this when the code threw. */
export const SCRIPT_THREW = 'ludynScriptThrew';

const syntaxProblem = (code: string): string | null => {
  try {
    new Script(code, { filename: 'play_script' });
    return null;
  } catch (error) {
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  }
};

const CAUGHT = `({ ${SCRIPT_THREW}: String(error && error.stack ? String(error).slice(0, 300) : error) })`;

/** What to run in the page for `code`, or why it cannot run. */
export function pageScript(code: string): { run: string } | { problem: string } {
  // On its own as an expression first, so that `{ a: 1 }` is an object and not a block.
  const expression = code.trim().replace(/;+$/, '');
  if (expression !== '' && syntaxProblem(`(async () => (${expression}\n))`) === null) return { run: `(async () => (${expression}\n))().catch((error) => ${CAUGHT})` };
  // Statements: in a block of their own, so that a `const` can be written again in the next call; the last value counts.
  if (syntaxProblem(`{${code}\n}`) === null) return { run: `try {${code}\n} catch (error) { ${CAUGHT} }` };
  const inside = `(async () => {${code}\n})`;
  const problem = syntaxProblem(inside);
  return problem === null ? { run: `${inside}().catch((error) => ${CAUGHT})` } : { problem };
}

/** Why the page's code threw, when that is what came back. */
export const threwIn = (value: unknown): string | null => {
  const said = value !== null && typeof value === 'object' && Object.keys(value).length === 1 ? (value as Record<string, unknown>)[SCRIPT_THREW] : undefined;
  return typeof said === 'string' ? said : null;
};

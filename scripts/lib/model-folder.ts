// Where the scripts that measure search by meaning look for the embedding model when they are not told (--model).
// LUDYN itself does not use this.
import { readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MODEL = 'qwen3-embedding-0.6b-int8';

/** LUDYN_EMBED_MODEL_DIR; or that model in a folder of the home folder called ludyn-models, or ludyn-<anything>-models. */
export function modelFolder(home = os.homedir()): string {
  if (process.env.LUDYN_EMBED_MODEL_DIR) return process.env.LUDYN_EMBED_MODEL_DIR;
  const kept = readdirSync(home, { withFileTypes: true }).find((entry) => entry.isDirectory() && /^ludyn(?:-\w+)?-models$/i.test(entry.name) && readdirSync(path.join(home, entry.name)).includes(MODEL));
  return path.join(home, kept?.name ?? 'ludyn-models', MODEL);
}

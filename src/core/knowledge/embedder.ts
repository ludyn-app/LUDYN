import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { modelFiles } from './model-files.ts';
import type { Embedder } from './search.ts';

// The parent side of the embedding worker. The worker and the ~614 MB model start only on the first
// request, so a LUDYN that never searches by meaning never pays for them.

/** Qwen3-Embedding is asymmetric: a query carries an instruction, a document does not. */
export const QUERY_PREFIX = 'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery: ';
/** Where the model lives in LUDYN's own folder. */
export const MODEL_FOLDER = path.join('models', 'qwen3-embedding-0.6b-int8');

/** The worker file next to this one: the .ts source in tests, the bundled .cjs in the app. */
function workerFile(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const bundled = path.join(here, 'embed-worker.cjs');
  return existsSync(bundled) ? bundled : path.join(here, 'embed-worker.ts');
}

/** A model folder that has the files, or null: no model means full-text search only. */
export function findModel(home: string, override?: string): string | null {
  for (const dir of [override, path.join(home, MODEL_FOLDER)]) if (dir && modelFiles(dir)) return dir;
  return null;
}

export function workerEmbedder(modelDir: string | null): Embedder & { close(): Promise<void> } {
  let worker: Worker | null = null;
  let sequence = 0;
  const pending = new Map<number, { resolve(vectors: Float32Array[]): void; reject(error: Error): void }>();
  const ensure = () => {
    if (worker) return worker;
    // onnxruntime counts its own use and tells Microsoft, unless this is set before it is loaded. Set here and not in the
    // worker: a worker's process.env is a copy that native code does not see.
    process.env['ORT_DISABLE_TELEMETRY'] = '1';
    const started = new Worker(workerFile(), { workerData: { modelDir } });
    started.unref();
    started.on('message', ({ id, vectors, error }: { id: number; vectors?: Float32Array[]; error?: string }) => {
      const waiting = pending.get(id);
      if (!waiting) return;
      pending.delete(id);
      if (error) waiting.reject(new Error(error));
      else waiting.resolve(vectors!);
    });
    started.on('error', (error) => {
      for (const waiting of pending.values()) waiting.reject(error);
      pending.clear();
      worker = null;
    });
    started.on('exit', () => {
      worker = null;
    });
    worker = started;
    return started;
  };
  return {
    ready: modelDir !== null,
    reason: modelDir === null ? 'no-model' : '',
    embed(texts, options = {}) {
      if (modelDir === null) return Promise.resolve([]);
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ensure().postMessage({ id, texts: options.query ? texts.map((text) => QUERY_PREFIX + text) : texts });
      });
    },
    async close() {
      await worker?.terminate();
    },
  };
}

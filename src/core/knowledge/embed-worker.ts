import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { modelFiles } from './model-files.ts';

// The embedding worker (worker_threads): Qwen3-Embedding-0.6B, ONNX int8, off core's own thread. The recipe: one
// text at a time, so there is no padding; the output at the last token, L2-normalized. It runs onnxruntime-node
// and @huggingface/tokenizers directly instead of @huggingface/transformers, which would bring sharp and its LGPL
// libvips.
//
// Protocol: the parent posts { id, texts }; the worker answers { id, vectors } or { id, error }.

const MAX_TOKENS = 1024;

interface OrtTensor {
  dims: readonly number[];
  data: Float32Array;
}
interface OrtSession {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>>;
}
interface Ort {
  InferenceSession: { create(file: string, options: Record<string, unknown>): Promise<OrtSession> };
  Tensor: new (type: string, data: BigInt64Array | Float32Array, dims: number[]) => unknown;
}
interface TokenizerLike {
  encode(text: string): { ids: number[] };
}

async function load(dir: string) {
  const files = modelFiles(dir);
  if (!files) throw new Error(`No model in ${dir}`);
  const require = createRequire(import.meta.url);
  const ort = require('onnxruntime-node') as Ort;
  const { Tokenizer } = (await import('@huggingface/tokenizers')) as unknown as { Tokenizer: new (json: object, config: object) => TokenizerLike };
  const tokenizer = new Tokenizer(JSON.parse(readFileSync(files.tokenizer, 'utf8')) as object, JSON.parse(readFileSync(files.config, 'utf8')) as object);
  // CPU only: LUDYN ships no GPU runtime.
  const session = await ort.InferenceSession.create(files.model, { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
  const end = tokenizer.encode('<|endoftext|>').ids.at(-1);
  // The onnx-community export keeps the decoder's key/value cache inputs (past_key_values.N.key/value). An
  // embedding is one pass with no cache, so each gets an empty tensor [1, kv heads, 0, head size]; the sizes come
  // from the model's config.json (found when the real model was first run).
  let cacheShape: [number, number] = [8, 128];
  try {
    const config = JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8')) as { num_key_value_heads?: number; head_dim?: number; hidden_size?: number; num_attention_heads?: number };
    const heads = config.num_key_value_heads ?? config.num_attention_heads ?? 8;
    const size = config.head_dim ?? (config.hidden_size && config.num_attention_heads ? config.hidden_size / config.num_attention_heads : 128);
    cacheShape = [heads, size];
  } catch {
    // No config.json: the sizes of Qwen3-Embedding-0.6B.
  }
  return { ort, tokenizer, session, end, cacheShape };
}

type Loaded = Awaited<ReturnType<typeof load>>;

async function embedOne({ ort, tokenizer, session, end, cacheShape }: Loaded, text: string): Promise<Float32Array> {
  let ids = tokenizer.encode(text).ids;
  // The last token must be the end-of-text token: that is where the vector is read.
  if (end !== undefined && ids.at(-1) !== end) ids = [...ids, end];
  if (ids.length > MAX_TOKENS) ids = [...ids.slice(0, MAX_TOKENS - 1), ids.at(-1)!];
  const n = ids.length;
  const tensor = (values: number[]) => new ort.Tensor('int64', BigInt64Array.from(values.map(BigInt)), [1, n]);
  const feeds: Record<string, unknown> = {};
  for (const name of session.inputNames) {
    if (name === 'input_ids') feeds[name] = tensor(ids);
    else if (name === 'attention_mask') feeds[name] = tensor(ids.map(() => 1));
    else if (name === 'position_ids') feeds[name] = tensor(ids.map((_, at) => at));
    else if (name === 'token_type_ids') feeds[name] = tensor(ids.map(() => 0));
    else if (/^past_key_values\.\d+\.(key|value)$/.test(name)) feeds[name] = new ort.Tensor('float32', new Float32Array(0), [1, cacheShape[0], 0, cacheShape[1]]);
    else throw new Error(`The model wants an input LUDYN does not know: ${name}`);
  }
  const output = await session.run(feeds);
  const hidden = output['last_hidden_state'] ?? output[session.outputNames[0]!]!;
  const dim = hidden.dims.at(-1)!;
  const seq = hidden.dims.at(-2)!;
  const vector = new Float32Array(hidden.data.subarray((seq - 1) * dim, seq * dim));
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm) || 1;
  for (let index = 0; index < vector.length; index++) vector[index]! /= norm;
  return vector;
}

if (parentPort) {
  const port = parentPort;
  const { modelDir } = workerData as { modelDir: string };
  let ready: Promise<Loaded> | null = null;
  port.on('message', async ({ id, texts }: { id: number; texts: string[] }) => {
    try {
      ready ??= load(modelDir);
      const loaded = await ready;
      const vectors: Float32Array[] = [];
      for (const text of texts) vectors.push(await embedOne(loaded, text));
      port.postMessage({ id, vectors });
    } catch (error) {
      ready = null;
      port.postMessage({ id, error: String((error as Error)?.stack ?? error) });
    }
  });
}

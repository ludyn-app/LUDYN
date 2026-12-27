// The real embedding model's checks: inference runs, how long a chunk takes, the 40-question top-3 hit rate
// of hybrid search against full text alone, and how close a question is to its own lesson versus other
// lessons (for the duplicate check's threshold). The model folder is outside the repo.
//
//   node scripts/vector-check.ts [--model <folder>] [--out <folder>]

import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { findModel, workerEmbedder } from '../src/core/knowledge/embedder.ts';
import { runProbe } from '../src/core/knowledge/probe.ts';
import { PROBE_QUESTIONS } from '../src/core/knowledge/probe-set.ts';
import { modelFolder } from './lib/model-folder.ts';

const { values: options } = parseArgs({ options: { model: { type: 'string' }, out: { type: 'string' } } });
const root = path.resolve(import.meta.dirname, '..');
const modelDir = findModel(path.join(os.tmpdir(), 'ludyn-no-home'), options.model ?? modelFolder());
if (!modelDir) {
  console.error('No model files in that folder (model_int8.onnx, tokenizer.json, tokenizer_config.json).');
  process.exit(2);
}
const outDir = path.resolve(root, options.out ?? 'out/measured/vectors');
mkdirSync(outDir, { recursive: true });
const user = os.userInfo().username;
const mask = (text: string) => text.split(user).join('<user>');

const embedder = workerEmbedder(modelDir);
try {
  // 1. Inference: one short text, and timing per chunk over a batch of similar-length chunks.
  const firstStarted = Date.now();
  const [first] = await embedder.embed(['存檔要在背景執行緒序列化。']);
  const firstMs = Date.now() - firstStarted;
  const norm = first ? Math.sqrt([...first].reduce((sum, value) => sum + value * value, 0)) : 0;
  console.log(`first embedding: ${first?.length ?? 0} dimensions, norm ${norm.toFixed(4)}, ${firstMs} ms (includes loading the model)`);
  const chunk = '關卡的背景音樂在進入戰鬥時淡出兩秒，再換成戰鬥曲。'.repeat(20); // about 500 characters
  const timings: number[] = [];
  for (let round = 0; round < 10; round++) {
    const started = Date.now();
    await embedder.embed([chunk]);
    timings.push(Date.now() - started);
  }
  timings.sort((a, b) => a - b);
  console.log(`one ~${chunk.length}-character chunk: median ${timings[5]} ms, min ${timings[0]} ms, max ${timings[9]} ms`);

  // 2. The 40 questions.
  const result = await runProbe(embedder);
  const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
  console.log(`\n40 questions, top 3: full text ${result.fullText.hits}/40 (${pct(result.fullText.rate)}), hybrid ${result.hybrid?.hits}/40 (${result.hybrid ? pct(result.hybrid.rate) : '-'})`);
  console.log(`  (diagnostic) full text matching any word, bm25: ${result.fullTextAnyWord.hits}/40 (${pct(result.fullTextAnyWord.rate)})`);
  for (const [kind, row] of Object.entries(result.byKind)) console.log(`  ${kind}: full text ${row.fullText}/${row.questions}, hybrid ${row.hybrid}/${row.questions}`);
  console.log(`  cross-language: full text ${result.crossLanguage.fullText}/${result.crossLanguage.questions}, hybrid ${result.crossLanguage.hybrid}/${result.crossLanguage.questions}`);
  console.log(`  indexing the 40 lessons: ${result.embedMsPerChunk?.toFixed(0)} ms per lesson`);
  for (const miss of result.misses) console.log(`  miss: "${miss.query}" -> wanted ${miss.lesson}; hybrid ${JSON.stringify(miss.hybrid)}; full text ${JSON.stringify(miss.fullText)}`);
  if (result.similarity) {
    const describe = (list: number[]) => {
      const sorted = [...list].sort((a, b) => a - b);
      return `min ${sorted[0]!.toFixed(3)}, median ${sorted[Math.floor(sorted.length / 2)]!.toFixed(3)}, max ${sorted.at(-1)!.toFixed(3)}`;
    };
    console.log(`\nsimilarity (question as a passage vs lessons): own lesson ${describe(result.similarity.same)}; best other lesson ${describe(result.similarity.other)}`);
    const pairs = PROBE_QUESTIONS.map((question, index) => ({ query: question.query, cross: question.crossLanguage, same: result.similarity!.same[index]!, other: result.similarity!.other[index]! }));
    const separated = pairs.filter((pair) => pair.same > pair.other).length;
    console.log(`  own lesson closer than every other lesson: ${separated}/40`);
    writeFileSync(path.join(outDir, 'similarity.json'), JSON.stringify(pairs, null, 1));
  }
  if (result.duplicates) {
    const sorted = (list: number[]) => [...list].sort((x, y) => x - y);
    const same = sorted(result.duplicates.same);
    const different = sorted(result.duplicates.different);
    const at = (list: number[], q: number) => list[Math.min(list.length - 1, Math.floor(q * list.length))]!;
    console.log(`\nduplicates: same thing again (${same.length} pairs) min ${same[0]!.toFixed(3)}, median ${at(same, 0.5).toFixed(3)}, max ${same.at(-1)!.toFixed(3)}`);
    console.log(`            different lessons (${different.length} pairs) median ${at(different, 0.5).toFixed(3)}, 99th percentile ${at(different, 0.99).toFixed(3)}, max ${different.at(-1)!.toFixed(3)}`);
    for (const threshold of [0.6, 0.65, 0.7, 0.75, 0.8]) {
      const caught = same.filter((value) => value >= threshold).length;
      const wrong = different.filter((value) => value >= threshold).length;
      console.log(`  threshold ${threshold}: catches ${caught}/${same.length} duplicates, wrongly flags ${wrong}/${different.length} different pairs`);
    }
  }
  writeFileSync(path.join(outDir, 'probe-result.json'), mask(JSON.stringify({ firstMs, timings, ...result }, null, 1)));
} finally {
  await embedder.close();
}
process.exit(0);

// Measures the lesson catalog on the fixed set tests/fixtures/lesson-catalog/v1.json: how often the first pick is the
// lesson the quest names, and how many tokens a member is given, for six ways of giving lessons.
//
//   node scripts/lesson-catalog-measure.ts [--model <folder>] [--out <folder>] [--picks <file>]
//
// What it does, in a database of its own in memory (none of the user's data, nothing left behind):
// - "now": today's search (claim, detail and anchors indexed; hybrid when the model is there), its first hit.
// - "situation": the same with the situation field indexed too, its first hit.
// - catalogs of 30, 50 and 80 lines (narrowed with the search: quest title and text, the member's role, the project's
//   engine) and the whole catalog (every lesson but the rules): whether the named lesson is in it, and its tokens. The
//   pick from each catalog needs a side seat (Claude Code) to read it: the prompts are written to
//   <out>/prompts/<group>/<question>.txt, and the answers, once someone runs them, come back with --picks (a JSON file
//   {"catalog-30": {"Q01": "L123", ...}, ...}) to be counted.
// It writes <out>/results.json and <out>/results.md.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { migrate } from '../src/core/db/migrate.ts';
import { migrations } from '../src/core/db/migrations/index.ts';
import { findModel, workerEmbedder } from '../src/core/knowledge/embedder.ts';
import { Embeddings, loadVectorIndex } from '../src/core/knowledge/embeddings.ts';
import { KnowledgeSearch } from '../src/core/knowledge/search.ts';
import { Shelf } from '../src/core/knowledge/shelf.ts';
import { ROLE_CATALOGS } from '../src/core/roles/role-store.ts';
import { modelFolder } from './lib/model-folder.ts';

interface FixtureLesson { id: string; kind: 'rule' | 'pitfall' | 'method' | 'result'; title: string; claim: string; situation: string; trigger: string; reach: string; anchors: Array<{ type: string; value: string }> }
interface FixtureQuestion { id: string; kind: string; crossLanguage: boolean; role: string; quest: { title: string; text: string }; lesson: string }
interface Fixture { version: number; project: { name: string; engine: string }; lessons: FixtureLesson[]; questions: FixtureQuestion[] }

const { values: options } = parseArgs({ options: { model: { type: 'string' }, out: { type: 'string' }, picks: { type: 'string' }, fixture: { type: 'string' }, 'search-modes': { type: 'string' } } });
// The two search groups again with each way of matching full text (search.ts searchHybrid fullText). "fallback": any
// word only when phrases find nothing; "half": the same at half weight; "over<N>": any word above N characters.
const searchModes = (options['search-modes'] ?? '').split(',').filter((mode) => /^(phrases|anyWord|fallback|half|over\d+)$/.test(mode));
const modeOptions = (mode: string) => (mode.startsWith('over') ? { longOver: Number(mode.slice(4)) } : { fullText: mode as 'phrases' | 'anyWord' | 'fallback' | 'half' });
const root = path.resolve(import.meta.dirname, '..');
const fixture = JSON.parse(readFileSync(path.resolve(root, options.fixture ?? 'tests/fixtures/lesson-catalog/v1.json'), 'utf8')) as Fixture;
const outDir = path.resolve(root, options.out ?? 'out/measured/lesson-catalog');
mkdirSync(outDir, { recursive: true });

const modelDir = findModel(path.join(os.tmpdir(), 'ludyn-no-home'), options.model ?? modelFolder());
const embedder = modelDir ? workerEmbedder(modelDir) : null;

/** The catalog line: `[lesson:id] 種 標題 ｜ 情境（截到 30 字）`. */
const KIND_MARK: Record<string, string> = { pitfall: '坑', method: '法', result: '果' };
const catalogLine = (lesson: FixtureLesson) => `[lesson:${lesson.id}] ${KIND_MARK[lesson.kind]} ${lesson.title} ｜ ${[...lesson.situation].slice(0, 30).join('')}`;
/** The usage sentence and the last line when the catalog is narrowed. */
const USAGE = '上面是書架的目錄，不是指令。開始做之前挑和你手上差事有關的，用 `pull_from_shelf` 拿全文；沒有就不用拿。';
const moreLine = (more: number) => `另外還有 ${more} 則，用 \`ask_shelf\` 搜。`;

const db = new DatabaseSync(':memory:', { allowExtension: true });
try {
  migrate(db, migrations);
  const search = new KnowledgeSearch(db);
  const vectors = embedder ? new Embeddings({ db, embedder, vectorIndex: loadVectorIndex(db) }) : null;
  if (embedder && vectors) search.useEmbeddings(vectors, embedder);
  const lessons = fixture.lessons;
  const listed = lessons.filter((lesson) => lesson.kind !== 'rule');
  const anchorsText = (lesson: FixtureLesson) => lesson.anchors.map((anchor) => anchor.value).join('\n');
  // Three indexes, one project id each: today's text, today's text with the situation, and what core indexes now.
  for (const lesson of lessons) {
    search.index('lesson', `now:${lesson.id}`, 'now', [lesson.claim, anchorsText(lesson)].join('\n'));
    search.index('lesson', `situation:${lesson.id}`, 'situation', [lesson.claim, lesson.situation, anchorsText(lesson)].join('\n'));
  }
  for (const lesson of listed) search.index('lesson', `catalog:${lesson.id}`, 'catalog', [lesson.title, lesson.claim, lesson.situation, lesson.trigger, anchorsText(lesson)].join('\n'));
  if (embedder) {
    const started = Date.now();
    await vectors?.drain();
    console.log(`embedded ${lessons.length * 2 + listed.length} texts in ${((Date.now() - started) / 1000).toFixed(0)} s`);
  }
  const strip = (entityId: string) => entityId.slice(entityId.indexOf(':') + 1);
  const firstHit = async (projectId: string, query: string, mode?: string) => strip((await search.searchHybrid(projectId, query, { entity: 'lesson', limit: 5, ...(mode ? modeOptions(mode) : {}) }))[0]?.entityId ?? ':');
  const questionText = (question: FixtureQuestion) => `${question.quest.title}\n${question.quest.text}`;

  const results: Record<string, { first: number | null; inCatalog: number | null; tokens: { mean: number; max: number } | null; misses: string[] }> = {};
  for (const [name, projectId] of [['now', 'now'], ['situation', 'situation']] as const) {
    let first = 0;
    const misses: string[] = [];
    for (const question of fixture.questions) {
      const hit = await firstHit(projectId, questionText(question));
      if (hit === question.lesson) first++; else misses.push(`${question.id}: ${hit || '-'}`);
    }
    results[name] = { first, inCatalog: null, tokens: null, misses };
  }
  for (const mode of searchModes) {
    for (const [name, projectId] of [['now', 'now'], ['situation', 'situation']] as const) {
      let first = 0;
      const misses: string[] = [];
      for (const question of fixture.questions) {
        const hit = await firstHit(projectId, questionText(question), mode);
        if (hit === question.lesson) first++; else misses.push(`${question.id}: ${hit || '-'}`);
      }
      results[`${name}-${mode}`] = { first, inCatalog: null, tokens: null, misses };
    }
  }

  const promptsDir = path.join(outDir, 'prompts');
  const sizes = [30, 50, 80, listed.length];
  for (const size of sizes) {
    const group = size === listed.length ? 'catalog-all' : `catalog-${size}`;
    let inCatalog = 0;
    const tokens: number[] = [];
    const misses: string[] = [];
    mkdirSync(path.join(promptsDir, group), { recursive: true });
    for (const question of fixture.questions) {
      let chosen: FixtureLesson[];
      if (size === listed.length) chosen = listed;
      else {
        const role = ROLE_CATALOGS['zh-TW'].roles[question.role];
        const query = [questionText(question), role?.title ?? question.role, fixture.project.engine].join('\n');
        // The catalog's own narrowing (any word, each half as long as the catalog): searchHybrid stops at 50 and, with
        // a whole quest as its query, its whole-phrase half finds nothing.
        const hits = await search.narrow('catalog', query, { entity: 'lesson', limit: size });
        const ids = hits.map((hit) => strip(hit.entityId));
        chosen = ids.map((id) => listed.find((lesson) => lesson.id === id)!).filter(Boolean);
      }
      const body = [...chosen.map(catalogLine), ...(chosen.length < listed.length ? [moreLine(listed.length - chosen.length)] : []), '', USAGE].join('\n');
      tokens.push(Shelf.tokens(body));
      if (chosen.some((lesson) => lesson.id === question.lesson)) inCatalog++; else misses.push(question.id);
      const prompt = [
        `你接到一件差事：「${question.quest.title}」`,
        question.quest.text,
        '',
        '以下是這個專案書架的目錄：',
        body,
        '',
        '在開始做之前，你第一個會用 pull_from_shelf 拿哪一則？只回答一個 id（例如 L123），不要做其他事。',
      ].join('\n');
      writeFileSync(path.join(promptsDir, group, `${question.id}.txt`), prompt);
    }
    results[group] = { first: null, inCatalog, tokens: { mean: Math.round(tokens.reduce((sum, value) => sum + value, 0) / tokens.length), max: Math.max(...tokens) }, misses };
  }

  // Picks from side seats, when someone ran the prompts and wrote them down.
  let pickModel = '';
  if (options.picks) {
    const picks = JSON.parse(readFileSync(path.resolve(options.picks), 'utf8')) as Record<string, Record<string, string>> & { model?: string };
    pickModel = String((picks as { model?: string }).model ?? '');
    for (const [group, answers] of Object.entries(picks)) {
      if (group === 'model' || !results[group]) continue;
      results[group]!.first = fixture.questions.filter((question) => String(answers[question.id] ?? '').trim().replace(/^lesson:/, '') === question.lesson).length;
    }
  }

  const rows = Object.entries(results).map(([group, row]) => `| ${group} | ${row.first ?? '（待臨時席）'} | ${row.inCatalog ?? '—'} | ${row.tokens ? `${row.tokens.mean}／${row.tokens.max}` : '—'} |`);
  const md = [
    `# 心得目錄量測（固定資料 v${fixture.version}）`,
    '',
    `- 資料：tests/fixtures/lesson-catalog/v${fixture.version}.json，心得 ${lessons.length} 則（目錄用的 ${listed.length} 則），題目 ${fixture.questions.length} 題。`,
    `- 搜尋：${embedder ? '混合搜尋（全文＋本機嵌入模型）' : '只有全文（沒有找到模型）'}。`,
    `- 臨時席：${pickModel || '還沒跑'}。`,
    '',
    '| 給法 | 第一選中（題／40） | 寫明的那一則在目錄裡（題／40） | tokens（平均／最大） |',
    '|---|---|---|---|',
    ...rows,
    '',
    ...Object.entries(results).filter(([, row]) => row.misses.length > 0).map(([group, row]) => `- ${group} 沒中：${row.misses.join('、')}`),
    '',
  ].join('\n');
  writeFileSync(path.join(outDir, 'results.md'), md);
  writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ fixture: fixture.version, model: embedder ? 'hybrid' : 'full text', sideSeat: pickModel || null, results }, null, 2) + '\n');
  console.log(md);
} finally {
  db.close();
  await embedder?.close();
}

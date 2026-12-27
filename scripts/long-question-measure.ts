// How hybrid search's full-text half should match. Measured on the built-in 40 questions (short, as members ask) and 40
// questions of middle length written for this (a sentence or two of what the member is doing, then the question),
// against the same 40 lessons, with the real embedding model. Each question is searched with whole phrases only, any
// word only, and as searchHybrid does now (phrases; any word only when phrases find nothing); and for the first run,
// each length threshold (any word above it) was scored by the way it would choose. A question is a hit when its lesson
// is in the top 3.
//
//   node scripts/long-question-measure.ts [--model <folder>] [--out
//   <folder>]

import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { migrate } from '../src/core/db/migrate.ts';
import { migrations } from '../src/core/db/migrations/index.ts';
import { findModel, workerEmbedder } from '../src/core/knowledge/embedder.ts';
import { Embeddings, loadVectorIndex } from '../src/core/knowledge/embeddings.ts';
import { PROBE_LESSONS, PROBE_QUESTIONS, type ProbeKind } from '../src/core/knowledge/probe-set.ts';
import { KnowledgeSearch, LONG_QUESTION } from '../src/core/knowledge/search.ts';
import { modelFolder } from './lib/model-folder.ts';

/** Questions of middle length: what the member is on, then what it asks. Same lessons, same kinds. */
export const MIDDLE_QUESTIONS: Array<{ kind: ProbeKind; crossLanguage: boolean; query: string; lesson: string }> = [
  { kind: 'zh', crossLanguage: false, query: '我在做存檔功能，測試時每次按儲存畫面都會停頓一下，這要怎麼處理比較好', lesson: 'L01' },
  { kind: 'zh', crossLanguage: false, query: '正在調整最後一關的魔王，血量掉到一半以後要不要換攻擊方式，換之前要不要先給玩家提示', lesson: 'L02' },
  { kind: 'zh', crossLanguage: false, query: '標題畫面目前只能用滑鼠點，老闆說要支援控制器，按鍵配置有什麼慣例嗎', lesson: 'L03' },
  { kind: 'zh', crossLanguage: false, query: '玩家走進敵人範圍開始戰鬥時，原本的關卡配樂要怎麼過渡到戰鬥配樂', lesson: 'L04' },
  { kind: 'zh', crossLanguage: false, query: '企劃改了幾句對白的中文跟日文，我應該直接改程式裡的字，還是有別的流程', lesson: 'L05' },
  { kind: 'zh', crossLanguage: false, query: '手機版的虛擬搖桿和跳躍鍵測試員一直說會按錯，按鈕大小有沒有建議的數字', lesson: 'L06' },
  { kind: 'zh', crossLanguage: false, query: '我在擺第三關的怪物出生點，有沒有什麼規則是位置不能放在哪裡的', lesson: 'L07' },
  { kind: 'zh', crossLanguage: true, query: '劇情過場播放的時候如果剛好觸發自動存檔會怎樣，可以允許嗎', lesson: 'L11' },
  { kind: 'zh', crossLanguage: true, query: '爆炸的時候我加了鏡頭晃動，但有人說看了會不舒服，晃動強度要設多少', lesson: 'L19' },
  { kind: 'zh', crossLanguage: true, query: '在舊的四比三螢幕上，比較長的對話會跑出對話框外面，要怎麼處理', lesson: 'L14' },
  { kind: 'en', crossLanguage: false, query: 'I am testing the story scenes and a save happened in the middle of one; afterwards the scene state was broken', lesson: 'L11' },
  { kind: 'en', crossLanguage: false, query: 'after switching the game language the item icons in the bag still show the old text, what should I clear', lesson: 'L12' },
  { kind: 'en', crossLanguage: false, query: 'the hero jitters when running; I move the physics body in the frame update, is that the wrong place', lesson: 'L13' },
  { kind: 'en', crossLanguage: false, query: 'our continuous integration machine failed again because the disk is full, what do we keep and what do we delete', lesson: 'L15' },
  { kind: 'en', crossLanguage: false, query: 'the very first time a level opens there is a big hitch, later loads are smooth, how do we hide that', lesson: 'L16' },
  { kind: 'en', crossLanguage: false, query: 'when the player opens the pause menu the controller keeps rumbling until they resume, how should that work', lesson: 'L17' },
  { kind: 'en', crossLanguage: false, query: 'QA saw an achievement granted twice after the game crashed during saving; when should achievements unlock', lesson: 'L18' },
  { kind: 'en', crossLanguage: true, query: 'whenever the player saves, the whole game freezes for about half a second; how do other teams avoid this', lesson: 'L01' },
  { kind: 'en', crossLanguage: true, query: 'testers keep tapping the wrong on-screen button on phones, is there a minimum size we should use', lesson: 'L06' },
  { kind: 'en', crossLanguage: true, query: 'the fire level has lots of sparks and smoke and old phones drop to twenty frames per second, any limit', lesson: 'L10' },
  { kind: 'mixed', crossLanguage: false, query: '我把幾個 prefab 改了名字之後，打開 scene 發現好幾個 reference 都 missing 了，要怎麼改名才對', lesson: 'L21' },
  { kind: 'mixed', crossLanguage: false, query: '新同事 clone repo 下來，美術的 psd 和 fbx 都打不開，看起來像是很小的文字檔', lesson: 'L22' },
  { kind: 'mixed', crossLanguage: false, query: '設定頁調好的音量，玩家關掉 game 再開就回到預設值，這個要存在哪裡', lesson: 'L23' },
  { kind: 'mixed', crossLanguage: false, query: '我重新打包了 Addressables，可是測試的時候還是讀到上一版的 bundle 內容', lesson: 'L24' },
  { kind: 'mixed', crossLanguage: false, query: '關卡裡的 door 關起來以後，敵人還是照原本的路線直接穿過去，NavMesh 要怎麼處理', lesson: 'L25' },
  { kind: 'mixed', crossLanguage: true, query: '按暫停之後遊戲有停，但是選單上的 UI 動畫也全部停住了，要怎麼讓它們繼續動', lesson: 'L26' },
  { kind: 'mixed', crossLanguage: true, query: '我要新增商店畫面的翻譯，key 的名字有沒有固定的命名方式', lesson: 'L27' },
  { kind: 'mixed', crossLanguage: true, query: '魔王戰的 BGM 播完一輪之後會從頭開始，可是前奏不想重複，要從哪個位置 loop', lesson: 'L28' },
  { kind: 'mixed', crossLanguage: false, query: 'Profiler 上看到每隔一陣子就有 GC 尖峰，懷疑是我每幀 new 一個 List 造成的', lesson: 'L29' },
  { kind: 'mixed', crossLanguage: false, query: '在 CI 上跑 PlayMode 的測試會一直卡住，本機跑都正常，需要加什麼參數', lesson: 'L30' },
  { kind: 'terms', crossLanguage: true, query: '主角被打到之後會連續吃好幾次傷害，我想加 i-frames，要給多久比較好', lesson: 'L31' },
  { kind: 'terms', crossLanguage: true, query: '玩家抱怨明明沒碰到劍卻被打中，hitbox 要做得比武器本身大還是小', lesson: 'L32' },
  { kind: 'terms', crossLanguage: true, query: '玩家常常走出平台邊緣才按跳，結果掉下去，有沒有讓這種情況還能跳的做法', lesson: 'L33' },
  { kind: 'terms', crossLanguage: false, query: 'players press jump a little before touching the ground and nothing happens; can we remember that press', lesson: 'L34' },
  { kind: 'terms', crossLanguage: true, query: '我想讓攻擊命中的時候更有打擊感，hit stop 一般要停幾幀', lesson: 'L35' },
  { kind: 'terms', crossLanguage: false, query: 'if the player runs out of the boss room, what should the boss do and does it forget the player', lesson: 'L36' },
  { kind: 'terms', crossLanguage: true, query: 'players complain rare drops never come; we want a pity system so bad luck has an end, how many tries', lesson: 'L37' },
  { kind: 'terms', crossLanguage: true, query: '場景裡的樹和石頭很多，想加 LOD，切換距離大概要設在幾公尺', lesson: 'L38' },
  { kind: 'terms', crossLanguage: true, query: '玩家打開暫停選單的時候，技能的 cooldown 還在倒數嗎，應該要停嗎', lesson: 'L39' },
  { kind: 'terms', crossLanguage: false, query: 'on old graphics cards the low preset is still slow and the profiler points at SSAO; should low turn it off', lesson: 'L40' },
];

const PROBE = 'probe';
const ENTITY = 'lesson';
const THRESHOLDS = [0, 20, 30, 40, 50, 60, 80, Infinity];

const { values: options } = parseArgs({ options: { model: { type: 'string' }, out: { type: 'string' } } });
const root = path.resolve(import.meta.dirname, '..');
const modelDir = findModel(path.join(os.tmpdir(), 'ludyn-no-home'), options.model ?? modelFolder());
if (!modelDir) {
  console.error('No model files in that folder (model_int8.onnx, tokenizer.json, tokenizer_config.json).');
  process.exit(2);
}
const outDir = path.resolve(root, options.out ?? 'out/measured/long-question');
mkdirSync(outDir, { recursive: true });

const embedder = workerEmbedder(modelDir);
const db = new DatabaseSync(':memory:', { allowExtension: true });
try {
  migrate(db, migrations);
  const search = new KnowledgeSearch(db);
  const embeddings = new Embeddings({ db, embedder, vectorIndex: loadVectorIndex(db) });
  search.useEmbeddings(embeddings, embedder);
  await embedder.embed(['warm up']);
  for (const lesson of PROBE_LESSONS) search.index(ENTITY, lesson.id, PROBE, lesson.text);
  await embeddings.drain();
  if (!embedder.ready) throw new Error('The model did not load.');

  const sets = { short: PROBE_QUESTIONS, middle: MIDDLE_QUESTIONS };
  const rows: Array<{ set: string; kind: ProbeKind; cross: boolean; length: number; query: string; lesson: string; phrases: string[]; anyWord: string[]; now: string[]; half: string[]; over40: string[]; phrasesFound: number }> = [];
  for (const [set, questions] of Object.entries(sets)) {
    for (const question of questions) {
      const top = async (fullText?: 'phrases' | 'anyWord' | 'fallback' | 'half') => (await search.searchHybrid(PROBE, question.query, { entity: ENTITY, limit: 3, ...(fullText ? { fullText } : {}) })).map((hit) => hit.entityId);
      const phrasesFound = search.search(PROBE, question.query, { entity: ENTITY, limit: 50, phrasesOnly: true }).length;
      rows.push({ set, kind: question.kind, cross: question.crossLanguage, length: [...question.query.trim()].length, query: question.query, lesson: question.lesson, phrases: await top('phrases'), anyWord: await top('anyWord'), now: await top('fallback'), half: await top('half'), over40: await top(), phrasesFound });
    }
  }
  const hit = (list: string[], lesson: string) => list.includes(lesson);
  const lengths = (set: string) => rows.filter((row) => row.set === set).map((row) => row.length).sort((a, b) => a - b);
  for (const set of Object.keys(sets)) {
    const sorted = lengths(set);
    console.log(`${set}: ${sorted.length} questions, length min ${sorted[0]}, median ${sorted[Math.floor(sorted.length / 2)]}, max ${sorted.at(-1)}`);
  }
  console.log(`\nper question, both ways (top 3): `);
  for (const set of Object.keys(sets)) {
    const mine = rows.filter((row) => row.set === set);
    console.log(`  ${set}: whole phrases ${mine.filter((row) => hit(row.phrases, row.lesson)).length}/${mine.length}, any word ${mine.filter((row) => hit(row.anyWord, row.lesson)).length}/${mine.length}, C (any word only when phrases find nothing) ${mine.filter((row) => hit(row.now, row.lesson)).length}/${mine.length}, C at half weight ${mine.filter((row) => hit(row.half, row.lesson)).length}/${mine.length}, any word above ${LONG_QUESTION} characters (as shipped) ${mine.filter((row) => hit(row.over40, row.lesson)).length}/${mine.length}; phrases found nothing for ${mine.filter((row) => row.phrasesFound === 0).length}`);
  }
  const table = THRESHOLDS.map((threshold) => {
    const score = (set: string) => rows.filter((row) => row.set === set).filter((row) => hit(row.length > threshold ? row.anyWord : row.phrases, row.lesson)).length;
    return { threshold: Number.isFinite(threshold) ? threshold : 'never', short: score('short'), middle: score('middle'), all: score('short') + score('middle') };
  });
  console.log(`\nthreshold (any word above it): short /40, middle /40, all /80 (shipped: ${LONG_QUESTION})`);
  for (const line of table) console.log(`  ${String(line.threshold).padStart(5)}: ${line.short}, ${line.middle}, ${line.all}`);
  const differ = rows.filter((row) => hit(row.phrases, row.lesson) !== hit(row.anyWord, row.lesson));
  console.log(`\nquestions where the two ways differ (${differ.length}):`);
  for (const row of differ) console.log(`  [${row.set} ${row.length}] ${row.query} -> ${row.lesson}: phrases ${JSON.stringify(row.phrases)}, any word ${JSON.stringify(row.anyWord)}`);
  writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({ table, rows }, null, 1));
} finally {
  db.close();
  await embedder.close();
}
process.exit(0);

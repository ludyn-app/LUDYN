import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { barCounts, docViewOf, filesToCreate, folderInside, openQuestions, planningWide } from '../../src/renderer/design/entry.ts';

// The way in and the start form, checked without a window (the window run is
// scripts/smoke-design-screens.mjs).
const root = path.resolve(import.meta.dirname, '..', '..');
const source = (file: string) => readFileSync(path.join(root, 'src', 'renderer', file), 'utf8');

test('the bar counts chapters, chapters ready to build and open questions', () => {
  assert.deepEqual(barCounts([]), { n: 0, r: 0, q: 0 });
  assert.deepEqual(barCounts([{ state: 'ready', openItems: 0 }, { state: 'questions_open', openItems: 3 }, { state: 'draft', openItems: 0 }, { state: 'ready', openItems: 0 }, { state: 'not_written', openItems: 2 }]), { n: 5, r: 2, q: 5 });
});

test('a picked folder counts only inside the project, relative, any case and either slash; the project folder itself and outside are refused', () => {
  const project = 'C:\\Users\\me\\星塵 小鎮';
  assert.equal(folderInside(project, 'C:\\Users\\me\\星塵 小鎮\\design-doc'), 'design-doc');
  assert.equal(folderInside(project, 'c:/users/ME/星塵 小鎮/文件/企劃書/'), '文件/企劃書');
  assert.equal(folderInside(project, 'C:\\Users\\me\\星塵 小鎮'), null, 'the project folder itself');
  assert.equal(folderInside(project, 'C:\\Users\\me\\星塵 小鎮 2\\design-doc'), null, 'a folder whose name only starts the same');
  assert.equal(folderInside(project, 'D:\\elsewhere'), null);
});

test('Create makes the ticked chapters and README.md', () => {
  assert.equal(filesToCreate(11), 12);
  assert.equal(filesToCreate(0), 1);
});

test('option C: 企劃室 holds the doc and the art references; the bench keeps only its scraps', () => {
  const planning = source('PlanningPage.tsx');
  for (const part of ['<DesignDocPage', '<DesignStart', '<FirstOpenPage', '<ArtBoardPage', '<ArtBoardChips', 'data-testid="planning-tab-doc"', 'data-testid="planning-tab-art"']) assert.ok(planning.includes(part), part);
  const bench = source('BenchPage.tsx');
  for (const gone of ['DesignEntryBar', '<DesignDocPage', '<DesignStart', '<ArtBoardPage', 'BenchLayouts', 'ArtBoardChips']) assert.ok(!bench.includes(gone), gone);
  assert.ok(bench.includes('<SendToDocDialog'), '送進企劃書 stays on the bench (L1)');
  const rail = source('Rail.tsx');
  assert.ok(rail.indexOf("page: 'bench'") < rail.indexOf("page: 'planning'") && rail.indexOf("page: 'planning'") < rail.indexOf("page: 'shelf'"), '企劃室 under 工作台');
});

test('the 企劃書 tab: the page only with a doc confirmed here; the card otherwise; the doc and its forms take the width, the card and art do not', () => {
  assert.equal(docViewOf(null), 'empty');
  assert.equal(docViewOf({ exists: false }), 'empty');
  assert.equal(docViewOf({ exists: true, confirmed: false }), 'empty', 'a doc in the folder not confirmed here: the card with 用它');
  assert.equal(docViewOf({ exists: true, confirmed: true }), 'page');
  assert.deepEqual((['page', 'start', 'first', 'empty'] as const).map((view) => planningWide('doc', view)), [true, true, true, false]);
  assert.equal(planningWide('art', 'page'), false);
  assert.equal(planningWide('gdd', 'empty'), true);
});

test('the open questions on 企劃室 and its 企劃書 tab: the sum of every chapter, none without a confirmed doc', () => {
  const chapters = [{ state: 'questions_open', openItems: 2 }, { state: 'ready', openItems: 0 }, { state: 'draft', openItems: 1 }];
  assert.equal(openQuestions({ exists: true, confirmed: true, chapters }), 3);
  assert.equal(openQuestions({ exists: true, confirmed: false, chapters }), 0);
  assert.equal(openQuestions({ exists: false }), 0);
  assert.equal(openQuestions(null), 0);
});

test('the start form: Create is vermilion only when it can be pressed, and says why when it cannot', () => {
  const form = source('design/DesignStart.tsx');
  assert.ok(form.includes("className={blocked === null ? 'button button--primary' : 'button'}"));
  assert.ok(form.includes("t('say.design.titleEmpty') : tickedCount === 0 ? t('say.design.noneTicked') : inProject && folderProblem?.kind === 'doc' ? t('say.design.decideFolder') : inProject && folderRefused ? '' : null"));
  assert.ok(form.includes('export const START_TWO_COLUMNS = 900;'), 'the reviewed number');
});

test('step 2: the columns by content width (960 / 640), and read mode blocks (the title line left out, code kept whole)', async () => {
  const { blocksOf, columnsFor } = await import('../../src/renderer/design/layout.ts');
  assert.deepEqual([columnsFor(1366), columnsFor(960), columnsFor(959), columnsFor(640), columnsFor(639)], [3, 3, 2, 2, 1]);
  const text = '前言在標題前。\n# 核心循環\n\n玩家每天出發。\r\n第二行同一段。\n\n## 失敗時\n\n```\n# 這不是標題\n\n## 也不是\n```\n\n### 例外\n最後一段。\n';
  assert.deepEqual(blocksOf(text), [
    { kind: 'paragraph', text: '前言在標題前。' },
    { kind: 'paragraph', text: '玩家每天出發。\n第二行同一段。' },
    { kind: 'heading', text: '失敗時', level: 2 },
    { kind: 'paragraph', text: '```\n# 這不是標題\n\n## 也不是\n```' },
    { kind: 'heading', text: '例外', level: 3 },
    { kind: 'paragraph', text: '最後一段。' },
  ]);
  assert.deepEqual(blocksOf(''), []);
});

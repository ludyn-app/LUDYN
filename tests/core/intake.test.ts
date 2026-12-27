import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { describe, test } from 'node:test';
import { EventHub } from '../../src/core/events.ts';
import { Intake, INTAKE_SCHEMA, intakePrompt } from '../../src/core/knowledge/intake.ts';
import { kindOf, splitPoints, tagsOf } from '../../src/core/knowledge/intake-rules.ts';
import { strictProblem } from '../../src/core/knowledge/side-seat.ts';
import { call, makeFakeClis, startTestCore, until } from './helpers.ts';

// The brain dump's second half: the rules, a split by a stand-in side seat over the real API, and put-away with
// hand-over slips.

const clis = makeFakeClis(['claude', 'codex']);

async function setUp(extra: Record<string, string> = {}) {
  const core = await startTestCore({ env: { ...clis.env, ...extra } });
  const folder = core.makeFolder('castle');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'start'], { cwd: folder });
  const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
  const api = async (method: string, route: string, body?: unknown) => {
    const answer = await call(core, route, { method, body });
    assert.ok(answer.status < 400, `${method} ${route}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  const pile = async (name: string) => (await api('POST', `/projects/${project}/piles`, { name })).id as string;
  const seatSplit = async (text: string) => {
    const started = await api('POST', `/projects/${project}/intakes/seat`, { text });
    return until(() => api('GET', `/intake-runs/${started.id}`), (run) => run.state !== 'running', 'the split', 30_000);
  };
  return { core, folder, project, api, pile, seatSplit };
}

const FIVE = '主角要能二段跳\n存檔改成三格，且每格顯示時間\n背包上限 30 格\n加一個像空洞騎士一樣的地圖？';

describe('brain dump rules', () => {
  test('five points, with line breaks and 「，且…」, make five', () => {
    const points = splitPoints(FIVE);
    assert.equal(points.length, 5, points.map((point) => FIVE.slice(point.start, point.end)).join(' | '));
    assert.equal(FIVE.slice(points[1]!.start, points[1]!.end), '存檔改成三格，');
    assert.equal(FIVE.slice(points[2]!.start, points[2]!.end), '且每格顯示時間');
    // 「，但…」 is one thought.
    assert.equal(splitPoints('上次說不做 PVP，但我想加競技場。').length, 1);
  });

  test('「我發現…」 is a problem, a question mark a question; then change, then request', () => {
    assert.equal(kindOf('我發現存檔會壞掉'), 'problem');
    assert.equal(kindOf('目前跳躍手感很飄'), 'problem');
    assert.equal(kindOf('要不要加地圖？'), 'question');
    assert.equal(kindOf('把按鈕改成圓角'), 'change');
    assert.equal(kindOf('主角要能二段跳'), 'request');
  });

  test('tags: a work to look at, and number goals', () => {
    assert.deepEqual(tagsOf('加一個像空洞騎士一樣的地圖'), [{ kind: 'reference', text: '空洞騎士' }]);
    assert.deepEqual(
      tagsOf('至少 10 關，維持 60 FPS，載入 3 秒內').map((tag) => tag.text),
      ['至少 10 關', '維持 60 FPS', '3 秒內'],
    );
    assert.deepEqual(tagsOf('把按鈕改成圓角'), []);
  });

  test('the answer shape is one the CLIs accept in strict mode, and the prompt asks for no "recommended" option', () => {
    assert.equal(strictProblem(INTAKE_SCHEMA), null);
    const prompt = intakePrompt({ points: [] });
    assert.match(prompt, /none of them marked as recommended/);
    assert.match(prompt, /never invent a number/);
  });
});

describe('brain dump with a side seat (stand-in)', () => {
  test('a clear text gets no questions; a vague one gets a choice with its suggested answers (main)', async () => {
    const { core, seatSplit } = await setUp();
    try {
      const clear = await seatSplit('把主選單按鈕改成圓角');
      assert.equal(clear.state, 'done');
      assert.equal(clear.result.mode, 'seat');
      assert.equal(clear.result.items.flatMap((item: any) => item.questions).length, 0);
      const vague = await seatSplit('可能要做幾個 Boss 之類的');
      const [question] = vague.result.items[0].questions;
      assert.equal(question.type, 'choice');
      assert.deepEqual(question.options, ['一個', '三個', '五個']);
      assert.ok(question.why.length > 0, 'every question says why');
      assert.equal(vague.result.items[0].suggestions.pile.name, '戰鬥', 'a suggested new pile');
      assert.equal(vague.result.items[0].suggestions.pile.pileId, null);
    } finally {
      await core.stop();
    }
  });

  test('a point much like a scrap on the bench says which scrap', async () => {
    const { core, project, api, pile, seatSplit } = await setUp();
    try {
      const ideas = await pile('點子');
      const existing = (await api('POST', `/projects/${project}/scraps`, { pileId: ideas, body: '背包上限 30 格' })).id;
      const run = await seatSplit('主角要能二段跳\n背包上限 30 格好像太少');
      const alike = run.result.items[1].suggestions.alike;
      assert.equal(alike.scrapId, existing);
      assert.equal(alike.title, '背包上限 30 格');
      // Without a side seat: from the score.
      const byRules = await api('POST', `/projects/${project}/intakes/split`, { text: '背包上限 30 格' });
      assert.equal(byRules.mode, 'rules');
      assert.equal(byRules.items[0].suggestions.alike.scrapId, existing);
    } finally {
      await core.stop();
    }
  });

  test('a point number that is not in the text marks the card for placing by hand; more than five options are kept and noted', async () => {
    const bad = await setUp({ FAKECLI_INTAKE_BAD: '1', FAKECLI_INTAKE_MANY: '1' });
    try {
      const run = await bad.seatSplit('可能做幾關\n主角要能二段跳');
      assert.equal(run.result.items[0].badSentences, true);
      assert.deepEqual(run.result.items[0].sentences, []);
      assert.equal(run.result.items[0].questions[0].options.length, 7);
      assert.ok(run.result.notes.includes('many-options:0'));
    } finally {
      await bad.core.stop();
    }
  });

  test('stopped while it runs: the rules split it, no questions, and it says why', async () => {
    const { core, project, api } = await setUp({ FAKECLI_SIDE_DELAY_MS: '20000' });
    try {
      const started = await api('POST', `/projects/${project}/intakes/seat`, { text: '主角要能二段跳。可能做幾關' });
      assert.equal((await call(core, `/projects/${project}/intakes/seat`, { method: 'POST', body: { text: '再一次' } })).status, 409, 'one at a time');
      await api('POST', `/intake-runs/${started.id}/stop`);
      const run = await until(() => api('GET', `/intake-runs/${started.id}`), (body) => body.state !== 'running', 'the stop', 30_000);
      assert.equal(run.state, 'stopped');
      assert.equal(run.result.mode, 'rules');
      assert.equal(run.result.fellBack, 'stopped');
      assert.equal(run.result.items.flatMap((item: any) => item.questions).length, 0);
    } finally {
      await core.stop();
    }
  });

  test('put away: answers become a hand-over slip, an open question stays on the scrap, the kind is not stored on it; "much like" merges', async () => {
    const { core, project, api, pile, seatSplit } = await setUp();
    try {
      const ideas = await pile('點子');
      const existing = (await api('POST', `/projects/${project}/scraps`, { pileId: ideas, body: '背包上限 30 格' })).id;
      const text = '可能要做幾個 Boss 之類的\n背包上限 30 格好像太少\n主角要能二段跳';
      const run = await seatSplit(text);
      const [vague, alike, plain] = run.result.items;
      const items = [
        { ...vague, destination: { kind: 'pile', pileId: ideas }, kind: 'request', answers: [{ question: vague.questions[0].text, why: vague.questions[0].why, answer: '三個' }] },
        { ...alike, destination: { kind: 'pile', pileId: ideas }, kind: alike.kind, answers: [], alikeScrapId: alike.suggestions.alike.scrapId },
        { ...plain, destination: { kind: 'pile', pileId: ideas }, kind: null, answers: [{ question: '要多高？', why: '關卡設計要知道', answer: null }] },
      ];
      const done = await api('POST', `/projects/${project}/intakes`, { text, items });
      const [first, second, third] = done.results;
      const slip = (await api('GET', `/scraps/${first.id}`)).handovers;
      assert.equal(slip.length, 1);
      assert.equal(slip[0].words, '可能要做幾個 Boss 之類的', 'the words exactly as said');
      assert.deepEqual(slip[0].answers, [{ question: '要做幾個？', why: '數量決定要花多少時間', answer: '三個' }]);
      // The kind sticker is never a field of the scrap.
      const scrap = await api('GET', `/scraps/${first.id}`);
      assert.equal('kind' in scrap && scrap.kind !== undefined, false);
      // Much like: merged into the scrap that was there.
      assert.equal(second.mergedInto, existing);
      assert.equal((await api('GET', `/scraps/${second.id}`)).mergedInto, existing);
      assert.match((await api('GET', `/scraps/${existing}`)).body, /好像太少/);
      // Left open: on the scrap as an open question, and on the slip as open.
      const open = await api('GET', `/scraps/${third.id}`);
      assert.deepEqual(open.openQuestions, ['要多高？']);
      assert.equal(open.handovers[0].answers[0].answer, null);
    } finally {
      await core.stop();
    }
  });
});

describe('brain dump side seat, without a CLI (direct)', () => {
  const fakeBench = (piles: Array<{ id: string; name: string }>) => ({ board: () => ({ piles: piles.map((pile) => ({ ...pile, scraps: [], aside: [] })) }) });
  const options = (run: (input: { prompt: string }) => Promise<unknown>) => ({
    db: {} as never,
    bench: fakeBench([{ id: 'pil_1', name: '點子' }]) as never,
    member: () => undefined,
    assignQuest: () => ({ id: '' }),
    dropInDrawer: () => ({ id: '' }),
    commonGroundDraft: () => {},
    projectExists: () => true,
    events: new EventHub(),
    sideSeat: { run } as never,
    projectFolder: () => '.',
    defaultCli: () => 'claude-code' as const,
    cliAvailable: () => true,
    commonGround: () => [{ entryId: 'cg_1', title: '不做 PVP', text: '這一版不做 PVP' }],
  });

  test('a point that goes against the common ground is marked, linked to the entry', async () => {
    const prompts: string[] = [];
    const intake = new Intake(
      options(async ({ prompt }) => {
        prompts.push(prompt);
        return {
          ok: true,
          output: { items: [{ title: '競技場', body: '上次說不做 PVP，但我想加競技場', sentences: [0], kind: null, kind_why: null, tags: [], pile: null, pile_why: null, alike_scrap: null, alike_why: null, conflict_entry: 'cg_1', conflict_why: '共識簿說不做 PVP' }] },
          prompts: [prompt],
          attempts: 1,
          error: null,
          touchedProject: false,
          engine: 'claude-code',
          ms: 1,
        };
      }),
    );
    const run = intake.startSeat('prj_1', { text: '上次說不做 PVP，但我想加競技場。' });
    const done = await until(async () => intake.run(run.id), (body) => body.state !== 'running', 'the split', 5000);
    assert.match(prompts[0]!, /這一版不做 PVP/, 'the side seat reads the common ground');
    assert.deepEqual(done.result!.items[0]!.suggestions.conflict, { entryId: 'cg_1', title: '不做 PVP', why: '共識簿說不做 PVP' });
  });

  test('a side seat that fails: the rules split it and say why, no error', async () => {
    const intake = new Intake(options(async () => Promise.reject(new Error('quota used up'))));
    const run = intake.startSeat('prj_1', { text: '主角要能二段跳' });
    const done = await until(async () => intake.run(run.id), (body) => body.state !== 'running', 'the split', 5000);
    assert.equal(done.result!.mode, 'rules');
    assert.match(done.result!.fellBack!, /quota used up/);
  });

  test('limits: 3 questions a card and 12 in all; a choice with one option becomes a free question', async () => {
    const question = (n: number) => ({ text: `問題 ${n}`, why: '因為', type: 'free', options: [] as string[] });
    const items = Array.from({ length: 5 }, (_, index) => ({ title: `第 ${index}`, body: `第 ${index}`, sentences: [index], kind: null, kind_why: null, tags: [], pile: null, pile_why: null, alike_scrap: null, alike_why: null, conflict_entry: null, conflict_why: null, questions: [question(1), question(2), question(3), question(4)] }));
    items[0]!.questions[0] = { text: '選一個', why: '因為', type: 'choice', options: ['只有一個'] };
    const intake = new Intake(options(async ({ prompt }) => ({ ok: true, output: { items }, prompts: [prompt], attempts: 1, error: null, touchedProject: false, engine: 'claude-code', ms: 1 })));
    const run = intake.startSeat('prj_1', { text: '一\n二\n三\n四\n五' });
    const done = await until(async () => intake.run(run.id), (body) => body.state !== 'running', 'the split', 5000);
    const counts = done.result!.items.map((item) => item.questions.length);
    assert.deepEqual(counts, [3, 3, 3, 3, 0]);
    assert.equal(done.result!.items[0]!.questions[0]!.type, 'free');
    assert.ok(done.result!.notes.some((note) => note.startsWith('question-dropped:')));
  });
});

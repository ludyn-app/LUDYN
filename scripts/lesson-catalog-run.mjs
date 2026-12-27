// Runs the side seat of the lesson catalog measurement (scripts/lesson-catalog-measure.ts): each prompt under
// <out>/prompts/<group>/<question>.txt goes to the real Claude Code, once, and the lesson id it would pull first is
// kept. It spends the user's own Claude Code usage: run it only with the user's own go-ahead.
//
//   node scripts/lesson-catalog-run.mjs [--out <folder>] [--groups catalog-30,catalog-50] [--questions Q01,Q02] [--max-cost 5] [--claude <path>]
//
// - One call at a time: `claude -p --output-format json --max-turns 1`, the prompt on stdin, in an empty folder of its own
//   (no CLAUDE.md, no project files). The model is the user's Claude Code default.
// - Each call is kept in <out>/runs/<group>/<question>.json: the reply, the id read from it, tokens, cost and seconds
//   (no session id, no path). A question with a kept answer is skipped: a stopped run goes on.
// - The picks are gathered into <out>/picks.json, for `lesson-catalog-measure.ts --picks`.
// - It stops: after 3 failures in a row (exit code not 0, over 120 s, or no L-id in the reply); at once when the output
//   speaks of a usage or rate limit; when the cost so far passes --max-cost (US dollars as Claude Code reports them).

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { out: { type: 'string' }, groups: { type: 'string' }, questions: { type: 'string' }, 'max-cost': { type: 'string' }, claude: { type: 'string' } } });
const base = path.resolve(root, options.out ?? 'out/measured/lesson-catalog');
const groups = (options.groups ?? 'catalog-30,catalog-50,catalog-80,catalog-all').split(',').filter(Boolean);
const only = options.questions ? new Set(options.questions.split(',')) : null;
const maxCost = options['max-cost'] === undefined ? Infinity : Number(options['max-cost']);
const claude = options.claude ?? 'claude';
const TIMEOUT = 120_000;
const LIMIT = /usage limit|rate limit|rate_limit|quota|credit balance|limit reached|429/i;

const seat = mkdtempSync(path.join(os.tmpdir(), 'ludyn-catalog-seat-'));
function ask(prompt) {
  return new Promise((resolve) => {
    const started = Date.now();
    // shell on Windows: claude is a .cmd shim. The prompt goes on stdin, never on the command line.
    const child = spawn(claude, ['-p', '--output-format', 'json', '--max-turns', '1'], { cwd: seat, shell: process.platform === 'win32', windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill(), TIMEOUT);
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err, seconds: (Date.now() - started) / 1000, timedOut: Date.now() - started >= TIMEOUT });
    });
    child.stdin.end(prompt);
  });
}

let failures = 0;
let cost = 0;
let stopped = null;
const done = [];
outer: for (const group of groups) {
  const dir = path.join(base, 'prompts', group);
  const runs = path.join(base, 'runs', group);
  mkdirSync(runs, { recursive: true });
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.txt')).sort()) {
    const question = file.slice(0, -4);
    if (only && !only.has(question)) continue;
    const kept = path.join(runs, `${question}.json`);
    if (existsSync(kept) && JSON.parse(readFileSync(kept, 'utf8')).pick) continue;
    const answer = await ask(readFileSync(path.join(dir, file), 'utf8'));
    let parsed = null;
    try {
      parsed = JSON.parse(answer.out);
    } catch {
      parsed = null;
    }
    const reply = typeof parsed?.result === 'string' ? parsed.result : '';
    const pick = /\bL\d{3}\b/.exec(reply)?.[0] ?? null;
    const record = {
      group,
      question,
      reply,
      pick,
      exitCode: answer.code,
      timedOut: answer.timedOut,
      seconds: Math.round(answer.seconds * 10) / 10,
      costUsd: parsed?.total_cost_usd ?? null,
      usage: parsed?.usage ? { input: parsed.usage.input_tokens, cacheCreation: parsed.usage.cache_creation_input_tokens, cacheRead: parsed.usage.cache_read_input_tokens, output: parsed.usage.output_tokens } : null,
      model: parsed?.modelUsage ? Object.keys(parsed.modelUsage) : null,
      error: parsed?.is_error ? reply : answer.code === 0 ? null : (answer.err || answer.out).slice(0, 500),
    };
    writeFileSync(kept, `${JSON.stringify(record, null, 2)}\n`);
    cost += record.costUsd ?? 0;
    done.push(record);
    console.log(`${group} ${question}: ${pick ?? '(no id)'}  ${record.seconds}s  $${record.costUsd ?? '?'}  in ${record.usage?.input ?? '?'} cache+${record.usage?.cacheCreation ?? '?'} read ${record.usage?.cacheRead ?? '?'} out ${record.usage?.output ?? '?'}`);
    if (LIMIT.test(`${answer.out}\n${answer.err}`) && !pick) {
      stopped = 'a usage or rate limit was mentioned';
      break outer;
    }
    failures = pick && answer.code === 0 && !answer.timedOut ? 0 : failures + 1;
    if (failures >= 3) {
      stopped = '3 failures in a row';
      break outer;
    }
    if (cost > maxCost) {
      stopped = `the cost so far ($${cost.toFixed(4)}) passed --max-cost ${maxCost}`;
      break outer;
    }
  }
}
rmSync(seat, { recursive: true, force: true });

// Every kept pick, gathered for lesson-catalog-measure.ts --picks.
const picks = {};
for (const group of readdirSync(path.join(base, 'runs'))) {
  for (const file of readdirSync(path.join(base, 'runs', group)).filter((name) => name.endsWith('.json'))) {
    const record = JSON.parse(readFileSync(path.join(base, 'runs', group, file), 'utf8'));
    if (record.pick) (picks[group] ??= {})[record.question] = record.pick;
  }
}
writeFileSync(path.join(base, 'picks.json'), `${JSON.stringify(picks, null, 2)}\n`);
const sum = (key) => done.reduce((total, record) => total + (record.usage?.[key] ?? 0), 0);
console.log(`\n${done.length} calls this run; cost $${cost.toFixed(4)}; ${done.reduce((total, record) => total + record.seconds, 0).toFixed(1)} s; tokens in ${sum('input')}, cache write ${sum('cacheCreation')}, cache read ${sum('cacheRead')}, out ${sum('output')}.`);
if (stopped) {
  console.log(`Stopped: ${stopped}.`);
  process.exit(2);
}

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, describe, test } from 'node:test';
import { claudeCodeAdapter } from '../../src/core/adapters/claude-code.ts';
import { codexAdapter } from '../../src/core/adapters/codex.ts';
import { antigravityAdapter } from '../../src/core/adapters/antigravity.ts';
import { closed, fitsSchema, SideSeat, sideSeatArgs, strictProblem, type JsonSchema } from '../../src/core/knowledge/side-seat.ts';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { makeFakeClis, type FakeClis } from './helpers.ts';

// The side seat with stand-in CLIs only: no real Claude Code or Codex.

const speech: JsonSchema = { type: 'object', properties: { speech: { type: 'string' } }, required: ['speech'], additionalProperties: false };
const prompt = (activity: string, input: unknown) => `You are a guest.\n[[LUDYN side seat: ${activity}]]\n<<<INPUT\n${JSON.stringify(input)}\nINPUT>>>\n`;

describe('the side seat', () => {
  let clis: FakeClis;
  let folder: string;
  const seat = (extra: Record<string, string> = {}, max = 4) =>
    new SideSeat({ adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: antigravityAdapter }, signedIn: async () => ({ ...clis.env, ...extra }), executablePath: () => '', maxAtOnce: () => max });

  before(() => {
    clis = makeFakeClis(['claude', 'codex']);
    folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-side-seat-project-'));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'start'], { cwd: folder });
  });

  test('read-only flags from the official documentation, for both CLIs', () => {
    const claude = sideSeatArgs('claude-code', speech, { schema: 's.json', answer: 'a.json' });
    for (const flag of ['-p', '--permission-mode', 'dontAsk', '--tools', 'Read,Grep,Glob', '--disallowedTools', 'mcp__*', '--json-schema', '--output-format', '--strict-mcp-config']) assert.ok(claude.includes(flag), flag);
    // Folders to read besides the project's: Claude Code and Antigravity CLI only.
    for (const cli of ['claude-code', 'antigravity', 'codex'] as const) {
      const args = sideSeatArgs(cli, speech, { schema: 's.json', answer: 'a.json' }, 'hello', false, 'm', ['C:/a b', 'C:/c']);
      assert.equal(args.join(' ').includes('--add-dir C:/a b --add-dir C:/c --model m'), cli !== 'codex', cli);
    }
    assert.deepEqual(sideSeatArgs('codex', speech, { schema: 's.json', answer: 'a.json' }), ['--ask-for-approval', 'never', 'exec', '--ephemeral', '--ignore-user-config', '-c', 'cli_auth_credentials_store="file"', '--sandbox', 'read-only', '--output-schema', 's.json', '--output-last-message', 'a.json', '-']);
  });

  test('both CLIs answer with JSON of the shape asked for; the prompt goes on standard input', async () => {
    for (const cli of ['claude-code', 'codex'] as const) {
      const run = await seat().run({ cli, folder, prompt: prompt('roundtable.draft', { seat: { name: '甲', stance: '企劃' }, topic: '存檔格式' }), schema: speech, timeoutMs: 20_000 });
      assert.equal(run.ok, true, JSON.stringify(run));
      assert.match((run.output as { speech: string }).speech, /甲（企劃）認為：存檔格式/);
      assert.equal(run.attempts, 1);
      assert.equal(run.touchedProject, false);
    }
    assert.ok(clis.record('claude').args.includes('--disallowedTools'));
    assert.ok(clis.record('codex').args.includes('read-only'));
  });

  test('an answer that does not fit is asked again, at most twice more; then it is a failure', async () => {
    const run = await seat().run({ cli: 'claude-code', folder, prompt: prompt('nothing-known', {}), schema: speech, timeoutMs: 20_000 });
    assert.equal(run.ok, false);
    assert.equal(run.attempts, 3);
    assert.match(run.error!, /speech is missing/);
    assert.match(run.prompts[1]!, /previous answer was not accepted/);
  });

  test('LUDYN notices when the project changed during a run', async () => {
    const run = await seat({ FAKECLI_SIDE_TOUCH: '1' }).run({ cli: 'codex', folder, prompt: prompt('roundtable.draft', { seat: { name: '乙', stance: '程式' }, topic: 'x' }), schema: speech, timeoutMs: 20_000 });
    assert.ok(existsSync(path.join(folder, 'side-seat-was-here.txt')));
    assert.equal(run.touchedProject, true);
  });

  test('at most N at once: the rest wait; a run can be stopped', async () => {
    const slow = seat({ FAKECLI_SIDE_DELAY_MS: '1200' }, 1);
    const started = Date.now();
    const runs = await Promise.all([0, 1].map(() => slow.run({ cli: 'claude-code', folder, prompt: prompt('roundtable.draft', { seat: { name: '丙', stance: '美術' }, topic: 'x' }), schema: speech, timeoutMs: 20_000 })));
    assert.ok(runs.every((run) => run.ok));
    assert.ok(Date.now() - started >= 2400, `${Date.now() - started} ms: the two ran one after the other`);
    const controller = new AbortController();
    const stopping = slow.run({ cli: 'claude-code', folder, prompt: prompt('roundtable.draft', { seat: { name: '丁', stance: '測試' }, topic: 'x' }), schema: speech, timeoutMs: 20_000, signal: controller.signal });
    setTimeout(() => controller.abort(), 200);
    const stopped = await stopping;
    assert.equal(stopped.ok, false);
    assert.equal(stopped.error, 'stopped');
  });

  test('the shape check', () => {
    const schema: JsonSchema = { type: 'object', required: ['a'], properties: { a: { type: 'array', items: { type: 'object', required: ['x'], properties: { x: { type: 'string' } } } } } };
    assert.equal(fitsSchema({ a: [{ x: 'y' }] }, schema), null);
    assert.equal(fitsSchema({ a: [{ x: 1 }] }, schema), 'answer.a[0].x is not text');
    assert.equal(fitsSchema({}, schema), 'answer.a is missing');
  });
});


describe('strict answer shapes', () => {
  test('strictProblem finds an object left open or a property left optional; closed() closes every object', () => {
    assert.match(strictProblem({ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }) ?? '', /additionalProperties must be false/);
    assert.match(strictProblem({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a'], additionalProperties: false }) ?? '', /required.*b/);
    assert.match(strictProblem({ type: 'object', properties: { list: { type: 'array', items: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } } }, required: ['list'], additionalProperties: false }) ?? '', /schema\.list\[\]/);
    assert.equal(strictProblem(closed({ type: 'object', properties: { list: { type: 'array', items: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } } }, required: ['list'] })), null);
  });

  test('fitsSchema: a nullable field takes null; a closed object refuses a field it did not ask for', () => {
    const shape: JsonSchema = { type: 'object', properties: { scrap: { type: ['string', 'null'] } }, required: ['scrap'], additionalProperties: false };
    assert.equal(fitsSchema({ scrap: null }, shape), null);
    assert.equal(fitsSchema({ scrap: 'scr_1' }, shape), null);
    assert.match(fitsSchema({ scrap: 1 }, shape) ?? '', /not text/);
    assert.match(fitsSchema({ scrap: null, extra: true }, shape) ?? '', /extra is not asked for/);
  });

  test('a shape that is not strict: the side seat says so plainly and starts no CLI; the stand-in Codex refuses it like the real one', async () => {
    const clis = makeFakeClis(['claude', 'codex']);
    const folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-side-seat-strict-'));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder });
    const open: JsonSchema = { type: 'object', properties: { speech: { type: 'string' } }, required: ['speech'] };
    const seat = new SideSeat({ adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: antigravityAdapter }, signedIn: async () => clis.env, executablePath: () => '', maxAtOnce: () => 2 });
    const run = await seat.run({ cli: 'codex', folder, prompt: prompt('roundtable.draft', {}), schema: open, timeoutMs: 20_000 });
    assert.equal(run.ok, false);
    assert.equal(run.attempts, 0, 'no CLI was started');
    assert.match(run.error ?? '', /not one the CLIs accept.*additionalProperties must be false/);
    // The stand-in Codex itself, given such a shape, fails the way the real Codex does.
    const schemaFile = path.join(folder, 'open-schema.json');
    writeFileSync(schemaFile, JSON.stringify(open));
    const fake = path.join(import.meta.dirname, '..', 'fixtures', 'fake-cli.mjs');
    const direct = spawnSync(process.execPath, [fake, '--ask-for-approval', 'never', 'exec', '--output-schema', schemaFile, '--output-last-message', path.join(folder, 'a.json'), '-'], { env: { ...process.env, FAKECLI_PERSONA: 'codex' }, input: prompt('roundtable.draft', {}), encoding: 'utf8' });
    assert.equal(direct.status, 1);
    assert.match(direct.stderr, /invalid_json_schema/);
    assert.match(direct.stderr, /additionalProperties' is required to be supplied and to be false/);
  });

  test('when the CLI itself fails, the side seat does not ask again, and the error keeps the end of what the CLI printed', async () => {
    const clis = makeFakeClis(['codex']);
    const folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-side-seat-fail-'));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder });
    const seat = new SideSeat({ adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: antigravityAdapter }, signedIn: async () => ({ ...clis.env, FAKECLI_SIDE_ABSENT: '乙' }), executablePath: () => '', maxAtOnce: () => 2 });
    const run = await seat.run({ cli: 'codex', folder, prompt: prompt('roundtable.draft', { seat: { name: '乙', stance: '程式' } }), schema: speech, timeoutMs: 20_000 });
    assert.equal(run.ok, false);
    assert.equal(run.attempts, 1, 'one try only');
    assert.match(run.error ?? '', /exited with code 1: .*this seat is set to fail/s);
  });
});

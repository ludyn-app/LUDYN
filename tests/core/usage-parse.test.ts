import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fromAgyStatus, fromClaudeStatus, fromCodexSessionFile } from '../../src/core/usage/parse.ts';
import { effortWord } from '../../src/shared/usage.ts';

// Reading usage reports: samples are the real CLIs' output saved during research.

const root = path.resolve(import.meta.dirname, '..', '..');
const lastLine = (file: string) => {
  const lines = readFileSync(path.join(root, file), 'utf8').trim().split('\n');
  const record = JSON.parse(lines.at(-1)!);
  return (record.status ?? record) as Record<string, unknown>;
};

test('Claude Code: model, effort, context with parts that add up, cost, both limit windows (resets_at in seconds)', () => {
  const report = fromClaudeStatus(lastLine('tests/fixtures/cli-recordings/claude-statusline.jsonl'));
  assert.deepEqual(report.model, { name: 'Sonnet 5.5', full: 'claude-sonnet-5-5' });
  assert.equal(report.effort, 'high');
  assert.equal(report.context!.usedPercent, 5);
  assert.equal(report.context!.windowTokens, 1_000_000);
  assert.equal(report.context!.parts!.reduce((sum, part) => sum + part.tokens, 0), report.context!.usedTokens);
  assert.equal(report.context!.usedTokens, 46_071, 'the same as total_input_tokens');
  assert.equal(report.totalCostUsd, 0.10671348);
  assert.ok(report.quota && report.quota !== 'none');
  assert.equal(report.quota.fiveHour!.usedPercent, 50);
  assert.equal(report.quota.fiveHour!.resetsAt, new Date(1795242600 * 1000).toISOString());
  assert.equal(report.quota.sevenDay!.usedPercent, 7);
});

test('Claude Code: no rate_limits before any answer says nothing; after an answer it means "no quota information"', () => {
  assert.equal(fromClaudeStatus({ model: { id: 'm', display_name: 'M' } }).quota, null);
  assert.equal(fromClaudeStatus({ cost: { total_cost_usd: 0.02 } }).quota, 'none');
  // used_percentage can be null early on: worked out from the parts and the window instead.
  const early = fromClaudeStatus({ context_window: { used_percentage: null, context_window_size: 200_000, current_usage: { input_tokens: 1000, cache_creation_input_tokens: 1000, cache_read_input_tokens: 0 } } });
  assert.equal(early.context!.usedPercent, 1);
});

test('a broken report is "not reported", never an error or a made-up number', () => {
  for (const body of [{}, { model: 'x', effort: 3, context_window: [], rate_limits: { five_hour: { used_percentage: 'a lot' } } }]) {
    const report = fromClaudeStatus(body as Record<string, unknown>);
    assert.deepEqual(report, { model: null, effort: null, context: null, totalCostUsd: null, lastTurnTokens: null, quota: null });
  }
  assert.deepEqual(fromCodexSessionFile('not json\n{"type":"turn_context"}\n'), { model: null, effort: null, context: null, totalCostUsd: null, lastTurnTokens: null, quota: null });
});

test('agy: model, effort, context, and the quota buckets of the model family (what is left becomes what is used)', () => {
  const report = fromAgyStatus(lastLine('tests/fixtures/cli-recordings/agy-status.jsonl'));
  assert.equal(report.model!.name, 'Gemini 4 Neon (Low)');
  assert.equal(report.effort, 'low');
  assert.ok(report.context!.usedPercent > 0 && report.context!.usedPercent < 2);
  assert.ok(report.quota && report.quota !== 'none');
  assert.ok(Math.abs(report.quota.fiveHour!.usedPercent - (1 - 0.9576877) * 100) < 0.001);
});

test('Codex session file: the newest turn_context and token_count; limits matched by window length; parts add up', () => {
  const lines = [
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-old', effort: 'low' } }),
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.1-sol', effort: 'medium' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 9000, cached_input_tokens: 4000, output_tokens: 300, total_tokens: 9300 }, total_token_usage: { total_tokens: 20000 }, model_context_window: 475_000 }, rate_limits: { primary: { used_percent: 41, window_minutes: 300, resets_at: 1795242600 }, secondary: { used_percent: 22, window_minutes: 10080 } } } }),
    '{"type":"event_msg","payload":{"type":"token_cou', // being written
  ].join('\n');
  const report = fromCodexSessionFile(lines);
  assert.deepEqual(report.model, { name: 'gpt-6.1-sol', full: 'gpt-6.1-sol' });
  assert.equal(report.effort, 'medium');
  assert.equal(report.lastTurnTokens, 9300);
  assert.equal(report.context!.usedTokens, 9000);
  assert.deepEqual(report.context!.parts, [{ kind: 'cache-read', tokens: 4000 }, { kind: 'new-input', tokens: 5000 }]);
  assert.ok(report.quota && report.quota !== 'none');
  assert.equal(report.quota.fiveHour!.usedPercent, 41);
  assert.equal(report.quota.sevenDay!.usedPercent, 22);
  assert.equal(report.quota.sevenDay!.resetsAt, null);
});

test('effort words: low/medium/high, and xhigh/max/ultra all "higher"; others stay as spelled', () => {
  assert.deepEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'minimal'].map(effortWord), ['low', 'medium', 'high', 'xhigh', 'max', null, null]);
});

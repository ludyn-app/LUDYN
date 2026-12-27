import type { ContextPart, ContextUsage, QuotaWindow } from '../../shared/api-types.ts';

// Reading what a CLI reports about itself. Every field is checked: anything missing or of the wrong kind is "not
// reported" (null), never a guess or an error.

/** What one report says. Null fields: not in this report. */
export interface UsageReport {
  model: { name: string; full: string } | null;
  effort: string | null;
  /** Claude Code: fast mode is on in this session. */
  fast?: boolean;
  context: ContextUsage | null;
  /** The session's running total of the estimated amount (Claude Code's cost.total_cost_usd). */
  totalCostUsd: number | null;
  /** The last request's tokens (Codex's last_token_usage.total_tokens). */
  lastTurnTokens: number | null;
  /** Null: the report says nothing about limits. `none`: it answered and has none. */
  quota: { fiveHour: QuotaWindow | null; sevenDay: QuotaWindow | null } | 'none' | null;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json | null => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null);
const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
const percent = (value: number | null): number | null => (value === null ? null : Math.min(100, Math.max(0, value)));
const tokens = (value: unknown): number | null => {
  const found = number(value);
  return found !== null && found >= 0 ? Math.round(found) : null;
};

/** Unix seconds (Claude Code's resets_at, statusline docs) or an ISO time, as ISO. */
function resetTime(value: unknown): string | null {
  const seconds = number(value);
  if (seconds !== null) return new Date(seconds * 1000).toISOString();
  const iso = text(value);
  if (iso !== null && !Number.isNaN(Date.parse(iso))) return new Date(iso).toISOString();
  return null;
}

/** Claude Code's and agy's context_window: the three input numbers are what used_percentage counts (statusline docs). */
function contextWindow(value: unknown): ContextUsage | null {
  const window = object(value);
  if (!window) return null;
  const size = tokens(window['context_window_size']);
  const current = object(window['current_usage']);
  let parts: ContextPart[] | null = null;
  let used: number | null = null;
  if (current) {
    const fresh = tokens(current['input_tokens']);
    const write = tokens(current['cache_creation_input_tokens']);
    const read = tokens(current['cache_read_input_tokens']);
    if (fresh !== null && write !== null && read !== null) {
      parts = [
        { kind: 'cache-read', tokens: read },
        { kind: 'cache-write', tokens: write },
        { kind: 'fresh-input', tokens: fresh },
      ];
      used = read + write + fresh;
    }
  }
  let usedPercent = percent(number(window['used_percentage']));
  if (usedPercent === null && used !== null && size) usedPercent = percent((used / size) * 100);
  if (usedPercent === null) return null;
  return { usedPercent, usedTokens: used, windowTokens: size, parts };
}

function claudeWindow(value: unknown): QuotaWindow | null {
  const window = object(value);
  const used = percent(number(window?.['used_percentage']));
  return used === null ? null : { usedPercent: used, resetsAt: resetTime(window?.['resets_at']) };
}

/** Claude Code's statusLine JSON (https://code.claude.com/docs/en/statusline.md, "Available data"). */
export function fromClaudeStatus(body: Json): UsageReport {
  const model = object(body['model']);
  const name = text(model?.['display_name']);
  const full = text(model?.['id']) ?? name;
  const limits = object(body['rate_limits']);
  const fiveHour = claudeWindow(limits?.['five_hour']);
  const sevenDay = claudeWindow(limits?.['seven_day']);
  // rate_limits appears only after the first answer, and only for subscriptions (statusline docs): with no answer yet
  // (no cost so far) its absence says nothing.
  const totalCostUsd = number(object(body['cost'])?.['total_cost_usd']);
  const answered = totalCostUsd !== null && totalCostUsd > 0;
  return {
    model: name && full ? { name, full } : null,
    effort: text(object(body['effort'])?.['level']),
    ...(typeof body['fast_mode'] === 'boolean' ? { fast: body['fast_mode'] } : {}),
    context: contextWindow(body['context_window']),
    totalCostUsd,
    lastTurnTokens: null,
    quota: fiveHour || sevenDay ? { fiveHour, sevenDay } : answered ? 'none' : null,
  };
}

/** agy's status line JSON (measured): quota buckets hold what is left. */
export function fromAgyStatus(body: Json): UsageReport {
  const model = object(body['model']);
  const name = text(model?.['display_name']);
  const full = text(model?.['id']) ?? name;
  const quota = object(body['quota']);
  // Buckets per model family: "gemini-5h"/"gemini-weekly" for Gemini models, "3p-5h"/"3p-weekly" for the others.
  const family = name && /^gemini/i.test(name) ? 'gemini' : '3p';
  const bucket = (key: string): QuotaWindow | null => {
    const found = object(quota?.[key]);
    const left = number(found?.['remaining_fraction']);
    return left === null ? null : { usedPercent: percent((1 - left) * 100)!, resetsAt: resetTime(found?.['reset_time']) };
  };
  const fiveHour = bucket(`${family}-5h`);
  const sevenDay = bucket(`${family}-weekly`);
  return {
    model: name && full ? { name, full } : null,
    effort: text(model?.['effort']),
    context: contextWindow(body['context_window']),
    totalCostUsd: null,
    lastTurnTokens: null,
    quota: fiveHour || sevenDay ? { fiveHour, sevenDay } : null,
  };
}

/**
 * The tail of a Codex session file (~/.codex/sessions/…/rollout-*.jsonl). Its format is not documented, so this is
 * only the fallback: the newest turn_context (model, effort) and token_count (tokens, context, limits).
 */
export function fromCodexSessionFile(content: string): UsageReport {
  const report: UsageReport = { model: null, effort: null, context: null, totalCostUsd: null, lastTurnTokens: null, quota: null };
  let turnContext: Json | null = null;
  let tokenCount: Json | null = null;
  const lines = content.split('\n');
  for (let at = lines.length - 1; at >= 0 && (!turnContext || !tokenCount); at--) {
    const line = lines[at]!.trim();
    if (line === '') continue;
    let record: Json | null;
    try {
      record = object(JSON.parse(line));
    } catch {
      continue; // A line still being written.
    }
    const payload = object(record?.['payload']);
    if (!turnContext && record?.['type'] === 'turn_context' && payload) turnContext = payload;
    if (!tokenCount && record?.['type'] === 'event_msg' && payload?.['type'] === 'token_count' && object(payload['info'])) tokenCount = payload;
  }
  if (turnContext) {
    const model = text(turnContext['model']);
    if (model) report.model = { name: model, full: model };
    report.effort = text(turnContext['effort']) ?? text(turnContext['reasoning_effort']);
  }
  if (tokenCount) {
    const info = object(tokenCount['info'])!;
    const last = object(info['last_token_usage']);
    const windowTokens = tokens(info['model_context_window']);
    const input = tokens(last?.['input_tokens']);
    const cached = tokens(last?.['cached_input_tokens']) ?? 0;
    report.lastTurnTokens = tokens(last?.['total_tokens']);
    if (input !== null && windowTokens) {
      const parts: ContextPart[] = [
        { kind: 'cache-read', tokens: Math.min(cached, input) },
        { kind: 'new-input', tokens: Math.max(0, input - cached) },
      ];
      report.context = { usedPercent: percent((input / windowTokens) * 100)!, usedTokens: input, windowTokens, parts };
    }
    const limits = object(tokenCount['rate_limits']);
    if (limits) {
      const window = (value: unknown): QuotaWindow | null => {
        const found = object(value);
        const used = percent(number(found?.['used_percent']));
        return used === null ? null : { usedPercent: used, resetsAt: resetTime(found?.['resets_at']) };
      };
      // Matched by length, not by name: primary was 300 minutes and secondary 10,080 in the measured file.
      const windows = [limits['primary'], limits['secondary']].map((value) => ({ minutes: number(object(value)?.['window_minutes']), window: window(value) }));
      const fiveHour = windows.find((item) => item.minutes === 300)?.window ?? null;
      const sevenDay = windows.find((item) => item.minutes === 10_080)?.window ?? null;
      report.quota = fiveHour || sevenDay ? { fiveHour, sevenDay } : null;
    }
  }
  return report;
}

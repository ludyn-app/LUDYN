import type { DatabaseSync } from 'node:sqlite';
import type { CliId, CliQuota, ProjectUsage, QuotaNotice, SessionUsage, UsageOverview } from '../../shared/api-types.ts';
import { QUOTA_NOTICE_PERCENT } from '../../shared/usage.ts';
import type { EventHub } from '../events.ts';
import type { UsageReport } from './parse.ts';

// What the running CLIs report about themselves. One snapshot per running session, cleared when it ends; one
// set of limits per CLI; one row per finished turn.

interface Running {
  memberId: string;
  /** Null: the member outside every project. */
  projectId: string | null;
  cli: CliId;
  signIn: string;
  usage: SessionUsage;
  /** Claude Code's running total when the current turn began. */
  costAtTurnStart: number | null;
  totalCost: number | null;
  lastTurnTokens: number | null;
}

const empty = (): SessionUsage => ({ model: null, effort: null, context: null, lastTurn: null, note: null, at: new Date().toISOString() });

export class UsageBoard {
  #db: DatabaseSync;
  #events: EventHub;
  #running = new Map<string, Running>();
  /** By CLI and sign-in: every account has limits of its own. */
  #quotas = new Map<string, CliQuota>();
  /** A sign-in's name; set by core. */
  signInName: (signIn: string) => string | null = () => null;
  /** cli + sign-in + window → the reset the 95% line was shown for (once per reset). */
  #noticed = new Map<string, string>();
  /** A member's snapshot changed: its card is sent again. */
  onMemberChanged: (memberId: string) => void = () => {};
  /** Lines on 我的桌面 not yet put away, by cli + window. */
  #notices = new Map<string, QuotaNotice>();

  constructor(db: DatabaseSync, events: EventHub) {
    this.#db = db;
    this.#events = events;
  }

  begin(sessionId: string, memberId: string, projectId: string | null, cli: CliId, note: SessionUsage['note'] = null, signIn = ''): void {
    const usage = empty();
    usage.note = note;
    this.#running.set(sessionId, { memberId, projectId, cli, signIn, usage, costAtTurnStart: null, totalCost: null, lastTurnTokens: null });
  }

  /** The session ended: its numbers go, so nothing old stays on the card. */
  end(sessionId: string): void {
    const running = this.#running.get(sessionId);
    if (!running) return;
    this.#running.delete(sessionId);
    this.onMemberChanged(running.memberId);
  }

  ofMember(memberId: string): SessionUsage | null {
    for (const running of this.#running.values()) if (running.memberId === memberId) return running.usage;
    return null;
  }

  /** One report from the CLI. Only what it says replaces what was known. */
  report(sessionId: string, report: UsageReport): void {
    const running = this.#running.get(sessionId);
    if (!running) return;
    const usage = running.usage;
    const before = JSON.stringify(usage);
    if (report.model) usage.model = report.model;
    if (report.effort) usage.effort = report.effort;
    if (report.fast !== undefined) usage.fast = report.fast;
    if (report.context) usage.context = report.context;
    if (report.totalCostUsd !== null) {
      running.totalCost = report.totalCostUsd;
      running.costAtTurnStart ??= report.totalCostUsd;
    }
    if (report.lastTurnTokens !== null) running.lastTurnTokens = report.lastTurnTokens;
    if (report.quota) this.#quota(running.cli, running.signIn, report.quota);
    if (JSON.stringify(usage) !== before) {
      usage.at = new Date().toISOString();
      this.onMemberChanged(running.memberId);
    }
  }

  turnStarted(sessionId: string): void {
    const running = this.#running.get(sessionId);
    if (running) running.costAtTurnStart = running.totalCost;
  }

  /** A turn ended: its cost (Claude Code, an estimate) or tokens (Codex) on the card and in the turn records. */
  turnFinished(sessionId: string): void {
    const running = this.#running.get(sessionId);
    if (!running) return;
    const costUsd = running.totalCost !== null && running.costAtTurnStart !== null ? Math.max(0, running.totalCost - running.costAtTurnStart) : null;
    const tokens = running.lastTurnTokens;
    running.costAtTurnStart = running.totalCost;
    running.lastTurnTokens = null;
    running.usage.lastTurn = costUsd !== null || tokens !== null ? { costUsd, tokens } : null;
    running.usage.at = new Date().toISOString();
    this.#db
      .prepare('INSERT INTO usage_turns (session_id, member_id, project_id, cli, ended_at, cost_usd, tokens) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(sessionId, running.memberId, running.projectId, running.cli, new Date().toISOString(), costUsd, tokens);
    this.onMemberChanged(running.memberId);
    this.#events.publish('usage.changed', 'usage', null);
  }

  /** One question on the telephone: counted with the member, marked as a call. */
  callAnswered(use: { callId: string; memberId: string; projectId: string; cli: CliId; costUsd: number | null; tokens: number | null }): void {
    this.#db
      .prepare("INSERT INTO usage_turns (session_id, member_id, project_id, cli, ended_at, cost_usd, tokens, kind) VALUES (?, ?, ?, ?, ?, ?, ?, 'call')")
      .run(use.callId, use.memberId, use.projectId, use.cli, new Date().toISOString(), use.costUsd, use.tokens);
    this.#events.publish('usage.changed', 'usage', null);
  }

  #quota(cli: CliId, signIn: string, quota: NonNullable<UsageReport['quota']>): void {
    const next: CliQuota =
      quota === 'none'
        ? { cli, signIn, signInName: null, fiveHour: null, sevenDay: null, noQuota: true, at: new Date().toISOString() }
        : { cli, signIn, signInName: null, fiveHour: quota.fiveHour, sevenDay: quota.sevenDay, noQuota: false, at: new Date().toISOString() };
    const before = this.#quotas.get(`${cli}:${signIn}`);
    this.#quotas.set(`${cli}:${signIn}`, next);
    if (quota !== 'none') {
      for (const window of ['fiveHour', 'sevenDay'] as const) {
        const value = quota[window];
        if (!value || value.usedPercent < QUOTA_NOTICE_PERCENT) continue;
        const key = `${cli}:${signIn}:${window}`;
        const reset = value.resetsAt ?? 'unknown';
        if (this.#noticed.get(key) === reset) continue;
        this.#noticed.set(key, reset);
        this.#notices.set(key, { cli, signIn, signInName: null, window, usedPercent: value.usedPercent, resetsAt: value.resetsAt });
      }
      // A window that has reset takes its line away; a new 95% in the new window may show one again.
      for (const [key, notice] of this.#notices) {
        const value = notice.cli === cli && notice.signIn === signIn ? quota[notice.window] : undefined;
        if (value && value.resetsAt !== notice.resetsAt) this.#notices.delete(key);
      }
    }
    if (JSON.stringify({ ...before, at: '' }) !== JSON.stringify({ ...next, at: '' })) this.#events.publish('usage.changed', 'usage', null);
  }

  /** The user put the line away; it does not come back before the window resets. */
  dismiss(cli: CliId, window: 'fiveHour' | 'sevenDay', signIn = ''): void {
    if (this.#notices.delete(`${cli}:${signIn}:${window}`)) this.#events.publish('usage.changed', 'usage', null);
  }

  /** A sign-in is gone: so are its numbers. */
  forgetSignIn(signIn: string): void {
    for (const [key, quota] of this.#quotas) if (quota.signIn === signIn) this.#quotas.delete(key);
    for (const [key, notice] of this.#notices) if (notice.signIn === signIn) this.#notices.delete(key);
    this.#events.publish('usage.changed', 'usage', null);
  }

  /** The limits each CLI last reported, and LUDYN's own turn records per project. */
  overview(now = new Date()): UsageOverview {
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const weekStart = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
    const rows = this.#db
      .prepare(
        `SELECT project_id, cli,
           SUM(CASE WHEN ended_at >= ? THEN COALESCE(cost_usd, 0) ELSE 0 END) AS today_cost,
           SUM(CASE WHEN ended_at >= ? THEN COALESCE(tokens, 0) ELSE 0 END) AS today_tokens,
           SUM(CASE WHEN ended_at >= ? AND kind = 'turn' THEN 1 ELSE 0 END) AS today_turns,
           SUM(COALESCE(cost_usd, 0)) AS week_cost, SUM(COALESCE(tokens, 0)) AS week_tokens, SUM(kind = 'turn') AS week_turns,
           SUM(CASE WHEN ended_at >= ? AND kind = 'call' THEN COALESCE(cost_usd, 0) ELSE 0 END) AS today_call_cost,
           SUM(CASE WHEN ended_at >= ? AND kind = 'call' THEN COALESCE(tokens, 0) ELSE 0 END) AS today_call_tokens,
           SUM(CASE WHEN ended_at >= ? AND kind = 'call' THEN 1 ELSE 0 END) AS today_calls,
           SUM(CASE WHEN kind = 'call' THEN COALESCE(cost_usd, 0) ELSE 0 END) AS week_call_cost,
           SUM(CASE WHEN kind = 'call' THEN COALESCE(tokens, 0) ELSE 0 END) AS week_call_tokens, SUM(kind = 'call') AS week_calls
         FROM usage_turns WHERE ended_at >= ? AND project_id IS NOT NULL GROUP BY project_id, cli ORDER BY project_id, cli`,
      )
      .all(...Array.from({ length: 6 }, () => dayStart.toISOString()), weekStart.toISOString()) as Array<Record<string, number | string>>;
    const projects: ProjectUsage[] = rows.map((row) => ({
      projectId: String(row['project_id']),
      cli: row['cli'] as CliId,
      today: { costUsd: Number(row['today_cost']), tokens: Number(row['today_tokens']), turns: Number(row['today_turns']) },
      week: { costUsd: Number(row['week_cost']), tokens: Number(row['week_tokens']), turns: Number(row['week_turns']) },
      calls: {
        today: { costUsd: Number(row['today_call_cost']), tokens: Number(row['today_call_tokens']), asked: Number(row['today_calls']) },
        week: { costUsd: Number(row['week_call_cost']), tokens: Number(row['week_call_tokens']), asked: Number(row['week_calls']) },
      },
    }));
    const named = <T extends { signIn: string }>(one: T) => ({ ...one, signInName: one.signIn === '' ? null : this.signInName(one.signIn) });
    const quotas = [...this.#quotas.values()].sort((a, b) => Number(a.signIn !== '') - Number(b.signIn !== ''));
    return { quotas: quotas.map(named), projects, notices: [...this.#notices.values()].map(named) };
  }
}

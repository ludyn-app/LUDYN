import { Fragment, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { CliId, CliQuota, ContextUsage, Member, Project, QuotaNotice, QuotaWindow, UsageOverview } from '../shared/api-types.ts';
import { CONTEXT_FULL_PERCENT, CONTEXT_WARN_PERCENT, effortWord, level, QUOTA_NOTICE_PERCENT, QUOTA_WARN_PERCENT } from '../shared/usage.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { Icon } from './icons.tsx';
import { CliCoin, CliLogo, CliWord } from './CliLogo.tsx';
import { Gauge, heatOf } from './restyle.tsx';
import { CLI_NAME } from './ui.tsx';

// Model, effort and usage on screen. The look is postponed: this uses the existing parts so the feature works.

const number = (value: number) => value.toLocaleString();
const percentText = (value: number) => `${Math.round(value)}%`;

/** Limits, per-project totals and the 95% lines, kept fresh by "usage.changed". */
export function useUsage(client: ApiClient | null, data: LiveData): UsageOverview | null {
  const [overview, setOverview] = useState<UsageOverview | null>(null);
  useEffect(() => {
    if (!client) return;
    let alive = true;
    const load = () =>
      void client
        .getUsage()
        .then((next) => alive && setOverview(next))
        .catch(() => undefined);
    load();
    const off = data.onEvent((event) => {
      if (event.topic === 'usage.changed') load();
    });
    return () => {
      alive = false;
      off();
    };
    // What it listens to, not `data` itself (that changes with every member's every change); loaded again when the
    // connection comes back, because events sent while it was down are gone. The other hooks like this one do the same.
  }, [client, data.onEvent, data.connection]);
  return overview;
}

function effortText(effort: string): string {
  const word = effortWord(effort);
  return word ? t(`name.usage.effort.${word}` as MessageKey) : effort;
}

/**
 * The badges of a member's card: maker, model, effort. What the running CLI reported; before it reports, the value set
 * for the member, shown faint. Never wraps: the model name is shortened, the full name is in the tooltip.
 */
export function MemberBadges({ member }: { member: Member }) {
  const usage = member.usage;
  const model = usage?.model ?? null;
  const effort = usage?.effort ?? null;
  const setModel = member.model !== '' ? member.model : t('name.usage.cliDefault');
  const setEffort = member.effort !== '' ? effortText(member.effort) : null;
  return (
    <span className="usage-badges" data-testid="usage-badges">
      <span className="member__tool" data-testid="member-tool" data-cli={member.cli} title={CLI_NAME[member.cli]}>
        <CliLogo cli={member.cli} tooltip={false} />
      </span>
      {member.signInName !== undefined && (
        <span className="usage-badge" data-testid="badge-sign-in" title={t('name.member.signIn')}>
          {member.signInName || t('name.signIn.default')}
        </span>
      )}
      <span
        className="usage-badge"
        data-testid="badge-model"
        data-source={model ? 'reported' : 'setting'}
        title={model ? model.full : t('say.usage.setting', { value: setModel })}
      >
        <Icon name="badge/model" size={12} className="icon--badge" />
        {model ? model.name : setModel}
      </span>
      {(effort || setEffort) && (
        <span className="usage-badge" data-testid="badge-effort" data-source={effort ? 'reported' : 'setting'} title={effort ? effort : t('say.usage.setting', { value: member.effort })}>
          <Icon name="badge/effort" size={12} className="icon--badge" />
          {effort ? effortText(effort) : setEffort}
        </span>
      )}
    </span>
  );
}

/** The thin context bar: 80% and 95% change it; nothing rings. */
export function ContextBar({ context }: { context: ContextUsage | null }) {
  if (!context) return null;
  const state = level(context.usedPercent, CONTEXT_WARN_PERCENT, CONTEXT_FULL_PERCENT);
  const label = t('say.usage.context', { percent: percentText(context.usedPercent) });
  return (
    <span className="ctxbar" data-testid="context-bar" data-level={state} data-heat={heatOf(context.usedPercent)} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(context.usedPercent)} aria-label={label} title={label}>
      <Gauge percent={context.usedPercent} />
    </span>
  );
}

/** The last turn's ticket: an estimated amount (Claude Code) or tokens (Codex). */
export function TurnTicket({ member }: { member: Member }) {
  const turn = member.usage?.lastTurn;
  if (!turn) return null;
  const text =
    turn.costUsd !== null ? t('say.usage.turnCost', { amount: turn.costUsd.toFixed(turn.costUsd < 0.1 ? 3 : 2) }) : turn.tokens !== null ? t('say.usage.turnTokens', { tokens: number(turn.tokens) }) : null;
  return text ? (
    <span className="usage-ticket" data-testid="turn-ticket">
      <Icon name="badge/cost" size={12} className="icon--badge" />
      {text}
    </span>
  ) : null;
}

/** #32: what the context holds, in the parts the CLI's own numbers split into. The parts add up to the total. */
export function ContextDetails({ member, instructionsChars }: { member: Member; instructionsChars?: number }) {
  const usage = member.usage;
  if (usage?.note === 'managed-status-line') return <p className="usage-none" data-testid="context-none">{t('say.usage.managed')}</p>;
  const context = usage?.context ?? null;
  if (!context) return <p className="usage-none" data-testid="context-none">{t(member.now.running ? 'say.usage.noContextYet' : 'say.usage.notRunning')}</p>;
  return (
    <details className="usage-details" data-testid="context-details">
      <summary>
        {t('say.usage.contextTotal', { percent: percentText(context.usedPercent), used: context.usedTokens !== null ? number(context.usedTokens) : '?', window: context.windowTokens !== null ? number(context.windowTokens) : '?' })}
      </summary>
      {context.parts ? (
        <ul data-testid="context-parts">
          {context.parts.map((part) => (
            <li key={part.kind} data-kind={part.kind} data-tokens={part.tokens}>
              {t(`name.usage.part.${part.kind}` as MessageKey)}：{number(part.tokens)}
            </li>
          ))}
        </ul>
      ) : (
        <p>{t('say.usage.noParts')}</p>
      )}
      {instructionsChars !== undefined && <p className="usage-none">{t('say.usage.ludynPart', { chars: number(instructionsChars) })}</p>}
    </details>
  );
}

function windowText(name: 'fiveHour' | 'sevenDay', window: QuotaWindow): string {
  const reset = window.resetsAt ? new Date(window.resetsAt).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : t('name.usage.unknownReset');
  return t('say.usage.window', { name: t(`name.usage.${name}` as MessageKey), percent: percentText(window.usedPercent), reset });
}

/**
 * The corner of the top bar: one coin per maker with its logo, and its quota as rings round it. The three makers are
 * always there. Since 2026-12-18 (the user: no more pointed ribbons) the gauge is a ring, not a notched bar: the outer
 * ring is the 5 hours, a thin inner one the 7 days, each filled as far as it is used. Mint, then gold from
 * QUOTA_WARN_PERCENT, vermilion from QUOTA_NOTICE_PERCENT; used up, the coin goes grey with a red dot. The numbers are
 * in the tooltip and aria-valuenow, not on screen. Without data only the coin, and its tooltip says so.
 */
export function QuotaBars({ overview, onDetails }: { overview: UsageOverview | null; /** Opens the numbers per project; without it the card has no button. */ onDetails?(): void }) {
  return (
    <div className="usage-quotas" data-testid="quota-bars">
      {(['claude-code', 'codex', 'antigravity'] as const).map((cli) => {
        // One coin per sign-in that has reported; none yet: the CLI's one coin.
        const quotas = overview?.quotas.filter((one) => one.cli === cli) ?? [];
        return (quotas.length > 0 ? quotas : [null]).map((quota) => (quota && !quota.noQuota && (quota.fiveHour || quota.sevenDay) ? <QuotaOf key={cli + quota.signIn} quota={quota} onDetails={onDetails} /> : <QuotaCoinOnly key={cli + (quota?.signIn ?? '')} cli={cli} quota={quota} />));
      })}
    </div>
  );
}

/** The CLI, with the sign-in's name when it is not the one the CLI already uses. */
const quotaName = (one: Pick<CliQuota, 'cli' | 'signInName'>) => (one.signInName ? t('name.withNote', { main: CLI_NAME[one.cli], note: one.signInName }) : CLI_NAME[one.cli]);

type RingTone = 'ok' | 'warn' | 'full';
const toneOf = (percent: number): RingTone => level(percent, QUOTA_WARN_PERCENT, QUOTA_NOTICE_PERCENT);
const SPENT_PERCENT = 100;

/** No numbers to draw: the coin alone. Its tooltip: 讀不到額度, or the account has none. */
function QuotaCoinOnly({ cli, quota }: { cli: CliId; quota: CliQuota | null }) {
  const label = `${quota ? quotaName(quota) : CLI_NAME[cli]}${getLocale() === 'zh-TW' ? '：' : ': '}${t(quota?.noQuota ? 'say.usage.noQuota' : 'say.usage.unreadable')}`;
  return (
    <span className="usage-quota" data-testid={quota ? 'quota' : 'quota-empty'} data-cli={cli} data-rings="false" title={label} aria-label={label}>
      <span className="usage-ring">
        <span className="usage-quota__tag usage-ring__coin" data-cli={cli}><CliCoin cli={cli} /></span>
      </span>
      <CliWord cli={cli} />
    </span>
  );
}

/** What one ring says in words: how much is used and when it is counted afresh. */
function QuotaLine({ name, window, bar }: { name: 'fiveHour' | 'sevenDay'; window: QuotaWindow; bar: boolean }) {
  const reset = window.resetsAt ? new Date(window.resetsAt).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : t('name.usage.unknownReset');
  const used = Math.min(100, Math.max(0, window.usedPercent));
  return (
    <span className="quotacard__line" data-window={name} data-tone={toneOf(window.usedPercent)}>
      <strong>{t(name === 'sevenDay' ? 'name.restyle.week' : 'name.restyle.fiveHours')}</strong>
      <b>{t('say.restyle.used', { percent: percentText(used) })}</b>
      {bar && <span className="quotacard__bar"><i style={{ width: `${used}%` }} /></span>}
      <small>{t('say.restyle.resets', { time: reset })}</small>
    </span>
  );
}

function QuotaOf({ quota, onDetails }: { quota: CliQuota; onDetails?(): void }) {
  // Hover or keyboard focus: what is used, the week first. A press: both as bars, with the way to the details.
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => !box.current?.contains(event.target as Node) && setOpen(false);
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', escape);
    return () => (window.removeEventListener('mousedown', away), window.removeEventListener('keydown', escape));
  }, [open]);
  const windows = (['fiveHour', 'sevenDay'] as const).filter((name) => quota[name] !== null);
  const highest = Math.max(...windows.map((name) => quota[name]!.usedPercent));
  const tone = toneOf(highest);
  const spent = highest >= SPENT_PERCENT;
  // Crossing the warning line bounces the coin once (not when the window opens already past it).
  const [bounce, setBounce] = useState(0);
  const before = useRef<RingTone | null>(null);
  useEffect(() => {
    if (before.current === 'ok' && tone !== 'ok') setBounce((count) => count + 1);
    before.current = tone;
  }, [tone]);
  return (
    <span className="usage-quota" data-testid="quota" data-cli={quota.cli} data-rings="true" data-tone={tone} data-spent={spent} data-open={open} ref={box}>
      <button type="button" key={bounce} className="usage-ring" data-testid="quota-open" data-bounce={bounce > 0} aria-expanded={open} aria-label={[quotaName(quota), ...windows.map((name) => windowText(name, quota[name]!))].join('\n')} onClick={() => setOpen(!open)}>
        {windows.map((name) => {
          const window = quota[name]!;
          return (
            <span
              key={name}
              className={`usage-ring__meter usage-ring__meter--${name}`}
              data-testid={`quota-${name}`}
              data-level={level(window.usedPercent, QUOTA_WARN_PERCENT, 101)}
              data-tone={toneOf(window.usedPercent)}
              style={{ '--used': `${Math.min(100, Math.max(0, window.usedPercent))}%` } as CSSProperties}
              role="meter"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(window.usedPercent)}
              aria-label={windowText(name, window)}
            />
          );
        })}
        <span className="usage-quota__tag usage-ring__coin" data-cli={quota.cli}><CliCoin cli={quota.cli} /></span>
        {spent && <span className="usage-ring__dot" data-testid="quota-spent" aria-hidden="true" />}
      </button>
      <span className="quotacard" data-testid="quota-card" data-full={open} role={open ? 'dialog' : 'tooltip'} aria-label={quotaName(quota)}>
        <span className="quotacard__name">{quotaName(quota)}</span>
        {(['sevenDay', 'fiveHour'] as const).map((name) => quota[name] && <QuotaLine key={name} name={name} window={quota[name]!} bar={open} />)}
        {open && onDetails && (
          <button type="button" className="button" data-testid="quota-details" onClick={() => (setOpen(false), onDetails())}>
            {t('do.restyle.usageDetails')}
          </button>
        )}
      </span>
      {/* After the card: the card shows by being right after the ring. */}
      <CliWord cli={quota.cli} />
    </span>
  );
}

/** 我的桌面: a limit reached 95% (once per reset; put away with the button). */
export function QuotaNoticeLine({ notice, onDismiss }: { notice: QuotaNotice; onDismiss(): void }) {
  return (
    <li className="desk__item" data-testid="desk-quota" data-cli={notice.cli} data-window={notice.window}>
      <span className="desk__sign" aria-hidden="true">
        ◔
      </span>
      <span>{t('say.usage.notice', { cli: quotaName(notice), window: t(`name.usage.${notice.window}` as MessageKey), percent: percentText(notice.usedPercent), threshold: QUOTA_NOTICE_PERCENT })}</span>
      <button className="button button--quiet" data-testid="desk-quota-dismiss" onClick={onDismiss}>
        {t('do.dismiss')}
      </button>
    </li>
  );
}

/** #33: LUDYN's own turn records per project. */
export function UsageByProject({ overview, projects }: { overview: UsageOverview | null; projects: Project[] }) {
  if (!overview) return null;
  return (
    <section className="usage-projects" data-testid="usage-projects">
      <p className="usage-none">{t('say.usage.projectsNote')}</p>
      {overview.projects.length === 0 ? (
        <p className="usage-none">{t('say.usage.projectsNone')}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t('name.usage.project')}</th>
              <th>{t('name.usage.cli')}</th>
              <th>{t('name.usage.today')}</th>
              <th>{t('name.usage.week')}</th>
            </tr>
          </thead>
          {/* What each CLI tells is of two kinds, money or tokens: apart, each under its own line, so that no column mixes them. */}
          {(['cost', 'tokens'] as const).map((kind) => {
            const rows = overview.projects.filter((row) => (row.cli === 'claude-code') === (kind === 'cost'));
            if (rows.length === 0) return null;
            return (
          <tbody key={kind} data-testid={`usage-by-${kind}`}>
            <tr className="usage-kind">
              <th colSpan={4} scope="rowgroup">{t(`name.usage.by.${kind}`)}</th>
            </tr>
            {rows.map((row) => {
              const cell = (part: { costUsd: number; tokens: number; turns: number }) =>
                kind === 'cost' ? t('say.usage.cellCost', { amount: part.costUsd.toFixed(2), turns: part.turns }) : t('say.usage.cellTokens', { tokens: number(part.tokens), turns: part.turns });
              return (
                <Fragment key={`${row.projectId}${row.cli}`}>
                <tr data-testid="usage-project-row" data-project={row.projectId} data-cli={row.cli}>
                  <td>{projects.find((project) => project.id === row.projectId)?.name ?? '—'}</td>
                  <td><span className="cli-named"><CliLogo cli={row.cli} decorative />{CLI_NAME[row.cli]}</span></td>
                  <td>{cell(row.today)}</td>
                  <td>{cell(row.week)}</td>
                </tr>
                {row.calls.week.asked > 0 && (
                  <tr className="usage-calls" data-testid="usage-calls-row" data-project={row.projectId} data-cli={row.cli}>
                    <td />
                    <td>{t('name.usage.calls')}</td>
                    {[row.calls.today, row.calls.week].map((part, at) => (
                      <td key={at}>{kind === 'cost' ? t('say.usage.callsCost', { amount: part.costUsd.toFixed(2), asked: part.asked }) : t('say.usage.callsTokens', { tokens: number(part.tokens), asked: part.asked })}</td>
                    ))}
                  </tr>
                )}
                </Fragment>
              );
            })}
          </tbody>
            );
          })}
        </table>
      )}
    </section>
  );
}

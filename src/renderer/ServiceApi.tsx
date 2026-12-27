import { useState } from 'react';
import type { ServiceMember } from '../shared/api-types.ts';
import { jobNeedsUser, type AssetCharge, type AssetJob, type AssetOrder, type SpendLimits } from '../shared/asset-orders.ts';
import type { ApiClient } from './api.ts';
import { amountText } from './asset-amount.ts';
import { costText } from './asset-cost.ts';
import { useFollowed, usePress, useWetInk } from './asset-hooks.tsx';
import type { LiveData } from './data.ts';
import { codeText } from './failure.tsx';
import { hasMessage, t } from './i18n.ts';
import { askFirst } from './Ask.tsx';

// A service member LUDYN calls through a service's official API: its key and limits, Send with what it would cost, and
// where a sent job stands. The window never asks the service itself; the key goes one way, from its field to LUDYN's
// core, and only its last four come back.

// ---- key and limits --------------------------------------------------------------------------------------------------

/** What the limit fields hold: an amount as typed, or "no limit" chosen by the user. */
export interface LimitChoice {
  each: string;
  month: string;
  noEach: boolean;
  noMonth: boolean;
}
/** In review: US$1 for one, US$10 for a month. */
export const FIRST_LIMITS: LimitChoice = { each: '1', month: '10', noEach: false, noMonth: false };

const choiceOf = (limits: SpendLimits | null): LimitChoice =>
  limits ? { each: limits.each?.toString() ?? '', month: limits.month?.toString() ?? '', noEach: limits.each === null, noMonth: limits.month === null } : FIRST_LIMITS;

/** Null while an amount is missing or cannot be one. */
export function limitsOf(choice: LimitChoice): { each: number | null; month: number | null } | null {
  const read = (text: string, none: boolean) => (none ? null : text.trim() !== '' && Number(text) >= 0 ? Number(text) : undefined);
  const each = read(choice.each, choice.noEach);
  const month = read(choice.month, choice.noMonth);
  return each === undefined || month === undefined ? null : { each, month };
}

export function LimitFields({ value, onChange }: { value: LimitChoice; onChange(value: LimitChoice): void }) {
  const row = (which: 'each' | 'month') => {
    const none = which === 'each' ? 'noEach' : 'noMonth';
    return (
      <div className="svc__row">
        <label className="svc__field svc__field--row">
          {t(`name.service.limit.${which}`)}
          <input className="input asset__amount" type="number" min={0} step="any" data-testid={`service-limit-${which}`} disabled={value[none]} value={value[none] ? '' : value[which]} onChange={(event) => onChange({ ...value, [which]: event.target.value })} />
        </label>
        <label className="svc__check">
          <input type="checkbox" data-testid={`service-limit-${which}-none`} checked={value[none]} onChange={(event) => onChange({ ...value, [none]: event.target.checked })} />
          {t('name.service.limit.none')}
        </label>
      </div>
    );
  };
  return (
    <>
      {row('each')}
      {row('month')}
      <p className="svc__small">{t('say.service.limitRule')}</p>
    </>
  );
}

export function KeyField({ value, onChange }: { value: string; onChange(value: string): void }) {
  return (
    <>
      <label className="svc__field">
        {t('name.service.key')}
        <input className="input" type="password" autoComplete="off" spellCheck={false} data-testid="service-key" value={value} onChange={(event) => onChange(event.target.value)} />
      </label>
      <p className="svc__small">{t('say.service.keyOnlyHere')}</p>
      <p className="svc__small">{t('say.service.keyOwn')}</p>
    </>
  );
}

/** On the page of such a service member: the key's last four, the limits, this month, and the balance when asked. */
export function ApiAccount({ client, data, service }: { client: ApiClient; data: LiveData; service: ServiceMember }) {
  const account = useFollowed(data, () => client.serviceAccount(service.id), service.id);
  const [key, setKey] = useState<string | null>(null);
  const [limits, setLimits] = useState<LimitChoice | null>(null);
  const [balance, setBalance] = useState<string | null>(null);
  const { press, busy, shown } = usePress();
  if (!account) return null;
  const wanted = limits && limitsOf(limits);
  const limitText = (amount: number | null) => (amount === null ? t('name.service.limit.none') : amountText(amount, account.limits!.unit));
  return (
    <div className="svc__compose" data-testid="service-account" data-key={account.lastFour !== null}>
      <div className="svc__row">
        <span className={account.lastFour === null ? 'svc__problem' : undefined} data-testid="service-key-state">
          {account.lastFour === null ? t('say.service.noKey') : t('say.service.lastFour', { last4: account.lastFour })}
        </span>
        {account.lastFour !== null && !account.kept && <small className="svc__small">{t('say.service.keyNotKept')}</small>}
        {key === null && (
          <button type="button" className="svc__link" data-testid="service-key-change" onClick={() => setKey('')}>
            {account.lastFour === null ? t('do.service.enterKey') : t('do.service.changeKey')}
          </button>
        )}
        {account.lastFour !== null && key === null && (
          <button type="button" className="svc__link" data-testid="service-key-remove" disabled={busy} onClick={() => askFirst(t('say.service.keyRemoveConfirm'), { yes: t('do.service.removeKey'), danger: true }, () => press(() => client.removeServiceKey(service.id)))}>
            {t('do.service.removeKey')}
          </button>
        )}
      </div>
      {key !== null && (
        <>
          <KeyField value={key} onChange={setKey} />
          <div className="svc__row">
            <button type="button" className="button" onClick={() => setKey(null)}>
              {t('do.cancel')}
            </button>
            <button type="button" className="button button--primary" data-testid="service-key-save" disabled={busy || key.trim() === ''} onClick={() => press(() => client.setServiceKey(service.id, key).then(() => (setKey(null), setBalance(null))))}>
              {t('do.save')}
            </button>
          </div>
        </>
      )}
      <div className="svc__row">
        <span data-testid="service-limits" className={account.limits === null ? 'svc__problem' : undefined}>
          {account.limits === null ? t('say.service.noLimits') : t('say.service.limits', { each: limitText(account.limits.each), month: limitText(account.limits.month) })}
        </span>
        {limits === null && (
          <button type="button" className="svc__link" data-testid="service-limits-change" onClick={() => setLimits(choiceOf(account.limits))}>
            {t('do.service.changeLimits')}
          </button>
        )}
      </div>
      {limits !== null && (
        <>
          <LimitFields value={limits} onChange={setLimits} />
          <div className="svc__row">
            <button type="button" className="button" onClick={() => setLimits(null)}>
              {t('do.cancel')}
            </button>
            <button type="button" className="button button--primary" data-testid="service-limits-save" disabled={busy || wanted === null} onClick={() => press(() => client.setServiceLimits(service.id, wanted!).then(() => setLimits(null)))}>
              {t('do.save')}
            </button>
          </div>
        </>
      )}
      <div className="svc__row">
        <span data-testid="service-month">{t('say.service.month', { amount: amountText(account.month.amount, account.month.unit), estimated: amountText(account.month.estimated, account.month.unit) })}</span>
        {account.month.unknown > 0 && <span>{t('say.asset.costUnknownMany', { n: account.month.unknown })}</span>}
      </div>
      <small className="svc__small">{t('say.service.monthRule')}</small>
      <div className="svc__row">
        <button type="button" className="button" data-testid="service-balance-ask" disabled={busy || account.lastFour === null} onClick={() => press(() => client.serviceBalance(service.id).then((got) => setBalance(got.amount === null ? t('say.service.noBalance') : t('name.service.balance', { n: amountText(got.amount, got.unit) }))))}>
          {t('do.service.askBalance')}
        </button>
        {balance && (
          <span role="status" data-testid="service-balance">
            {balance}
          </span>
        )}
      </div>
      {shown}
    </div>
  );
}

// ---- sending ---------------------------------------------------------------------------------------------------------

/** The sentence for a code of the core, as it stands on a card. */
const said = (code: string, details?: Record<string, string | number>): string => codeText(code, details);

/** A draft: what it would cost and how LUDYN knows, why it cannot go, and Send with 3 s of wet ink. */
export function ApiSend({ client, order, onChange }: { client: ApiClient; order: AssetOrder; onChange(): void }) {
  const { press, busy, shown } = usePress();
  const ink = useWetInk();
  const estimate = order.api?.estimate ?? null;
  const problem = order.api?.problem ? said(order.api.problem) : estimate?.over ? said(estimate.over.why, { limit: estimate.over.limit, unit: estimate.over.unit }) : null;
  const cost = estimate ? amountText(estimate.amount, estimate.unit) : '—';
  return (
    <>
      {order.pictures.length > 0 && <p className="svc__small">{t('say.tripo.pictureOnly')}</p>}
      {estimate && (
        <p data-testid="asset-estimate">
          <b>{t('name.service.estimate', { cost })}</b> <small className="svc__small">{t('say.tripo.pricesOn', { date: estimate.pricesOn })}</small>
          {estimate.pricesOld && <small className="svc__problem"> {t('say.tripo.pricesOld')}</small>}
        </p>
      )}
      {problem && (
        <p className="svc__problem" data-testid="asset-send-problem">
          {problem}
        </p>
      )}
      {ink.line || (
        <div className="svc__row">
          <button
            type="button"
            className="button button--primary"
            data-testid="asset-send"
            disabled={busy || problem !== null || estimate === null}
            // What was on the button goes with it: a price that changed meanwhile is asked about again.
            onClick={() => ink.start(() => press(() => client.sendAssetOrder(order.id, estimate!.amount)))}
          >
            {t('do.service.send', { cost })}
          </button>
          <button type="button" className="button" data-testid="asset-change" onClick={onChange}>
            {t('do.service.change')}
          </button>
          {order.questId === null && (
            <button type="button" className="svc__link" data-testid="asset-drop" disabled={busy} onClick={() => press(() => client.dropAssetOrder(order.id))}>
              {t('do.asset.drop')}
            </button>
          )}
        </div>
      )}
      <small className="svc__small">{t('say.service.onlyYou')}</small>
      {shown}
    </>
  );
}

function jobText(job: AssetJob): string {
  const why = job.why ? said(`tripo_${job.why}`) : '';
  switch (job.state) {
    case 'preparing':
    case 'sending':
      return t('say.tripo.sending');
    case 'unsure':
      return t('say.tripo.unsure');
    case 'waiting':
      if (job.why === 'slow' || job.why === 'key' || job.why === 'no_key') return why;
      if (job.why) return t('say.tripo.waitingTrouble', { why });
      return job.progress === null ? t('say.tripo.waiting') : t('say.tripo.waitingPercent', { n: job.progress });
    case 'saving':
      return job.why ? t('say.tripo.savingTrouble', { why }) : t('say.tripo.saving');
    case 'done':
      return t('say.tripo.saving');
    case 'failed':
      return t('say.tripo.failed', { why });
  }
}

/** A sent order until its files are here: how far it is, or what went wrong and what the user can do. Sends nothing. */
export function ApiProgress({ client, order, job }: { client: ApiClient; order: AssetOrder; job: AssetJob }) {
  const { press, busy, shown } = usePress();
  const [charges, setCharges] = useState<AssetCharge[] | null>(null);
  const trouble = jobNeedsUser(job);
  return (
    <div className="svc__compose" data-testid="asset-job" data-state={job.state} data-why={job.why ?? ''}>
      <p className={trouble ? 'svc__problem' : 'svc__row'} role="status" data-testid="asset-job-text">
        {!trouble && <span className="svc__spin" aria-hidden="true" />}
        {jobText(job)}
      </p>
      {job.state === 'saving' && job.expiresAt && <small className="svc__small">{t('say.tripo.expires', { date: new Date(job.expiresAt).toLocaleString() })}</small>}
      {trouble && (job.state === 'waiting' || job.state === 'saving') && (
        <div className="svc__row">
          <button type="button" className="button" data-testid="asset-ask-again" disabled={busy} onClick={() => press(() => client.assetOrderAct(order.id, 'ask-again'))}>
            {t('do.tripo.askAgain')}
          </button>
        </div>
      )}
      {job.state === 'unsure' && (
        <>
          <div className="svc__row">
            <button type="button" className="button button--primary" data-testid="asset-charges" disabled={busy} onClick={() => press(() => client.assetCharges(order.id).then(setCharges))}>
              {t('do.tripo.charges')}
            </button>
            <button type="button" className="button" data-testid="asset-not-arrived" disabled={busy} onClick={() => askFirst(t('say.tripo.notArrivedConfirm'), { yes: t('do.tripo.markNotArrived'), danger: true }, () => press(() => client.assetOrderAct(order.id, 'not-arrived')))}>
              {t('do.tripo.notArrived')}
            </button>
          </div>
          {charges?.length === 0 && <p data-testid="asset-no-charges">{t('say.tripo.noCharges')}</p>}
          {charges && charges.length > 0 && (
            <ul className="asset__files">
              {charges.map((charge) => (
                <li key={charge.taskId} className="svc__row" data-testid="asset-charge" data-task={charge.taskId}>
                  <span>
                    {new Date(charge.at).toLocaleString()}・{charge.type}
                    {charge.cost && `・${amountText(charge.cost.amount, charge.cost.unit)}`} <small className="svc__small">{charge.taskId}</small>
                  </span>
                  <button type="button" className="svc__link" data-testid="asset-charge-this" disabled={busy} onClick={() => press(() => client.assetArrived(order.id, charge.taskId))}>
                    {t('do.tripo.thisOne')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {job.state === 'failed' && (
        <div className="svc__row">
          {/* Files that came too late were still paid for; an order Tripo refused was not. */}
          <span data-testid="asset-failed-cost">{order.cost ? `${t('name.asset.cost')}：${costText(order.cost)}` : t('say.tripo.failedFree')}</span>
          <button type="button" className="button" data-testid="asset-again" disabled={busy} onClick={() => press(() => client.assetOrderAct(order.id, 'again'))}>
            {t('do.service.again')}
          </button>
        </div>
      )}
      {shown}
    </div>
  );
}

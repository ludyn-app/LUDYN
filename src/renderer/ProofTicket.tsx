import { useCallback, useEffect, useState } from 'react';
import type { Member, SheetTurn } from '../shared/api-types.ts';
import type { ApiClient, CheckRecipeView, ProofItemKind, ProofSlipView } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';

// #19 on the worksheet and the desk (the screen table): the proof stamp on a round's ticket with its items and
// exhibits, sending a round for proof, and the five things that wait on the desk. The stamp is only on the ticket:
// no badge anywhere else. Every word is from the table.

/** The member's proof slips, kept fresh. */
export function useProofSlips(client: ApiClient, data: LiveData, member: Member): ProofSlipView[] {
  const [slips, setSlips] = useState<ProofSlipView[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void client
        .listProofs(member.projectId)
        .then((all) => alive && setSlips(all.filter((slip) => slip.memberId === member.id)))
        .catch(() => undefined);
    load();
    const off = data.onEvent((event) => event.topic === 'proofs.changed' && load());
    return () => {
      alive = false;
      off();
    };
  }, [client, data.onEvent, data.connection, member.id, member.projectId]);
  return slips;
}

/** The slips sent during a round (from its start to its end, or to now while it is open), oldest first. */
export function slipsOfRound(slips: ProofSlipView[], turn: Pick<SheetTurn, 'startedAt' | 'endedAt'>, isLast: boolean): ProofSlipView[] {
  const from = Date.parse(turn.startedAt);
  // The last round also takes what was sent after it ended (sent from its ticket, say).
  const to = turn.endedAt && !isLast ? Date.parse(turn.endedAt) : Infinity;
  return slips.filter((slip) => Date.parse(slip.createdAt) >= from && Date.parse(slip.createdAt) <= to).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function resultText(slip: ProofSlipView): string {
  if (slip.state !== 'done' || slip.result === null) return slip.items.some((item) => item.ruling === 'awaiting_hands_on') ? t('name.proofs.result.awaiting_hands_on') : t('name.proofs.result.checking');
  if (slip.result === 'passed' && slip.waived > 0) return t('say.proofs.passedWaived', { count: slip.waived });
  // A whole slip is never waived (all waived reads as unverified).
  return t(`name.proofs.result.${slip.result === 'waived' ? 'unverified' : slip.result}`);
}

/** The nine reasons an item is blocked, stored as a code (and a detail after the first colon for three of them). */
const BLOCKED_CODES = ['recipe_not_approved', 'recipe_removed', 'folder_outside', 'start_failed', 'timed_out', 'no_exhibit', 'seat_not_enough', 'seat_skipped', 'seat_unanswered'] as const;
type BlockedCode = (typeof BLOCKED_CODES)[number];

/** A stored reason as shown: one of the nine in LUDYN's fixed words, or the person's or the seat's own words. */
export function reasonText(reason: string | null): string | null {
  if (!reason) return null;
  const at = reason.indexOf(':');
  const code = (at < 0 ? reason : reason.slice(0, at)) as BlockedCode;
  if (!BLOCKED_CODES.includes(code)) return reason;
  const detail = at < 0 ? '' : reason.slice(at + 1);
  return t(`say.proofs.blocked.${code}`, { error: detail, seconds: detail, missing: detail });
}

function judgedByText(judgedBy: string | null, data: LiveData, projectId: string): string {
  if (!judgedBy) return '';
  if (judgedBy === 'ludyn') return t('say.proofs.judgedBy.ludyn');
  if (judgedBy === 'user') return t('say.proofs.judgedBy.user');
  if (judgedBy.startsWith('seat:')) {
    const cli = judgedBy.slice(5);
    return t('say.proofs.judgedBy.seat', { cli: data.clis.find((info) => info.id === cli)?.displayName ?? cli });
  }
  const id = judgedBy.replace(/^member:/, '');
  return t('say.proofs.judgedBy.member', { name: (data.members[projectId] ?? []).find((member) => member.id === id)?.name ?? '' });
}

/** A slip the desk asked to show: its ticket opens it and scrolls to it once it is on screen. */
let requestedSlip: string | null = null;
const SLIP_REQUEST = 'ludyn:open-proof-slip';
export function requestProofSlip(slipId: string): void {
  requestedSlip = slipId;
  window.dispatchEvent(new CustomEvent(SLIP_REQUEST, { detail: slipId }));
}

/** The 驗章 row of a ticket: one stamp per slip of the round, each opening to its items and exhibits. */
export function ProofStampRow({ client, data, slips }: { client: ApiClient; data: LiveData; slips: ProofSlipView[] }) {
  const [open, setOpen] = useState<string | null>(() => (requestedSlip && slips.some((slip) => slip.id === requestedSlip) ? requestedSlip : null));
  const ids = slips.map((slip) => slip.id).join(',');
  useEffect(() => {
    const take = (slipId: string | null) => {
      if (!slipId || !ids.split(',').includes(slipId)) return;
      requestedSlip = null;
      setOpen(slipId);
      requestAnimationFrame(() => document.querySelector(`[data-testid="proof-stamp-slip"][data-slip="${slipId}"]`)?.scrollIntoView({ block: 'center' }));
    };
    take(requestedSlip);
    const listener = (event: Event) => take((event as CustomEvent<string>).detail);
    window.addEventListener(SLIP_REQUEST, listener);
    return () => window.removeEventListener(SLIP_REQUEST, listener);
  }, [ids]);
  if (slips.length === 0) return null;
  return (
    <>
      <dt>{t('name.proofs.stamp')}</dt>
      <dd data-testid="proof-stamps">
        {slips.map((slip) => (
          <div key={slip.id} className="proof__slip" data-testid="proof-stamp-slip" data-slip={slip.id} data-result={slip.result ?? slip.state}>
            <button className="proof__stamp" data-testid="proof-stamp" data-result={slip.result ?? slip.state} aria-expanded={open === slip.id} onClick={() => setOpen(open === slip.id ? null : slip.id)}>
              {resultText(slip)}
            </button>
            {slip.sameVendor && (
              <span className="proof__mark" data-testid="proof-same-vendor">
                {t('name.proofs.sameVendor')}
              </span>
            )}
            {open === slip.id && <ProofItems client={client} data={data} slip={slip} />}
          </div>
        ))}
      </dd>
    </>
  );
}

function ProofItems({ client, data, slip }: { client: ApiClient; data: LiveData; slip: ProofSlipView }) {
  const [exhibit, setExhibit] = useState<{ id: string; text: string } | null>(null);
  return (
    <ol className="proof__items" data-testid="proof-items">
      {slip.items.map((item) => (
        <li key={item.n} className="proof__item" data-testid="proof-item" data-ruling={item.ruling ?? ''}>
          <div className="proof__itemhead">
            <span className="proof__kind">{t(`name.proofs.kind.${item.kind}`)}</span>
            <strong>{item.description}</strong>
            {item.ruling && (
              <span className="proof__ruling" data-ruling={item.ruling}>
                {t(`name.proofs.ruling.${item.ruling}`)}
              </span>
            )}
          </div>
          <p className="proof__line">
            <span className="proof__label">{t('name.proofs.form.expected')}</span>
            {item.expected}
          </p>
          {item.judgedBy && <p className="proof__line">{judgedByText(item.judgedBy, data, slip.projectId)}</p>}
          {/* Why it is blocked, in LUDYN's fixed words (one of nine codes); otherwise a person's or the seat's own
   reason. LUDYN's older reasons were internal English: not shown. */}
          {reasonText(item.reason) && !(item.judgedBy === 'ludyn' && reasonText(item.reason) === item.reason) && (
            <p className="proof__line" data-testid="proof-item-reason">
              <span className="proof__label">{t('name.proofs.reason')}</span>
              {reasonText(item.reason)}
            </p>
          )}
          {slip.exhibits
            .filter((one) => one.item === item.n)
            .map((one) => (
              <div key={one.id} className="proof__exhibit" data-testid="proof-exhibit">
                <button className="button button--quiet" data-testid="proof-exhibit-open" aria-expanded={exhibit?.id === one.id} onClick={() => (exhibit?.id === one.id ? setExhibit(null) : void client.proofExhibit(one.id).then((body) => setExhibit({ id: one.id, text: body.text })))}>
                  {t('name.proofs.exhibits')}
                </button>
                <span className="proof__line">
                  {one.timedOut ? t('say.proofs.timedOut') : t('say.proofs.exitCode', { code: String(one.exitCode ?? '') })}
                  {one.truncated && <span className="proof__also">{t('say.proofs.truncated')}</span>}
                  {one.outputHeld && <span className="proof__also">{t('say.proofs.outputHeld')}</span>}
                </span>
                {exhibit?.id === one.id && (
                  <pre className="owntools__command skills__card skills__card--short" data-testid="proof-exhibit-text">
                    {exhibit.text}
                  </pre>
                )}
              </div>
            ))}
        </li>
      ))}
    </ol>
  );
}

/** 送驗 on the last ticket: the items, their kind and expected result, and a recipe for a machine-judged one. */
export function SendForProof({ client, member, onFail }: { client: ApiClient; member: Member; onFail(error: unknown): void }) {
  const [open, setOpen] = useState(false);
  const [recipes, setRecipes] = useState<CheckRecipeView[]>([]);
  const [items, setItems] = useState<Array<{ description: string; kind: ProofItemKind; expected: string; recipe: string }>>([{ description: '', kind: 'machine', expected: '', recipe: '' }]);
  const load = useCallback(() => void client.listCheckRecipes(member.projectId).then(setRecipes).catch(() => setRecipes([])), [client, member.projectId]);
  useEffect(() => {
    if (open) load();
  }, [open, load]);
  const change = (index: number, patch: Partial<(typeof items)[number]>) => setItems(items.map((item, at) => (at === index ? { ...item, ...patch } : item)));
  if (!open)
    return (
      <button className="button" data-testid="proof-send-open" onClick={() => setOpen(true)}>
        {t('do.proofs.send')}
      </button>
    );
  return (
    <form
      className="owntools__form proof__form"
      data-testid="proof-send-form"
      onSubmit={(event) => {
        event.preventDefault();
        void client
          .sendForProof(
            member.id,
            items.map((item) => ({ description: item.description, kind: item.kind, expected: item.expected, ...(item.kind === 'machine' ? { recipe: item.recipe } : {}) })),
          )
          .then(() => {
            setOpen(false);
            setItems([{ description: '', kind: 'machine', expected: '', recipe: '' }]);
          })
          .catch(onFail);
      }}
    >
      {items.map((item, index) => (
        <fieldset key={index} className="proof__formrow" data-testid="proof-send-item">
          <label className="field">
            <span>{t('name.proofs.form.item')}</span>
            <input className="input" data-testid="proof-send-description" value={item.description} onChange={(event) => change(index, { description: event.target.value })} />
          </label>
          <label className="field">
            <span>{t('name.proofs.form.kind')}</span>
            <select className="input" data-testid="proof-send-kind" value={item.kind} onChange={(event) => change(index, { kind: event.target.value as ProofItemKind })}>
              {(['machine', 'read', 'hands_on'] as const).map((kind) => (
                <option key={kind} value={kind}>
                  {t(`name.proofs.kind.${kind}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('name.proofs.form.expected')}</span>
            <input className="input" data-testid="proof-send-expected" value={item.expected} onChange={(event) => change(index, { expected: event.target.value })} />
          </label>
          {item.kind === 'machine' && (
            <label className="field">
              <span>{t('name.proofs.form.recipe')}</span>
              <select className="input" data-testid="proof-send-recipe" value={item.recipe} onChange={(event) => change(index, { recipe: event.target.value })}>
                <option value="" />
                {recipes.map((recipe) => (
                  <option key={recipe.id} value={recipe.name}>
                    {recipe.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
      ))}
      <div className="board__row">
        <button type="button" className="button" data-testid="proof-send-add" onClick={() => setItems([...items, { description: '', kind: 'read', expected: '', recipe: '' }])}>
          {t('do.proofs.addItem')}
        </button>
        <button type="submit" className="button button--primary" data-testid="proof-send-submit">
          {t('do.proofs.send')}
        </button>
        <button type="button" className="button button--quiet" onClick={() => setOpen(false)}>
          {t('do.cancel')}
        </button>
      </div>
    </form>
  );
}

/** What waits for the user about proof slips, kept fresh (for the desk's count too). */
export function useProofDesk(client: ApiClient, data: LiveData): ProofSlipView[] {
  const [slips, setSlips] = useState<ProofSlipView[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void client
        .proofDesk()
        .then((all) => alive && setSlips(all))
        .catch(() => undefined);
    load();
    const off = data.onEvent((event) => event.topic === 'proofs.changed' && load());
    return () => {
      alive = false;
      off();
    };
  }, [client, data.onEvent, data.connection]);
  return slips;
}

/** How many desk lines the slips make (the five kinds). */
export function proofDeskCount(slips: ProofSlipView[]): number {
  return slips.reduce((count, slip) => count + (slip.escalated ? 1 : 0) + (slip.items.some((item) => item.ruling === 'awaiting_hands_on') ? 1 : 0) + (waitsForSeat(slip) ? 1 : 0), 0);
}

const waitsForSeat = (slip: ProofSlipView) => slip.state === 'judging' && slip.judgeMember === null && slip.items.some((item) => item.kind === 'read' && item.ruling === null);

/** The desk lines: hands-on checks, a judging seat to open, and the three stops. */
export function ProofDeskLines({ client, data, slips, onFail, onGoTo }: { client: ApiClient; data: LiveData; slips: ProofSlipView[]; onFail(error: unknown): void; onGoTo(place: { projectId: string; memberId: string }): void }) {
  const nameOf = (slip: ProofSlipView) => (data.members[slip.projectId] ?? []).find((member) => member.id === slip.memberId)?.name ?? '';
  const projectOf = (slip: ProofSlipView) => data.projects.find((project) => project.id === slip.projectId)?.name ?? '';
  // Each line leads to its slip: the member's worksheet, the slip opened on its ticket.
  const goTo = (slip: ProofSlipView) => {
    if (!slip.memberId) return;
    requestProofSlip(slip.id);
    onGoTo({ projectId: slip.projectId, memberId: slip.memberId });
  };
  const line = (slip: ProofSlipView, testId: string, text: string) => (
    <button className="button button--quiet desk__wokeLink" data-testid={testId} onClick={() => goTo(slip)}>
      {text}
    </button>
  );
  return (
    <>
      {slips.map((slip) => (
        <li key={slip.id} className="desk__item proof__desk" data-testid="proof-desk" data-slip={slip.id}>
          {/* Whose slip, in which project: names only. */}
          <p className="proof__who" data-testid="proof-desk-who">
            <span>{projectOf(slip)}</span>
            <span className="proof__also">{nameOf(slip)}</span>
          </p>
          {slip.escalated === 'rounds' && line(slip, 'proof-desk-rounds', t('say.proofs.desk.rounds', { name: nameOf(slip) }))}
          {slip.escalated === 'blocked_twice' && line(slip, 'proof-desk-blocked', t('say.proofs.desk.blockedTwice'))}
          {slip.escalated === 'seat_touched' && line(slip, 'proof-desk-touched', t('say.proofs.desk.seatTouched'))}
          {slip.items.some((item) => item.ruling === 'awaiting_hands_on') && <HandsOn client={client} slip={slip} name={nameOf(slip)} onFail={onFail} onOpen={() => goTo(slip)} />}
          {waitsForSeat(slip) && <SeatLine client={client} data={data} slip={slip} name={nameOf(slip)} onFail={onFail} onOpen={() => goTo(slip)} />}
        </li>
      ))}
    </>
  );
}

function HandsOn({ client, slip, name, onFail, onOpen }: { client: ApiClient; slip: ProofSlipView; name: string; onFail(error: unknown): void; onOpen(): void }) {
  const waiting = slip.items.filter((item) => item.ruling === 'awaiting_hands_on');
  const [reasons, setReasons] = useState<Record<number, string>>({});
  return (
    <div data-testid="proof-desk-handson">
      <button className="button button--quiet desk__wokeLink" data-testid="proof-desk-handson-open" onClick={onOpen}>
        {t('say.proofs.desk.handsOn', { name, count: waiting.length })}
      </button>
      <ul className="proof__items">
        {waiting.map((item) => (
          <li key={item.n} className="proof__item" data-testid="proof-desk-item">
            <div className="proof__itemhead">
              <span className="proof__kind">{t(`name.proofs.kind.${item.kind}`)}</span>
              <strong>{item.description}</strong>
            </div>
            <p className="proof__line">
              <span className="proof__label">{t('name.proofs.form.expected')}</span>
            {item.expected}
            </p>
            <div className="board__row">
              <button className="button" data-testid="proof-rule-passed" onClick={() => void client.ruleProofItem(slip.id, item.n, 'passed').catch(onFail)}>
                {t('do.proofs.rule.passed')}
              </button>
              <button className="button" data-testid="proof-rule-failed" onClick={() => void client.ruleProofItem(slip.id, item.n, 'failed').catch(onFail)}>
                {t('do.proofs.rule.failed')}
              </button>
              <input className="input" data-testid="proof-waive-reason" placeholder={t('name.proofs.waiveReason')} aria-label={t('name.proofs.waiveReason')} value={reasons[item.n] ?? ''} onChange={(event) => setReasons({ ...reasons, [item.n]: event.target.value })} />
              <button className="button button--quiet" data-testid="proof-rule-waive" disabled={!(reasons[item.n] ?? '').trim()} onClick={() => void client.ruleProofItem(slip.id, item.n, 'waived', reasons[item.n]).catch(onFail)}>
                {t('do.proofs.rule.waive')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Before a judging seat opens: how many seats, which CLI, whose quota (and the same-vendor sentence when it applies). */
function SeatLine({ client, data, slip, name, onFail, onOpen }: { client: ApiClient; data: LiveData; slip: ProofSlipView; name: string; onFail(error: unknown): void; onOpen(): void }) {
  const [plan, setPlan] = useState<{ cli: string | null; sameVendor: boolean; seats: number } | null>(null);
  useEffect(() => {
    void client.seatPlan(slip.id).then(setPlan).catch(() => setPlan(null));
  }, [client, slip.id]);
  const cli = plan?.cli ? (data.clis.find((info) => info.id === plan.cli)?.displayName ?? plan.cli) : '';
  return (
    <div data-testid="proof-desk-seat">
      <button className="button button--quiet desk__wokeLink" data-testid="proof-desk-seat-open" onClick={onOpen}>
        {t('say.proofs.desk.seat', { name })}
      </button>
      {plan?.cli && (
        <>
          <p className="owntools__hint" data-testid="proof-seat-usage">
            {t('say.proofs.seatUsage', { seats: plan.seats, cli })}
          </p>
          {plan.sameVendor && (
            <p className="owntools__hint" data-testid="proof-seat-same-vendor">
              {t('say.proofs.seatSameVendor')}
            </p>
          )}
          <button className="button button--primary" data-testid="proof-seat-open" onClick={() => void client.openJudgingSeat(slip.id).catch(onFail)}>
            {t('do.proofs.openSeat')}
          </button>
        </>
      )}
    </div>
  );
}

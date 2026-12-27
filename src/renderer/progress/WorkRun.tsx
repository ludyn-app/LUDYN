import { useEffect, useState, type ReactNode } from 'react';
import type { Member } from '../../shared/api-types.ts';
import { NOT_FOR_PARTS, type ProposalPart, type TestedBy, type WorkProposal, type WorkRow, type WorkRun, type WorkRunItem, type WorkRunNote } from '../../shared/work-list.ts';
import { whenIn } from '../../shared/when.ts';
import type { ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { getLocale, t, type MessageKey } from '../i18n.ts';
import { joined } from './work-bits.tsx';
import { Ask } from './WorkCard.tsx';

// 自動派工: the plan the user says yes to once, how a run stands, what one part needs from the user, and what was handed
// out to whom and why.

type Act = (action: Promise<unknown>) => Promise<boolean>;
type Roles = LiveData['roles'];
const MINUTES_MAX = 10_000;
const roleName = (roles: Roles, id: string) => roles.find((one) => one.id === id)?.title ?? id;
const minutesOf = (text: string) => (/^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= MINUTES_MAX ? Number(text) : null);

/** One line on how a run stands. */
export function runLine(run: WorkRun, nameOf: (id: string | null) => string): string {
  const paused = run.paused !== null && (run.state === 'running' || run.state === 'wrapUp');
  const halt = run.producerHalt === null ? null : (`planning.${run.producerHalt}` as const);
  return t(`state.work.run.${paused ? 'paused' : (halt ?? run.state)}` as MessageKey, { name: nameOf(run.producerId) });
}

function Minutes({ value, onChange }: { value: string; onChange(value: string): void }) {
  return (
    <label className="wrun__minutes">
      {t('name.work.run.limit')}
      <input className="input" type="number" min={1} max={MINUTES_MAX} data-testid="work-run-minutes" value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

// ---- the plan ---------------------------------------------------------------------------------------------------------
export function RunPlan({ run, proposal, roles, nameOf, client, act }: { run: WorkRun; proposal: WorkProposal; roles: Roles; nameOf(id: string | null): string; client: ApiClient; act: Act }) {
  // Drawn from here while it is being changed; every change is kept, so closing the panel loses nothing.
  const [parts, setParts] = useState(proposal.parts);
  const [typed, setTyped] = useState<string | null>(null);
  const [edits, setEdits] = useState(true);
  useEffect(() => setParts(proposal.parts), [proposal.id]);
  const change = (next: ProposalPart[]) => {
    setParts(next);
    void client.changeWorkProposal(proposal.id, next).catch(() => {});
  };
  const edit = (key: string, over: Partial<ProposalPart>) => change(parts.map((one) => (one.key === key ? { ...one, ...over } : one)));
  const plan = (one: ProposalPart, over: Partial<NonNullable<ProposalPart['plan']>>) => edit(one.key, { plan: { ...one.plan!, ...over } });
  // What waited for the one that is left out waits for what that one waited for.
  const drop = (gone: ProposalPart) => change(parts.filter((one) => one !== gone).map((one) => (one.waits.includes(gone.key) ? { ...one, waits: [...new Set(one.waits.flatMap((key) => (key === gone.key ? gone.waits : [key])))] } : one)));
  const shift = (index: number, by: -1 | 1) => {
    const next = [...parts];
    next.splice(index + by, 0, ...next.splice(index, 1));
    change(next);
  };
  const reaches = (from: string, to: string): boolean => from === to || (parts.find((one) => one.key === from)?.waits.some((key) => reaches(key, to)) ?? false);
  const pickable = roles.filter((one) => !NOT_FOR_PARTS.includes(one.id));
  const here = (role: string) => run.rolesHere.includes(role);
  const missing = [...new Set(parts.flatMap((one) => [one.plan!.role, ...(one.plan!.testedBy === 'tester' ? ['tester'] : [])]).filter((role) => !here(role)))];
  const folders = [...new Set(parts.flatMap((one) => one.plan!.folders))];
  const minutes = typed ?? String(parts.length * run.minutesEach);
  const limitMinutes = minutesOf(minutes);
  return (
    <div className="work__proposal wrun__plan" data-testid="work-run-plan">
      <h4>{t('name.work.run.plan', { name: nameOf(proposal.memberId) })}</h4>
      <p>{t('say.work.run.planHow')}</p>
      {run.fromTalk && <p data-testid="work-run-talk">{t('say.work.run.planTalk')}</p>}
      <ol>
        {parts.map((one, index) => (
          <li key={one.key} data-testid="work-run-part">
            <input className="input" aria-label={t('name.work.partTitle', { n: index + 1 })} value={one.title} maxLength={120} onChange={(event) => edit(one.key, { title: event.target.value })} />
            <span>
              <select className="input" data-testid="work-run-role" aria-label={t('name.work.run.role')} value={one.plan!.role} data-none={!here(one.plan!.role)} onChange={(event) => plan(one, { role: event.target.value })}>
                {pickable.map((role) => (
                  <option key={role.id} value={role.id}>
                    {here(role.id) ? role.title : t('say.work.run.noOne', { role: role.title })}
                  </option>
                ))}
              </select>
              <select className="input" data-testid="work-run-tested" aria-label={t('name.work.run.testedBy')} value={one.plan!.testedBy} onChange={(event) => plan(one, { testedBy: event.target.value as TestedBy })}>
                {(['tester', 'none', 'user'] as const).map((by) => (
                  <option key={by} value={by}>
                    {t(`state.work.run.tested.${by}`)}
                  </option>
                ))}
              </select>
            </span>
            <textarea className="input" rows={2} maxLength={400} aria-label={t('name.work.run.accept')} title={t('name.work.run.accept')} value={one.plan!.accept} onChange={(event) => plan(one, { accept: event.target.value })} />
            <span>
              {parts.length > 1 && (
                <small className="wrun__waits" role="group" aria-label={t('name.work.run.waits')}>
                  {t('name.work.run.waits')}
                  {parts.map((other, at) => {
                    const on = one.waits.includes(other.key);
                    return (
                      other !== one && (
                        <button key={other.key} type="button" data-testid="work-run-wait" aria-pressed={on} title={other.title} aria-label={other.title} disabled={!on && reaches(other.key, one.key)} onClick={() => edit(one.key, { waits: on ? one.waits.filter((key) => key !== other.key) : [...one.waits, other.key] })}>
                          {at + 1}
                        </button>
                      )
                    );
                  })}
                </small>
              )}
              <button type="button" className="work__x" data-testid="work-run-up" disabled={index === 0} aria-label={t('do.work.run.up', { title: one.title })} title={t('do.work.run.up', { title: one.title })} onClick={() => shift(index, -1)}>
                ↑
              </button>
              <button type="button" className="work__x" data-testid="work-run-down" disabled={index === parts.length - 1} aria-label={t('do.work.run.down', { title: one.title })} title={t('do.work.run.down', { title: one.title })} onClick={() => shift(index, 1)}>
                ↓
              </button>
              <button type="button" className="work__x" data-testid="work-run-drop-part" disabled={parts.length === 1} aria-label={t('do.work.dropPart', { title: one.title })} title={t('do.work.dropPart', { title: one.title })} onClick={() => drop(one)}>
                ✕
              </button>
            </span>
            {one.plan!.folders.length > 0 && <small>{t('say.work.run.folders', { list: joined(one.plan!.folders.map((folder) => folder || t('name.work.run.wholeProject'))) })}</small>}
          </li>
        ))}
      </ol>
      {missing.length > 0 && (
        <p className="wrun__need" data-testid="work-run-missing">
          {t('say.work.run.missing', { roles: joined(missing.map((role) => roleName(roles, role))) })}
        </p>
      )}
      <Minutes value={minutes} onChange={setTyped} />
      {folders.length > 0 && (
        <div className="wrun__edits">
          <label>
            <input type="checkbox" data-testid="work-run-edits" checked={edits} onChange={(event) => setEdits(event.target.checked)} />
            {t('do.work.run.withEdits')}
          </label>
          <small>
            {t('say.work.run.withEdits')}
            {folders.includes('') && <> <strong data-testid="work-run-edits-whole">{t('say.work.run.withEditsWhole')}</strong></>}
          </small>
        </div>
      )}
      <span className="work__acts">
        <button type="button" className="button button--primary" data-testid="work-run-yes" disabled={limitMinutes === null || parts.some((one) => !one.title.trim())} onClick={() => void act(client.changeWorkProposal(proposal.id, parts).then(() => client.yesToRun(run.id, limitMinutes!, edits && folders.length > 0)))}>
          {t('do.work.run.yes')}
        </button>
        <button type="button" className="button button--quiet" data-testid="work-run-no" onClick={() => void act(client.dropWorkProposal(proposal.id))}>
          {t('do.work.run.drop')}
        </button>
      </span>
    </div>
  );
}

// ---- a run --------------------------------------------------------------------------------------------------------------
function noteLine(note: WorkRunNote): string {
  const { what, why, title, memberName: name } = note;
  const key = what === 'taken' ? `taken.${why.by ?? 'handedIn'}` : what === 'handed' && why.by === 'user' ? 'handedByUser' : what;
  return t(`say.work.run.log.${key}` as MessageKey, { title, name, round: why.round ?? 0, limit: why.limit ?? 0, minutes: why.minutes ?? 0 });
}
/** Why it was them: the role, whether there was a choice, and what was done before. */
function whyLine({ why }: WorkRunNote, roles: Roles): string {
  if (why.role === undefined || why.only === undefined) return '';
  return joined([t('say.work.run.why.role', { role: roleName(roles, why.role) }), t(why.only ? 'say.work.run.why.only' : 'say.work.run.why.least'), ...(why.after?.length ? [t('say.work.run.why.after', { titles: joined(why.after.map((one) => `「${one}」`)) })] : [])]);
}
export function RunLog({ notes, roles, open }: { notes: WorkRunNote[]; roles: Roles; open: boolean }) {
  if (notes.length === 0) return null;
  const now = new Date();
  return (
    <details className="wrun__log" data-testid="work-run-log" open={open}>
      <summary>{t('name.work.run.log')}</summary>
      <ol>
        {notes.map((note, index) => {
          const why = whyLine(note, roles);
          return (
            <li key={index} data-did={note.what}>
              <time dateTime={note.at}>{whenIn(new Date(note.at), now, getLocale())}</time>
              <b>{noteLine(note)}</b>
              {why && <small>{why}</small>}
              {(note.what === 'failed' || note.what === 'tested') && note.why.said && <small>{note.why.said}</small>}
            </li>
          );
        })}
      </ol>
    </details>
  );
}

/** How the run of a big card stands, what stopped it, and the buttons that stop it or go on. */
export function RunPanel({ run, row, roles, nameOf, client, act, onDesk, children }: { run: WorkRun; row: WorkRow; roles: Roles; nameOf(id: string | null): string; client: ApiClient; act: Act; onDesk(itemId: string): void; /** The plan, while it waits for the yes. */ children?: ReactNode }) {
  const report = run.state === 'toCheck' ? (row.children.find((one) => run.items.some((item) => item.kind === 'summary' && item.workId === one.id))?.quest?.deskItemId ?? null) : null;
  const [typed, setTyped] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const over = run.state === 'done' || run.state === 'stopped';
  const goes = run.state === 'running' || run.state === 'wrapUp';
  const more = typed ?? String((run.limitMinutes ?? 0) + 30);
  return (
    <section className="wrun" data-testid="work-run" data-run-state={run.state} data-paused={run.paused ?? ''}>
      <h3>
        {t('name.work.run')} <small data-testid="work-run-state">{runLine(run, nameOf)}</small>
      </h3>
      {goes && run.paused && (
        <p className="wrun__need" data-testid="work-run-paused">
          {t(`say.work.run.paused.${run.paused}`, { limit: run.limitMinutes ?? 0 })}
        </p>
      )}
      {run.limitMinutes !== null && <p data-testid="work-run-used">{t('say.work.run.used', { used: run.usedMinutes, limit: run.limitMinutes })}</p>}
      {goes && run.paused === 'usage' && <Minutes value={more} onChange={setTyped} />}
      {children}
      {!over && run.state !== 'plan' && (
        <span className="work__acts">
          {report !== null && (
            <button type="button" className="button button--primary" data-testid="work-run-report" onClick={() => onDesk(report)}>
              {t('do.work.toDesk')}
            </button>
          )}
          {goes && run.paused && (
            <button type="button" className="button button--primary" data-testid="work-run-go-on" disabled={run.paused === 'usage' && minutesOf(more) === null} onClick={() => void act(client.goOnRun(run.id, run.paused === 'usage' ? minutesOf(more)! : null))}>
              {t('do.work.run.goOn')}
            </button>
          )}
          {goes && !run.paused && (
            <button type="button" className="button" data-testid="work-run-pause" onClick={() => void act(client.pauseRun(run.id))}>
              {t('do.work.run.pause')}
            </button>
          )}
          <button type="button" className="button button--quiet" data-testid="work-run-stop" onClick={() => setStopping(true)}>
            {t('do.work.run.stop')}…
          </button>
        </span>
      )}
      <RunLog notes={run.log} roles={roles} open={over} />
      {stopping && <Ask title={t('ask.work.run.stop', { title: row.title })} testId="work-run-stop-ask" says={[t('say.work.run.stop')]} yes={t('do.work.run.stop')} danger onClose={() => setStopping(false)} onYes={() => act(client.stopRun(run.id)).then(() => setStopping(false))} />}
    </section>
  );
}

// ---- one part -------------------------------------------------------------------------------------------------------------
const stateOf = (item: WorkRunItem) => (item.asking ? 'asking' : item.state);
/** What a part's line in the list of parts says besides the card's own state; nothing when that says it all. */
export function itemLine(item: WorkRunItem, roles: Roles): string {
  if (item.state === 'waiting' && item.held) return t(`say.work.run.held.${item.held}`);
  if (item.state === 'noRole') return `${t('state.work.run.item.noRole')} · ${roleName(roles, item.role)}`;
  if (item.state === 'stuck') return t('state.work.run.item.stuck');
  return item.kind === 'work' ? roleName(roles, item.role) : '';
}

export function RunPart({ run, item, row, roles, members, client, act }: { run: WorkRun; item: WorkRunItem; row: WorkRow; roles: Roles; members: Member[]; client: ApiClient; act: Act }) {
  const [to, setTo] = useState('');
  const [leaving, setLeaving] = useState(false);
  const over = run.state === 'done' || run.state === 'stopped';
  const role = roleName(roles, item.role);
  const need = over ? '' : item.state === 'stuck' ? t(`say.work.run.stuck.${item.stuck ?? 'failed'}`) : item.state === 'noRole' ? t(item.kind === 'test' ? 'say.work.run.noTester' : 'say.work.run.noRole', { role }) : item.held ? t(`say.work.run.held.${item.held}`) : '';
  // 「我自己驗」 stands on the part and on its test: either is where the user looks.
  const tested = item.kind === 'test' ? item.tests! : row.id;
  const mine = !over && (item.kind === 'test' ? item.state !== 'done' : item.testedBy === 'tester' && item.state !== 'done');
  return (
    <section className="wrun" data-testid="work-run-item" data-item-state={item.state} data-stuck={item.stuck ?? ''}>
      <h3>
        {t('name.work.run')} <small>{t(`state.work.run.item.${stateOf(item)}` as MessageKey)}</small>
      </h3>
      {need && (
        <p className="wrun__need" data-testid="work-run-need">
          {need}
        </p>
      )}
      <p>
        {t('say.work.run.why.role', { role })}
        {item.folders.length > 0 && <> · {t('say.work.run.folders', { list: joined(item.folders.map((folder) => folder || t('name.work.run.wholeProject'))) })}</>}
      </p>
      {item.accept && (
        <p>
          <b>{t('name.work.run.accept')}</b> {item.accept}
        </p>
      )}
      {!over && (item.state === 'stuck' || item.state === 'noRole' || mine) && (
        <span className="work__acts">
          {item.state === 'stuck' && (
            <>
              <select className="input" data-testid="work-run-again-who" aria-label={t('do.work.run.againTo')} value={to} onChange={(event) => setTo(event.target.value)}>
                <option value="">{item.stuck === 'takenBack' ? t('do.work.run.again') : t('do.work.run.againTo')}…</option>
                {members.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
              <button type="button" className="button button--primary" data-testid="work-run-again" disabled={to === '' && item.stuck !== 'takenBack'} onClick={() => void act(client.againWork(row.id, to || null))}>
                {to ? t('do.work.run.againTo') : t('do.work.run.again')}
              </button>
            </>
          )}
          {mine && (
            <button type="button" className="button" data-testid="work-run-mine" onClick={() => void act(client.testWorkMyself(tested))}>
              {t('do.work.run.testMyself')}
            </button>
          )}
          {item.kind !== 'test' && (item.state === 'stuck' || item.state === 'noRole') && (
            <button type="button" className="button button--quiet" data-testid="work-run-leave-out" onClick={() => setLeaving(true)}>
              {t('do.work.run.leaveOut')}…
            </button>
          )}
        </span>
      )}
      <RunLog notes={run.log.filter((note) => note.workId === row.id)} roles={roles} open />
      {leaving && <Ask title={t('ask.work.run.leaveOut', { title: row.title })} testId="work-run-leave-ask" says={[t('say.work.run.leaveOut')]} yes={t('do.work.run.leaveOut')} danger onClose={() => setLeaving(false)} onYes={() => act(client.leaveOutWork(row.id)).then(() => setLeaving(false))} />}
    </section>
  );
}

import { useEffect, useState, type ReactNode } from 'react';
import type { Member, Project, QuestWithTrail } from '../../shared/api-types.ts';
import type { NextTarget } from '../../shared/progress.ts';
import { BOSS, canHandOut, circleOf, isIdle, type WorkList, type WorkProposal, type WorkRow, type WorkRun } from '../../shared/work-list.ts';
import type { ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { MoreMenu, type MoreItem } from '../MoreMenu.tsx';
import { Trail } from '../Trail.tsx';
import { Dialog, Face } from '../ui.tsx';
import { blockedBy, joined, linesOf, openLine, standing, StateTag, Who } from './work-bits.tsx';
import { itemLine, runLine, RunPanel, RunPart, RunPlan } from './WorkRun.tsx';

// One card in full, at the right of the board, and the windows it opens.

/** One line is one item; pasted lines lose their list marks. */
function AddParts({ members, onAdd, onClose }: { members: Member[]; onAdd(titles: string[], memberId: string | null): Promise<boolean>; onClose(): void }) {
  const [text, setText] = useState('');
  const [memberId, setMemberId] = useState('');
  const titles = linesOf(text);
  const add = () => void (titles.length > 0 && onAdd(titles, memberId || null).then((done) => done && setText('')));
  return (
    <form
      className="work__add"
      data-testid="work-add-parts-box"
      onSubmit={(event) => {
        event.preventDefault();
        add();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') (event.stopPropagation(), onClose());
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) add();
      }}
    >
      <textarea className="input" rows={3} autoFocus data-testid="work-add-text" aria-label={t('say.work.addPlaceholder')} placeholder={t('say.work.addPlaceholder')} value={text} onChange={(event) => setText(event.target.value)} />
      <small>{t('say.work.addHow')}</small>
      <span>
        <select className="input" data-testid="work-add-member" aria-label={t('name.work.meantFor')} value={memberId} onChange={(event) => setMemberId(event.target.value)}>
          <option value="">{t('name.work.meantFor')}</option>
          <option value={BOSS}>{t('name.boss')}</option>
          {members.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </select>
        <button type="submit" className="button button--primary" data-testid="work-add-send" disabled={titles.length === 0}>
          {t('do.work.addCount', { n: titles.length || 1 })}
        </button>
        <button type="button" className="button button--quiet" onClick={onClose}>
          {t('do.close')}
        </button>
      </span>
    </form>
  );
}

interface DetailProps {
  client: ApiClient;
  data: LiveData;
  project: Project;
  row: WorkRow;
  tops: WorkRow[];
  parent: WorkRow | null;
  members: Member[];
  nameOf(id: string | null): string;
  proposal: WorkProposal | null;
  /** The runs of the project: this card's own, or the one it is a part of. */
  runs: WorkRun[];
  /** Somebody here can split big work. */
  producer: boolean;
  act(action: Promise<unknown>): Promise<boolean>;
  onShow(id: string): void;
  onClose(): void;
  onGo(target: NextTarget): void;
  onWaits(): void;
  onHandOut(id: string): void;
  onStart(): void;
  onHandOutMany(): void;
  onAskSplit(): void;
  onRemove(): void;
}

export function Detail({ client, data, project, row, tops, parent, members, nameOf, proposal, runs, producer, act, onShow, onClose, onGo, onWaits, onHandOut, onStart, onHandOutMany, onAskSplit, onRemove }: DetailProps) {
  const run = runs.find((one) => one.workId === row.id) ?? null;
  const partOf = runs.find((one) => one.items.some((item) => item.workId === row.id)) ?? null;
  const item = partOf?.items.find((one) => one.workId === row.id) ?? null;
  const running = run !== null && run.state !== 'done' && run.state !== 'stopped';  const [title, setTitle] = useState(row.title);
  const [about, setAbout] = useState(row.about);
  const [adding, setAdding] = useState(false);
  const [moving, setMoving] = useState(false);
  const [quest, setQuest] = useState<QuestWithTrail | null>(null);
  const [advice, setAdvice] = useState('');
  const questId = row.quest?.questId ?? null;
  const since = `${row.quest?.since}${row.quest?.standing}`;
  useEffect(() => {
    if (questId) void client.getQuest(questId).then(setQuest, () => {});
  }, [client, questId, since]);
  const own = row.quest === null;
  const canSend = canHandOut(row) && !running;
  const suggest = async () => {
    const chosen = members[0];
    if (!chosen) return;
    const { advice: found } = await client.assignAdvice(project.id, { memberId: chosen.id, title: row.title, text: about });
    const person = found && (found.chosen.fits ? { id: chosen.id, name: chosen.name } : found.people[0]);
    setAdvice(!found ? t('say.work.suggestNone') : person ? t('say.work.suggested', { words: joined(found.words), name: person.name }) : t('say.work.suggestMissing', { role: found.target.title }));
    if (person) void act(client.changeWork(row.id, { memberId: person.id }));
  };
  const more: MoreItem[] = [];
  if (row.children.length === 0) more.push(row.parentId ? { testId: 'work-move-out', label: t('do.work.moveOut'), onPick: () => void act(client.changeWork(row.id, { parentId: null })) } : { testId: 'work-move', label: `${t('do.work.moveUnder')}…`, onPick: () => setMoving(true) });
  if (own) more.push('line', { testId: 'work-remove', label: `${t('do.work.remove')}…`, danger: true, onPick: onRemove });
  const link = (one: WorkRow, extra?: ReactNode, drop?: () => void) => (
    <li key={one.id} data-state={one.state}>
      <button type="button" className="work__link" data-testid="work-chain-link" onClick={() => onShow(one.id)}>
        <b>{one.title}</b>
        <span>{standing(one, nameOf)}</span>
        {extra}
      </button>
      {drop && (
        <button type="button" className="work__x" data-testid="work-drop-wait" aria-label={t('do.work.dropWait', { title: one.title })} title={t('do.work.dropWait', { title: one.title })} onClick={drop}>
          ✕
        </button>
      )}
    </li>
  );
  const ready = row.children.filter(canHandOut);
  return (
    <aside className="prog__box work__detail" data-testid="work-detail" data-work-open={row.id} aria-label={row.title} onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <header>
        <StateTag row={row} />
        <Who row={row} members={members} roles={data.roles} nameOf={nameOf} />
        <span className="work__detailacts">
          {more.length > 0 && <MoreMenu items={more} testId="work-more" />}
          <button type="button" className="work__x" aria-label={t('do.close')} title={t('do.close')} data-testid="work-detail-close" onClick={onClose}>
            ✕
          </button>
        </span>
      </header>
      {parent && (
        <button type="button" className="work__up" data-testid="work-up" onClick={() => onShow(parent.id)}>
          {t('say.work.under', { title: parent.title })}
        </button>
      )}
      {own ? (
        <input className="work__name" data-testid="work-title" aria-label={t('do.rename')} value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} onBlur={() => (title.trim() === '' ? setTitle(row.title) : title !== row.title && void act(client.changeWork(row.id, { title })))} onKeyDown={(event) => event.key === 'Enter' && !event.nativeEvent.isComposing && event.currentTarget.blur()} />
      ) : (
        <h2>{row.title}</h2>
      )}
      <div className="work__acts">
        {canSend && (
          <button type="button" className="button button--primary" data-testid="work-hand-out" disabled={members.length === 0} onClick={() => onHandOut(row.id)}>
            {t('do.work.handOut')}…
          </button>
        )}
        {canSend && isIdle(row) && (
          <button type="button" className="button" data-testid="work-mine" onClick={onStart}>
            {t('do.work.mine')}
          </button>
        )}
        {own && canSend && (
          <button type="button" className="button" data-testid="work-i-did" onClick={() => void act(client.changeWork(row.id, { done: true }))}>
            {t('do.work.iDid')}
          </button>
        )}
        {row.quest?.deskItemId && (
          <button type="button" className="button button--primary" data-testid="work-to-desk" onClick={() => onGo({ page: 'desk', itemId: row.quest!.deskItemId })}>
            {t('do.work.toDesk')}
          </button>
        )}
        {row.quest && (
          <button type="button" className="button" data-testid="work-to-quest" onClick={() => onGo({ page: 'quests', questId: row.quest!.questId })}>
            {t('do.work.toQuest')}
          </button>
        )}
      </div>
      {row.quest?.sentBackNote && <p className="work__back">{t('say.progress.sentBackNote', { note: row.quest.sentBackNote })}</p>}

      {run && (
        <RunPanel run={run} row={row} roles={data.roles} nameOf={nameOf} client={client} act={act} onDesk={(itemId) => onGo({ page: 'desk', itemId })}>
          {run.state === 'plan' && proposal?.state === 'ready' && <RunPlan run={run} proposal={proposal} roles={data.roles} nameOf={nameOf} client={client} act={act} />}
        </RunPanel>
      )}
      {partOf && item && <RunPart run={partOf} item={item} row={row} roles={data.roles} members={members} client={client} act={act} />}

      <section className="work__chain" data-testid="work-chain" aria-label={t('name.work.chain')}>
        <div>
          <h3>{t('name.work.waitsFor')}</h3>
          {row.waitsOn.length > 0 ? <ul data-testid="work-chain-waits">{row.waitsOn.map((one) => link(one, null, () => void act(client.setWorkWaits(row.id, row.waitsOn.filter((each) => each !== one).map((each) => each.id)))))}</ul> : <p>{t('say.work.waitsNone')}</p>}
          {row.state !== 'done' && (
            <button type="button" className="button prog__small" data-testid="work-set-waits" onClick={onWaits}>
              {t('do.work.setWaits')}
            </button>
          )}
        </div>
        <p className="work__this">
          <b>{row.title}</b>
        </p>
        <div>
          <h3>
            {t('name.work.holds')} {row.holdsUp.length > 0 && row.holdsUp.length}
          </h3>
          {row.holdsUp.length > 0 ? <ul data-testid="work-chain-holds">{row.holdsUp.map((one) => link(one, one.waitsOn.some((each) => each.id === row.id) ? null : <small>{t('state.work.through')}</small>))}</ul> : <p>{t('say.work.holdsNone')}</p>}
        </div>
      </section>

      {/* A part has none of its own, unless the member who has it split it. */}
      {(row.parentId === null || row.children.length > 0) && (
        <section>
          <h3>
            {t('name.work.parts')} {row.children.length > 0 && <small>{t('say.work.parts', { n: row.children.length, done: row.childrenDone })}</small>}
          </h3>
          {row.children.length > 0 ? (
            <ul className="work__kids">
              {row.children.map((one) => {
                // The user ticks what is theirs; what a member has is done by taking it in.
                const mine = one.quest === null && one.children.length === 0;
                const inRun = running ? run.items.find((each) => each.workId === one.id) : undefined;
                const byRun = inRun ? itemLine(inRun, data.roles) : '';
                return (
                  <li key={one.id} data-testid="work-kid" data-work={one.id} data-state={one.state}>
                    {mine ? <input type="checkbox" className="check" data-testid="work-kid-done" aria-label={t('do.work.tick', { title: one.title })} checked={one.state === 'done'} onChange={(event) => void act(client.changeWork(one.id, { done: event.target.checked }))} /> : <span aria-hidden="true" className="work__kidmark" />}
                    <button type="button" className="work__title" onClick={() => onShow(one.id)}>
                      {one.title}
                    </button>
                    <span className="work__kidline">
                      <StateTag row={one} />
                      {isIdle(one) && !inRun ? (
                        <select className="input" data-testid="work-kid-member" aria-label={t('name.work.meantFor')} value={one.memberId ?? ''} onChange={(event) => void act(client.changeWork(one.id, { memberId: event.target.value || null }))}>
                          <option value="">{t('say.work.nobody')}</option>
                          <option value={BOSS}>{t('name.boss')}</option>
                          {members.map((each) => (
                            <option key={each.id} value={each.id}>
                              {each.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Who row={one} members={members} roles={data.roles} nameOf={nameOf} />
                      )}
                      {canHandOut(one) && !inRun && one.memberId !== BOSS && (
                        <button type="button" className="button prog__small" data-testid="work-kid-hand" onClick={() => onHandOut(one.id)}>
                          {t('do.work.handOut')}…
                        </button>
                      )}
                    </span>
                    {one.waitsOpen.length > 0 && <small className="work__kidwaits">{blockedBy(one)}</small>}
                    {byRun && (
                      <small className="work__kidwaits" data-testid="work-run-kid">
                        {byRun}
                      </small>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            !proposal && <p>{t('say.work.partsNone')}</p>
          )}
          {proposal && run?.state !== 'plan' && <Proposal proposal={proposal} halted={run?.producerHalt ? runLine(run, nameOf) : null} members={members} nameOf={nameOf} client={client} act={act} />}
          {row.state !== 'done' && row.parentId === null && !proposal && !running && row.children.length === 0 && row.quest === null && (
            <span className="work__acts">
              <button type="button" className="button button--primary prog__small" data-testid="work-run-begin" disabled={!producer} onClick={() => void act(client.runWork(row.id))}>
                {t('do.work.run')}
              </button>
              <small className="work__kidwaits">{t(producer ? 'say.work.runHint' : 'say.work.runNoProducer')}</small>
            </span>
          )}
          {row.state !== 'done' && row.parentId === null && !proposal && !running && (
            <span className="work__acts">
              <button type="button" className="button prog__small" data-testid="work-add-parts" aria-expanded={adding} onClick={() => setAdding(!adding)}>
                <Icon name="action/add" size={14} className="icon--lead" else="＋ " />
                {t('do.work.addPart')}
              </button>
              <button type="button" className="button prog__small" data-testid="work-ask-split" disabled={members.length === 0} onClick={onAskSplit}>
                {t('do.work.askSplit')}…
              </button>
              {ready.length > 0 && (
                <button type="button" className="button prog__small" data-testid="work-hand-parts" onClick={onHandOutMany}>
                  {t('do.work.handOutMany')}…
                </button>
              )}
            </span>
          )}
          {adding && <AddParts members={members} onClose={() => setAdding(false)} onAdd={(titles, memberId) => act(client.addWork(project.id, { titles, memberId, parentId: row.id }))} />}
        </section>
      )}

      {own && canSend && (
        <section>
          <h3>{t('name.work.meantFor')}</h3>
          <span className="work__acts">
            <select className="input" data-testid="work-member" aria-label={t('name.work.meantFor')} value={row.memberId ?? ''} onChange={(event) => (setAdvice(''), void act(client.changeWork(row.id, { memberId: event.target.value || null })))}>
              <option value="">{t('say.work.nobody')}</option>
              <option value={BOSS}>{t('name.boss')}</option>
              {members.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </select>
            <button type="button" className="button prog__small" data-testid="work-suggest" onClick={() => void suggest()}>
              {t('do.work.suggest')}
            </button>
          </span>
          {advice && (
            <p role="status" data-testid="work-advice">
              {advice}
            </p>
          )}
        </section>
      )}

      <section>
        <h3>{t('name.work.about')}</h3>
        {own ? (
          <textarea className="input" rows={3} data-testid="work-about" aria-label={t('name.work.about')} placeholder={t('say.work.aboutPlaceholder')} value={about} onChange={(event) => setAbout(event.target.value)} onBlur={() => about !== row.about && void act(client.changeWork(row.id, { about }))} />
        ) : (
          <p className="work__about">{row.about}</p>
        )}
      </section>
      {row.chapter && (
        <section>
          <h3>{t('name.work.chapter')}</h3>
          <button type="button" className="work__link" data-testid="work-chapter" onClick={() => onGo({ page: 'planning', tab: 'doc', chapterId: row.chapter!.chapterId })}>
            <b>{row.chapter.title}</b>
          </button>
        </section>
      )}
      {quest && quest.trail.length > 0 && (
        <section data-testid="work-trail">
          <h3>{t('name.work.trail')}</h3>
          <Trail trail={quest.trail} roles={data.roles} members={Object.values(data.members).flat()} pictures={quest.pictures} client={client} />
        </section>
      )}
      {moving && (
        <Dialog title={t('do.work.moveUnder')} testId="work-move-dialog" onClose={() => setMoving(false)}>
          <div className="work__pick">
            {tops
              .filter((one) => one.id !== row.id && one.state !== 'done')
              .map((one) => (
                <button key={one.id} type="button" data-testid="work-move-to" onClick={() => void act(client.changeWork(row.id, { parentId: one.id })).then(() => setMoving(false))}>
                  <StateTag row={one} />
                  <b>{one.title}</b>
                </button>
              ))}
          </div>
        </Dialog>
      )}
    </aside>
  );
}

function Proposal({ proposal, halted, members, nameOf, client, act }: { proposal: WorkProposal; /** Why nothing comes just now, in words. */ halted: string | null; members: Member[]; nameOf(id: string | null): string; client: ApiClient; act(action: Promise<unknown>): Promise<boolean> }) {
  const name = nameOf(proposal.memberId);
  // Drawn from here while it is being changed; every change is kept, so closing the panel loses nothing.
  const [parts, setParts] = useState(proposal.parts);
  const arrived = proposal.state === 'ready';
  useEffect(() => setParts(proposal.parts), [arrived]);
  const change = (next: typeof parts) => {
    setParts(next);
    void client.changeWorkProposal(proposal.id, next).catch(() => {});
  };
  // A member may be busy or never answer: the user can stop waiting.
  const putAway = (
    <button type="button" className="button button--quiet" data-testid="work-proposal-drop" onClick={() => void act(client.dropWorkProposal(proposal.id))}>
      {t('do.work.dropProposal')}
    </button>
  );
  if (!arrived) {
    return (
      <p className="work__thinking" role="status" data-testid="work-proposal-wait">
        {halted ?? t('say.work.thinking', { name })} {putAway}
      </p>
    );
  }
  return (
    <div className="work__proposal" data-testid="work-proposal">
      <h4>{t('name.work.proposal', { name })}</h4>
      <p>{t('say.work.proposalHow')}</p>
      <ol>
        {parts.map((one, index) => (
          <li key={one.key} data-testid="work-proposal-part">
            <input className="input" aria-label={t('name.work.partTitle', { n: index + 1 })} value={one.title} maxLength={120} onChange={(event) => change(parts.map((each) => (each === one ? { ...one, title: event.target.value } : each)))} />
            <span>
              <select className="input" aria-label={t('name.work.meantFor')} value={one.memberId ?? ''} onChange={(event) => change(parts.map((each) => (each === one ? { ...one, memberId: event.target.value || null, missing: null } : each)))}>
                <option value="">{one.missing ? t('say.work.missing', { role: one.missing }) : t('say.work.nobody')}</option>
                {members.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </select>
              {one.waits.length > 0 && (
                <small>
                  {t('say.work.waits')} {joined(one.waits.map((key) => `「${parts.find((each) => each.key === key)?.title ?? ''}」`))}
                </small>
              )}
              <button type="button" className="work__x" aria-label={t('do.work.dropPart', { title: one.title })} title={t('do.work.dropPart', { title: one.title })} data-testid="work-proposal-drop-part" onClick={() => change(parts.filter((each) => each !== one).map((each) => ({ ...each, waits: each.waits.filter((key) => key !== one.key) })))}>
                ✕
              </button>
            </span>
          </li>
        ))}
      </ol>
      <span className="work__acts">
        <button type="button" className="button button--primary" data-testid="work-proposal-put-in" disabled={!parts.some((one) => one.title.trim())} onClick={() => void act(client.changeWorkProposal(proposal.id, parts).then(() => client.putInWorkProposal(proposal.id)))}>
          {t('do.work.putIn')}
        </button>
        {putAway}
      </span>
    </div>
  );
}

export function WaitPicker({ row, rows, list, nameOf, onKeep, onClose }: { row: WorkRow; rows: WorkRow[]; list: WorkList; nameOf(id: string | null): string; onKeep(on: string[]): void; onClose(): void }) {
  const [on, setOn] = useState<string[]>(row.waitsOn.map((one) => one.id));
  const [words, setWords] = useState('');
  const [circle, setCircle] = useState('');
  const others = rows.filter((one) => one.id !== row.id && one.parentId !== row.id && one.id !== row.parentId && (one.state !== 'done' || on.includes(one.id)) && one.title.toLowerCase().includes(words.trim().toLowerCase()));
  const pick = (one: WorkRow) => {
    setCircle('');
    if (on.includes(one.id)) return setOn(on.filter((each) => each !== one.id));
    const round = circleOf({ records: list.records, waits: [...list.waits.filter((each) => each.id !== row.id), ...on.map((each) => ({ id: row.id, on: each }))] }, row.id, one.id);
    if (!round) return setOn([...on, one.id]);
    const of = (id: string) => rows.find((each) => each.id === id)!;
    const steps = round.slice(0, -1).map((id, index) => t(of(round[index + 1]!).parentId === id ? 'say.work.circlePart' : 'say.work.circleStep', { one: of(id).title, other: of(round[index + 1]!).title }));
    setCircle(t('fail.work_wait_circle', { one: row.title, other: one.title, steps: steps.join(t('say.work.circleJoin')) }));
  };
  return (
    <Dialog title={t('name.work.pickWaits', { title: row.title })} testId="work-wait-picker" onClose={onClose}>
      <div className="form">
        <p className="form__hint">{t('say.work.pickWaitsHow')}</p>
        <input className="input" type="search" aria-label={t('do.work.find')} placeholder={t('do.work.find')} value={words} onChange={(event) => setWords(event.target.value)} />
        <div className="work__pick">
          {others.map((one) => (
            <button key={one.id} type="button" data-testid="work-wait-option" data-work={one.id} aria-pressed={on.includes(one.id)} onClick={() => pick(one)}>
              <StateTag row={one} />
              <b>{one.title}</b>
              <span>{standing(one, nameOf)}</span>
            </button>
          ))}
          {others.length === 0 && <p>{t('say.work.noneFound')}</p>}
        </div>
        {circle && (
          <p className="form__error" role="alert" data-testid="work-circle">
            {circle}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="button" className="button button--primary" data-testid="work-wait-keep" onClick={() => onKeep(on)}>
            {on.length ? t('do.work.keepWaits', { n: on.length }) : t('do.work.keepNoWaits')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export function HandOutMany({ rows, members, nameOf, failure, onSend, onClose }: { rows: WorkRow[]; members: Member[]; nameOf(id: string | null): string; failure: string; onSend(items: Array<{ id: string; memberId: string; text: string }>): void; onClose(): void }) {
  const [to, setTo] = useState<Record<string, string>>(Object.fromEntries(rows.map((one) => [one.id, one.memberId === BOSS ? '' : (one.memberId ?? '')])));
  // What is held up starts out; what has nobody yet cannot go.
  const [out, setOut] = useState<Record<string, boolean>>(Object.fromEntries(rows.map((one) => [one.id, one.waitsOpen.length === 0 && one.memberId !== null && one.memberId !== BOSS])));
  const [busy, setBusy] = useState(false);
  const going = rows.filter((one) => out[one.id] && to[one.id]);
  const each = members.map((one) => ({ name: one.name, n: going.filter((row) => to[row.id] === one.id).length })).filter((one) => one.n > 0);
  return (
    <Dialog title={t('name.work.handOutMany')} testId="work-hand-dialog" onClose={onClose} wide>
      <div className="form">
        <div className="work__pick work__pick--hand">
          {rows.length === 0 && <p>{t('say.work.handNone')}</p>}
          {rows.map((one) => {
            const on = !!out[one.id] && !!to[one.id];
            return (
              <div key={one.id} data-on={on}>
                <button type="button" data-testid="work-hand-pick" data-work={one.id} aria-pressed={on} disabled={!to[one.id]} title={to[one.id] ? one.title : t('say.work.pickFirst')} onClick={() => setOut({ ...out, [one.id]: !on })}>
                  <StateTag row={one} />
                  <b>{one.title}</b>
                  {one.waitsOpen.length > 0 && <span>{blockedBy(one)}</span>}
                </button>
                <select
                  className="input"
                  data-testid="work-hand-to"
                  aria-label={t('name.work.meantFor')}
                  value={to[one.id]}
                  onChange={(event) => {
                    if (!to[one.id] && event.target.value && one.waitsOpen.length === 0) setOut({ ...out, [one.id]: true });
                    setTo({ ...to, [one.id]: event.target.value });
                  }}
                >
                  <option value="">{t('say.work.nobody')}</option>
                  {members.map((each) => (
                    <option key={each.id} value={each.id}>
                      {each.name}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
        <p className="work__sendto" role="status" data-testid="work-hand-sum">
          {each.length ? each.map((one) => <span key={one.name}>{t('say.work.sendTo', one)}</span>) : t('say.work.sendNone')}
        </p>
        {going.length > 0 && <p className="form__hint">{t('say.work.noUndo')}</p>}
        {failure && (
          <p className="form__error" role="alert">
            {failure}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button
            type="button"
            className="button button--primary"
            data-testid="work-hand-send"
            disabled={busy || going.length === 0}
            onClick={() => {
              setBusy(true);
              onSend(going.map((one) => ({ id: one.id, memberId: to[one.id]!, text: [one.about, openLine(one, nameOf)].filter(Boolean).join('\n') })));
            }}
          >
            {t('do.work.sendCount', { n: going.length })}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export function RemoveAsk({ row, rows, onRemove, onClose }: { row: WorkRow; rows: WorkRow[]; onRemove(): void; onClose(): void }) {
  const frees = rows.filter((one) => one.waitsOn.some((each) => each.id === row.id));
  return (
    <Dialog title={t('ask.work.remove', { title: row.title })} testId="work-remove-ask" onClose={onClose}>
      <div className="form">
        {frees.length > 0 && <p data-testid="work-remove-frees">{t('say.work.removeFrees', { n: frees.length, titles: joined(frees.map((one) => `「${one.title}」`)) })}</p>}
        {row.children.length > 0 && <p>{t('say.work.removeKeeps', { n: row.children.length })}</p>}
        <div className="form__actions">
          <button type="button" className="button" data-first onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="button" className="button button--danger" data-testid="work-remove-yes" onClick={onRemove}>
            {t('do.work.remove')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

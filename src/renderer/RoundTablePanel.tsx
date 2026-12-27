import { CLI_IDS } from '../shared/api-types.ts';
import { CLI_NAME } from './ui.tsx';
import { useCallback, useEffect, useState } from 'react';
import type { CliId, Project, Quest } from '../shared/api-types.ts';
import { NEEDS_PERMISSION, type RoundTable, type RoundTablePoint, type RoundTableSource, type RoundTableStep, type RoundTableSummary, type RoundTableVerdict } from '../shared/round-table.ts';
import type { ApiClient } from './api.ts';
import { argumentLayout, BLOCK_HEIGHT } from './argument-layout.ts';
import type { LiveData } from './data.ts';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { roleTitle } from './role-mark.ts';
import './roundtable.css';
import { HelpNote, Dialog, failureText } from './ui.tsx';

// The round table on the Bench (圓桌). Guests on side seats draft blind, critique with quotes, answer,
// and a moderator writes the verdict.

const STANCES = ['planner', 'programmer', 'artist', 'tester', 'player', 'devil'] as const;
const STEP_OF: Record<number, RoundTableStep> = { 1: 'draft', 2: 'critique', 3: 'rebuttal', 4: 'verdict', 5: 'swap', 6: 'failure', 7: 'outside' };
const stepName = (step: RoundTableStep) => t(`name.rt.round.${step}`);

/** A round table suggested by the resident assistant: the form opens with these filled in. */
export interface TablePlan {
  matterId: string;
  projectId: string;
  topic: string;
  seats: Array<{ name: string; cli: CliId; roleId: string }>;
}

interface SeatDraft {
  name: string;
  cli: CliId;
  stance: string;
  custom: string;
  roleId: string;
}

export function RoundTablePanel({ client, data, project, quests, onBack, openTableId, plan, onPlanUsed }: { client: ApiClient; data: LiveData; project: Project; quests: Quest[]; onBack(): void; /** One table to open (the decision wall's 回到圓桌). */ openTableId?: string | null; /** The assistant's suggested table: the form opens filled in. */ plan?: TablePlan | null; onPlanUsed?(): void }) {
  const [tables, setTables] = useState<RoundTableSummary[]>([]);
  const [openId, setOpenId] = useState<string | null>(openTableId ?? null);
  useEffect(() => {
    if (openTableId) setOpenId(openTableId);
  }, [openTableId]);
  const [planning, setPlanning] = useState(false);
  const [fromPlan, setFromPlan] = useState<TablePlan | null>(null);
  useEffect(() => {
    if (!plan || plan.projectId !== project.id) return;
    setOpenId(null);
    setFromPlan(plan);
    setPlanning(true);
    onPlanUsed?.();
  }, [plan, project.id, onPlanUsed]);
  const [said, setSaid] = useState<string | null>(null);
  const load = useCallback(() => void client.roundTables(project.id).then(setTables).catch(() => {}), [client, project.id]);
  useEffect(load, [load, data.connection]);
  useEffect(() => data.onEvent((event) => event.topic === 'roundtable.changed' && load()), [data.onEvent, load]);
  const where = (table: RoundTableSummary) =>
    [
      table.state === 'running' ? (table.paused ? t('say.rt.next', { step: stepName(table.step) }) : t('say.rt.running', { round: stepName(table.step) })) : t(`name.rt.state.${table.state}`),
      ...(table.closedAt ? [t('name.rt.closed')] : []),
      new Date(table.startedAt).toLocaleDateString(getLocale(), { month: 'numeric', day: 'numeric' }),
      ...(table.decided > 0 ? [t('say.rt.decided', { n: table.decided })] : []),
    ].join('・');
  if (openId) {
    return (
      <section className="roundtable" data-testid="round-tables">
        <TableView
          key={openId}
          client={client}
          data={data}
          project={project}
          tableId={openId}
          quests={quests}
          onLobby={() => {
            setOpenId(null);
            load();
          }}
          onClosed={(words) => {
            setSaid(words);
            setOpenId(null);
            load();
          }}
        />
      </section>
    );
  }
  return (
    <section className="roundtable" data-testid="round-tables">
      <header className="board__head">
        <h2>
          {t('name.bench')} <span className="board__project">{t('name.rt')}</span>
        </h2>
        <button className="button" data-testid="bench-back-to-board" onClick={onBack}>{t('do.rt.backToBoard')}</button>
        <button className={planning ? 'button' : 'button button--primary'} data-testid="rt-new" onClick={() => setPlanning(true)}>{t('do.rt.new')}</button>
      </header>
      <HelpNote testId="rt-help">{t('say.rt.about')}</HelpNote>
      {said && <p className="rt-said" role="status" data-testid="rt-said">{said}</p>}
      <ul className="rt-lobby" data-testid="rt-lobby-list">
        {tables.map((table) => (
          <li key={table.id}>
            <button
              data-testid="rt-link"
              onClick={() => {
                setSaid(null);
                setOpenId(table.id);
              }}
            >
              <span className="rt-lobby__text">
                <strong>{table.topic}</strong>
                <small>{where(table)}</small>
              </span>
              <span className="rt-lobby__seats">{table.seats.map((seat, index) => <SeatToken key={index} index={index} name={seat.name} />)}</span>
            </button>
          </li>
        ))}
      </ul>
      {planning && (
        <Plan
          client={client}
          data={data}
          project={project}
          {...(fromPlan ? { plan: fromPlan } : {})}
          onStarted={(tableId) => {
            // Opened from the assistant's suggestion: it is settled.
            if (fromPlan) void client.triageOpened(fromPlan.matterId, tableId).catch(() => undefined);
            setFromPlan(null);
            setPlanning(false);
            setSaid(null);
            setOpenId(tableId);
            load();
          }}
          onClose={() => (setPlanning(false), setFromPlan(null))}
        />
      )}
    </section>
  );
}

function Plan({ client, data, project, plan, onStarted, onClose }: { client: ApiClient; data: LiveData; project: Project; plan?: TablePlan; onStarted(tableId: string): void; onClose(): void }) {
  const installed = (cli: CliId) => data.clis.find((item) => item.id === cli)?.available ?? false;
  const firstCli: CliId = CLI_IDS.find((cli) => installed(cli)) ?? 'claude-code';
  const [topic, setTopic] = useState(plan?.topic ?? '');
  const [materials, setMaterials] = useState('');
  const [seats, setSeats] = useState<SeatDraft[]>(plan && plan.seats.length > 0 ? plan.seats.map((seat) => ({ name: seat.name, cli: installed(seat.cli) ? seat.cli : firstCli, stance: 'planner', custom: '', roleId: seat.roleId })) : [
    { name: '企劃', cli: firstCli, stance: 'planner', custom: '', roleId: '' },
    { name: '程式', cli: firstCli, stance: 'programmer', custom: '', roleId: '' },
    { name: '魔鬼代言人', cli: installed('codex') ? 'codex' : firstCli, stance: 'devil', custom: '', roleId: '' },
  ]);
  const [moderator, setModerator] = useState<CliId>(firstCli);
  const [rounds, setRounds] = useState(3);
  const [minutes, setMinutes] = useState(15);
  const [words, setWords] = useState(600);
  const [swap, setSwap] = useState(false);
  const [failure, setFailure] = useState(false);
  const [outside, setOutside] = useState(false);
  const [byStep, setByStep] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  // The CLIs that are installed and have no seat here: who can look in from outside.
  const others = CLI_IDS.filter((cli) => installed(cli) && !seats.some((seat) => seat.cli === cli));
  const [which, setWhich] = useState<CliId | ''>('');
  const outsideCli = others.find((cli) => cli === which) ?? others[0];
  const asksOutside = outside && outsideCli !== undefined;
  const set = (index: number, change: Partial<SeatDraft>) => setSeats(seats.map((seat, at) => (at === index ? { ...seat, ...change } : seat)));
  const start = async () => {
    try {
      const table = await client.startRoundTable(project.id, {
        topic,
        materials: materials.split('\n').map((line) => line.trim()).filter(Boolean),
        seats: seats.map((seat) => ({ name: seat.name, cli: seat.cli, ...(seat.roleId ? { roleId: seat.roleId } : { stance: seat.stance === 'custom' ? seat.custom : t(`name.rt.stance.${seat.stance}` as MessageKey) }) })),
        moderatorCli: moderator,
        budget: { rounds, minutes, words },
        byStep,
        extraSteps: [...(swap ? ['swap'] : []), ...(failure ? ['failure'] : []), ...(asksOutside ? ['outside'] : [])],
        ...(asksOutside ? { outsideCli } : {}),
      });
      onStarted(table.id);
    } catch (error) {
      setProblem(failureText(error));
    }
  };
  const calls = seats.length * (rounds + (swap ? 1 : 0) + (failure ? 1 : 0)) + (asksOutside ? 1 : 0) + 1;
  return (
    <Dialog title={t('do.rt.new')} onClose={onClose} testId="rt-plan">
      <label className="board__field">
        <span>{t('name.rt.topic')}</span>
        <input className="input" data-testid="rt-topic" maxLength={200} value={topic} placeholder={t('name.rt.topicHint')} onChange={(event) => setTopic(event.target.value)} />
      </label>
      <label className="board__field">
        <span>{t('name.rt.materials')}</span>
        <textarea className="input" rows={2} value={materials} placeholder={t('name.rt.materialsHint')} onChange={(event) => setMaterials(event.target.value)} />
      </label>
      <h4>{t('name.rt.seats')}</h4>
      {seats.map((seat, index) => (
        <div key={index} className="board__row" data-testid="rt-seat-form">
          <input className="input" maxLength={30} value={seat.name} onChange={(event) => set(index, { name: event.target.value })} />
          <select className="input" value={seat.cli} onChange={(event) => set(index, { cli: event.target.value as CliId })}>
            {CLI_IDS.map((cli) => (
              <option key={cli} value={cli} disabled={!installed(cli)}>{CLI_NAME[cli]}{installed(cli) ? '' : ` (${t('say.rt.notInstalled')})`}</option>
            ))}
          </select>
          <select className="input" value={seat.roleId ? `role:${seat.roleId}` : seat.stance} onChange={(event) => (event.target.value.startsWith('role:') ? set(index, { roleId: event.target.value.slice(5) }) : set(index, { stance: event.target.value, roleId: '' }))}>
            {STANCES.map((stance) => (
              <option key={stance} value={stance}>{t(`name.rt.stance.${stance}` as MessageKey)}</option>
            ))}
            <option value="custom">{t('name.rt.stance.custom')}</option>
            {data.roles.filter((role) => role.listed).map((role) => (
              <option key={role.id} value={`role:${role.id}`}>{t('name.rt.borrow', { role: roleTitle(role, data.roles) })}</option>
            ))}
          </select>
          {seat.stance === 'custom' && !seat.roleId && <input className="input board__grow" maxLength={200} value={seat.custom} onChange={(event) => set(index, { custom: event.target.value })} />}
          {seats.length > 2 && <button className="button button--quiet" onClick={() => setSeats(seats.filter((_, at) => at !== index))}>×</button>}
        </div>
      ))}
      {seats.length < 5 && <button className="button button--quiet" data-testid="rt-add-seat" onClick={() => setSeats([...seats, { name: `席 ${seats.length + 1}`, cli: firstCli, stance: 'tester', custom: '', roleId: '' }])}>{t('do.rt.addSeat')}</button>}
      <div className="board__row">
        <label className="board__field"><span>{t('name.rt.moderator')}</span>
          <select className="input" value={moderator} onChange={(event) => setModerator(event.target.value as CliId)}>
            {CLI_IDS.map((cli) => <option key={cli} value={cli} disabled={!installed(cli)}>{CLI_NAME[cli]}</option>)}
          </select>
        </label>
        <label className="board__field"><span>{t('name.rt.rounds')}</span><input className="input" type="number" min={1} max={3} value={rounds} onChange={(event) => setRounds(Number(event.target.value))} /></label>
        <label className="board__field"><span>{t('name.rt.minutes')}</span><input className="input" type="number" min={1} max={60} value={minutes} onChange={(event) => setMinutes(Number(event.target.value))} /></label>
        <label className="board__field"><span>{t('name.rt.words')}</span><input className="input" type="number" min={100} max={2000} value={words} onChange={(event) => setWords(Number(event.target.value))} /></label>
      </div>
      <div className="rt__extras">
        <h4>{t('name.rt.extras')}</h4>
        <label><input type="checkbox" data-testid="rt-extra-swap" checked={swap} onChange={(event) => setSwap(event.target.checked)} /> {t('say.rt.extra.swap', { n: seats.length })}</label>
        <label><input type="checkbox" data-testid="rt-extra-failure" checked={failure} onChange={(event) => setFailure(event.target.checked)} /> {t('say.rt.extra.failure', { n: seats.length })}</label>
        <label><input type="checkbox" data-testid="rt-extra-outside" disabled={!outsideCli} checked={asksOutside} onChange={(event) => setOutside(event.target.checked)} /> {t('say.rt.extra.outside')}</label>
        {!outsideCli && <p className="board__small">{t('say.rt.extra.nobody')}</p>}
        {asksOutside && (
          <p>
            <label>
              {t('name.rt.which')}{' '}
              <select className="input" data-testid="rt-outside" value={outsideCli} onChange={(event) => setWhich(event.target.value as CliId)}>
                {others.map((cli) => <option key={cli} value={cli}>{CLI_NAME[cli]}</option>)}
              </select>
            </label>{' '}
            {t('say.rt.extra.sent')}
          </p>
        )}
        <label><input type="checkbox" data-testid="rt-by-step" checked={byStep} onChange={(event) => setByStep(event.target.checked)} /> {t('say.rt.byStep')}</label>
      </div>
      <p className="board__small" data-testid="rt-estimate">{t('say.rt.estimate', { calls })}</p>
      {problem && <p className="board__problem" role="alert">{problem}</p>}
      <button className="button button--primary" data-testid="rt-start" disabled={topic.trim() === ''} onClick={() => void start()}>{t('do.rt.start')}</button>
    </Dialog>
  );
}

function TableView({ client, data, project, tableId, quests, onLobby, onClosed }: { client: ApiClient; data: LiveData; project: Project; tableId: string; quests: Quest[]; onLobby(): void; onClosed(said: string): void }) {
  const [table, setTable] = useState<RoundTable | null>(null);
  const [chime, setChime] = useState('');
  const [chimeTo, setChimeTo] = useState('');
  const [debug, setDebug] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [tab, setTab] = useState<'pins' | 'map' | 'sources'>('pins');
  // With no room for both, what was said and the pins take turns.
  const [right, setRight] = useState(false);
  const [hit, setHit] = useState<{ id: string; at: number } | null>(null);
  const [closing, setClosing] = useState(false);
  const [going, setGoing] = useState('');
  const load = useCallback(() => void client.roundTable(tableId).then(setTable).catch((error) => setProblem(failureText(error))), [client, tableId]);
  useEffect(load, [load, data.connection]);
  useEffect(() => data.onEvent((event) => event.topic === 'roundtable.changed' && event.id === tableId && load()), [data.onEvent, tableId, load]);
  useEffect(() => {
    if (table?.state === 'done') void client.roundTableSeen(tableId).catch(() => {});
  }, [client, table?.state, tableId]);
  useEffect(() => {
    if (!hit) return;
    document.querySelector(`[data-point="${hit.id}"]`)?.scrollIntoView({ block: 'center' });
  }, [hit]);
  if (!table) return problem ? <p className="board__problem" role="alert">{problem}</p> : null;
  const run = (action: Promise<unknown>) => {
    setProblem(null);
    void action.catch((error) => setProblem(failureText(error)));
  };
  // Pressed once, until the table says it goes on (or that it cannot).
  const go = (all: boolean) => {
    setGoing(`${table.id}:${table.stepsDone}`);
    setProblem(null);
    client.roundTableNext(tableId, all).then(load, (error: unknown) => {
      setGoing('');
      setProblem(failureText(error));
    });
  };
  const wentOn = going === `${table.id}:${table.stepsDone}`;
  const jump = (id: string) => {
    setRight(false);
    setHit({ id, at: Date.now() });
  };
  const running = table.state === 'running';
  const over = !running && table.closedAt === null;
  const seatOf = (turnId: string) => table.seats.findIndex((seat) => seat.id === table.turns.find((turn) => turn.id === turnId)?.seatId);
  const told = running ? (table.paused ? '' : t('say.rt.running', { round: stepName(table.step) })) : table.state === 'done' ? (table.endedEarly ? t('say.rt.endedEarly', { round: table.endedEarly }) : t('say.rt.done')) : t('say.rt.failed');
  const groups = table.steps.filter((step) => step !== 'verdict').map((step) => ({ step, turns: table.turns.filter((turn) => turn.seatId !== null && STEP_OF[turn.round] === step) })).filter((group) => group.turns.length > 0);
  const moderator = table.turns.filter((turn) => turn.seatId === null);
  return (
    <div className="rt" data-testid="rt-table" data-state={table.state} data-round={table.round} data-paused={table.paused} data-right={right}>
      <header className="rt__head">
        <button className="button" data-testid="rt-lobby" onClick={onLobby}>{t('name.rt.all')}</button>
        <h3>{table.topic}</h3>
        <span className="rt__flip" role="group">
          <button className="button" aria-pressed={!right} data-testid="rt-flip-talk" onClick={() => setRight(false)}>{t('name.rt.talk')}</button>
          <button className="button" aria-pressed={right} data-testid="rt-flip-right" onClick={() => setRight(true)}>{t('name.rt.aside')}</button>
        </span>
        {running && <button className="button" data-testid="rt-wrap-up" onClick={() => run(client.wrapUpRoundTable(tableId))}>{t('do.rt.wrapUp')}</button>}
        {running && table.paused && table.step !== 'verdict' && <button className="button" data-testid="rt-run-all" disabled={wentOn} onClick={() => go(true)}>{t('do.rt.runAll')}</button>}
        {running && table.paused && <button className="button button--primary" data-testid="rt-next" disabled={wentOn} onClick={() => go(false)}>{t('say.rt.next', { step: stepName(table.step) })}</button>}
        {over && <button className={closing ? 'button' : 'button button--primary'} data-testid="rt-close" onClick={() => setClosing(true)}>{t('do.rt.close')}</button>}
      </header>
      <div className="rt__body">
        <ul className="rt__seats" data-testid="rt-seats">
          {table.seats.map((seat, index) => (
            <li key={seat.id} data-testid="rt-seat" data-absent={seat.absent !== ''}>
              <SeatToken index={index} name={seat.name} />
              <span>
                <strong>{seat.name}</strong>
                <small>{seat.name === CLI_NAME[seat.cli] ? t('name.rt.round.outside') : CLI_NAME[seat.cli]}{seat.absent ? ` · ${t('name.rt.absent')}` : ''}</small>
                {seat.absent === NEEDS_PERMISSION && <small className="rt__why" data-testid="rt-seat-why">{t('say.rt.absentPermission', { name: seat.name })}</small>}
              </span>
            </li>
          ))}
        </ul>
        <section className="rt__middle">
          <ol className="rt__steps" data-testid="rt-steps">
            {table.steps.map((step, index) => {
              const state = !running || index < table.stepsDone ? (running || index < table.stepsDone || (step === 'verdict' && table.state === 'done') ? 'done' : 'left') : index === table.stepsDone ? 'now' : 'left';
              return (
                <li key={step} data-state={state} aria-current={state === 'now' ? 'step' : undefined}>
                  {state === 'done' && <span aria-hidden="true">✓ </span>}
                  {stepName(step)}
                </li>
              );
            })}
          </ol>
          <p className="rt__status" data-testid="rt-status" role="status">
            {told}
            {table.touchedProject && <span className="board__chip board__chip--alert">{t('say.rt.touched')}</span>}
          </p>
          {problem && <p className="rt__status rt__status--bad" role="alert">{problem}</p>}
          <div className="rt__talk" data-testid="rt-turns">
            {table.state === 'failed' && table.error && <RawDetails text={table.error} />}
            {groups.map((group) => (
              <section key={group.step}>
                <h4>{stepName(group.step)}</h4>
                {group.turns.map((turn) => {
                  const seat = table.seats.findIndex((one) => one.id === turn.seatId);
                  const points = table.points.filter((point) => point.turnId === turn.id);
                  return (
                    <div key={turn.id} className="rt__turn" data-testid="rt-turn" data-round={turn.round} data-seat={turn.seatId ?? ''}>
                      <SeatToken index={seat} name={table.seats[seat]?.name ?? ''} />
                      <div>
                        <strong>{table.seats[seat]?.name}</strong>
                        {points.map((point) => <Point key={point.id} table={table} point={point} hit={hit?.id === point.id} onMark={(change) => run(client.markRoundTablePoint(tableId, point.id, change))} />)}
                        {points.length === 0 && <p className="wiki__text">{turn.text}</p>}
                        {turn.note && <TurnNote note={turn.note} />}
                        {debug && turn.prompts.map((prompt, index) => <pre key={index} className="wiki__code" data-testid="rt-prompt">{prompt}</pre>)}
                      </div>
                    </div>
                  );
                })}
              </section>
            ))}
            {table.verdict && <VerdictView client={client} data={data} project={project} table={table} verdict={table.verdict} />}
            {moderator.map((turn) => (
              <div key={turn.id} data-testid="rt-turn" data-round={turn.round} data-seat="">
                {turn.note && <TurnNote note={turn.note} />}
                {debug && turn.prompts.map((prompt, index) => <pre key={index} className="wiki__code" data-testid="rt-prompt">{prompt}</pre>)}
              </div>
            ))}
            <label className="board__small"><input type="checkbox" data-testid="rt-debug" checked={debug} onChange={(event) => setDebug(event.target.checked)} /> {t('name.rt.debug')}</label>
          </div>
          {running && (
            <form
              className="rt__chime"
              onSubmit={(event) => {
                event.preventDefault();
                if (chime.trim() !== '') run(client.chimeIn(tableId, { text: chime, seatId: chimeTo }).then(() => setChime('')));
              }}
            >
              <input className="input" data-testid="rt-chime" maxLength={500} aria-label={t('do.rt.chime')} placeholder={t('name.rt.chimeHint')} value={chime} onChange={(event) => setChime(event.target.value)} />
              <select className="input" aria-label={t('do.rt.chime')} value={chimeTo} onChange={(event) => setChimeTo(event.target.value)}>
                <option value="">{t('name.rt.everyone')}</option>
                {table.seats.map((seat) => <option key={seat.id} value={seat.id}>{seat.name}</option>)}
              </select>
              <button className="button" data-testid="rt-chime-send" disabled={chime.trim() === ''}>{t('do.rt.chime')}</button>
            </form>
          )}
        </section>
        <aside className="rt__right" data-testid="rt-right">
          <div className="rt__tabs" role="group" aria-label={t('name.rt.aside')}>
            {(['pins', 'map', 'sources'] as const).map((one) => (
              <button key={one} className="button" aria-pressed={tab === one} data-testid={`rt-tab-${one}`} onClick={() => setTab(one)}>{t(`name.rt.tab.${one}`)}</button>
            ))}
          </div>
          {tab === 'pins' &&
            (['decided', 'todo'] as const).map((pin) => {
              const pinned = table.points.filter((point) => point.pin === pin);
              return (
                <section key={pin} data-testid={`rt-pins-${pin}`}>
                  <h4>{t(`name.rt.pin.${pin}`)}</h4>
                  {pinned.length === 0 && <p className="board__small">{t('say.rt.noPins')}</p>}
                  {pinned.map((point) => (
                    <div key={point.id} className="rt__pin">
                      <SeatToken index={seatOf(point.turnId)} name={table.seats[seatOf(point.turnId)]?.name ?? ''} />
                      <button className="rt__pinText" data-testid="rt-pin" onClick={() => jump(point.id)}>{point.text}</button>
                      {table.closedAt === null && <button className="rt__unpin" aria-label={t('do.rt.unpin')} title={t('do.rt.unpin')} data-testid="rt-unpin" onClick={() => run(client.markRoundTablePoint(tableId, point.id, { pin: '' }))}>×</button>}
                    </div>
                  ))}
                </section>
              );
            })}
          {tab === 'map' && <ArgumentMap table={table} seatOf={seatOf} onPick={jump} />}
          {tab === 'sources' && !table.points.some((point) => point.source) && <p className="board__small" data-testid="rt-no-sources">{t('say.rt.noSources')}</p>}
          {tab === 'sources' && table.points.filter((point) => point.source).map((point) => (
            <button key={point.id} className="rt__source" data-testid="rt-source" onClick={() => jump(point.id)}>
              <strong>{sourceName(point.source!)}</strong>
              <span>{point.source!.text}</span>
            </button>
          ))}
        </aside>
      </div>
      {closing && <CloseDialog client={client} data={data} project={project} table={table} quests={quests} onDone={onClosed} onClose={() => setClosing(false)} />}
    </div>
  );
}

const sourceName = (source: RoundTableSource) => `${t(`name.rt.source.${source.kind}` as MessageKey)}：${source.title}`;
/** What core takes of one sentence when a table is closed (round-table-close.ts). */
const long = (text: string) => [...text.trim()].length > 500;
const short = (text: string, most: number) => ([...text].length > most ? `${[...text].slice(0, most - 1).join('')}…` : text);

function SeatToken({ index, name }: { index: number; name: string }) {
  return <span className="rt__token" data-color={Math.max(0, index) % 6} aria-hidden="true">{[...name][0] ?? '?'}</span>;
}

function Point({ table, point, hit, onMark }: { table: RoundTable; point: RoundTablePoint; hit: boolean; onMark(change: { pin?: RoundTablePoint['pin']; vote?: RoundTablePoint['vote'] }): void }) {
  const [open, setOpen] = useState(false);
  const about = point.about ? table.points.find((one) => one.id === point.about) : undefined;
  const by = about ? table.seats.find((seat) => seat.id === table.turns.find((turn) => turn.id === about.turnId)?.seatId)?.name : undefined;
  const pin = (kind: 'decided' | 'todo') => (
    <button className="rt__do" aria-pressed={point.pin === kind} data-testid={`rt-pin-${kind}`} onClick={() => onMark({ pin: point.pin === kind ? '' : kind })}>{t(`do.rt.pin.${kind}`)}</button>
  );
  const vote = (kind: 'agree' | 'disagree') => (
    <button className="rt__do" aria-pressed={point.vote === kind} data-testid={`rt-${kind}`} onClick={() => onMark({ vote: point.vote === kind ? '' : kind })}>{t(`do.rt.${kind}`)}</button>
  );
  return (
    <div className="rt__point" data-testid="rt-point" data-point={point.id} data-hit={hit} data-pin={point.pin}>
      {about && <small className="rt__about">↳ {by}「{short(about.text, 16)}」</small>}
      <p>{point.text}</p>
      <div className="rt__dos">
        {point.source && point.source.text === '' ? (
          <span className="rt__cite" data-testid="rt-cite">{sourceName(point.source)}</span>
        ) : point.source ? (
          <button className="rt__cite" aria-expanded={open} data-testid="rt-cite" onClick={() => setOpen(!open)}>{sourceName(point.source)}</button>
        ) : (
          <span className="rt__view" data-testid="rt-view">{t('name.rt.view')}</span>
        )}
        {table.closedAt === null && <>{pin('decided')}{pin('todo')}</>}
        {table.state === 'running' && <>{vote('agree')}{vote('disagree')}</>}
      </div>
      {open && point.source && <blockquote className="rt__quote" data-testid="rt-quote">{point.source.text}</blockquote>}
    </div>
  );
}

/** What was proposed on the left; what argues against it and the answers to that on the right, one under the other. */
function ArgumentMap({ table, seatOf, onPick }: { table: RoundTable; seatOf(turnId: string): number; onPick(id: string): void }) {
  const { places, lines, height } = argumentLayout(table);
  if (places.length === 0) return <p className="board__small">{t('say.rt.mapHint')}</p>;
  return (
    <>
      <p className="board__small">{t('say.rt.mapHint')}</p>
      <div className="rt__map" style={{ height }} data-testid="rt-map">
        <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" aria-hidden="true">
          {lines.map((line) => <path key={line.id} d={line.path} className={line.against ? 'rt__against' : 'rt__answer'} data-testid="rt-map-line" />)}
        </svg>
        {places.map(({ point, column, y }) => (
          <button key={point.id} className="rt__block" data-color={Math.max(0, seatOf(point.turnId)) % 6} data-testid="rt-map-block" title={point.text} style={{ left: column === 0 ? 0 : '56%', top: y, height: BLOCK_HEIGHT }} onClick={() => onPick(point.id)}>
            <span>{point.text}</span>
          </button>
        ))}
      </div>
    </>
  );
}

function CloseDialog({ client, data, project, table, quests, onDone, onClose }: { client: ApiClient; data: LiveData; project: Project; table: RoundTable; quests: Quest[]; onDone(said: string): void; onClose(): void }) {
  const pinned = (pin: 'decided' | 'todo') => table.points.filter((point) => point.pin === pin).map((point) => ({ id: point.id, text: point.text, to: '' }));
  const [decided, setDecided] = useState(() => pinned('decided'));
  const [todo, setTodo] = useState(() => pinned('todo'));
  const [wiki, setWiki] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const open = quests.filter((quest) => quest.projectId === project.id && quest.acceptedAt === null);
  const close = async () => {
    setBusy(true);
    try {
      const made = await client.closeRoundTable(table.id, { slips: decided.map((one) => ({ text: one.text, questId: one.to })), todos: todo.map((one) => ({ text: one.text, memberId: one.to })), wiki, language: getLocale() });
      onDone(t('say.rt.closed', { d: made.slips, a: made.quests }));
    } catch (error) {
      setProblem(failureText(error));
      setBusy(false);
    }
  };
  const rows = (list: typeof decided, set: (next: typeof decided) => void, what: string, choices: Array<{ id: string; label: string }>, none: string, testId: string) =>
    list.map((one) => {
      const change = (next: Partial<typeof one>) => set(list.map((other) => (other.id === one.id ? { ...other, ...next } : other)));
      return (
        <div key={one.id} className="rt__closing" data-testid={testId}>
          <textarea className="input" rows={2} aria-label={what} aria-invalid={long(one.text)} value={one.text} onChange={(event) => change({ text: event.target.value })} />
          {long(one.text) && <p className="form__error" role="alert" data-testid="rt-close-long">{t('say.rt.close.long', { n: [...one.text.trim()].length })}</p>}
          <select className="input" aria-label={what} value={one.to} onChange={(event) => change({ to: event.target.value })}>
            <option value="">{none}</option>
            {choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
          </select>
        </div>
      );
    });
  return (
    <Dialog title={t('do.rt.close')} onClose={onClose} testId="rt-closing">
      <h4>{t('name.rt.close.decided')}</h4>
      {decided.length === 0 && <p className="board__small">{t('say.rt.close.noDecided')}</p>}
      {rows(decided, setDecided, t('name.rt.pin.decided'), open.map((quest) => ({ id: quest.id, label: t('say.rt.close.tied', { quest: quest.title }) })), t('say.rt.close.untied'), 'rt-close-decided')}
      <h4>{t('name.rt.close.todo')}</h4>
      {todo.length === 0 && <p className="board__small">{t('say.rt.close.noTodo')}</p>}
      {rows(todo, setTodo, t('name.rt.pin.todo'), (data.members[project.id] ?? []).map((member) => ({ id: member.id, label: member.name })), t('name.rt.close.mine'), 'rt-close-todo')}
      <label><input type="checkbox" data-testid="rt-close-wiki" checked={wiki} onChange={(event) => setWiki(event.target.checked)} /> {t('name.rt.close.wiki')}</label>
      {problem && <p className="board__problem" role="alert">{problem}</p>}
      <div className="rt__closeButtons">
        <button className="button" data-testid="rt-close-not" onClick={onClose}>{t('do.rt.notYet')}</button>
        <button className="button button--primary" data-testid="rt-close-do" disabled={busy || [...decided, ...todo].some((one) => one.text.trim() === '' || long(one.text))} onClick={() => void close()}>{t('do.rt.close')}</button>
      </div>
    </Dialog>
  );
}

/** A turn's note: a code worded here, or a raw error kept under "details". */
function TurnNote({ note }: { note: string }) {
  if (note.startsWith('sent-back:')) return <p className="board__small" data-testid="rt-turn-note">{t('say.rt.note.sentBack', { quotes: note.slice('sent-back:'.length) })}</p>;
  return (
    <div className="board__small" data-testid="rt-turn-note">
      {t('say.rt.note.failed')}
      <RawDetails text={note} />
    </div>
  );
}

/** What a CLI or LUDYN said in English, folded away under "details". */
export function RawDetails({ text }: { text: string }) {
  return (
    <details className="board__details" data-testid="raw-details">
      <summary>{t('name.details')}</summary>
      <code>{text}</code>
    </details>
  );
}

function VerdictView({ client, data, project, table, verdict }: { client: ApiClient; data: LiveData; project: Project; table: RoundTable; verdict: RoundTableVerdict }) {
  const [taking, setTaking] = useState<{ text: string; from: string[] } | null>(null);
  const point = (text: string, from: string[], testId: string, key: number) => (
    <li key={key} data-testid={testId}>
      {text} <span className="board__small">{from.map((turnId) => table.seats.find((seat) => seat.id === table.turns.find((turn) => turn.id === turnId)?.seatId)?.name).filter(Boolean).join('、')}</span>
      <button className="button button--quiet" data-testid="rt-take" onClick={() => setTaking({ text, from })}>{t('do.rt.take')}</button>
    </li>
  );
  return (
    <section className="board__section roundtable__verdict" data-testid="rt-verdict">
      <h4>{t('name.rt.round.verdict')}</h4>
      <h5>{t('name.rt.consensus')}</h5>
      <ul>{verdict.consensus.map((item, index) => point(item.point, item.from, 'rt-consensus', index))}</ul>
      <h5>{t('name.rt.disagreements')}</h5>
      <ul>{verdict.disagreements.map((item, index) => point(`${item.issue}：${item.positions.map((position) => `${position.who}「${position.stance}」`).join('；')}`, item.from, 'rt-disagreement', index))}</ul>
      <h5>{t('name.rt.recommendation')}</h5>
      <ul>{point(verdict.recommendation.text, verdict.recommendation.from, 'rt-recommendation', 0)}</ul>
      <h5>{t('name.rt.openQuestions')}</h5>
      <ul>{verdict.open_questions.map((item, index) => point(item.text, item.from, 'rt-question', index))}</ul>
      {taking && <Take client={client} data={data} project={project} tableId={table.id} point={taking} onClose={() => setTaking(null)} />}
    </section>
  );
}

function Take({ client, data, project, tableId, point, onClose }: { client: ApiClient; data: LiveData; project: Project; tableId: string; point: { text: string; from: string[] }; onClose(): void }) {
  const [to, setTo] = useState<'scrap' | 'drawer' | 'common-ground' | 'wiki'>('scrap');
  const [piles, setPiles] = useState<Array<{ id: string; name: string }>>([]);
  const [pages, setPages] = useState<Array<{ id: string; titleZh: string; titleEn: string }>>([]);
  const [target, setTarget] = useState('');
  const [done, setDone] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const members = data.members[project.id] ?? [];
  useEffect(() => {
    void client.bench(project.id).then((board) => setPiles(board.piles.map((pile) => ({ id: pile.id, name: pile.name })))).catch(() => {});
    void client.wikiPages(project.id).then(setPages).catch(() => {});
  }, [client, project.id]);
  const options = to === 'scrap' ? piles.map((pile) => ({ id: pile.id, label: pile.name })) : to === 'drawer' ? members.map((member) => ({ id: member.id, label: member.name })) : to === 'wiki' ? pages.map((page) => ({ id: page.id, label: page.titleZh || page.titleEn })) : [];
  const send = () => void client.takeFromRoundTable(tableId, { text: point.text, from: point.from, to, pileId: target, memberId: target, pageId: target }).then(() => setDone(true)).catch((error) => setProblem(failureText(error)));
  return (
    <Dialog title={t('do.rt.take')} onClose={onClose} testId="rt-take-dialog">
      <p>{point.text}</p>
      <select className="input" data-testid="rt-take-to" value={to} onChange={(event) => { setTo(event.target.value as typeof to); setTarget(''); }}>
        <option value="scrap">{t('name.rt.take.scrap')}</option>
        <option value="drawer">{t('name.rt.take.drawer')}</option>
        <option value="common-ground">{t('name.rt.take.commonGround')}</option>
        <option value="wiki">{t('name.rt.take.wiki')}</option>
      </select>
      {options.length > 0 && (
        <select className="input" data-testid="rt-take-target" value={target} onChange={(event) => setTarget(event.target.value)}>
          <option value="">—</option>
          {options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      )}
      {problem && <p className="board__problem" role="alert">{problem}</p>}
      {done ? <p data-testid="rt-taken">{t('say.rt.taken')}</p> : <button className="button button--primary" data-testid="rt-take-send" disabled={to !== 'common-ground' && target === ''} onClick={send}>{t('do.rt.take')}</button>}
    </Dialog>
  );
}

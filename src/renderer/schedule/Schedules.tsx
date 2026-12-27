import { useEffect, useState } from 'react';
import type { Member, Project, RunSheetEntry } from '../../shared/api-types.ts';
import type { Schedule, ScheduleRule } from '../../shared/schedule.ts';
import type { ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { getLocale, t } from '../i18n.ts';
import { askFirst } from '../Ask.tsx';
import { CLI_NAME, Dialog, failureText } from '../ui.tsx';
import './schedule.css';

// Scheduled things: on the run sheet page, since half of them are its commands; and what was missed while LUDYN was
// closed, asked about once when it opens, nothing made up for by itself.

const dot = () => (getLocale() === 'zh-TW' ? '・' : ' · ');

/** "今天 23:00", "昨天 23:00", else the date and time. */
export function dayAndTime(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const midnight = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((midnight(at) - midnight(now)) / 86_400_000);
  const time = new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false }).format(at);
  if (Math.abs(days) <= 1) return `${new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' }).format(days, 'day')} ${time}`;
  return `${new Intl.DateTimeFormat(getLocale(), { month: 'short', day: 'numeric' }).format(at)} ${time}`;
}

/** 2026-12-06 was a Sunday (0). */
const weekdayName = (weekday: number) => new Intl.DateTimeFormat(getLocale(), { weekday: 'long' }).format(new Date(2026, 11, 6 + weekday));

const ruleText = (when: ScheduleRule): string => (when.rule === 'daily' ? `${t('name.schedule.daily')} ${when.time}` : when.rule === 'weekly' ? `${t('name.schedule.weekly')} ${weekdayName(when.weekday)} ${when.time}` : `${when.date} ${when.time}`);

export function Schedules({ client, data, project, members, commands }: { client: ApiClient; data: LiveData; project: Project; members: Member[]; commands: RunSheetEntry[] }) {
  const [list, setList] = useState<Schedule[]>([]);
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    const load = () => void client.schedules(project.id).then((read) => !gone && setList(read), () => undefined);
    load();
    const off = data.onEvent((event) => (event.topic === 'schedules.changed' && event.id === project.id ? load() : undefined));
    return () => {
      gone = true;
      off();
    };
  }, [client, data.onEvent, data.connection, project.id]);
  const whose = (one: Schedule) => (one.kind === 'command' ? t('name.runSheet.title') : (members.find((member) => member.id === one.memberId)?.name ?? t('name.schedule.gone')));
  return (
    <section className="schedules" aria-label={t('name.schedule')} data-testid="schedules">
      <header className="schedules__head">
        <h3>{t('name.schedule')}</h3>
        <button type="button" className="button" data-testid="schedule-add" onClick={() => setEditing('new')}>
          {t('do.schedule.add')}
        </button>
      </header>
      {list.map((one) => (
        <div className="schedules__row" key={one.id} data-testid="schedule-row" data-schedule={one.id}>
          <div className="schedules__what">
            <b>{one.title}</b>
            <span>
              {whose(one)}
              {dot()}
              {one.nextAt ? t('say.schedule.row', { rule: ruleText(one.when), time: dayAndTime(one.nextAt) }) : `${ruleText(one.when)}${dot()}${t('state.schedule.done')}`}
              {one.lastProblem && (
                <em data-testid="schedule-problem">
                  {dot()}
                  {t('state.schedule.problem')}
                </em>
              )}
            </span>
          </div>
          <button type="button" className="button button--small" data-testid="schedule-edit" onClick={() => setEditing(one)}>
            {t('do.edit')}
          </button>
          <button type="button" className="button button--small button--danger" data-testid="schedule-remove" onClick={() => askFirst(t('ask.schedule.remove', { name: one.title }), { yes: t('do.delete'), danger: true }, () => client.removeSchedule(one.id).catch((error) => setProblem(failureText(error))))}>
            {t('do.runSheet.remove')}
          </button>
        </div>
      ))}
      {problem && (
        <p className="form__error" role="alert">
          {problem}
        </p>
      )}
      {editing && (
        <ScheduleDialog
          members={members}
          commands={commands}
          before={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSave={async (input) => {
            if (editing === 'new') await client.addSchedule(project.id, input);
            else await client.updateSchedule(editing.id, input);
            setEditing(null);
          }}
        />
      )}
    </section>
  );
}

function ScheduleDialog({ before, members, commands, onClose, onSave }: { before: Schedule | null; members: Member[]; commands: RunSheetEntry[]; onClose(): void; onSave(input: Record<string, unknown>): Promise<void> }) {
  const tomorrow = new Date(Date.now() + 86_400_000);
  const written = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
  const [kind, setKind] = useState<'quest' | 'command'>(before?.kind ?? 'quest');
  const [memberId, setMemberId] = useState(members.some((member) => member.id === before?.memberId) ? before!.memberId! : (members[0]?.id ?? ''));
  const [commandId, setCommandId] = useState(commands.some((command) => command.id === before?.commandId) ? before!.commandId! : (commands[0]?.id ?? ''));
  const [title, setTitle] = useState(before?.kind === 'quest' ? before.title : '');
  const [rule, setRule] = useState<ScheduleRule['rule']>(before?.when.rule ?? 'daily');
  const [weekday, setWeekday] = useState(before?.when.rule === 'weekly' ? before.when.weekday : new Date().getDay());
  const [date, setDate] = useState(before?.when.rule === 'once' ? before.when.date : written);
  const [time, setTime] = useState(before?.when.time ?? '23:00');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const member = members.find((one) => one.id === memberId);
  const ready = time !== '' && (kind === 'quest' ? memberId !== '' && title.trim() !== '' : commandId !== '') && (rule !== 'once' || date !== '');
  const submit = () => {
    setBusy(true);
    const when = rule === 'daily' ? { rule, time } : rule === 'weekly' ? { rule, weekday, time } : { rule, date, time };
    onSave(kind === 'quest' ? { kind, memberId, title, when } : { kind, commandId, when }).catch((failure: unknown) => {
      setError(failureText(failure));
      setBusy(false);
    });
  };
  return (
    <Dialog title={t('do.schedule.add')} onClose={onClose} testId="schedule-dialog">
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <fieldset className="schedules__choice">
          <legend>{t('name.schedule.what')}</legend>
          {(['quest', 'command'] as const).map((one) => (
            <label key={one}>
              <input type="radio" name="schedule-kind" checked={kind === one} data-testid={`schedule-kind-${one}`} onChange={() => setKind(one)} /> {t(`name.schedule.${one}`)}
            </label>
          ))}
        </fieldset>
        {kind === 'quest' ? (
          <>
            <label className="form__field">
              <span>{t('name.palette.kind.member')}</span>
              <select className="input" data-testid="schedule-member" value={memberId} onChange={(event) => setMemberId(event.target.value)}>
                {members.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="form__field">
              <span>{t('name.quest.title')}</span>
              <input className="input" data-testid="schedule-title" value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} />
            </label>
          </>
        ) : (
          <label className="form__field">
            <span>{t('name.runSheet.command')}</span>
            <select className="input" data-testid="schedule-command" value={commandId} onChange={(event) => setCommandId(event.target.value)}>
              {commands.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="form__field">
          <span>{t('name.schedule.when')}</span>
          <div className="schedules__when">
            <select className="input" aria-label={t('name.schedule.when')} data-testid="schedule-rule" value={rule} onChange={(event) => setRule(event.target.value as ScheduleRule['rule'])}>
              {(['daily', 'weekly', 'once'] as const).map((one) => (
                <option key={one} value={one}>
                  {t(`name.schedule.${one}`)}
                </option>
              ))}
            </select>
            {rule === 'weekly' && (
              <select className="input" aria-label={t('name.schedule.weekday')} data-testid="schedule-weekday" value={weekday} onChange={(event) => setWeekday(Number(event.target.value))}>
                {[1, 2, 3, 4, 5, 6, 0].map((one) => (
                  <option key={one} value={one}>
                    {weekdayName(one)}
                  </option>
                ))}
              </select>
            )}
            {rule === 'once' && <input className="input" type="date" aria-label={t('name.schedule.date')} data-testid="schedule-date" value={date} onChange={(event) => setDate(event.target.value)} />}
            <input className="input" type="time" aria-label={t('name.schedule.time')} data-testid="schedule-time" value={time} onChange={(event) => setTime(event.target.value)} />
          </div>
        </div>
        {kind === 'quest' && member && (
          <p className="form__hint" data-testid="schedule-quota">
            {t('say.schedule.quota', { name: member.name, cli: CLI_NAME[member.cli] })}
          </p>
        )}
        <p className="form__hint">{t('say.schedule.closed')}</p>
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="submit" className="button button--primary" data-testid="schedule-save" disabled={busy || !ready}>
            {t('do.schedule.save')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const CALM_MS = 3000;

/** Nobody has typed for a moment: a dialog may come up without taking what is being typed. */
function useCalm(): boolean {
  const [calm, setCalm] = useState(true);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const key = () => {
      setCalm(false);
      clearTimeout(timer);
      timer = setTimeout(() => setCalm(true), CALM_MS);
    };
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      clearTimeout(timer);
    };
  }, []);
  return calm;
}

/** What came round while LUDYN was closed or the computer asleep: listed once when it opens, each with its own "start
 * now". */
export function MissedSchedules({ client, data }: { client: ApiClient; data: LiveData }) {
  const [missed, setMissed] = useState<Schedule[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  // Started after all, and it could not: its row stays and says so.
  const [failed, setFailed] = useState<Schedule[]>([]);
  const calm = useCalm();
  useEffect(() => {
    let gone = false;
    const load = () => void client.missedSchedules().then((read) => !gone && setMissed(read), () => undefined);
    load();
    const off = data.onEvent((event) => (event.topic === 'schedules.changed' ? load() : undefined));
    return () => {
      gone = true;
      off();
    };
  }, [client, data.onEvent, data.connection]);
  const shown = [...missed, ...failed.filter((one) => !missed.some((other) => other.id === one.id))];
  const [up, setUp] = useState(false);
  useEffect(() => {
    if (shown.length === 0) setUp(false);
    else if (calm) setUp(true);
  }, [shown.length, calm]);
  if (shown.length === 0 || !up) return null;
  const close = () => {
    setMissed([]);
    setFailed([]);
    void client.seenMissedSchedules().catch(() => undefined);
  };
  return (
    <Dialog title={t('name.schedule.missed')} onClose={close} testId="missed-schedules">
      {shown.map((one) => (
        <div className="schedules__row" key={one.id} data-testid="missed-schedule">
          <div className="schedules__what">
            <b>{one.title}</b>
            <span>
              {[data.projects.find((project) => project.id === one.projectId)?.name, one.kind === 'command' ? t('name.runSheet.title') : (data.members[one.projectId] ?? []).find((member) => member.id === one.memberId)?.name, t('say.schedule.due', { time: dayAndTime(one.missedAt!) })].filter(Boolean).join(dot())}
              {failed.some((other) => other.id === one.id) && <em data-testid="missed-failed">{`${dot()}${t('state.schedule.problem')}`}</em>}
            </span>
          </div>
          <button
            type="button"
            className="button"
            data-testid="missed-start"
            disabled={failed.some((other) => other.id === one.id)}
            onClick={() =>
              void client.startMissedSchedule(one.id).then(
                (started) => {
                  if (started.lastProblem) setFailed((all) => [...all, one]);
                  setMissed((all) => all.filter((other) => other.id !== one.id));
                },
                (error) => setProblem(failureText(error)),
              )
            }
          >
            {t('do.schedule.startNow')}
          </button>
        </div>
      ))}
      <p className="form__hint">{t('say.schedule.rest')}</p>
      {problem && (
        <p className="form__error" role="alert">
          {problem}
        </p>
      )}
      <div className="form__actions">
        <button type="button" className="button button--primary" data-first="" data-testid="missed-got-it" onClick={close}>
          {t('do.dismiss')}
        </button>
      </div>
    </Dialog>
  );
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Member, Role, Session } from '../shared/api-types.ts';
import { effortWord } from '../shared/usage.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { Icon } from './icons.tsx';
import { jobOf } from './JobTag.tsx';
import { ModelPicker } from './ModelPicker.tsx';
import { useCoversPlay } from './play-cover.ts';
import { failureText } from './ui.tsx';
import { MemberBadges } from './Usage.tsx';

const effortLabel = (value: string): string => {
  if (value === '') return t('name.usage.effortDefault');
  const word = effortWord(value);
  if (!word) return value;
  const said = t(`name.usage.effort.${word}` as MessageKey);
  return word === 'xhigh' || word === 'max' ? t('name.withNote', { main: said, note: value }) : said;
};

interface Props {
  client: ApiClient;
  onEvent: LiveData['onEvent'];
  member: Member;
  role: Role | undefined;
  session: Session | null;
  /** A round is under way (or stands at a question): switching now stops it. */
  midRound: boolean;
  /** A slip (or question) of this member waits for the user: starting the CLI again ends it. */
  slipWaits: boolean;
  /** The note of "carry on" is not in or not read yet: said before switching. */
  guard: string | null;
  starting: boolean;
  /** Ends the running CLI and starts it again in the same conversation when it kept one. */
  onRestart(): Promise<unknown>;
}

/**
 * The model and effort in a member's head are a button (going through ⋯ for this was odd). It opens a card to choose
 * both; nothing changes until one of its buttons is pressed. Each CLI reads them when it starts, so "now" starts it
 * again and "next" only keeps them.
 */
export function ModelPick({ client, onEvent, member, role, session, midRound, slipWaits, guard, starting, onRestart }: Props) {
  const running = session?.state === 'running';
  const [open, setOpen] = useState(false);
  const [chosenModel, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [fast, setFast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const card = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState({ left: 0, top: 0, height: 400 });
  useCoversPlay(open);

  const show = () => {
    setModel(member.model);
    setEffort(member.effort);
    setFast(member.fastMode);
    setError(null);
    setOpen(true);
  };
  const close = (back = true) => {
    setOpen(false);
    if (back) button.current?.focus();
  };

  useLayoutEffect(() => {
    if (!open) return;
    const put = () => {
      const at = button.current?.getBoundingClientRect();
      if (!at) return;
      const width = card.current?.offsetWidth ?? 340;
      // Under the button, moved up over it as far as the whole card needs: the effort's slider is at its end.
      const scroll = card.current?.querySelector('.modelcard__scroll');
      const whole = (scroll?.scrollHeight ?? 0) + (card.current?.querySelector<HTMLElement>('.modelcard__foot')?.offsetHeight ?? 0) + 24;
      const top = Math.max(8, Math.min(at.bottom + 6, window.innerHeight - 12 - whole));
      setPlace({ left: Math.max(8, Math.min(at.left, window.innerWidth - width - 12)), top, height: window.innerHeight - top - 12 });
    };
    put();
    card.current?.querySelector<HTMLElement>('[data-testid="power-effort"]')?.focus({ preventScroll: true });
    window.addEventListener('resize', put);
    return () => window.removeEventListener('resize', put);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => !card.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node) && close(false);
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close();
    };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);

  const model = chosenModel.trim();
  const changed = model !== member.model || effort !== member.effort || fast !== member.fastMode;
  // The settings are not what the last session was started with, running or not (the head still shows what that one
  // reported); one from before that was kept says nothing.
  const startedWith = session?.startedWith ?? null;
  const next = startedWith !== null && (startedWith.model !== member.model || startedWith.effort !== member.effort || startedWith.fastMode !== member.fastMode);
  const cannot = busy || starting;

  /** "Switch now" charges up and goes off, then it is done; at once where nothing moves. */
  const [firing, setFiring] = useState(false);
  const fire = () => {
    if (document.documentElement.dataset.motion === 'off' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return void keep(true);
    setFiring(true);
    window.setTimeout(() => (setFiring(false), void keep(true)), 620);
  };

  const keep = async (now: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (changed) await client.updateMember(member.id, { model, effort, fastMode: fast });
      close();
      if (now) await onRestart();
    } catch (failure) {
      setError(failureText(failure));
    }
    setBusy(false);
  };

  return (
    <>
      <button type="button" ref={button} className="modelpick" data-testid="model-pick" aria-haspopup="dialog" aria-expanded={open} title={t('do.model.change')} onClick={() => (open ? close() : show())}>
        <MemberBadges member={member} />
        <Icon name="action/chevron-down" size={12} className="icon--tail" else={<i className="modelpick__more" aria-hidden="true" />} />
      </button>
      {next && (
        <span className="modelpick__next" data-testid="model-next">
          {t('state.model.next', { model: member.model || t('name.usage.cliDefault'), effort: effortLabel(member.effort) })}
        </span>
      )}
      {open &&
        createPortal(
          <div className="modelcard" ref={card} role="dialog" aria-label={t('do.model.change')} data-testid="model-card" style={{ left: place.left, top: place.top, maxHeight: place.height }}>
            <div className="modelcard__scroll">
              <ModelPicker client={client} onEvent={onEvent} cli={member.cli} model={chosenModel} effort={effort} fast={fast} onModel={setModel} onEffort={setEffort} onFast={setFast} avatar={role?.avatar} name={member.name} job={jobOf(role)} />
            </div>
            <div className="modelcard__foot">
              {running && <p data-testid="model-how">{t(session.continues ? 'say.model.same' : 'say.model.fresh')}</p>}
              {running && (midRound || guard) && (
                <p className="modelcard__warn" data-testid="model-warn">
                  {guard ?? t('say.model.cuts')}
                </p>
              )}
              {running && slipWaits && (
                <p className="modelcard__warn" data-testid="model-slip">
                  {t('say.model.slip')}
                </p>
              )}
              {error && (
                <p className="form__error" role="alert">
                  {error}
                </p>
              )}
              <div className="modelcard__actions">
                {running ? (
                  <>
                    <button type="button" className="button" data-testid="model-later" disabled={cannot || !changed} onClick={() => void keep(false)}>
                      {t('do.model.next')}
                    </button>
                    <button type="button" className="button button--primary" data-testid="model-now" data-firing={firing} disabled={cannot || firing || (!changed && !next)} onClick={fire}>
                      {t('do.model.now')}
                    </button>
                  </>
                ) : (
                  <button type="button" className="button button--primary" data-testid="model-save" disabled={cannot || !changed} onClick={() => void keep(false)}>
                    {t('do.save')}
                  </button>
                )}
              </div>
            </div>
          </div>,
          document.querySelector('.shell') ?? document.body,
        )}
    </>
  );
}

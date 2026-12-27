import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { AssignAdvice, Member, Project } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { Cast } from './Cast.tsx';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import './assign-advice.css';

// "Suggested: …" and "Check first" in the four dialogs that open a quest. It only suggests: when the advice does not
// come, the quest goes out as it would without it.

/** How long after the last key the suggestion is worked out. */
const PAUSE_MS = 400;
/** How long sending waits for the advice before it goes without. */
const WAIT_MS = 1_500;
/** New buttons take no click at first: the second half of a double click must not land on them. */
const IGNORE_MS = 600;

interface Options {
  client: ApiClient;
  data: LiveData;
  project: Project | undefined;
  members: Member[];
  memberId: string;
  title: string;
  text: string;
  /** Into the member's drawer: nothing is given yet, so it suggests and does not stop. */
  toDrawer?: boolean;
  onMember(member: Member): void;
}

export interface Advising {
  advice: AssignAdvice | null;
  /** The reminder is up: the dialog hides its own send button. */
  stopped: boolean;
  checking: boolean;
  /** Goes on the dialog's send button: the keyboard returns there after the member changed. */
  sendButton: RefObject<HTMLButtonElement | null>;
  /** Sends, or puts the reminder up instead. `send` gets what to pass on as scopeConfirmed. */
  check(send: (scopeConfirmed: boolean) => unknown): Promise<void>;
  anyway(send: (scopeConfirmed: boolean) => unknown): void;
  giveTo(memberId: string): void;
  invite(): void;
  /** The role the cast screen is open for; the dialog behind it must not close on Esc meanwhile. */
  inviting: string | null;
  invited(member: Member | null): void;
  client: ApiClient;
  data: LiveData;
  project: Project | undefined;
}

export function useAssignAdvice({ client, data, project, members, memberId, title, text, toDrawer = false, onMember }: Options): Advising {
  const [found, setFound] = useState<{ key: string; advice: AssignAdvice | null } | null>(null);
  const [stoppedAt, setStoppedAt] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [inviting, setInviting] = useState<string | null>(null);
  const sendButton = useRef<HTMLButtonElement>(null);
  const busy = useRef(false);
  const changedAt = useRef(-Infinity);
  const focusSend = useRef(false);
  const projectId = project?.id;
  const blank = title.trim() === '' && text.trim() === '';
  const key = JSON.stringify([projectId, memberId, title, text]);

  const ask = useCallback(async (): Promise<AssignAdvice | null> => {
    if (blank || !projectId || memberId === '') return null;
    return (await client.assignAdvice(projectId, { memberId, title, text })).advice;
  }, [client, projectId, memberId, title, text, blank]);

  useEffect(() => {
    let gone = false;
    const timer = setTimeout(() => ask().then((advice) => !gone && setFound({ key, advice }), () => !gone && setFound({ key, advice: null })), PAUSE_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [ask, key]);

  // While the words change, the line stays as it was until the new answer comes; for another member it goes at once.
  const sameMember = found !== null && (JSON.parse(found.key) as string[])[1] === memberId;
  const advice = sameMember && !blank ? found.advice : null;
  const stopped = stoppedAt === key && !toDrawer && advice?.remind === true;

  useEffect(() => {
    if (!focusSend.current || stopped || inviting !== null) return;
    focusSend.current = false;
    sendButton.current?.focus();
  });

  const tooSoon = () => performance.now() - changedAt.current < IGNORE_MS;
  const move = (member: Member) => {
    changedAt.current = performance.now();
    focusSend.current = true;
    setStoppedAt(null);
    onMember(member);
  };

  return {
    advice,
    stopped,
    checking,
    sendButton,
    client,
    data,
    project,
    inviting,
    async check(send) {
      if (busy.current || tooSoon()) return;
      busy.current = true;
      setChecking(true);
      try {
        const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), WAIT_MS));
        const now = toDrawer ? null : await Promise.race([ask().catch(() => null), late]);
        if (now?.remind) {
          changedAt.current = performance.now();
          setFound({ key, advice: now });
          setStoppedAt(key);
        } else await send(false);
      } finally {
        busy.current = false;
        setChecking(false);
      }
    },
    anyway(send) {
      if (busy.current || tooSoon()) return;
      busy.current = true;
      setChecking(true);
      void Promise.resolve(send(true)).finally(() => {
        busy.current = false;
        setChecking(false);
      });
    },
    giveTo(id) {
      const member = members.find((one) => one.id === id);
      if (member && !tooSoon()) move(member);
    },
    invite() {
      if (advice && !tooSoon()) setInviting(advice.target.id);
    },
    invited(member) {
      setInviting(null);
      focusSend.current = true;
      if (member) move(member);
    },
  };
}

const quoted = (words: string[]) => (words.length > 1 ? t('say.advice.words2', { a: words[0]!, b: words[1]! }) : t('say.advice.words1', { a: words[0] ?? '' }));

/** "Give it to {name}", one for each who could take it; nobody on the team: "Invite {role}". Nothing for a service. */
function Others({ advising, first }: { advising: Advising; first?: RefObject<HTMLButtonElement | null> }) {
  const { advice } = advising;
  if (!advice || advice.target.kind === 'service') return null;
  const look = `button${first ? ' button--primary' : ' button--small'}`;
  if (advice.people.length === 0) {
    return (
      <button type="button" className={look} data-testid={first ? 'advice-remind-invite' : 'advice-invite'} ref={first} onClick={() => advising.invite()}>
        {t('do.advice.invite', { role: advice.target.title })}
      </button>
    );
  }
  return (
    <>
      {advice.people.map((person, place) => (
        <button key={person.id} type="button" className={place === 0 ? look : first ? 'button' : 'button button--small'} data-testid={first ? 'advice-remind-give' : 'advice-give'} data-member={person.id} ref={place === 0 ? first : undefined} onClick={() => advising.giveTo(person.id)}>
          {t('do.advice.giveTo', { name: person.name })}
        </button>
      ))}
    </>
  );
}

/** The suggestion, under whom the quest goes to. Its line is kept free, so that nothing below it moves when it comes. */
export function AdviceLine({ advising }: { advising: Advising }) {
  const { advice, stopped } = advising;
  const line = () => {
    if (!advice) return null;
    const words = quoted(advice.words);
    if (advice.chosen.fits) return t('say.advice.fits', { name: advice.chosen.name, role: advice.chosen.role, words });
    const only = advice.people.length === 1 ? advice.people[0]! : null;
    if (only) return t('say.advice.person', { name: only.name, role: only.role, words });
    const role = t('say.advice.role', { role: advice.target.title, words });
    return advice.people.length === 0 && advice.target.kind === 'role' ? `${role} ${t('say.advice.nobody', { role: advice.target.title })}` : role;
  };
  return (
    <div className="advice" data-testid="advice-line" data-target={advice?.target.id ?? ''} aria-live="polite">
      {advice && !stopped && (
        <>
          <span className="advice__text">{line()}</span>
          {!advice.chosen.fits && <Others advising={advising} />}
        </>
      )}
    </div>
  );
}

/** Once, before a quest goes to somebody whose work it plainly is not. Above the dialog's own buttons. */
export function AdviceReminder({ advising, send }: { advising: Advising; send(scopeConfirmed: boolean): unknown }) {
  const { advice, stopped } = advising;
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (stopped) first.current?.focus();
  }, [stopped]);
  if (!stopped || !advice) return null;
  const { name, role } = advice.chosen;
  return (
    <div className="advice__stop" data-testid="advice-remind">
      <div role="alert">
        <p>{t('say.advice.check', { role: advice.target.title, words: quoted(advice.words), name, chosenRole: role })}</p>
        <p>{t('say.advice.after', { name })}</p>
      </div>
      <div className="advice__buttons">
        <Others advising={advising} first={first} />
        <button type="button" className="button" data-testid="advice-anyway" disabled={advising.checking} onClick={() => advising.anyway(send)}>
          {t('do.advice.anyway', { name })}
        </button>
      </div>
    </div>
  );
}

/** The cast screen at the role nobody has yet. Beside the dialog, not inside it: a form cannot hold another one. */
export function AdviceCast({ advising }: { advising: Advising }) {
  if (advising.inviting === null || !advising.project) return null;
  return <Cast client={advising.client} data={advising.data} project={advising.project} startWith={advising.inviting} onInvited={(member) => advising.invited(member)} onClose={() => advising.invited(null)} />;
}

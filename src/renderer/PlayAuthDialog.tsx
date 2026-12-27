import { useEffect, useState } from 'react';
import { t } from './i18n.ts';
import { Dialog } from './ui.tsx';

// A page in the play window asks for a user name and password with HTTP authentication while the boss is the one
// using it. What the boss types goes to main for that one request and is dropped: nothing here keeps it after the
// dialog closes, nothing is filled in next time.

interface Question {
  requestId: string;
  tabId: string;
  site: string;
}

export function PlayAuthDialog() {
  const [questions, setQuestions] = useState<Question[]>([]);
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  useEffect(
    () =>
      window.ludynShell.onPlayEvent((event) => {
        if (event.kind === 'auth') setQuestions((list) => [...list, { requestId: event.requestId, tabId: event.tabId, site: event.site }]);
        else if (event.kind === 'auth-gone') setQuestions((list) => list.filter((one) => one.requestId !== event.requestId));
      }),
    [],
  );
  const question = questions[0];
  // A new question starts empty: nothing typed for an earlier one is carried over.
  useEffect(() => {
    setUser('');
    setPassword('');
  }, [question?.requestId]);
  if (!question) return null;
  const answer = (given: { user: string; password: string } | null) => {
    void window.ludynShell.playAnswerAuth(question.requestId, given);
    setUser('');
    setPassword('');
    setQuestions((list) => list.filter((one) => one.requestId !== question.requestId));
  };
  return (
    <Dialog title={t('name.play.auth.title', { site: question.site })} onClose={() => answer(null)} testId="play-auth">
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          answer({ user, password });
        }}
      >
        <p className="form__hint">{t('say.play.auth.about')}</p>
        <label className="form__field">
          <span>{t('name.play.auth.user')}</span>
          <input className="input" data-testid="play-auth-user" autoComplete="off" spellCheck={false} value={user} onChange={(event) => setUser(event.target.value)} />
        </label>
        <label className="form__field">
          <span>{t('name.play.auth.password')}</span>
          <input className="input" data-testid="play-auth-password" type="password" autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} />
        </label>
        <div className="form__actions">
          <button type="button" className="button" data-testid="play-auth-cancel" onClick={() => answer(null)}>
            {t('do.cancel')}
          </button>
          <button type="submit" className="button button--primary" data-testid="play-auth-sign-in">
            {t('do.play.auth.signIn')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

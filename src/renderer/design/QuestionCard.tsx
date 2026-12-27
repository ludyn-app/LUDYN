import { useEffect, useState } from 'react';
import { ApiCallError, type ApiClient } from '../api.ts';
import { t, type MessageKey } from '../i18n.ts';
import { RunBy } from '../numbers/ChapterGoals.tsx';

// One question card in the design doc page's right column. Nothing is picked beforehand and no option carries a mark;
// the member's view is a line under the options. 還沒想好 and 這題不用問 stay pressed and can be pressed again to take them
// back; a marked card folds to its number, kind, mark, question and the two buttons, keeping the answer it had. Every
// answer is sent to core as it is given; nothing waits for a save.

export interface Card {
  id: string;
  roundId: string | null;
  kind: string;
  quote: string;
  otherQuote: { chapter: string; quote: string } | null;
  playerMoment: string;
  question: string;
  answerType: 'choice' | 'number' | 'yes_no' | 'free' | string;
  options: Array<{ answer: string; forThePlayer: string }>;
  view: string;
  math: { target?: string; formula?: string; simulation?: { command: string; result: string; files: string[]; run?: string } } | null;
  askedBy: string;
  askedByName: string;
  state: 'open' | 'left_open' | 'answered' | 'skipped' | string;
  answer: string | null;
  reason: string | null;
}

/** Options shown before "還有 N 個" (the limit). */
const OPTIONS_SHOWN = 5;
/** An own answer is sent this long after the last key. */
const SEND_AFTER_MS = 700;

const KIND_KEY: Record<string, MessageKey> = {
  unclear: 'name.design.kind.unclear',
  missing: 'name.design.kind.missing',
  conflict: 'name.design.kind.conflict',
  built_differently: 'name.design.kind.built_differently',
  user: 'name.design.kind.user',
};

export function QuestionCard({ client, card, number, onChanged, onQuote, onTarget, onOpenRun }: { onOpenRun?: (runId: string) => void; client: ApiClient; card: Card; number: number; onChanged: () => void; onQuote: (quote: string) => void; onTarget: (target: string) => Promise<void> }) {
  const options = card.options.map((option) => option.answer);
  const optionPicked = card.state === 'answered' && card.answer !== null && options.includes(card.answer) ? card.answer : null;
  // The own line keeps its words when an option is picked; it does not count then, and clicking it switches back.
  const [own, setOwn] = useState(card.state === 'answered' && card.answer !== null && !options.includes(card.answer) ? card.answer : '');
  const [ownCounts, setOwnCounts] = useState(card.state === 'answered' && card.answer !== null && !options.includes(card.answer));
  const [allOptions, setAllOptions] = useState(false);
  const [mathOpen, setMathOpen] = useState(false);
  const [reason, setReason] = useState(card.reason ?? '');
  const [offer, setOffer] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [timer, setTimer] = useState<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer) clearTimeout(timer);
  }, [timer]);

  const marked = card.state === 'left_open' ? 'open' : card.state === 'skipped' ? 'skip' : null;
  const send = async (body: Record<string, unknown>) => {
    setFailure(null);
    try {
      const result = await client.answerDesignQuestion(card.id, body);
      if (result && typeof result.offerTarget === 'string') setOffer(result.offerTarget);
      onChanged();
    } catch (error) {
      setFailure(error instanceof ApiCallError ? error.message : String(error));
    }
  };
  const pickOption = (answer: string) => {
    setOwnCounts(false);
    void send(optionPicked === answer ? { open: true } : { answer });
  };
  const typeOwn = (value: string) => {
    setOwn(value);
    setOwnCounts(true);
    if (timer) clearTimeout(timer);
    setTimer(setTimeout(() => void send(value.trim() === '' ? { open: true } : { answer: value }), SEND_AFTER_MS));
  };
  const backToOwn = () => {
    if (ownCounts || own.trim() === '') return;
    setOwnCounts(true);
    void send({ answer: own });
  };
  // Pressing a mark again takes it back; the answer kept under it comes back.
  const toggleMark = (which: 'open' | 'skip') => {
    if (marked === which) {
      const kept = ownCounts && own.trim() !== '' ? own : null;
      void send(kept !== null ? { answer: kept } : { open: true });
    } else void send(which === 'open' ? { leftOpen: true } : { skip: true, ...(reason.trim() !== '' ? { reason: reason.trim() } : {}) });
  };

  const shownOptions = allOptions ? card.options : card.options.slice(0, OPTIONS_SHOWN);
  const quotes = [card.quote, ...(card.otherQuote ? [card.otherQuote.quote] : [])].filter((quote) => quote !== '');
  return (
    <div className="dq" data-testid="design-card" data-card={card.id} data-state={card.state} data-folded={marked !== null}>
      <div className="dq__row">
        <span className="dqn">{number}</span>
        <span className="dchip">{t(KIND_KEY[card.kind] ?? 'name.design.kind.unclear')}</span>
        {marked === 'open' && (
          <span className="dchip" data-s="questions_open">
            {t('do.intake.leaveOpen')}
          </span>
        )}
        {marked === 'skip' && (
          <span className="dchip" data-s="draft">
            {t('do.design.skip')}
          </span>
        )}
      </div>
      {marked === null && card.playerMoment !== '' && <div className="dsay">{t('say.design.moment', { moment: card.playerMoment })}</div>}
      <div className="dq__ask" data-testid="design-card-question">
        {card.question}
      </div>
      {marked === null && (
        <>
          {quotes.map((quote, index) => (
            <button key={index} type="button" className="dq__quote" data-testid="design-card-quote" onClick={() => onQuote(quote)}>
              {quote}
            </button>
          ))}
          {card.answerType === 'choice' && (
            <>
              {shownOptions.map((option) => (
                <button key={option.answer} type="button" className="dq__opt" aria-pressed={!ownCounts && optionPicked === option.answer} data-testid="design-card-option" onClick={() => pickOption(option.answer)}>
                  <span>
                    {option.answer}
                    <small>{option.forThePlayer}</small>
                  </span>
                </button>
              ))}
              {!allOptions && card.options.length > OPTIONS_SHOWN && (
                <button type="button" className="dbtn" data-testid="design-card-more-options" onClick={() => setAllOptions(true)}>
                  {t('do.intake.moreOptions', { count: card.options.length - OPTIONS_SHOWN })}
                </button>
              )}
              <textarea
                className="dfield"
                rows={3}
                data-testid="design-card-own"
                data-counts={ownCounts || own === ''}
                placeholder={t('name.intake.ownAnswer')}
                aria-label={t('name.intake.ownAnswer')}
                maxLength={2000}
                value={own}
                onChange={(event) => typeOwn(event.target.value)}
                onClick={backToOwn}
                onFocus={backToOwn}
              />
              {!ownCounts && own !== '' && <div className="dsay">{t('say.design.ownNotCounting')}</div>}
            </>
          )}
          {card.answerType === 'yes_no' && (
            <div className="dq__row">
              {[t('name.intake.yes'), t('name.intake.no')].map((answer) => (
                <button key={answer} type="button" className="dq__opt dq__opt--half" aria-pressed={card.state === 'answered' && card.answer === answer} data-testid="design-card-option" onClick={() => void send(card.state === 'answered' && card.answer === answer ? { open: true } : { answer })}>
                  <span>{answer}</span>
                </button>
              ))}
            </div>
          )}
          {card.answerType === 'number' && <input className="dfield" data-testid="design-card-own" type="number" aria-label={card.question} value={own} onChange={(event) => typeOwn(event.target.value)} />}
          {card.answerType === 'free' && <textarea className="dfield" rows={3} data-testid="design-card-own" aria-label={card.question} maxLength={2000} value={own} onChange={(event) => typeOwn(event.target.value)} />}
          {card.view !== '' && <div className="dsay">{t('say.design.view', { name: card.askedByName, view: card.view })}</div>}
          {card.math && (
            <div className="dq__math">
              <button type="button" className="dq__mathbar" aria-expanded={mathOpen} data-testid="design-card-math" onClick={() => setMathOpen(!mathOpen)}>
                {mathOpen ? '▾' : '▸'} {t('name.design.math')}
              </button>
              {mathOpen && (
                <div className="dq__mathbody">
                  <p className="dsay">{t('say.design.mathOnlyAttached')}</p>
                  {card.math.target && <p>{t('say.design.mathTarget', { target: card.math.target })}</p>}
                  {card.math.formula && (
                    <>
                      <b>{t('name.design.formula')}</b>
                      <pre>{card.math.formula}</pre>
                    </>
                  )}
                  {card.math.simulation && (
                    <>
                      <RunBy run={card.math.simulation.run} onOpen={onOpenRun} />
                      <b>{t('name.design.howRun')}</b>
                      <pre>{card.math.simulation.command}</pre>
                      <b>{t('name.design.result')}</b>
                      <pre>{card.math.simulation.result}</pre>
                      {card.math.simulation.files.length > 0 && (
                        <>
                          <b>{t('name.design.files')}</b>
                          <pre>{card.math.simulation.files.join('\n')}</pre>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
          {offer !== null && (
            <div className="dq__offer" data-testid="design-card-offer">
              <span>{t('say.design.offerTarget')}</span>
              <div className="dq__row">
                <button type="button" className="dbtn" data-testid="design-card-write-target" onClick={() => void onTarget(offer).then(() => setOffer(null))}>
                  {t('do.design.writeIt')}
                </button>
                <button type="button" className="dbtn" onClick={() => setOffer(null)}>
                  {t('do.design.notNow')}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {marked === 'skip' && (
        <input
          className="dfield"
          data-testid="design-card-reason"
          placeholder={t('name.design.reasonOptional')}
          aria-label={t('name.design.reasonOptional')}
          maxLength={500}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          onBlur={() => reason.trim() !== (card.reason ?? '') && void send({ skip: true, ...(reason.trim() !== '' ? { reason: reason.trim() } : {}) })}
        />
      )}
      {failure && <div className="dsay dq__fail">{failure}</div>}
      {card.kind !== 'built_differently' && (
        <div className="dq__row">
          <button type="button" className="dbtn" aria-pressed={marked === 'open'} data-testid="design-card-left-open" onClick={() => toggleMark('open')}>
            {t('do.intake.leaveOpen')}
          </button>
          <button type="button" className="dbtn" aria-pressed={marked === 'skip'} data-testid="design-card-skip" onClick={() => toggleMark('skip')}>
            {t('do.design.skip')}
          </button>
        </div>
      )}
    </div>
  );
}

/** What counts toward sending a round's answers: answered or skipped; 還沒想好 and untouched do not. */
export const countsForSending = (card: Pick<Card, 'state'>) => card.state === 'answered' || card.state === 'skipped';

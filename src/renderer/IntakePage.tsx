import { useEffect, useState } from 'react';
import { CLI_IDS, type CliId, type Project } from '../shared/api-types.ts';
import type { BenchPile, IntakeSplit } from '../shared/bench.ts';
import { INTAKE_KINDS, type IntakeKind, type IntakeQuestion, type IntakeSuggestions, type IntakeTag } from '../shared/intake.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { failureText } from './ui.tsx';
import { usePanelColumn } from './PanelColumn.tsx';
import './panels-pages.css';

// Brain dump (一口氣說): the text on the left, every point coloured by the item it belongs to; the items on the right,
// each with a place to go. A side seat may split it instead: its stickers and suggestions are dashed until the user
// applies them, its questions can be answered or left open. Nothing is written until "put away".

interface Props {
  client: ApiClient;
  data: LiveData;
  project: Project;
  piles: BenchPile[];
  onClose(): void;
}

type Sticky = 'open' | 'applied' | 'dismissed';
interface Answer {
  value: string;
  open: boolean;
}
interface Item {
  title: string;
  body: string;
  sentences: number[];
  openQuestions: string[];
  destination: string;
  /** The kind sticker; null when torn off (only a sticker). */
  kind: IntakeKind | null;
  tags: IntakeTag[];
  questions: IntakeQuestion[];
  answers: Answer[];
  suggestions: IntakeSuggestions;
  sticky: { kind: Sticky; pile: Sticky; alike: Sticky; conflict: Sticky; tags: Sticky[] };
  badSentences: boolean;
}

const TONES = 8;
/** Five options are shown; the rest fold under "N more". */
const OPTIONS_SHOWN = 5;

export function IntakePage({ client, data, project, piles, onClose }: Props) {
  // The two columns, half and half by default, resizable (resizable panels, batch 2).
  const panelCol = usePanelColumn({ page: 'bench', panel: 'intake.left', side: 'left', name: t('name.panel.intakeLeft'), fillMin: 280, gap: 12, defaultWidth: (inner) => inner / 2 });
  const [text, setText] = useState('');
  const [split, setSplit] = useState<IntakeSplit | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [background, setBackground] = useState<number[]>([]);
  const [chosen, setChosen] = useState<number | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<Array<{ item: number; kind: string; mergedInto?: string }> | null>(null);
  const installed = CLI_IDS.filter((one) => data.clis.find((item) => item.id === one)?.available);
  const [cli, setCli] = useState<CliId>(installed[0] ?? 'claude-code');
  const [runId, setRunId] = useState<string | null>(null);
  const members = data.members[project.id] ?? [];
  const firstPile = piles[0] ? `pile:${piles[0].id}` : 'discard';

  const show = (result: IntakeSplit) => {
    setSplit(result);
    setItems(
      result.items.map((item) => ({
        title: item.title,
        body: item.body,
        sentences: item.sentences,
        openQuestions: [],
        destination: firstPile,
        kind: item.kind,
        tags: item.tags,
        questions: item.questions,
        answers: item.questions.map(() => ({ value: '', open: false })),
        suggestions: item.suggestions,
        sticky: { kind: 'open', pile: 'open', alike: 'open', conflict: 'open', tags: item.suggestions.tags.map(() => 'open') },
        badSentences: item.badSentences,
      })),
    );
    setBackground([]);
    setDone(null);
  };

  const splitUp = async () => {
    setProblem(null);
    try {
      show(await client.splitIntake(project.id, text));
    } catch (error) {
      setProblem(failureText(error));
    }
  };

  const splitBySeat = async () => {
    setProblem(null);
    try {
      setRunId((await client.startIntakeSeat(project.id, text, cli)).id);
    } catch (error) {
      setProblem(failureText(error));
    }
  };

  // Follow the side seat's split: by its event, and by asking now and then in case an event was missed.
  useEffect(() => {
    if (!runId) return;
    let ended = false;
    const look = async () => {
      if (ended) return;
      const run = await client.intakeRun(runId).catch(() => null);
      if (!run || ended || run.state === 'running' || !run.result) return;
      ended = true;
      setRunId(null);
      show(run.result);
    };
    const stop = data.onEvent((event) => {
      if (event.topic === 'intake.changed' && event.id === runId) void look();
    });
    const timer = setInterval(() => void look(), 1500);
    return () => {
      ended = true;
      stop();
      clearInterval(timer);
    };
    // show only sets state, so it is left out of the dependencies.
  }, [runId, client, data.onEvent]);

  if (done) {
    return (
      <main className="page intake" data-testid="intake">
        <h2>{t('name.intake')}</h2>
        <p data-testid="intake-done">{t('say.intake.done', { count: done.length })}</p>
        <ul>
          {done.map((result) => (
            <li key={result.item}>
              {items[result.item]?.title} → {t(`name.intake.dest.${result.kind}` as never)}
              {result.mergedInto ? `（${t('say.intake.merged')}）` : ''}
            </li>
          ))}
        </ul>
        <button className="button button--primary" data-testid="intake-back" onClick={onClose}>
          {t('do.intake.back')}
        </button>
      </main>
    );
  }

  if (!split) {
    return (
      <main className="page intake" data-testid="intake">
        <header className="board__head">
          <h2>{t('name.intake')}</h2>
          <button className="button button--quiet" data-testid="intake-cancel" onClick={onClose}>
            {t('do.cancel')}
          </button>
        </header>
        <p className="board__small">{t('say.intake.about')}</p>
        <textarea className="input intake__text" data-testid="intake-text" rows={14} maxLength={20000} value={text} disabled={runId !== null} onChange={(event) => setText(event.target.value)} />
        <p className="board__small">
          {[...text].length} / 20000 · {t('say.intake.noAi')}
        </p>
        {problem && <p className="board__problem">{problem}</p>}
        {runId ? (
          <div className="board__row" data-testid="intake-running" role="status">
            <span>{t('say.intake.running')}</span>
            <button className="button button--quiet" data-testid="intake-stop" onClick={() => void client.stopIntakeRun(runId).catch((error) => setProblem(failureText(error)))}>
              {t('do.intake.stop')}
            </button>
          </div>
        ) : (
          <div className="intake__start">
            <button className="button button--primary" data-testid="intake-split" disabled={text.trim() === ''} onClick={() => void splitUp()}>
              {t('do.intake.split')}
            </button>
            {installed.length > 0 && (
              <div className="intake__seat">
                <label className="board__row">
                  <span className="board__small">{t('name.intake.cli')}</span>
                  <select className="input" data-testid="intake-cli" value={cli} onChange={(event) => setCli(event.target.value as CliId)}>
                    {installed.map((one) => (
                      <option key={one} value={one}>
                        {data.clis.find((item) => item.id === one)?.displayName ?? one}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="board__small">{t('say.intake.estimate', { cli: data.clis.find((item) => item.id === cli)?.displayName ?? cli })}</p>
                <button className="button" data-testid="intake-split-seat" disabled={text.trim() === ''} onClick={() => void splitBySeat()}>
                  {t('do.intake.splitSeat')}
                </button>
              </div>
            )}
          </div>
        )}
      </main>
    );
  }

  const owner = (sentence: number) => items.findIndex((item) => item.sentences.includes(sentence));
  const placedCount = split.sentences.filter((_, index) => owner(index) >= 0 || background.includes(index)).length;
  const coverage = Math.round((placedCount / split.sentences.length) * 100);
  const assign = (sentence: number, to: number | 'background') => {
    const next = items.map((item) => ({ ...item, sentences: item.sentences.filter((index) => index !== sentence) }));
    if (to !== 'background') next[to] = { ...next[to]!, sentences: [...next[to]!.sentences, sentence].sort((a, b) => a - b), badSentences: false };
    setItems(next);
    setBackground(to === 'background' ? [...new Set([...background, sentence])] : background.filter((index) => index !== sentence));
  };
  const setItem = (index: number, change: Partial<Item>) => setItems(items.map((item, at) => (at === index ? { ...item, ...change } : item)));
  const setSticky = (index: number, which: 'kind' | 'pile' | 'alike' | 'conflict', state: Sticky) => {
    const item = items[index]!;
    const change: Partial<Item> = { sticky: { ...item.sticky, [which]: state } };
    if (state === 'applied' && which === 'kind' && item.suggestions.kind) change.kind = item.suggestions.kind.kind;
    if (state === 'applied' && which === 'pile' && item.suggestions.pile) {
      change.destination = item.suggestions.pile.pileId ? `pile:${item.suggestions.pile.pileId}` : `new-pile:${item.suggestions.pile.name}`;
    }
    setItem(index, change);
  };
  const setTagSticky = (index: number, tag: number, state: Sticky) => {
    const item = items[index]!;
    setItem(index, { sticky: { ...item.sticky, tags: item.sticky.tags.map((one, at) => (at === tag ? state : one)) } });
  };
  const setAnswer = (index: number, question: number, change: Partial<Answer>) => {
    const item = items[index]!;
    setItem(index, { answers: item.answers.map((answer, at) => (at === question ? { ...answer, ...change } : answer)) });
  };
  const destination = (value: string) => {
    const [kind, ...rest] = value.split(':');
    const id = rest.join(':');
    if (kind === 'pile') return { kind, pileId: id };
    if (kind === 'new-pile') return { kind, name: id };
    if (kind === 'drawer' || kind === 'quest') return { kind, memberId: id };
    return { kind };
  };
  const putAway = async () => {
    setProblem(null);
    try {
      // An item whose points all went elsewhere (or to background) is gone, not put away empty.
      const kept = items.filter((item) => item.sentences.length > 0);
      const result = await client.putAwayIntake(project.id, {
        text: split.text,
        background,
        items: kept.map((item) => ({
          title: item.title,
          body: item.body,
          sentences: item.sentences,
          openQuestions: item.openQuestions,
          destination: destination(item.destination),
          kind: item.kind,
          tags: [...item.tags, ...item.suggestions.tags.filter((_, at) => item.sticky.tags[at] === 'applied')],
          // Unanswered counts as left open: kept on the scrap as it was asked.
          answers: item.questions.map((question, at) => ({ question: question.text, why: question.why, answer: item.answers[at]!.open || item.answers[at]!.value.trim() === '' ? null : item.answers[at]!.value.trim() })),
          alikeScrapId: item.sticky.alike === 'applied' && item.suggestions.alike && item.destination.startsWith('pile:') ? item.suggestions.alike.scrapId : null,
          conflict: item.sticky.conflict === 'applied' && item.suggestions.conflict ? { entryId: item.suggestions.conflict.entryId, title: item.suggestions.conflict.title } : null,
        })),
      });
      setItems(kept);
      setDone(result.results);
    } catch (error) {
      setProblem(failureText(error));
    }
  };

  const fellBack = split.fellBack;
  const fellBackText = !fellBack
    ? null
    : fellBack === 'stopped' || fellBack === 'touched-project'
      ? t(`say.intake.fellBack.${fellBack}` as never)
      : t('say.intake.fellBack.failed', { reason: fellBack.replace(/^failed: /, '').slice(0, 120) });

  return (
    <main className="page intake" data-testid="intake" data-mode={split.mode}>
      <header className="board__head">
        <h2>{t('name.intake')}</h2>
        <span className="board__chip" data-testid="intake-coverage">
          {t('say.intake.coverage', { percent: coverage })}
        </span>
        <button className="button button--quiet" onClick={() => setSplit(null)}>
          {t('do.intake.edit')}
        </button>
        <button className="button button--quiet" data-testid="intake-cancel" onClick={onClose}>
          {t('do.cancel')}
        </button>
      </header>
      {problem && (
        <p className="board__problem" role="alert" data-testid="intake-problem">
          {problem}
        </p>
      )}
      {fellBackText && (
        <p className="notice" data-kind="info" data-testid="intake-fell-back" role="status">
          {fellBackText}
        </p>
      )}
      {split.notes.some((note) => note.startsWith('question-dropped:')) && <p className="board__small">{t('say.intake.notes.dropped')}</p>}
      <div className="intake__columns" ref={panelCol.ref} style={panelCol.style} data-panelcol="">
        {panelCol.splitter}
        <section className="board__section intake__source" data-testid="intake-source">
          <h3>{t('name.intake.source')}</h3>
          <p className="intake__sentences">
            {split.sentences.map((sentence, index) => {
              const at = owner(index);
              const tone = at >= 0 ? `intake__tone-${at % TONES}` : background.includes(index) ? 'intake__background' : 'intake__unplaced';
              return (
                <button
                  key={index}
                  className={`intake__sentence ${tone}${chosen === index ? ' intake__chosen' : ''}${focus !== null && at === focus ? ' intake__focus' : ''}`}
                  data-testid="intake-sentence"
                  data-placed={at >= 0 ? 'item' : background.includes(index) ? 'background' : 'none'}
                  data-index={index}
                  title={at < 0 && !background.includes(index) ? t('say.intake.notPlaced') : undefined}
                  onClick={() => setChosen(chosen === index ? null : index)}
                >
                  {split.text.slice(sentence.start, sentence.end)}
                </button>
              );
            })}
          </p>
          {chosen !== null && (
            <div className="board__row" data-testid="intake-sentence-tools">
              <span className="board__small">{t('say.intake.moveSentence')}</span>
              <select className="input" data-testid="intake-assign" value={owner(chosen) >= 0 ? String(owner(chosen)) : ''} onChange={(event) => event.target.value !== '' && assign(chosen, Number(event.target.value))}>
                <option value="" />
                {items.map((item, index) => (
                  <option key={index} value={index}>
                    {index + 1}. {item.title.slice(0, 30)}
                  </option>
                ))}
              </select>
              <button className="button button--quiet" data-testid="intake-background" onClick={() => assign(chosen, 'background')}>
                {t('do.intake.background')}
              </button>
            </div>
          )}
          {placedCount < split.sentences.length && (
            <button
              className="button button--quiet"
              data-testid="intake-rest-background"
              onClick={() => setBackground([...new Set([...background, ...split.sentences.map((_, index) => index).filter((index) => owner(index) < 0)])])}
            >
              {t('do.intake.restBackground')}
            </button>
          )}
        </section>
        <section className="intake__items" data-testid="intake-items">
          {items.map((item, index) =>
            item.sentences.length === 0 && !item.badSentences ? null : (
              <article
                key={index}
                className={`board__version intake__item intake__edge-${index % TONES}${item.badSentences ? ' intake__item--bad' : ''}`}
                data-testid="intake-item"
                data-bad={item.badSentences}
                onMouseEnter={() => setFocus(index)}
                onMouseLeave={() => setFocus(null)}
              >
                <span className="board__row">
                  <strong>{index + 1}.</strong>
                  <input className="input board__grow" data-testid="intake-item-title" value={item.title} maxLength={120} onChange={(event) => setItem(index, { title: event.target.value })} />
                </span>
                <textarea className="input" data-testid="intake-item-body" rows={2} value={item.body} onChange={(event) => setItem(index, { body: event.target.value })} />
                {item.badSentences ? (
                  <p className="board__problem" data-testid="intake-bad">
                    {t('say.intake.badSentences')}
                  </p>
                ) : (
                  <p className="board__small">{t('say.intake.sentences', { list: item.sentences.map((sentence) => sentence + 1).join(', ') })}</p>
                )}
                <Stickers item={item} onKind={(kind) => setItem(index, { kind })} onRemoveTag={(tag) => setItem(index, { tags: item.tags.filter((_, at) => at !== tag) })} />
                <Suggestions item={item} piles={piles} onSticky={(which, state) => setSticky(index, which, state)} onTagSticky={(tag, state) => setTagSticky(index, tag, state)} />
                {item.questions.map((question, at) => (
                  <Question key={at} question={question} answer={item.answers[at]!} onChange={(change) => setAnswer(index, at, change)} />
                ))}
                <select className="input" data-testid="intake-destination" value={item.destination} onChange={(event) => setItem(index, { destination: event.target.value })}>
                  {piles.map((pile) => (
                    <option key={pile.id} value={`pile:${pile.id}`}>
                      {t('name.intake.toPile', { name: pile.name })}
                    </option>
                  ))}
                  {item.destination.startsWith('new-pile:') && <option value={item.destination}>{t('say.intake.suggest.newPile', { name: item.destination.slice('new-pile:'.length) })}</option>}
                  {members.map((member) => (
                    <option key={`d${member.id}`} value={`drawer:${member.id}`}>
                      {t('name.intake.toDrawer', { name: member.name })}
                    </option>
                  ))}
                  {members.map((member) => (
                    <option key={`q${member.id}`} value={`quest:${member.id}`}>
                      {t('name.intake.toQuest', { name: member.name })}
                    </option>
                  ))}
                  <option value="common-ground">{t('name.intake.toCommonGround')}</option>
                  <option value="discard">{t('name.intake.discard')}</option>
                </select>
              </article>
            ),
          )}
          {piles.length === 0 && <p className="board__note">{t('say.intake.noPiles')}</p>}
          <button className="button button--primary" data-testid="intake-put-away" disabled={placedCount < split.sentences.length} onClick={() => void putAway()}>
            {t('do.intake.putAway')}
          </button>
          {placedCount < split.sentences.length && <p className="board__small">{t('say.intake.stillGrey')}</p>}
        </section>
      </div>
    </main>
  );
}

/** The kind sticker (change it or tear it off) and the tags the rules found. */
function Stickers({ item, onKind, onRemoveTag }: { item: Item; onKind(kind: IntakeKind | null): void; onRemoveTag(tag: number): void }) {
  return (
    <div className="intake__stickers">
      <label className="intake__sticker" data-testid="intake-kind-sticker" data-kind={item.kind ?? 'none'}>
        <select className="intake__kind" data-testid="intake-kind" aria-label={t('name.intake.kindLabel')} value={item.kind ?? ''} onChange={(event) => onKind(event.target.value === '' ? null : (event.target.value as IntakeKind))}>
          {INTAKE_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {t(`name.intake.kind.${kind}` as never)}
            </option>
          ))}
          <option value="">{t('do.intake.kindOff')}</option>
        </select>
      </label>
      {item.tags.map((tag, at) => (
        <span key={`${tag.kind}${at}`} className="intake__sticker" data-testid="intake-tag" data-kind={tag.kind}>
          {t(`name.intake.tag.${tag.kind}` as never, { text: tag.text })}
          <button className="intake__sticker-off" aria-label={t('do.intake.dismiss')} onClick={() => onRemoveTag(at)}>
            ×
          </button>
        </span>
      ))}
    </div>
  );
}

/** The side seat's suggestions (and "much like" found by score): dashed until applied. */
function Suggestions({ item, piles, onSticky, onTagSticky }: { item: Item; piles: BenchPile[]; onSticky(which: 'kind' | 'pile' | 'alike' | 'conflict', state: Sticky): void; onTagSticky(tag: number, state: Sticky): void }) {
  const { suggestions, sticky } = item;
  const rows: Array<{ which: 'kind' | 'pile' | 'alike' | 'conflict'; text: string; why: string; after?: string }> = [];
  if (suggestions.kind) rows.push({ which: 'kind', text: t('say.intake.suggest.kind', { kind: t(`name.intake.kind.${suggestions.kind.kind}` as never) }), why: suggestions.kind.why });
  if (suggestions.pile) {
    const known = suggestions.pile.pileId && piles.some((pile) => pile.id === suggestions.pile!.pileId);
    rows.push({ which: 'pile', text: t(known ? 'say.intake.suggest.pile' : 'say.intake.suggest.newPile', { name: suggestions.pile.name }), why: suggestions.pile.why });
  }
  if (suggestions.alike) {
    const why = suggestions.alike.why === 'similar-meaning' || suggestions.alike.why === 'similar-words' ? t(`say.intake.alikeWhy.${suggestions.alike.why}` as never) : suggestions.alike.why;
    rows.push({ which: 'alike', text: t('say.intake.suggest.alike', { title: suggestions.alike.title }), why, after: t('say.intake.applied.alike') });
  }
  if (suggestions.conflict) rows.push({ which: 'conflict', text: t('say.intake.suggest.conflict', { title: suggestions.conflict.title }), why: suggestions.conflict.why });
  const tags = suggestions.tags.map((tag, at) => ({ tag, at })).filter(({ at }) => sticky.tags[at] !== 'dismissed');
  if (rows.length === 0 && tags.length === 0) return null;
  return (
    <div className="intake__suggestions">
      {rows
        .filter((row) => sticky[row.which] !== 'dismissed')
        .map((row) => (
          <div key={row.which} className="intake__suggest" data-testid="intake-suggest" data-kind={row.which} data-state={sticky[row.which]}>
            <span className="intake__suggest-text">{row.text}</span>
            {row.why && <span className="board__small">{row.why}</span>}
            {sticky[row.which] === 'applied' ? (
              row.after && <span className="board__small">{row.after}</span>
            ) : (
              <span className="board__row">
                <button className="button button--quiet" data-testid="intake-suggest-apply" onClick={() => onSticky(row.which, 'applied')}>
                  {t('do.intake.apply')}
                </button>
                <button className="button button--quiet" data-testid="intake-suggest-dismiss" onClick={() => onSticky(row.which, 'dismissed')}>
                  {t('do.intake.dismiss')}
                </button>
              </span>
            )}
          </div>
        ))}
      {tags.map(({ tag, at }) => (
        <div key={`tag${at}`} className="intake__suggest" data-testid="intake-suggest" data-kind="tag" data-state={sticky.tags[at]}>
          <span className="intake__suggest-text">{t(`name.intake.tag.${tag.kind}` as never, { text: tag.text })}</span>
          {sticky.tags[at] !== 'applied' && (
            <span className="board__row">
              <button className="button button--quiet" data-testid="intake-suggest-apply" onClick={() => onTagSticky(at, 'applied')}>
                {t('do.intake.apply')}
              </button>
              <button className="button button--quiet" data-testid="intake-suggest-dismiss" onClick={() => onTagSticky(at, 'dismissed')}>
                {t('do.intake.dismiss')}
              </button>
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/** One question: why it is asked, an answer of its type, or "Leave it open" (still kept on the scrap). */
function Question({ question, answer, onChange }: { question: IntakeQuestion; answer: Answer; onChange(change: Partial<Answer>): void }) {
  const [more, setMore] = useState(false);
  const shown = more ? question.options : question.options.slice(0, OPTIONS_SHOWN);
  const choose = (value: string) => onChange({ value, open: false });
  return (
    <fieldset className="intake__question" data-testid="intake-question" data-type={question.type} data-open={answer.open}>
      <legend>{question.text}</legend>
      {question.why && <p className="board__small">{t('name.intake.why', { why: question.why })}</p>}
      {question.type === 'yes-no' && (
        <div className="board__row">
          {[t('name.intake.yes'), t('name.intake.no')].map((word) => (
            <button key={word} className="button intake__option" data-testid="intake-option" aria-pressed={answer.value === word} disabled={answer.open} onClick={() => choose(word)}>
              {word}
            </button>
          ))}
        </div>
      )}
      {question.type === 'choice' && (
        <div className="intake__options">
          {shown.map((option) => (
            <button key={option} className="button intake__option" data-testid="intake-option" aria-pressed={answer.value === option} disabled={answer.open} onClick={() => choose(option)}>
              {option}
            </button>
          ))}
          {!more && question.options.length > OPTIONS_SHOWN && (
            <button className="button button--quiet" data-testid="intake-more-options" onClick={() => setMore(true)}>
              {t('do.intake.moreOptions', { count: question.options.length - OPTIONS_SHOWN })}
            </button>
          )}
        </div>
      )}
      {question.type === 'number' ? (
        <input className="input" data-testid="intake-own-answer" type="number" value={answer.value} disabled={answer.open} onChange={(event) => onChange({ value: event.target.value })} />
      ) : (
        <input
          className="input"
          data-testid="intake-own-answer"
          placeholder={question.type === 'free' ? '' : t('name.intake.ownAnswer')}
          value={question.type !== 'free' && (question.options.includes(answer.value) || answer.value === t('name.intake.yes') || answer.value === t('name.intake.no')) ? '' : answer.value}
          disabled={answer.open}
          onChange={(event) => onChange({ value: event.target.value })}
        />
      )}
      <label className="board__row">
        <input type="checkbox" data-testid="intake-leave-open" checked={answer.open} onChange={(event) => onChange({ open: event.target.checked })} />
        <span>{t('do.intake.leaveOpen')}</span>
      </label>
      {answer.open && <p className="board__small">{t('say.intake.leftOpen')}</p>}
    </fieldset>
  );
}

import { useEffect, useState, type ReactNode } from 'react';
import type { LessonDetail } from '../shared/shelf.ts';
import type { ApiClient } from './api.ts';
import { t, type MessageKey } from './i18n.ts';
import { Art, type ArtName } from './restyle.tsx';

// Writing a lesson (the sticker restyle): one sentence is all that must be written. Choosing 坑 brings the sentence to
// fill in, which is the match a pitfall is checked with; the right side shows what a member will be told. It replaces
// the panel's two boxes and the 觸發 section (LessonTrigger.tsx), with 試試看 kept under the preview.

const KINDS = [
  { kind: 'pitfall', art: 'warn' },
  { kind: 'method', art: 'wrench' },
  { kind: 'rule', art: 'gavel' },
] as const satisfies ReadonlyArray<{ kind: string; art: ArtName }>;
type Kind = LessonDetail['kind'];
type On = 'commands' | 'paths';

const split = (text: string) => text.split(/[\n、,，]/).map((one) => one.trim()).filter((one) => one !== '');
const joined = (list: string[] | undefined) => (list ?? []).join('、');

export interface LessonWords {
  claim: string;
  detail: string;
  kind: Kind;
  trigger_match: { commands: string[]; paths: string[] };
}

export function LessonWriter({ client, projectId, lesson, onDraft, onSave, children }: { client: ApiClient; projectId: string; /** Null: a new one. */ lesson: LessonDetail | null; /** What is written now, saved or not. */ onDraft?(words: LessonWords): void; onSave(words: LessonWords): void; /** Beside the save button: what is folded away. */ children?: ReactNode }) {
  const saved = { claim: lesson?.claim ?? '', detail: lesson?.detail ?? '', kind: (lesson?.kind ?? 'method') as Kind, commands: joined(lesson?.triggerMatch?.commands), paths: joined(lesson?.triggerMatch?.paths) };
  const [claim, setClaim] = useState(saved.claim);
  const [detail, setDetail] = useState(saved.detail);
  const [kind, setKind] = useState<Kind>(saved.kind);
  const [match, setMatch] = useState<Record<On, string>>({ commands: saved.commands, paths: saved.paths });
  const [on, setOn] = useState<On>(saved.commands === '' && saved.paths !== '' ? 'paths' : 'commands');
  const [why, setWhy] = useState(saved.detail !== '');
  const [line, setLine] = useState('');
  const [tried, setTried] = useState<'held' | 'heldOnce' | 'noted' | 'none' | null>(null);
  // Read again after a save or a restore: what is shown is what is kept.
  useEffect(() => {
    setClaim(saved.claim);
    setDetail(saved.detail);
    setKind(saved.kind);
    setMatch({ commands: saved.commands, paths: saved.paths });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved.claim, saved.detail, saved.kind, saved.commands, saved.paths]);
  useEffect(() => setTried(null), [match, line, kind]);

  const pitfall = kind === 'pitfall';
  const lists = { commands: split(match.commands), paths: split(match.paths) };
  // A match that was not touched is sent back as it was kept: cut at its commas again, it could become another one.
  const matchChanged = match.commands !== saved.commands || match.paths !== saved.paths;
  const changed = claim !== saved.claim || detail !== saved.detail || kind !== saved.kind || matchChanged;
  const words: LessonWords = { claim: claim.trim(), detail, kind, trigger_match: matchChanged ? lists : (lesson?.triggerMatch ?? { commands: [], paths: [] }) };
  useEffect(() => {
    onDraft?.(words);
  });
  const first = lists[on][0] ?? lists[on === 'commands' ? 'paths' : 'commands'][0];
  const tryIt = () =>
    void client
      .tryLessonMatch(projectId, words.trigger_match, line)
      .then((found) => setTried(!found.met ? 'none' : found.loses ? 'held' : found.reads ? 'noted' : 'heldOnce'))
      .catch(() => setTried(null));
  const sentence = (which: On, lead: boolean) => (
    <p className="writer__sentence" data-testid={`lesson-when-${which}`}>
      {t(lead ? 'say.writer.when' : 'say.writer.orWhen')}
      <button type="button" className="button writer__swap" data-testid="lesson-when-swap" title={t('do.writer.swap')} onClick={() => setOn(on === 'commands' ? 'paths' : 'commands')}>
        {t(`name.writer.${which}` as MessageKey)} ⇄
      </button>
      <input className="input" data-testid={`lesson-match-${which}`} aria-label={t(`name.writer.${which}` as MessageKey)} placeholder={t(`say.writer.${which}Example` as MessageKey)} value={match[which]} onChange={(event) => setMatch({ ...match, [which]: event.target.value })} />
      {t('say.writer.thenRemind')}
    </p>
  );
  const other: On = on === 'commands' ? 'paths' : 'commands';
  return (
    <section className="writer" data-testid={lesson ? 'lesson-writer' : 'shelf-add'}>
      <div className="writer__main">
        <textarea className="writer__paper" data-testid={lesson ? 'lesson-claim' : 'shelf-add-claim'} rows={3} maxLength={200} autoFocus={lesson === null} aria-label={t('say.writer.claim')} placeholder={t('say.writer.claim')} value={claim} onChange={(event) => setClaim(event.target.value.replace(/\n/g, ''))} />
        {why ? (
          <textarea className="input writer__why" data-testid="lesson-detail" rows={3} maxLength={1500} aria-label={t('name.writer.detail')} placeholder={t('name.writer.detail')} value={detail} onChange={(event) => setDetail(event.target.value)} />
        ) : (
          <button type="button" className="writer__link" data-testid="lesson-add-detail" onClick={() => setWhy(true)}>
            {t('do.writer.addDetail')}
          </button>
        )}
        <h4>{t('name.writer.kind')}</h4>
        <div className="writer__kinds" role="radiogroup" aria-label={t('name.writer.kind')}>
          {KINDS.map((one) => (
            <button key={one.kind} type="button" role="radio" aria-checked={kind === one.kind} className="writer__kind" data-testid="lesson-kind" data-kind={one.kind} onClick={() => setKind(one.kind)}>
              <Art name={one.art} size={40} />
              <strong>{t(`name.writer.kind.${one.kind}` as MessageKey)}</strong>
              <small>{t(`say.writer.kind.${one.kind}` as MessageKey)}</small>
            </button>
          ))}
        </div>
        {pitfall && (
          <>
            <h4>{t('name.writer.when')}</h4>
            {sentence(on, true)}
            {match[other].trim() !== '' && sentence(other, false)}
          </>
        )}
        <span className="writer__foot">
          <button type="button" className="button button--primary" data-testid={lesson ? 'lesson-save' : 'shelf-add-send'} disabled={claim.trim() === '' || !changed} onClick={() => onSave(words)}>
            {t(lesson ? 'do.bench.save' : 'do.shelf.put')}
          </button>
          {children}
        </span>
      </div>
      <div className="writer__preview" data-testid="lesson-preview">
        <h4>{t('name.writer.preview')}</h4>
        <p className="writer__doing">
          <Art name="crew" size={44} />
          <span>{pitfall ? (first ? t(on === 'commands' && lists.commands.length > 0 ? 'say.writer.aboutToRun' : 'say.writer.aboutToChange') : t('say.writer.aboutToAct')) : t(kind === 'rule' ? 'say.writer.startsWork' : 'say.writer.doesAlike')}</span>
          {pitfall && first && <code>{first}</code>}
        </p>
        <p className="writer__bubble">
          {pitfall && <strong>{t('say.writer.wait')}</strong>}
          {claim.trim() || t('say.writer.empty')}
        </p>
        {pitfall && (
          <div className="writer__try">
            <input className="input" data-testid="lesson-match-try-line" placeholder={t('name.shelf.tryLine')} aria-label={t('name.shelf.tryLine')} value={line} onChange={(event) => setLine(event.target.value)} />
            <button type="button" className="button" data-testid="lesson-match-try" disabled={line.trim() === '' || lists.commands.length + lists.paths.length === 0} onClick={tryIt}>
              {t('do.shelf.tryMatch')}
            </button>
            {tried && (
              <p className="board__small" role="status" data-testid="lesson-match-tried" data-result={tried} data-unsaved={String(lesson === null || matchChanged || kind !== saved.kind)}>
                {t(lesson === null || matchChanged || kind !== saved.kind ? 'say.shelf.tryUnsaved' : 'say.shelf.trySaved')}
                {t({ held: 'say.shelf.tryHeld', heldOnce: 'say.shelf.tryHeldOnce', noted: 'say.shelf.tryNoted', none: 'say.shelf.tryNone' }[tried] as MessageKey)}
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

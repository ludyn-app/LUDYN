import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import { t } from '../i18n.ts';
import { linkFromText, type LinkStamp } from './PassageLinks.tsx';

// "做法不同". LUDYN cannot see whether the work matches the doc: the member says so on hand_over, the user compares on
// the hand-in slip, and a "built differently" item stays on the chapter until the user deals with it in one of three
// ways. None of the three is vermilion (D3); after 我去改企劃書 only 改好了 is left, and it is.

export interface BuiltDifferentlyItem {
  id: string;
  quote: string;
  /** The passage as it reads now, or null when it is gone (what 我去改企劃書 marks). */
  passageNow: string | null;
  note: string;
  by: string;
  byName: string;
  linkId: string | null;
  questTitle: string | null;
  memberId: string | null;
  memberName: string;
}

const message = failureText;

/** One item in the chapter's 待處理 column. `fixing` is this item after 我去改企劃書 (the page marks the passage). */
export function BuiltDifferentlyCard({ client, projectId, chapterId, item, fixing, onFix, onChanged }: { client: ApiClient; projectId: string; chapterId: string; item: BuiltDifferentlyItem; fixing: boolean; onFix: (item: BuiltDifferentlyItem | null) => void; onChanged: () => void }) {
  const [keeping, setKeeping] = useState(false);
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const whyField = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (keeping) whyField.current?.focus();
  }, [keeping]);
  const run = async (work: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setFailure(null);
    try {
      await work();
      after?.();
      onChanged();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  };
  const close = (outcome: 'doc_fixed' | 'doc_is_right') => run(() => client.closeBuiltDifferently(item.id, outcome, outcome === 'doc_is_right' ? why.trim() : undefined), () => onFix(null));
  const ask = () => run(() => client.startDesignRound(projectId, { memberId: item.memberId!, chapters: [chapterId], whole: false }));
  const kind = <span className="dchip">{t('name.design.kind.built_differently')}</span>;
  return (
    <div className="dq dbd" data-testid="design-built-differently" data-item={item.id} data-way={fixing ? 'fixing' : keeping ? 'keep' : 'open'}>
      <div className="dq__row">{kind}</div>
      {!fixing && !keeping && item.byName !== '' && item.questTitle && (
        <div className="dsay" data-testid="design-bd-source">
          {t('say.design.bdSaidWhen', { name: item.byName, quest: item.questTitle })}
        </div>
      )}
      <div className="dq__ask" data-testid="design-bd-note">
        {item.note}
      </div>
      {fixing ? (
        <>
          <div className="dsay drd__ink" data-testid="design-bd-fixing">
            {t('say.design.bdFixing')}
          </div>
          <div className="dtodo__end">
            <button type="button" className="button button--primary" data-testid="design-bd-fixed" disabled={busy} onClick={() => void close('doc_fixed')}>
              {t('do.design.bdFixed')}
            </button>
          </div>
        </>
      ) : keeping ? (
        <>
          <label className="dexp__field">
            <span className="dround__label">{t('name.design.bdWhy')}</span>
            <input ref={whyField} className="dfield" value={why} maxLength={500} placeholder={t('name.design.bdOneLine')} data-testid="design-bd-why" onChange={(event) => setWhy(event.target.value)} />
          </label>
          <div className="dtodo__end">
            <button type="button" className="button" disabled={busy} onClick={() => (setKeeping(false), setWhy(''))}>
              {t('do.cancel')}
            </button>
            <button type="button" className="button" data-testid="design-bd-keep-ok" disabled={why.trim() === '' || busy} aria-describedby={why.trim() === '' ? `dbd-why-${item.id}` : undefined} onClick={() => void close('doc_is_right')}>
              {t('do.design.bdKeep')}
            </button>
          </div>
          {why.trim() === '' && (
            <div className="dsay dbd__right" id={`dbd-why-${item.id}`} data-testid="design-bd-why-first">
              {t('say.design.bdWhyFirst')}
            </div>
          )}
        </>
      ) : (
        <div className="dbd__ways">
          <button type="button" className="button" data-testid="design-bd-fix" onClick={() => onFix(item)}>
            {t('do.design.bdFix')}
          </button>
          {item.memberId && (
            <button type="button" className="button" data-testid="design-bd-ask" disabled={busy} onClick={() => void ask()}>
              {t('do.design.bdAsk', { name: item.memberName })}
            </button>
          )}
          <button type="button" className="button" data-testid="design-bd-keep" onClick={() => setKeeping(true)}>
            {t('do.design.bdKeep')}
          </button>
        </div>
      )}
      {failure && <div className="dsay dq__fail">{failure}</div>}
    </div>
  );
}

/**
 * The hand-in slip's "企劃書這段": for each design-doc passage of the quest, where it came from and how it stands, the
 * passage now, and what the member said. "differs" already left an item on the chapter (said here); when the member
 * said nothing, it is not taken as the same and the user can note it.
 */
export function SlipDesignPart({ client, questId, nameOf, memberId }: { client: ApiClient; questId: string; nameOf: (memberId: string) => string; memberId: string | null }) {
  const [links, setLinks] = useState<Array<LinkStamp & { chapterTitle: string; report: { outcome: 'as_written' | 'differs' | 'not_used'; note: string } | null; noted: string | null }>>([]);
  const [noting, setNoting] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const load = () =>
    client
      .questDesignLinks(questId)
      .then((read) => setLinks(read.links))
      .catch(() => setLinks([]));
  useEffect(() => void load(), [client, questId]);
  if (links.length === 0) return null;
  const name = memberId ? nameOf(memberId) : '';
  const save = async (linkId: string) => {
    setFailure(null);
    try {
      await client.noteBuiltDifferently(linkId, note.trim());
      setNoting(null);
      setNote('');
      await load();
    } catch (error) {
      setFailure(message(error));
    }
  };
  return (
    <>
      {links.map((link) => {
        const now = link.state === 'changed' ? (link.now ?? '') : link.state === 'unchanged' ? link.passage : null;
        const said = link.report;
        return (
          <section key={link.linkId} className="dslip" data-testid="slip-design-part" data-link={link.linkId}>
            <b>{t('name.design.slipPart')}</b>
            <div className="dq__row">
              <span className="dsay">{linkFromText(link)}</span>
              {link.state === 'changed' && <span className="dchanged">{t('state.design.linkChanged')}</span>}
              {link.state === 'not_found' && <span className="dchanged">{t('state.design.linkGone')}</span>}
              {link.state === 'chapter_deleted' && <span className="dchanged">{t('state.design.linkChapterDeleted')}</span>}
            </div>
            <div className="dslip__passage" data-testid="slip-design-passage">
              {now ?? link.passage}
            </div>
            {said?.outcome === 'differs' ? (
              <div className="dslip__said" data-o="differs" data-testid="slip-design-said">
                <b>{t('say.design.slipSaidDiffers', { name })}</b>
                <div>{said.note}</div>
              </div>
            ) : said?.outcome === 'as_written' ? (
              <div className="dslip__said" data-testid="slip-design-said">
                <b>{t('say.design.slipSaidAsWritten', { name })}</b>
              </div>
            ) : said?.outcome === 'not_used' ? (
              <div className="dslip__said" data-testid="slip-design-said">
                <b>{t('say.design.slipSaidNotUsed', { name })}</b>
              </div>
            ) : (
              <div className="dslip__said" data-o="none" data-testid="slip-design-said">
                {t('say.design.slipSaidNothing')}
              </div>
            )}
            {said?.outcome === 'differs' ? (
              <p className="dsay drd__ink" data-testid="slip-design-auto">
                {t('say.design.slipAutoItem', { chapter: link.chapterTitle })}
              </p>
            ) : link.noted !== null ? (
              <p className="dsay drd__ink" data-testid="slip-design-noted">
                {t('say.design.slipNoted', { chapter: link.chapterTitle })}
              </p>
            ) : noting === link.linkId ? (
              <>
                <label className="dexp__field">
                  <span className="dround__label">{t('name.design.slipWhat')}</span>
                  <input className="dfield" value={note} maxLength={500} autoFocus data-testid="slip-design-note" onChange={(event) => setNote(event.target.value)} />
                </label>
                <div className="dtodo__end">
                  <button type="button" className="button" onClick={() => (setNoting(null), setNote(''))}>
                    {t('do.cancel')}
                  </button>
                  <button type="button" className="button" data-testid="slip-design-note-save" disabled={note.trim() === ''} onClick={() => void save(link.linkId)}>
                    {t('do.design.slipNoteIt')}
                  </button>
                </div>
              </>
            ) : (
              link.state !== 'chapter_deleted' && (
                <div>
                  <button type="button" className="button" data-testid="slip-design-note-open" onClick={() => setNoting(link.linkId)}>
                    {t('do.design.slipBuiltDifferently')}
                  </button>
                </div>
              )
            )}
            {failure && <div className="dsay dq__fail">{failure}</div>}
          </section>
        );
      })}
    </>
  );
}

import { useEffect, useState } from 'react';
import type { ApiClient } from '../api.ts';
import { t, type MessageKey } from '../i18n.ts';
import { linkWork } from '../quest-holder.ts';
import { failureText } from '../ui.tsx';
import { linkFromText, type LinkStamp } from './PassageLinks.tsx';

// Page 8, the design doc changed since the work started: a yellow mark beside the stamp and on the quest, the two texts
// side by side, and telling the member only when the user presses it. The quest detail also shows where the quest came
// from.

const STATE_WORDS: Record<Exclude<LinkStamp['state'], 'unchanged'>, MessageKey> = {
  changed: 'state.design.linkChanged',
  not_found: 'state.design.linkGone',
  chapter_deleted: 'state.design.linkChapterDeleted',
};

/** Whether a link shows the mark: its passage moved on and its quest is not finished yet. */
export const showsChange = (link: LinkStamp) => link.state !== 'unchanged' && link.questId !== null && !link.finished;

/** 開工時的原文 beside 現在的 (two boxes, no word-by-word marks); only the first when there is nothing now. */
export function LinkDiff({ link }: { link: LinkStamp }) {
  const now = link.state === 'changed' ? (link.now ?? '') : null;
  return (
    <div className="dcmp" data-testid="design-link-diff" data-one={now === null}>
      <div>
        <b>{t('name.design.textWhenStarted')}</b>
        <div className="dcmp__old">{link.passage}</div>
      </div>
      {now !== null && (
        <div>
          <b>{t('name.design.now')}</b>
          <div className="dcmp__new">{now}</div>
        </div>
      )}
    </div>
  );
}

/**
 * The yellow mark, 看差異 and 告訴〈隊員〉企劃書改了 (or, once told about this version, a line that says so instead of
 * the button). `cost` adds the line that telling uses a round (the quest detail shows it).
 */
export function LinkChange({ client, link, nameOf, cost, openDiff, onChanged, onFail }: { client: ApiClient; link: LinkStamp; nameOf: (memberId: string) => string; cost?: boolean; openDiff?: boolean; onChanged(): void; onFail(message: string): void }) {
  const [open, setOpen] = useState(openDiff ?? false);
  if (!showsChange(link)) return null;
  const name = link.holderMemberId ? nameOf(link.holderMemberId) : '';
  const tell = async () => {
    try {
      await client.tellDesignLinkMember(link.linkId);
      onChanged();
    } catch (error) {
      onFail(failureText(error));
    }
  };
  return (
    <>
      <span className="dchanged" role="status" data-testid="design-link-changed" data-state={link.state}>
        {t(STATE_WORDS[link.state as Exclude<LinkStamp['state'], 'unchanged'>])}
      </span>
      {link.state !== 'chapter_deleted' && (
        <button type="button" className="dbtn dbtn--sm" aria-expanded={open} data-testid="design-link-see-diff" onClick={() => setOpen(!open)}>
          {t('do.design.seeDifference')}
        </button>
      )}
      {link.holderMemberId &&
        (link.told ? (
          <span className="dsay" data-testid="design-link-told">
            {t('say.design.toldAlready', { name })}
          </span>
        ) : (
          <>
            <button type="button" className="dbtn dbtn--sm" data-testid="design-link-tell" onClick={() => void tell()}>
              {t('do.design.tellChanged', { name })}
            </button>
            {cost && <span className="dsay">{t('say.design.tellCost', { name })}</span>}
          </>
        ))}
      {(open || link.state === 'chapter_deleted') && <LinkDiff link={link} />}
    </>
  );
}

/** The quest detail's design doc part: 出處, who has it, the mark, and what LUDYN cannot see. */
export function QuestDesignLinks({ client, questId, nameOf, onOpenDoc, onFail }: { client: ApiClient; questId: string; nameOf: (memberId: string) => string; onOpenDoc?: (link: LinkStamp) => void; onFail(message: string): void }) {
  const [links, setLinks] = useState<Array<LinkStamp & { chapterTitle: string }>>([]);
  const load = () =>
    client
      .questDesignLinks(questId)
      .then((read) => setLinks(read.links))
      .catch(() => setLinks([]));
  useEffect(() => void load(), [client, questId]);
  if (links.length === 0) return null;
  return (
    <section className="questlog__design" data-testid="quest-design-links">
      {links.map((link) => {
        const work = linkWork(link, nameOf);
        return (
          <div key={link.linkId} className="qdlink" data-testid="quest-design-link">
            <button type="button" className="linkish" data-testid="quest-design-origin" disabled={!onOpenDoc || link.state === 'chapter_deleted'} onClick={() => onOpenDoc?.(link)}>
              {linkFromText(link)}
            </button>
            {/* A service member has it too: by name only, it cannot be told anything. */}
            {work.state === 'working' && work.name !== '' && <span className="dsay">{t('say.bench.holder', { name: work.name })}</span>}
            {/* Handed in, waiting on the user's desk: who handed it in, with 交差. */}
            {work.state === 'turned-in' && (
              <span className="dsay" data-testid="quest-design-turned-in">
                {work.name}・{t('name.stamp.turned-in')}
              </span>
            )}
            <div className="qdlink__change">
              <LinkChange client={client} link={link} nameOf={nameOf} cost openDiff={link.state === 'not_found'} onChanged={() => void load()} onFail={onFail} />
            </div>
          </div>
        );
      })}
      <p className="dsay" data-testid="quest-design-cannot-see">
        {t('say.design.linkCannotSee')}
      </p>
    </section>
  );
}

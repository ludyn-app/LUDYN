import { useEffect, useRef, useState } from 'react';
import type { Member, Project, ServiceMember } from '../../shared/api-types.ts';
import { t } from '../i18n.ts';
import { LaunchWho, type LaunchTo } from '../LaunchWho.tsx';
import { ArtRelatedRow } from '../ArtRelated.tsx';
import { AdviceCast, AdviceLine, AdviceReminder, useAssignAdvice } from '../AssignAdvice.tsx';
import type { LiveData } from '../data.ts';
import { linkWork } from '../quest-holder.ts';
import { Dialog } from '../ui.tsx';
import type { ApiClient } from '../api.ts';
import { LinkChange } from './LinkChanged.tsx';
import type { Block } from './layout.ts';

// Page 8 of the design doc: a passage, a heading or the whole chapter starts work through the workbench's start
// dialog, and the passage shows whose work came from it (the stamps, L2: on a line under it).

/** A chapter's link with its work attached (GET …/chapters/:chapterId/links). */
export interface LinkStamp {
  linkId: string;
  chapterId: string;
  headingPath: string[];
  passage: string;
  revision: number;
  questId: string | null;
  drawerNoteId: string | null;
  state: 'unchanged' | 'changed' | 'not_found' | 'chapter_deleted';
  now?: string;
  holderMemberId: string | null;
  finished: boolean;
  /** The user decided not to do it (then `finished` is true too). */
  dropped?: boolean;
  told: boolean;
  questTitle: string | null;
  /** Handed in and waiting on the user's desk: the member who handed it in last. */
  turnedInBy?: string | null;
  /** The service member that has it, or that handed it in last; `waitingForUser`: handed in, on the user's desk. */
  serviceName?: string | null;
  waitingForUser?: boolean;
  /** Finished: the member who handed it in last. */
  doneBy?: string | null;
}

/** 出處: the chapter and the headings under it; a link to the whole chapter names the chapter once. */
export function linkFromText(link: { chapterTitle: string; headingPath: string[] }): string {
  const heading = link.headingPath.slice(1).join(' › ');
  return heading === '' ? t('name.design.linkFromChapter', { chapter: link.chapterTitle }) : t('name.design.linkFrom', { chapter: link.chapterTitle, heading });
}

/** The text compared, as core compares passages: every white space taken out. */
export const comparable = (text: string) => text.replace(/\s+/gu, '');

/**
 * What a block starts work from: a paragraph is itself; a heading is the heading with what is under it, down to the
 * next heading of the same level or higher (the quote then holds the whole part).
 */
export function passageOf(blocks: Block[], index: number): string {
  const block = blocks[index]!;
  if (block.kind !== 'heading') return block.text;
  const level = block.level ?? 2;
  const parts = [`${'#'.repeat(level)} ${block.text}`];
  for (let at = index + 1; at < blocks.length; at += 1) {
    const next = blocks[at]!;
    if (next.kind === 'heading' && (next.level ?? 2) <= level) break;
    parts.push(next.kind === 'heading' ? `${'#'.repeat(next.level ?? 2)} ${next.text}` : next.text);
  }
  return parts.join('\n\n');
}

/** The heading a block sits under (for the title and the "依企劃書〈章〉〈小標〉" line); the block itself if a heading. */
export function headingOf(blocks: Block[], index: number): string | null {
  for (let at = index; at >= 0; at -= 1) if (blocks[at]!.kind === 'heading') return blocks[at]!.text;
  return null;
}

/**
 * Where each stamp goes: under the last block its passage holds (unchanged) or what is under its heading now holds
 * (changed), or under the heading its path names (gone). -1 is the chapter's own line (a link from the whole chapter, or a path that names only the title).
 */
export function stampPlaces(blocks: Block[], links: LinkStamp[]): Map<number, LinkStamp[]> {
  const places = new Map<number, LinkStamp[]>();
  const put = (at: number, link: LinkStamp) => places.set(at, [...(places.get(at) ?? []), link]);
  for (const link of links) {
    // Unchanged: where the passage is. Changed: where what is under its heading now is (core gives it), so the mark sits
    // under the part that changed.
    const passage = comparable(link.state === 'changed' ? (link.now ?? '') : link.passage);
    if ((link.state === 'unchanged' || link.state === 'changed') && passage !== '') {
      const inside = blocks.map((block, at) => ({ at, text: comparable(block.kind === 'heading' ? block.text : block.text) })).filter((one) => one.text !== '' && passage.includes(one.text));
      if (inside.length > 0 && inside.length < blocks.length) {
        put(inside.at(-1)!.at, link);
        continue;
      }
      if (inside.length === blocks.length && blocks.length > 0) {
        put(-1, link);
        continue;
      }
    }
    const last = link.headingPath.length > 1 ? link.headingPath.at(-1)! : null;
    const at = last === null ? -1 : blocks.findIndex((block) => block.kind === 'heading' && block.text === last);
    put(at, link);
  }
  return places;
}

/** The stamps on the line under a passage (L2): who has the work and how it stands; pressing one opens the quest. */
export function LinkStamps({ links, nameOf, onOpenQuest, change }: { links: LinkStamp[]; nameOf: (memberId: string) => string; onOpenQuest?: (questId: string) => void; change?: { client: ApiClient; onChanged(): void; onFail(message: string): void } }) {
  if (links.length === 0) return null;
  return (
    <div className="dlinks" data-testid="design-link-stamps">
      {links.map((link) => {
        // Handed in and waiting on the user's desk (no holder): the member who handed it in and 交差 (the stamp map's
        // own word, no new one).
        const { state, name } = linkWork(link, nameOf);
        const words = state === 'in-drawer' ? t('name.bench.stamp.in-drawer') : state === 'dropped' ? t('name.bench.stamp.dropped') : `${name}・${t(state === 'finished' ? 'name.bench.stamp.finished' : state === 'turned-in' ? 'name.stamp.turned-in' : 'name.bench.stamp.working')}`;
        return (
          <div key={link.linkId} className="dlink">
          <button
            type="button"
            className="dstamp"
            data-s={state}
            data-testid="design-link-stamp"
            data-link={link.linkId}
            disabled={!link.questId || !onOpenQuest}
            onClick={() => link.questId && onOpenQuest?.(link.questId)}
          >
            <span className="dstamp__face" aria-hidden="true">
              {[...name][0] ?? '·'}
            </span>
            {words}
          </button>
          {change && <LinkChange client={change.client} link={link} nameOf={nameOf} onChanged={change.onChanged} onFail={change.onFail} />}
          </div>
        );
      })}
    </div>
  );
}

/** A passage's (or heading's, or the chapter's) "⋯": shown on hover or focus, always while its menu is open. */
export function PassageMore({ label, open, onToggle, items }: { label: string; open: boolean; onToggle(): void; items: Array<{ text: string; testId: string; run(): void }> }) {
  const box = useRef<HTMLDivElement>(null);
  // A press anywhere else closes it (as the chapter's menu does).
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) onToggle();
    };
    window.addEventListener('mousedown', away);
    return () => window.removeEventListener('mousedown', away);
  }, [open, onToggle]);
  return (
    <div className="dmore dpsg__more" ref={box} data-open={open}>
      <button type="button" className="dico" aria-label={label} aria-haspopup="menu" aria-expanded={open} data-testid="design-passage-more" onClick={onToggle}>
        ⋯
      </button>
      {open && (
        <div role="menu" className="dmenu" data-testid="design-passage-menu">
          {items.map((item) => (
            <button key={item.testId} type="button" role="menuitem" data-testid={item.testId} onClick={item.run}>
              {item.text}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The start dialog from a passage: the workbench's start dialog, the same words and fields: a member or their drawer,
 * the title prefilled with the heading, the text prefilled with "依企劃書〈章〉〈小標〉：", the passage and the line core wrote
 * for the end (questNote). The user may change both before sending.
 */
export function PassageLaunchDialog({ client, data, project, members, services, title: firstTitle, text: firstText, onClose, onSend }: { client: ApiClient; data: LiveData; project: Project; members: Member[]; services: ServiceMember[]; title: string; text: string; onClose(): void; onSend(input: LaunchTo & { title: string; text: string; artRelated?: boolean; scopeConfirmed: boolean }): unknown }) {
  const [who, setWho] = useState<LaunchTo>({ memberId: members[0]?.id ?? '', ...(members.length === 0 && services[0] ? { serviceId: services[0].id } : {}), toDrawer: false });
  const [artRelated, setArtRelated] = useState<boolean | undefined>(undefined);
  const [title, setTitle] = useState(firstTitle.slice(0, 120));
  const [text, setText] = useState(firstText);
  // For a service member memberId is empty: nothing is suggested or asked.
  const advising = useAssignAdvice({ client, data, project, members, memberId: who.memberId, title, text, toDrawer: who.toDrawer, onMember: (member) => setWho({ memberId: member.id, toDrawer: who.toDrawer }) });
  const send = (scopeConfirmed: boolean) => onSend({ ...who, title, text, artRelated, scopeConfirmed });
  return (
    <>
    <Dialog title={t('name.bench.launch')} onClose={() => advising.inviting === null && onClose()} testId="design-launch-dialog">
      <div className="dlaunch">
        <LaunchWho members={members} services={services} value={who} onChange={setWho} />
        <AdviceLine advising={advising} />
        <input className="input" data-testid="launch-title" value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} />
        <textarea className="input" data-testid="launch-text" rows={10} value={text} onChange={(event) => setText(event.target.value)} />
        {!who.toDrawer && !who.serviceId && <ArtRelatedRow client={client} projectId={project.id} memberId={who.memberId} value={artRelated} onChange={setArtRelated} />}
        <AdviceReminder advising={advising} send={send} />
        <span className="board__row">
          {!advising.stopped && (
            <button className="button button--primary" data-testid="launch-send" ref={advising.sendButton} disabled={(who.serviceId ?? who.memberId) === '' || title.trim() === ''} onClick={() => void advising.check(send)}>
              {t('do.bench.launchSend')}
            </button>
          )}
          <button className="button button--quiet" onClick={onClose}>
            {t('do.cancel')}
          </button>
        </span>
      </div>
    </Dialog>
    <AdviceCast advising={advising} />
    </>
  );
}

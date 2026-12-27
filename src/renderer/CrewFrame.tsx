import { useEffect, useRef, type ReactNode } from 'react';
import type { Member, Role } from '../shared/api-types.ts';
import { getLocale, t } from './i18n.ts';
import { Icon } from './icons.tsx';
import { JobTag, jobOf } from './JobTag.tsx';
import { usePanel } from './PanelsContext.tsx';
import { outsideSpec, RAIL_WIDTH, sideWidths } from './panels.ts';
import { Splitter } from './Splitter.tsx';
import { Face, shownSituation, situationKey } from './ui.tsx';

// The crew column's frame: the column at the width the user asked for on this page, its splitter reaching onto the
// page, and «（收起隊員欄）at its top; folded, a 44px strip (not called a rail) with » (展開隊員欄) and each member's face,
// one red dot for a member who needs you. The strip is always there to open the column again; the keyboard does it
// too (Enter on the splitter folds and moves to », » unfolds and moves back to «).

export interface BesideOutside {
  /** 霧莉's column is open beside the page. */
  open: boolean;
  /** The crew column folded by itself for it, and the user opened it again: until her column closes. */
  kept: boolean;
  keep(kept: boolean): void;
}

/** The strip scrolls, which would cut a tip off: it is fixed to the window, beside its face. */
function placeTip(face: HTMLElement): void {
  const box = face.getBoundingClientRect();
  face.style.setProperty('--tip-x', `${Math.round(box.right + 10)}px`);
  face.style.setProperty('--tip-y', `${Math.round(box.top + box.height / 2)}px`);
}

export function CrewFrame({ page, viewWidth, members, roles, onOpenMember, outside, pageWide, children }: { page: string; viewWidth: number; members: Member[]; roles: Role[]; onOpenMember(memberId: string): void; outside: BesideOutside; /** What the page in front needs (px); with less, this column folds by itself. */ pageWide?: number | undefined; children: ReactNode }) {
  const crew = usePanel(page, 'crew');
  const hers = usePanel('outside', 'outside');
  const beside = { pageWide: pageWide ?? 0, keepCrew: outside.kept, wuli: outside.open ? { wish: hers.draft ?? hers.wish?.w, spec: outsideSpec(viewWidth) } : null };
  // Where the keyboard goes once the column folds or unfolds (», then « back): moved after that render, not on a timer.
  const focusNext = useRef<'unfold' | 'fold' | null>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const foldButton = useRef<HTMLButtonElement>(null);
  const drawn = sideWidths({ avail: viewWidth - RAIL_WIDTH, crew: crew.draft !== null ? { w: crew.draft } : crew.wish, ...beside });
  const widest = sideWidths({ avail: viewWidth - RAIL_WIDTH, crew: { w: crew.spec.max }, ...beside }).crew;
  const name = t('name.panel.crew');
  useEffect(() => {
    if (focusNext.current === 'unfold' && openButton.current) openButton.current.focus();
    else if (focusNext.current === 'fold' && foldButton.current) foldButton.current.focus();
    else return;
    focusNext.current = null;
  });
  if (drawn.crewFolded) {
    return (
      <aside className="crewstrip panel-ease" aria-label={t('name.crew.label')} data-testid="crew-strip" data-auto={drawn.crewAuto}>
        <button
          type="button"
          className="crewstrip__open"
          aria-expanded="false"
          aria-label={t('do.panel.unfoldCrew')}
          title={t('do.panel.unfoldCrew')}
          data-testid="crew-unfold"
          ref={openButton}
          onClick={() => {
            focusNext.current = 'fold';
            // Folded by itself: opened for now, and nothing about the user's own choice changes.
            if (drawn.crewAuto) outside.keep(true);
            else crew.fold(false);
          }}
        >
          <Icon name="action/expand" size={16} className="icon--solo" else="»" />
        </button>
        {members.map((member) => {
          const role = roles.find((one) => one.id === member.roleId);
          const needs = member.now.stoppedSince !== null;
          return (
            <button
              key={member.id}
              type="button"
              className="crewstrip__who"
              aria-label={t('name.crew.face', { role: [member.name, jobOf(role)].filter(Boolean).join(getLocale() === 'zh-TW' ? '，' : ', '), state: t(situationKey(member)) })}
              data-testid="crew-strip-member"
              data-member={member.id}
              data-needs={needs}
              data-situation={shownSituation(member)}
              onClick={() => onOpenMember(member.id)}
              onPointerEnter={(event) => placeTip(event.currentTarget)}
              onFocus={(event) => placeTip(event.currentTarget)}
            >
              {/* The square without a mask: the full picture, whole; its expression follows the member. */}
              <Face avatar={role?.avatar} situation={shownSituation(member)} size="full" className="crewstrip__face" />
              {needs && <i aria-hidden="true" />}
              <span className="crewstrip__tip" aria-hidden="true" data-testid="crew-strip-tip">
                {member.name}
                <JobTag role={role} />
              </span>
            </button>
          );
        })}
        {drawn.crewAuto && <span className="crewstrip__auto">{t('say.panel.autoFolded')}</span>}
      </aside>
    );
  }
  return (
    <div className="crewframe panel-ease" style={{ width: drawn.crew }} data-testid="crew-frame" data-width={drawn.crew}>
      {children}
      <button
        type="button"
        className="crewframe__fold"
        aria-expanded="true"
        aria-label={t('do.panel.foldCrew')}
        title={t('do.panel.foldCrew')}
        data-testid="crew-fold"
        ref={foldButton}
        onClick={() => {
          focusNext.current = 'unfold';
          if (outside.kept) outside.keep(false);
          else crew.fold(true);
        }}
      >
        <Icon name="action/collapse" size={16} className="icon--solo" else="«" />
      </button>
      <Splitter
        panel="crew"
        name={name}
        spec={crew.spec}
        width={drawn.crew}
        max={widest}
        grows="right"
        reach="panel"
        onDark
        onDraft={crew.setDraft}
        onChoose={crew.choose}
        onFold={() => {
          focusNext.current = 'unfold';
          crew.fold(true);
        }}
      />
    </div>
  );
}

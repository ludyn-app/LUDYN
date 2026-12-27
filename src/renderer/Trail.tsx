import type { HandoverPicture, Member, Role, Stamp } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { picturesOfStamp } from './handover-pictures.ts';
import { PictureStrip } from './HandoverPictures.tsx';
import { HandedFiles } from './HandedFiles.tsx';
import { getLocale, t } from './i18n.ts';
import { avatarUrl } from './ui.tsx';
import { headAttrs } from './heads.tsx';

const timeOf = (iso: string) => new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(iso));
const dayOf = (iso: string) => new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium' }).format(new Date(iso));

/**
 * One stamp of a trail (ability five): when, who, what, the note as it was written, the file
 * paths, and whether it went by itself or the user let it through. Stamps are only shown. There
 * is nothing here to change or remove one with.
 */
export function StampRow({ stamp, roles, members, questTitle, pictures = [], client }: { stamp: Stamp; roles: Role[]; members: Member[]; questTitle?: string; pictures?: HandoverPicture[]; client?: ApiClient }) {
  const actor = members.find((member) => member.id === stamp.actor);
  const face = actor ? avatarUrl(roles.find((role) => role.id === actor.roleId)?.avatar) : null;
  const who = stamp.actor === 'boss' ? t('name.boss') : stamp.actorName;
  const name = (holder: string | null, kept: string | null) => (holder === 'boss' ? t('name.boss') : (kept ?? ''));
  const whereTo = stamp.to ? name(stamp.to, stamp.toName) : '';
  return (
    <li className="trailentry" data-testid="stamp" data-kind={stamp.kind} data-route={stamp.route ?? ''} data-via={stamp.via}>
      <span className="trailentry__time" title={dayOf(stamp.at)}>
        {timeOf(stamp.at)}
      </span>
      {face ? <img className="trailentry__face" src={face} alt="" {...headAttrs(face)} /> : <span className="trailentry__face trailentry__face--none" aria-hidden="true" />}
      <div className="trailentry__body">
        <p className="trailentry__what">
          <strong data-testid="stamp-what">{t(`name.stamp.${stamp.kind}`)}</strong>
          <span>
            {who}
            {whereTo && ` → ${whereTo}`}
          </span>
          {stamp.route === 'direct' && (
            <span className="trailentry__route" data-testid="stamp-route">
              {t('state.stamp.direct')}
            </span>
          )}
          {stamp.route === 'desk' && stamp.kind === 'let-through' && (
            <span className="trailentry__route trailentry__route--desk" data-testid="stamp-route">
              {t('state.stamp.viaDesk')}
            </span>
          )}
          {stamp.via === 'phone' && <span className="trailentry__route">{t('state.stamp.phone')}</span>}
          {questTitle !== undefined && <span className="trailentry__quest">{questTitle}</span>}
        </p>
        {stamp.reason && stamp.kind !== 'split' && <p className="trailentry__reason">{reasonText(stamp.reason)}</p>}
        {stamp.kind === 'split' && stamp.reason && <p className="trailentry__reason">{t('say.stamp.splitTo', { names: stamp.reason })}</p>}
        {stamp.kind === 'picture-waived' && (
          <p className="trailentry__reason" data-testid="stamp-picture-waived">
            {t(stamp.actor === 'system' ? 'say.stamp.pictureWaivedByLudyn' : 'say.stamp.pictureWaived', { reason: stamp.note })}
          </p>
        )}
        {stamp.note && stamp.kind !== 'picture-waived' && (
          <pre className="trailentry__note" data-testid="stamp-note">
            {stamp.note}
          </pre>
        )}
        <HandedFiles files={stamp.files} pictures={pictures} className="trailentry__files" />
        {client && pictures.length > 0 && <PictureStrip client={client} pictures={pictures} />}
      </div>
    </li>
  );
}

const REASONS = ['hold-all', 'no-line', 'via-me', 'stamina', 'cross-project', 'member-gone', 'main-quest-finished', 'taken-and-given', 'plan'] as const;

/** Why something stopped on the desk, in words; other reasons (a refusal's own sentence) are shown as they are. */
export function reasonText(reason: string): string {
  return (REASONS as readonly string[]).includes(reason) ? t(`say.gate.${reason as (typeof REASONS)[number]}`) : reason;
}

export function Trail({ trail, roles, members, pictures = [], client }: { trail: Stamp[]; roles: Role[]; members: Member[]; pictures?: HandoverPicture[]; client?: ApiClient }) {
  return (
    <ol className="trail" data-testid="trail">
      {trail.map((stamp) => (
        <StampRow key={stamp.number} stamp={stamp} roles={roles} members={members} pictures={picturesOfStamp(pictures, stamp.number)} client={client} />
      ))}
    </ol>
  );
}

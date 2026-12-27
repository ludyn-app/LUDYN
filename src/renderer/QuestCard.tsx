import type { ReactNode } from 'react';
import { t } from './i18n.ts';
import { Icon } from './icons.tsx';
import './quest-card.css';

// One piece of work drawn like a decision card on the desk, small: a band in the colour of its state with a big pale sign,
// the state in words on a black tag, the title on dotted paper. On the ticket, on the work board and in the assign panel.

export type QuestLook = 'doing' | 'back' | 'next' | 'yours' | 'open' | 'done';
/** The drawn sign of a look; the others keep their character (or the place in line). */
const DRAWN: Partial<Record<QuestLook, string>> = { doing: 'sign/doing', back: 'sign/returned', yours: 'sign/review', open: 'sign/open' };
const SIGN: Record<QuestLook, string> = { doing: '▶', back: '↩', next: '⋯', yours: '✓', open: '✎', done: '✓' };

/** 退回過: beside 正在做, wherever a quest that was sent back is being done again. */
export const DoneAgain = () => (
  <span className="qc__again" data-testid="done-again">
    {t('state.hand.again')}
  </span>
);

/** The band. `time`: the clock box; `face`: whose it is, on the band's right. */
export function QuestBand({ look, label, again = false, sign, time, face }: { look: QuestLook; label: string; /** Being done after it was sent back. */ again?: boolean; sign?: string; time?: string; face?: ReactNode }) {
  return (
    <span className="qc__band" data-face={face !== undefined}>
      <span className="qc__sign" aria-hidden="true">
        {sign ?? (DRAWN[look] ? <Icon name={DRAWN[look]} className="qc__drawn" else={SIGN[look]} /> : SIGN[look])}
      </span>
      {look === 'doing' && <i className="qc__live" aria-hidden="true" />}
      <span className="qc__kind">{label}</span>
      {again && <DoneAgain />}
      {time && <span className="qc__time">{time}</span>}
      {face}
    </span>
  );
}

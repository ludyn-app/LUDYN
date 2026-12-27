import { useState, type ReactNode } from 'react';
import { t } from '../i18n.ts';
import { EXTRAS, type Kind, type Piece } from './office-plan.ts';

// The bar under the office while the furniture is being moved. The furniture itself is dragged in the room; here it is
// turned, put away, or another piece is brought in.

const ART: Record<Kind, ReactNode> = {
  desk: <path d="M2.6 12h18.8M4.4 12v7M19.6 12v7M8 4.6h8v5H8zM12 9.6V12" />,
  plant: <path d="M8 15h8l-1.2 5.4H9.2zM12 15V9M12 10.6C8 10.6 6 8.4 6 5c3.6 0 6 1.8 6 5.6zM12 12c0-3.4 2-5.2 5.6-5.2 0 3.4-2 5.2-5.6 5.2z" />,
  shelf: <path d="M4.4 3h15.2v18H4.4zM4.4 9h15.2M4.4 15h15.2M8 5v4M11 5.6V9M15 11v4M12 11v4M8 17v4" />,
  lamp: <path d="M8 3h8l2.4 7H5.6zM12 10v10.4M8 20.8h8" />,
  rug: <path d="M3 7h18v10H3zM6 10h12v4H6zM3 17v2.4M8 17v2.4M16 17v2.4M21 17v2.4" />,
  sofa: <path d="M5 11V6.4h14V11M2.8 11h3v4h12.4v-4h3v8H2.8zM5.6 19v1.8M18.4 19v1.8" />,
  table: <path d="M3 9.6h18M5.4 9.6V18M18.6 9.6V18" />,
  meet: <><ellipse cx="12" cy="12" rx="7" ry="4" /><circle cx="6" cy="4.6" r="1.6" /><circle cx="18" cy="4.6" r="1.6" /><circle cx="6" cy="19.4" r="1.6" /><circle cx="18" cy="19.4" r="1.6" /></>,
  tea: <path d="M5 8h11v6.4a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4zM16 9.6h1.6a2.4 2.4 0 0 1 0 4.8H16M8.4 5.4V3M12.6 5.4V3" />,
  cooler: <path d="M8 3h8v6.4H8zM6.4 9.4h11.2V21H6.4zM10 13.4h4v2.6h-4z" />,
};
const Icon = ({ name }: { name: Kind }) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ART[name]}
  </svg>
);

export function OfficeArrange({ held, said, canUndo, moved, onTurn, onPutAway, onAdd, onUndo, onPlain, onDone }: {
  held: Piece | null;
  /** What just could not be done. */
  said: string | null;
  canUndo: boolean;
  /** Something stands elsewhere than the plan has it. */
  moved: boolean;
  onTurn(): void;
  onPutAway(): void;
  onAdd(kind: Kind): void;
  onUndo(): void;
  onPlain(): void;
  onDone(): void;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <section className="officebar" data-testid="office-bar" aria-label={t('do.office.arrange')}>
      {adding && (
        <div className="officebar__extras" data-testid="office-extras">
          {EXTRAS.map((kind) => (
            <button key={kind} type="button" data-testid={`office-add-${kind}`} onClick={() => (setAdding(false), onAdd(kind))}>
              <Icon name={kind} />
              {t(`name.office.piece.${kind}`)}
            </button>
          ))}
        </div>
      )}
      <p className="officebar__say" role="status" data-wrong={said !== null} data-testid="office-bar-say">
        {said ?? (held ? t('say.office.held', { piece: t(`name.office.piece.${held.kind}`) }) : t('say.office.arranging'))}
      </p>
      <div className="officebar__row">
        <button type="button" className="button" data-testid="office-turn" disabled={!held || held.kind === 'plant' || held.kind === 'lamp'} onClick={onTurn}>
          {t('do.office.turn')}
        </button>
        <button type="button" className="button" data-testid="office-put-away" disabled={!held || held.kind === 'desk'} onClick={onPutAway}>
          {t('do.office.putAway')}
        </button>
        <button type="button" className="button" data-testid="office-add" aria-expanded={adding} onClick={() => setAdding(!adding)}>
          {t('do.office.add')}
        </button>
        <span className="officebar__gap" />
        <button type="button" className="button" data-testid="office-undo" disabled={!canUndo} onClick={onUndo}>
          {t('do.office.undo')}
        </button>
        <button type="button" className="button" data-testid="office-plain-plan" disabled={!moved} onClick={onPlain}>
          {t('do.office.plainPlan')}
        </button>
        <button type="button" className="button button--primary" data-testid="office-arranged" onClick={onDone}>
          {t('do.office.arranged')}
        </button>
      </div>
    </section>
  );
}

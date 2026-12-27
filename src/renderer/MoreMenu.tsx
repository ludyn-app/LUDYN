import { useEffect, useRef, useState } from 'react';
import { t } from './i18n.ts';
import { Icon } from './icons.tsx';
import { useCoversPlay } from './play-cover.ts';

export type MoreItem = { testId: string; label: string; onPick(): void; danger?: boolean; pressed?: boolean; /** A drawn icon before the words ('action/edit'). */ icon?: string } | 'line';

/**
 * "⋯": the secondary actions past the three that may show. A destructive item comes last, under a line, in vermilion
 * words. Closes on Escape, on a pick and on a click outside.
 */
export function MoreMenu({ items, testId, className, label, name }: { items: MoreItem[]; testId: string; className?: string; label?: string; /** What the ⋯ is called. */ name?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement | null>(null);
  // An open menu pauses the play window's native page, which would otherwise lie over it.
  useCoversPlay(open);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => !box.current?.contains(event.target as Node) && setOpen(false);
    const key = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <span className={`moremenu ${className ?? ''}`} ref={box}>
      <button type="button" className="button moremenu__button" aria-label={name ?? label ?? t('name.moreActions')} title={name ?? label ?? t('name.moreActions')} aria-haspopup="menu" aria-expanded={open} data-testid={testId} onClick={() => setOpen(!open)}>
        {label ?? <Icon name="action/more" size={18} className="icon--solo" else="⋯" />}
      </button>
      {open && (
        <span className="moremenu__list" role="menu" data-testid={`${testId}-menu`}>
          {items.map((item, index) =>
            item === 'line' ? (
              <hr key={`line-${index}`} />
            ) : (
              <button
                key={item.testId}
                type="button"
                role="menuitem"
                className={item.danger ? 'moremenu__danger' : undefined}
                data-testid={item.testId}
                aria-pressed={item.pressed}
                onClick={() => (setOpen(false), item.onPick())}
              >
                {item.icon && <Icon name={item.icon} size={16} className="icon--lead" />}
                {item.label}
              </button>
            ),
          )}
        </span>
      )}
    </span>
  );
}

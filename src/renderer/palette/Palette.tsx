import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n.ts';
import { useCoversPlay } from '../play-cover.ts';
import { findEntries, type PaletteEntry } from './find.ts';
import './palette.css';

/** The command palette: arrows choose, Enter goes, Esc closes; the keyboard goes back. */
export function Palette({ entries, onClose }: { entries: readonly PaletteEntry[]; onClose(): void }) {
  const [written, setWritten] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const before = useRef<HTMLElement | null>(null);
  const id = useId();
  useCoversPlay(true);
  const { go, act } = useMemo(() => findEntries(entries, written), [entries, written]);
  const shown = [...go, ...act];
  const chosen = Math.min(at, Math.max(0, shown.length - 1));
  useEffect(() => {
    before.current = document.activeElement as HTMLElement | null;
    box.current?.focus();
  }, []);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [chosen, written]);
  const close = () => {
    onClose();
    before.current?.focus?.();
  };
  const take = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    onClose();
    entry.run();
  };
  const onKey = (event: KeyboardEvent) => {
    // Choosing a word while writing Chinese: Enter and the arrows are the input method's.
    if (event.nativeEvent.isComposing) return;
    event.stopPropagation();
    if (event.key === 'Escape') close();
    else if (event.key === 'Enter') take(shown[chosen]);
    else if (event.key === 'ArrowDown') setAt(Math.min(chosen + 1, shown.length - 1));
    else if (event.key === 'ArrowUp') setAt(Math.max(chosen - 1, 0));
    else if (event.key !== 'Tab') return;
    // Tab stays in the box: it is the one place to write.
    event.preventDefault();
  };
  const group = (name: string, some: PaletteEntry[], from: number) =>
    some.length > 0 && (
      <div role="group" aria-label={name}>
        <div className="palette__group" aria-hidden="true">
          {name}
        </div>
        {some.map((entry, index) => (
          <div
            key={entry.id}
            id={`${id}-${from + index}`}
            role="option"
            aria-selected={from + index === chosen}
            className="palette__entry"
            data-testid="palette-entry"
            data-kind={entry.kind}
            onMouseMove={() => from + index !== chosen && setAt(from + index)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => take(entry)}
          >
            <span className="palette__text">{entry.text}</span>
            {entry.where && <span className="palette__kind">{entry.where}</span>}
            <span className="palette__kind">{t(`name.palette.kind.${entry.kind}`)}</span>
          </div>
        ))}
      </div>
    );
  return createPortal(
    <div className="palette__veil" data-testid="palette" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={t('name.palette')} onKeyDown={onKey}>
        <input
          ref={box}
          className="palette__box"
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={shown.length > 0 ? `${id}-${chosen}` : undefined}
          aria-label={t('say.palette.write')}
          placeholder={t('say.palette.write')}
          data-testid="palette-box"
          value={written}
          onChange={(event) => {
            setWritten(event.target.value);
            setAt(0);
          }}
        />
        <div className="palette__list" id={`${id}-list`} role="listbox" aria-label={t('name.palette')} ref={list}>
          {shown.length === 0 && (
            <p className="palette__none" role="status" data-testid="palette-none">
              {t('say.palette.none')}
            </p>
          )}
          {group(t('name.palette.go'), go, 0)}
          {group(t('name.palette.act'), act, go.length)}
        </div>
        <p className="palette__foot">{t('say.palette.how')}</p>
      </div>
    </div>,
    document.body,
  );
}

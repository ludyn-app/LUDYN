import { useEffect, useState } from 'react';
import { BUST_KEYS, EXPRESSIONS, HEAD_KEYS, type Expression } from './heads.tsx';
import { forceExpression, useForcedExpressions } from './head-test.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { avatarUrl, Pose } from './ui.tsx';

/** Looked for by scripts/check-formal-build.mjs: this panel must not be in a formal build. */
export const HEAD_TEST_MARKER = 'LUDYN_HEAD_TEST';

/**
 * The development build's expression switch (head-test.ts), opened with Ctrl+Shift+F11. A small panel that does not cover
 * the page: for each default member's head, follow the member or hold one expression; "all" holds every head at once; the
 * round goes through the six expressions, to watch the change in every place. Not built into a formal build.
 */
export default function HeadTest({ data, onClose }: { data: LiveData; onClose(): void }) {
  const forced = useForcedExpressions();
  const [round, setRound] = useState(false);
  const [hexes, setHexes] = useState(false);

  // The round: every head one expression further every 1.5 s.
  useEffect(() => {
    if (!round) return;
    let step = 0;
    const id = setInterval(() => {
      step = (step + 1) % EXPRESSIONS.length;
      for (const key of HEAD_KEYS) forceExpression(key, EXPRESSIONS[step]!);
    }, 1500);
    return () => clearInterval(id);
  }, [round]);

  const all = (expression: Expression | null) => {
    setRound(false);
    for (const key of HEAD_KEYS) forceExpression(key, expression);
  };
  const nameOf = (key: string) => data.roles.find((role) => role.id === key)?.memberName ?? key;
  // In the roster's own order (the role list), not the folders' alphabetical one.
  const order = (key: string) => {
    const at = data.roles.findIndex((role) => role.id === key);
    return at === -1 ? Number.MAX_SAFE_INTEGER : at;
  };
  const keys = [...HEAD_KEYS].sort((a, b) => order(a) - order(b));
  const label = (expression: Expression) => t(`name.headTest.${expression}` as MessageKey);

  return (
    <aside className="headtest" data-testid="head-test" data-marker={HEAD_TEST_MARKER} aria-label={t('name.headTest.panel')}>
      <header className="headtest__head">
        <strong>{t('name.headTest.panel')}</strong>
        <button type="button" className="button" data-testid="head-test-close" onClick={onClose}>
          {t('do.close')}
        </button>
      </header>
      <div className="headtest__row" data-testid="head-test-all">
        <span className="headtest__who">{t('name.headTest.all')}</span>
        <button type="button" className="button" data-testid="head-test-all-real" onClick={() => all(null)}>
          {t('do.headTest.real')}
        </button>
        {EXPRESSIONS.map((expression) => (
          <button key={expression} type="button" className="button" data-testid={`head-test-all-${expression}`} onClick={() => all(expression)}>
            {label(expression)}
          </button>
        ))}
        <button type="button" className="button" data-testid="head-test-round" aria-pressed={round} onClick={() => setRound(!round)}>
          {t('do.headTest.round')}
        </button>
        <button type="button" className="button" data-testid="head-test-hexes-open" aria-pressed={hexes} onClick={() => setHexes(!hexes)}>
          {t('do.headTest.hexes')}
        </button>
      </div>
      {/* The busts in the crew column's own hexagon (the same Pose, the full column's size), six expressions in a row: to set
          beside the user's hex.png. */}
      {hexes && (
        <div className="lineup headtest__hexes" data-testid="head-test-hexes">
          {BUST_KEYS.map((key) => (
            <div key={key} className="headtest__hexrow" data-role={key}>
              {EXPRESSIONS.map((expression) => (
                <Pose key={expression} avatar={key} situation={expression} fixed />
              ))}
            </div>
          ))}
        </div>
      )}
      {keys.map((key) => (
        <div key={key} className="headtest__row" data-testid="head-test-role" data-role={key}>
          {/* Both sets side by side, to look at: safe (the masked places) and full (the unmasked ones). */}
          <img className="headtest__face" src={avatarUrl(key, forced[key] ?? 'fresh', 'safe')} alt="" data-art="expressions" data-set="safe" />
          <img className="headtest__face" src={avatarUrl(key, forced[key] ?? 'fresh', 'full')} alt="" data-art="expressions" data-set="full" />
          <span className="headtest__who">{nameOf(key)}</span>
          <button type="button" className="button" aria-pressed={!forced[key]} data-testid={`head-test-${key}-real`} onClick={() => forceExpression(key, null)}>
            {t('do.headTest.real')}
          </button>
          {EXPRESSIONS.map((expression) => (
            <button key={expression} type="button" className="button" aria-pressed={forced[key] === expression} data-testid={`head-test-${key}-${expression}`} onClick={() => forceExpression(key, expression)}>
              {label(expression)}
            </button>
          ))}
        </div>
      ))}
    </aside>
  );
}

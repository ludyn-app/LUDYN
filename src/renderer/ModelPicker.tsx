import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { CliId } from '../shared/api-types.ts';
import { baseOf, FAMILIES, FAST_MODE, fastFit, MODEL_CATALOG, ONE_M, versionOf, type CatalogEntry, type ModelName } from '../shared/model-catalog.ts';
import { effortWord } from '../shared/usage.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { hasExpressions, headUrl } from './heads.tsx';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { Icon } from './icons.tsx';
import { hasWide, useModelNames } from './model-live.ts';
import { Sfx } from './Sfx.tsx';
import { avatarUrl, formatDateTime } from './ui.tsx';
import './model-picker.css';

/**
 * The model and the effort of a member, in the head's card, in 請人進來's "adjust" and in the member's own form. Every
 * model is on screen at once: pointing at one shows it on the big board, a click chooses it, with a short burst; the
 * stronger the choice, the bigger. The effort is a slider. For Claude Code there is fast mode too.
 */

const CRY = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
type Cry = (typeof CRY)[number];
const cryOf = (effort: string): Cry | null => ((CRY as readonly string[]).includes(effort) ? (effort as Cry) : null);
/** The face follows the effort: resting, calm, at work, asking, worn out. */
const FACE: Record<Cry, string> = { low: 'break', medium: 'fresh', high: 'working', xhigh: 'asking', max: 'crashed', ultra: 'crashed' };
/** How loud a choice is, 1 to 4: Claude Code's families by strength, everything else in between. */
const loudOf = (cli: CliId, value: string): number => {
  if (cli !== 'claude-code') return 3;
  const at = FAMILIES.indexOf(value === 'best' ? 'opus' : value);
  return at < 0 ? 2 : at + 1;
};
const shortEffort = (value: string): string => {
  const word = effortWord(value);
  return word ? t(`name.usage.effort.${word}` as MessageKey) : value;
};
const still = () => document.documentElement.dataset.motion === 'off' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A star of 14 points, long and short in turn. */
const STAR = Array.from({ length: 28 }, (_, i) => {
  const angle = (i / 28) * Math.PI * 2 - Math.PI / 2;
  const reach = i % 2 === 0 ? 50 - (i % 4 === 0 ? 0 : 7) : 27;
  return `${(50 + Math.cos(angle) * reach).toFixed(1)},${(50 + Math.sin(angle) * reach).toFixed(1)}`;
}).join(' ');

interface Props {
  client: ApiClient;
  onEvent: LiveData['onEvent'];
  cli: CliId;
  model: string;
  effort: string;
  fast: boolean;
  onModel(value: string): void;
  onEffort(value: string): void;
  onFast(on: boolean): void;
  avatar?: string | undefined;
  name?: string | undefined;
  /** What the member does; '' for none. */
  job?: string | undefined;
}

export function ModelPicker({ client, onEvent, cli, model, effort, fast, onModel, onEffort, onFast, avatar, name, job }: Props) {
  const { names, busy, refresh } = useModelNames(client, onEvent);
  // The marks of the new ones shown here are seen once this is closed.
  const anyNew = useRef(false);
  anyNew.current = cli === 'claude-code' && names.some((one) => one.before !== null);
  useEffect(() => () => void (anyNew.current && client.modelNamesSeen().catch(() => {})), [client]);

  const models = MODEL_CATALOG[cli].models;
  const known = (value: string) => value === '' || models.some((entry) => entry.value === value);
  const [typing, setTyping] = useState(!known(model));
  useEffect(() => setTyping(!known(model)), [cli]); // eslint-disable-line react-hooks/exhaustive-deps

  // The burst of a choice: one at a time, with a key of its own so that the same choice bursts again.
  const [pop, setPop] = useState<{ value: string; key: number } | null>(null);
  const choose = (value: string) => {
    setTyping(false);
    onModel(value);
    if (!still()) setPop({ value, key: Date.now() });
  };
  const [rush, setRush] = useState(0);
  const cry = cryOf(effort);
  return (
    <div className="zap" data-testid="power" data-heat={cry ?? 'none'} data-who={Boolean(avatar || name)}>
      {(avatar || name) && (
        <div className="zap__who" data-heat={cry ?? 'none'}>
          {avatar && (
            <span className="zap__face" key={`face-${rush}`}>
              <img src={hasExpressions(avatar) ? headUrl(avatar, cry ? FACE[cry] : 'fresh', 'safe') : avatarUrl(avatar)} alt="" data-testid="power-face" data-face={cry ? FACE[cry] : 'fresh'} />
            </span>
          )}
          {name && <b className="zap__whoname">{name}</b>}
          {job && <span className="zap__job">{job}</span>}
        </div>
      )}
      <Source cli={cli} names={names} busy={busy} onRefresh={refresh} />
      <Roster cli={cli} models={models} names={names} model={model} typing={typing} pop={pop} choose={choose} onOwn={() => (setTyping(true), onModel(''))} fast={fast} onFast={onFast} />
      {typing && <input className="input zap__own" data-testid="model-own-text" maxLength={100} value={model} aria-label={t('name.member.model')} placeholder={t('say.member.modelPlaceholder')} autoFocus onChange={(event) => onModel(event.target.value)} />}
      <EffortRail efforts={MODEL_CATALOG[cli].efforts} effort={effort} cry={cry} rush={rush} onRush={() => setRush((n) => n + 1)} onEffort={onEffort} />
    </div>
  );
}

/** Where the list is from and when, and a way to look again. */
function Source({ cli, names, busy, onRefresh }: { cli: CliId; names: readonly ModelName[]; busy: boolean; onRefresh(): void }) {
  const latest = names.reduce((at, one) => (one.at > at ? one.at : at), '');
  const fromMembers = cli === 'claude-code' && latest !== '';
  return (
    <div className="livesrc" data-testid="model-source" data-source={fromMembers ? 'members' : 'builtin'}>
      <div className="livesrc__line">
        <span className="livesrc__dot" data-source={fromMembers ? 'members' : 'builtin'} aria-hidden="true" />
        <span>{busy ? t('state.live.refreshing') : fromMembers ? t('say.live.fromMembers', { at: formatDateTime(latest) }) : t('say.live.builtin', { at: MODEL_CATALOG[cli].checked })}</span>
        {fromMembers && (
          <button type="button" className="livesrc__again" data-testid="model-refresh" disabled={busy} onClick={onRefresh}>
            {t('do.live.refresh')}
          </button>
        )}
      </div>
      {cli === 'codex' && <p className="livesrc__small">{t('say.live.codexTodo')}</p>}
    </div>
  );
}

interface RosterProps {
  cli: CliId;
  models: readonly CatalogEntry[];
  names: readonly ModelName[];
  model: string;
  typing: boolean;
  pop: { value: string; key: number } | null;
  choose(value: string): void;
  onOwn(): void;
  fast: boolean;
  onFast(on: boolean): void;
}

const Stars = ({ upTo }: { upTo: number }) => (
  <span className="zapdeck__stars" aria-hidden="true">
    {FAMILIES.map((family, index) => (
      <i key={family} data-on={index <= upTo}>
        ★
      </i>
    ))}
  </span>
);

function Roster({ cli, models, names, model, typing, pop, choose, onOwn, fast, onFast }: RosterProps) {
  const claude = cli === 'claude-code';
  const plain = models.filter((one) => !one.value.endsWith(ONE_M));
  const main = claude ? FAMILIES.flatMap((family) => plain.find((one) => one.value === family) ?? []) : plain;
  const others = claude ? plain.filter((one) => !FAMILIES.includes(one.value)) : [];
  const wide = model.endsWith(ONE_M);
  const chosen = typing ? null : (plain.find((one) => one.value === baseOf(model)) ?? null);
  const [peek, setPeek] = useState<CatalogEntry | null>(null);
  const shown = peek ?? chosen;
  const peeking = peek !== null && peek.value !== chosen?.value;
  const reported = (value: string) => names.find((one) => one.alias === (value === 'best' ? 'opus' : value));
  /** Only the number: the name stands beside it. */
  const number = (value: string) => (claude ? (/\d+(?:\.\d+)*$/.exec(versionOf(value, names) ?? '')?.[0] ?? '') : '');
  const pick = (one: CatalogEntry) => {
    setPeek(null);
    if (typing || one.value !== baseOf(model)) choose(wide && hasWide(cli, one.value) ? one.value + ONE_M : one.value);
  };
  const point = (one: CatalogEntry) => ({ onMouseEnter: () => setPeek(one), onMouseLeave: () => setPeek(null), onFocus: () => setPeek(one), onBlur: () => setPeek(null) });
  const loud = loudOf(cli, shown?.value ?? '');
  const fit = fastFit(cli, model, names);
  const usable = fit === 'yes' || fit === 'older';
  const [zap, setZap] = useState(0);
  const toggleFast = () => {
    onFast(!fast);
    if (!fast && !still()) setZap(Date.now());
  };
  const isNew = shown ? (reported(shown.value)?.before ?? null) : null;
  return (
    <div className="zsel" data-testid="model-select">
      <div className="zsel__stage">
        {shown && pop && baseOf(pop.value) === shown.value && !peeking && (
          <span className="zap__fx" key={pop.key} data-testid="model-burst" data-loud={loud} aria-hidden="true">
            <svg viewBox="0 0 100 100" className="zap__star">
              <polygon points={STAR} />
            </svg>
            {Array.from({ length: 4 + loud * 2 }, (_, i) => (
              <i key={i} className="zap__puff" style={{ ['--a' as string]: `${(i / (4 + loud * 2)) * 360 + 12}deg` }} />
            ))}
            <em className="zap__word">
              <Sfx text={t(`say.burst.sfx.${loud}` as MessageKey)} level={loud} />
            </em>
          </span>
        )}
        <div key={shown?.value ?? (typing ? 'own' : 'default')} className="zsel__hero" data-testid="model-board" data-peek={peeking} data-on={Boolean(shown)} aria-live="polite">
          {peeking && <span className="zsel__peektag">{t('name.select.peek')}</span>}
          {shown ? (
            <>
              {FAMILIES.includes(shown.value) && <Stars upTo={FAMILIES.indexOf(shown.value)} />}
              <b className="zsel__name">
                {shown.value}
                {number(shown.value) && <span className="zapdeck__ver">{number(shown.value)}</span>}
                {isNew && (
                  <span className="livenow__new" data-testid="model-new" title={t('say.live.newTip', { before: isNew })}>
                    {t('name.live.new')}
                  </span>
                )}
              </b>
              {shown.value === 'best' && <span className="livenow__now">{t('name.live.sameAs', { alias: 'opus' })}</span>}
              {isNew && <span className="livenow__now">{t('name.live.now', { name: reported(shown.value)!.name })}</span>}
              {claude && FAMILIES.includes(shown.value) && !reported(shown.value) && <span className="livenow__now" data-unseen="true">{t('say.live.unseen')}</span>}
              {shown.note && <small className="zsel__note">{t(shown.note as MessageKey)}</small>}
            </>
          ) : (
            <>
              <b className="zsel__name">{typing ? model || t('do.member.ownModel') : t('name.usage.cliDefault')}</b>
              <small className="zsel__note">{typing ? t('say.member.modelPlaceholder') : t('say.power.defaultModel')}</small>
            </>
          )}
        </div>
      </div>

      {claude && (
        <div className="zfastrow">
          <span className="zapdeck__ctx" role="group" aria-label={t('name.deck.ctx')}>
            <span>{t('name.deck.ctx')}</span>
            <button type="button" aria-pressed={!wide} data-testid="ctx-standard" onClick={() => wide && choose(baseOf(model))}>
              {t('name.deck.ctxStandard')}
            </button>
            <button type="button" aria-pressed={wide} data-testid="ctx-1m" disabled={!chosen || !hasWide(cli, chosen.value)} onClick={() => chosen && !wide && choose(chosen.value + ONE_M)}>
              1M
            </button>
          </span>
          <button type="button" className="zfast" aria-pressed={fast && usable} disabled={!usable} data-testid="fast-mode" onClick={toggleFast}>
            <span className="zfast__bolt" aria-hidden="true">
              <Icon
                name="badge/fast"
                size={20}
                else={
                  <svg viewBox="0 0 24 24">
                    <path d="M13.5 1.5 4 13.2h6.3L8.8 22.5 20 9.6h-6.6z" />
                  </svg>
                }
              />
            </span>
            <span className="zfast__label">{t('name.fast.label')}</span>
            <span className="zfast__state">{fast && usable ? 'ON' : 'OFF'}</span>
            {zap > 0 && fast && (
              <span className="zfast__flash" key={zap} aria-hidden="true">
                <Sfx text={t('say.fast.sfx')} level={4} />
              </span>
            )}
          </button>
          <small className="zfast__why" data-testid="fast-why" data-fit={fit}>
            {fit === 'no' ? t('say.fast.no') : fit === 'terminal' ? t('say.fast.terminal', { now: versionOf(model, names) ?? model }) : `${fit === 'older' ? t('say.fast.older', { now: versionOf(model, names) ?? model, fallback: FAST_MODE.instead.name }) + (getLocale() === 'en' ? ' ' : '') : ''}${t('say.fast.what')}`}
          </small>
        </div>
      )}

      <div className="zsel__tiles" role="group" aria-label={t('name.member.model')} data-count={main.length}>
        {main.map((one) => (
          <button key={one.value} type="button" className="zsel__tile" aria-pressed={chosen?.value === one.value} data-testid={`model-${one.value}`} data-loud={loudOf(cli, one.value)} {...point(one)} onClick={() => pick(one)}>
            {claude && <Stars upTo={FAMILIES.indexOf(one.value)} />}
            <b>{one.value}</b>
            {claude && <span className="zsel__tilever">{number(one.value)}</span>}
            {reported(one.value)?.before && <i className="zapdeck__dot" role="img" aria-label={t('name.live.new')} />}
            {chosen?.value === one.value && <i className="zap__check" aria-hidden="true" />}
          </button>
        ))}
      </div>
      <div className="zsel__others" role="group" aria-label={t('name.select.others')}>
        <span className="zsel__otherslabel">{t('name.select.others')}</span>
        <button type="button" className="zapdeck__tab zapdeck__tab--plain" aria-pressed={model === '' && !typing} data-testid="model-default" onClick={() => choose('')}>
          {t('name.usage.cliDefault')}
        </button>
        {others.map((one) => (
          <button key={one.value} type="button" className="zapdeck__tab" aria-pressed={chosen?.value === one.value} data-testid={`model-${one.value === 'default' ? 'account-default' : one.value}`} {...point(one)} onClick={() => pick(one)}>
            {one.value}
          </button>
        ))}
        <button type="button" className="zapdeck__tab zapdeck__tab--plain" aria-pressed={typing} data-testid="model-own" onClick={onOwn}>
          {t('do.member.ownModel')}
        </button>
      </div>
    </div>
  );
}

interface RailProps {
  efforts: readonly string[];
  effort: string;
  cry: Cry | null;
  /** Counts the changes, so that each one bobs and shouts once. */
  rush: number;
  onRush(): void;
  onEffort(value: string): void;
}

/** The effort: a slider with a handle to drag, or the arrow keys. */
function EffortRail({ efforts, effort, cry, rush, onRush, onEffort }: RailProps) {
  const effortAt = efforts.indexOf(effort);
  const last = efforts.length - 1;
  const at = (index: number) => (last < 1 ? 50 : (index / last) * 100);
  const [puffs, setPuffs] = useState<Array<{ id: number; x: number; size: number }>>([]);
  const [dragging, setDragging] = useState(false);
  const serial = useRef(0);
  const current = useRef(effort);
  current.current = effort;
  const puffAt = (x: number, level: number) => {
    if (still()) return;
    const id = ++serial.current;
    setPuffs((all) => [...all.slice(-14), { id, x, size: 14 + level * 5 }]);
    window.setTimeout(() => setPuffs((all) => all.filter((one) => one.id !== id)), 900);
  };
  const choose = (index: number, trail = true) => {
    const to = Math.max(0, Math.min(last, index));
    const next = efforts[to]!;
    if (next === current.current) return;
    const from = Math.max(0, efforts.indexOf(current.current));
    current.current = next;
    onEffort(next);
    if (trail) for (let i = Math.min(from, to); i <= Math.max(from, to); i++) puffAt(at(i), to);
    onRush();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 1, PageDown: -1 }[event.key];
    if (step !== undefined) choose(effortAt < 0 ? (step > 0 ? 0 : last) : effortAt + step);
    else if (event.key === 'Home') choose(0);
    else if (event.key === 'End') choose(last);
    else return;
    event.preventDefault();
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const host = event.currentTarget;
    const box = host.getBoundingClientRect();
    host.focus();
    setDragging(true);
    const toIndex = (x: number) => Math.round(((x - box.left) / box.width) * last);
    let lastX = event.clientX;
    choose(toIndex(event.clientX));
    const move = (one: PointerEvent) => {
      choose(toIndex(one.clientX), false);
      if (Math.abs(one.clientX - lastX) <= 12) return;
      puffAt(Math.max(0, Math.min(100, ((one.clientX - box.left) / box.width) * 100)), Math.max(0, efforts.indexOf(current.current)));
      lastX = one.clientX;
    };
    const up = () => {
      setDragging(false);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    event.preventDefault();
  };
  const place = Math.max(0, effortAt);
  return (
    <>
      <div className="zap__head zap__head--effort">
        {t('name.member.effort')}
        <button type="button" className="zap__default" aria-pressed={effort === ''} data-testid="pick-effort-default" onClick={() => onEffort('')}>
          {t('do.power.cliDecides')}
        </button>
      </div>
      <div
        className="zap__rail"
        role="slider"
        tabIndex={0}
        aria-label={t('name.member.effort')}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={place}
        aria-valuetext={effort === '' ? t('name.usage.effortDefault') : shortEffort(effort)}
        data-testid="power-effort"
        data-value={effort}
        data-off={effortAt < 0}
        data-dragging={dragging}
        style={{ ['--heat' as string]: last < 1 ? 0 : place / last, ['--at' as string]: `${at(place)}%`, ['--atn' as string]: at(place) / 100 }}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
      >
        <span className="zap__track" aria-hidden="true">
          <span className="zap__fill" />
          <span className="zap__streaks" />
        </span>
        {efforts.map((value, index) => (
          <span key={value} className="zap__notch" data-on={effortAt >= 0 && index <= effortAt} style={{ left: `${at(index)}%` }} aria-hidden="true" />
        ))}
        {puffs.map((one) => (
          <i key={one.id} className="zap__smoke" style={{ left: `${one.x}%`, ['--s' as string]: `${one.size}px` }} aria-hidden="true" />
        ))}
        {effortAt >= 0 && (
          <span className="zap__knob" aria-hidden="true" data-edge={effortAt === 0 ? 'start' : effortAt >= last - 1 ? 'end' : 'middle'}>
            <span className="zap__bubble" key={`b-${rush}`}>
              {cry ? t(`say.power.cry.${cry}` as MessageKey) : shortEffort(effort)}
            </span>
          </span>
        )}
        {rush > 0 && effortAt >= 0 && !still() && (
          <em className="zap__rush" key={`r-${rush}`} data-level={effortAt} aria-hidden="true">
            <Sfx text={t('say.burst.rush')} level={Math.min(4, Math.max(1, effortAt))} />
          </em>
        )}
      </div>
      <div className="zap__labels" aria-hidden="true">
        {efforts.map((value, index) => (
          <span key={value} data-on={index === effortAt} style={{ left: `${at(index)}%` }}>
            {shortEffort(value)}
          </span>
        ))}
      </div>
      <p className="zap__hint">{effortAt < 0 ? t('say.power.defaultEffort') : t('say.burst.drag')}</p>
    </>
  );
}

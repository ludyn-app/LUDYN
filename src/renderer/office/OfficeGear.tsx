import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t, type MessageKey } from '../i18n.ts';
import { DRAWS, EFFECTS, FLOORS, GRAINS, NOTE_MAX, PLAIN_PAINT, REACH, SOFAS, TIMES, WALLS, type OfficeLook } from './office-look.ts';
import { arrange, footprint, PLAIN_WALLS, PLANS, ROOMS, SHOWS, SIZES, slotsOf, spot, type Piece, type Plan, type Show, type Size, type SlotId } from './office-plan.ts';

// The gear in the office's corner: four pages. The look (how it is drawn, its light and its colours), the room (how
// large, how the desks stand, and the way to move the furniture), the walls (which board shows what) and the camera.
// Every press shows at once in the room behind it; nothing has to be confirmed.

const ART: Record<string, ReactNode> = {
  day: <><circle cx="12" cy="12" r="4.4" /><path d="M12 2.6v3M12 18.4v3M2.6 12h3M18.4 12h3M5.4 5.4l2.1 2.1M16.5 16.5l2.1 2.1M18.6 5.4l-2.1 2.1M7.5 16.5l-2.1 2.1" /></>,
  dusk: <><path d="M6.8 15.5a5.2 5.2 0 0 1 10.4 0M2.6 15.5h18.8M6 19.4h12M12 4v3.2M4.6 8.6l2.2 1.8M19.4 8.6l-2.2 1.8" /></>,
  night: <path d="M18.6 14.6A7.8 7.8 0 0 1 9.4 5.2a7.8 7.8 0 1 0 9.2 9.4z" />,
  clock: <><circle cx="12" cy="12" r="8.4" /><path d="M12 7v5.2l3.6 2" /></>,
  pixel: <path d="M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z" />,
  smooth: <><circle cx="12" cy="12" r="7.6" /><path d="M8.6 10.4a4.4 4.4 0 0 1 3.4-2.6" /></>,
  retro: <path d="M12 3.6 19.6 8v8L12 20.4 4.4 16V8zM4.4 8 12 12.4 19.6 8M12 12.4v8" />,
  // what a board shows
  members: <><circle cx="8.4" cy="8.4" r="3.2" /><path d="M2.8 19c.4-3.6 2.4-5.4 5.6-5.4s5.2 1.8 5.6 5.4M15 5.6a3.2 3.2 0 0 1 0 5.8M16.8 14c2.6.5 4 2.2 4.4 5" /></>,
  quests: <path d="M5 3.6h14v16.8H5zM8.6 8h6.8M8.6 12h6.8M8.6 16h4" />,
  usage: <path d="M4 19.6V13M9.4 19.6V8M14.8 19.6v-9M20 19.6V4.4" />,
  context: <><path d="M4 16.8a8.4 8.4 0 1 1 16 0" /><path d="m12 14.6 4-5" /></>,
  doing: <path d="M4 6.4h10M4 12h7M4 17.6h5M14 12.6l7 4-7 4z" />,
  waiting: <><path d="M4.4 4.4h15.2v11H12l-4.6 4v-4h-3z" /><path d="M12 7.4v3M12 12.6v.1" /></>,
  accepted: <><circle cx="12" cy="12" r="8.4" /><path d="m8 12.4 2.8 2.8L16.4 9" /></>,
  note: <path d="M4.6 19.4 6 14.6 15.8 4.8l3.4 3.4L9.4 18zM13.6 7l3.4 3.4" />,
  none: <path d="M5 5h14v14H5zM5 19 19 5" />,
};
export const Art = ({ name, size = 22 }: { name: string; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ART[name]}
  </svg>
);

/** The room from above, small: the desks dark, the people's places as dots. */
function Above({ size, plan, pieces }: { size: Size; plan: Plan; pieces?: Piece[] | null }) {
  const { w, d } = ROOMS[size];
  return (
    <svg className="officegear__above" viewBox={`${-w / 2 - 0.3} ${-d / 2 - 0.3} ${w + 0.6} ${d + 0.6}`} aria-hidden="true">
      <rect x={-w / 2} y={-d / 2} width={w} height={d} className="officegear__ground" />
      {(pieces ?? arrange(size, plan)).map((piece) => {
        if (piece.kind === 'desk') {
          const [wide, deep] = piece.turn % 2 ? [0.4, 0.8] : [0.8, 0.4];
          const seat = spot(piece, 0, 0.72);
          return (
            <g key={piece.id} className="officegear__desk">
              <rect x={piece.x - wide} y={piece.z - deep} width={wide * 2} height={deep * 2} />
              <circle cx={seat.x} cy={seat.z} r="0.3" />
            </g>
          );
        }
        const foot = footprint(piece);
        return <rect key={piece.id} x={foot.x - foot.w} y={foot.z - foot.d} width={foot.w * 2} height={foot.d * 2} className="officegear__other" />;
      })}
    </svg>
  );
}

const PAGES = ['paint', 'layout', 'walls', 'camera'] as const;
type Page = (typeof PAGES)[number];

interface Props {
  look: OfficeLook;
  change(change: Partial<OfficeLook>): void;
  view: string;
  cameras: string[];
  onView(view: string): void;
  /** Start moving the furniture. */
  onArrange(): void;
}

export function OfficeGear({ look, change, view, cameras, onView, onArrange }: Props) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<Page>('paint');
  const [slot, setSlot] = useState<SlotId>('back1');
  const box = useRef<HTMLDivElement>(null);
  const gear = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => void (box.current?.contains(event.target as Node) || setOpen(false));
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      gear.current?.focus();
    };
    const root = box.current;
    window.addEventListener('pointerdown', away);
    root?.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', away);
      root?.removeEventListener('keydown', key);
    };
  }, [open]);
  const row = (name: 'draw' | 'grain' | 'time', values: readonly string[], drawn: boolean, off = false) => (
    <fieldset className="officegear__row" disabled={off}>
      <legend>{t(`name.office.set.${name}` as MessageKey)}</legend>
      <div className="officegear__choices" data-drawn={drawn}>
        {values.map((value) => (
          <button key={value} type="button" aria-pressed={look[name] === value} data-testid={`office-${name}-${value}`} onClick={() => change({ [name]: value })}>
            {drawn && <Art name={value} />}
            {t(`name.office.${name}.${value}` as MessageKey)}
          </button>
        ))}
      </div>
    </fieldset>
  );
  const swatches = (name: 'floor' | 'wall' | 'sofa', values: readonly string[]) => (
    <fieldset className="officegear__row">
      <legend>{t(`name.office.set.${name}` as MessageKey)}</legend>
      <div className="officegear__swatches">
        {values.map((value) => (
          <button key={value} type="button" aria-pressed={look[name] === value} data-testid={`office-${name}-${value}`} onClick={() => change({ [name]: value })}>
            <i data-of={name} data-colour={value} />
            {t(`name.office.${name}.${value}` as MessageKey)}
          </button>
        ))}
      </div>
    </fieldset>
  );
  const slider = (name: 'bright' | 'colour') => (
    <label className="officegear__slider">
      <span>{t(`name.office.set.${name}`)}</span>
      <input type="range" min={REACH[name][0]} max={REACH[name][1]} step={0.05} value={look[name]} data-testid={`office-${name}`} onChange={(event) => change({ [name]: Number(event.target.value) })} />
      <output>{Math.round(look[name] * 100)}%</output>
    </label>
  );
  /** Another size or plan: what the user had moved is set aside, not lost. */
  const rearrange = (next: { size?: Size; plan?: Plan }) => change({ ...next, pieces: null, ...(look.pieces ? { before: { size: look.size, plan: look.plan, pieces: look.pieces } } : {}) });
  const slots = slotsOf(look.size);
  const shown = slots.some((one) => one.id === slot) ? slot : 'back1';
  const hang = (show: Show) => change({ walls: { ...look.walls, [shown]: show } });
  const plain = (text: string, testId: string, act: () => void) => (
    <button type="button" className="officegear__plain" data-testid={testId} onClick={act}>
      {text}
    </button>
  );
  return (
    <div className="officegear" ref={box}>
      <button ref={gear} type="button" className="officegear__button" aria-expanded={open} aria-label={t('do.office.set')} title={t('do.office.set')} data-testid="office-gear" onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
          <path fill="currentColor" fillRule="evenodd" d="M10 2h4l.6 2.9 1.9.8L19 4.1 21.9 7l-1.6 2.5.8 1.9 2.9.6v0 0l-2.9.6-.8 1.9 1.6 2.5-2.9 2.9-2.5-1.6-1.9.8L14 22h-4l-.6-2.9-1.9-.8L5 19.9 2.1 17l1.6-2.5-.8-1.9L0 12l2.9-.6.8-1.9L2.1 7 5 4.1l2.5 1.6 1.9-.8zM12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6z" />
        </svg>
      </button>
      {open && (
        <section className="officegear__panel" aria-label={t('do.office.set')} data-testid="office-set" data-page={page}>
          <div className="officegear__pages" role="group" aria-label={t('do.office.set')}>
            {PAGES.map((one) => (
              <button key={one} type="button" aria-pressed={page === one} data-testid={`office-page-${one}`} onClick={() => setPage(one)}>
                {t(`name.office.page.${one}`)}
              </button>
            ))}
          </div>
          {page === 'paint' && (
            <>
              {row('draw', DRAWS, true)}
              {row('grain', GRAINS, false, look.draw === 'smooth')}
              {row('time', TIMES, true)}
              {swatches('floor', FLOORS)}
              {swatches('wall', WALLS)}
              {swatches('sofa', SOFAS)}
              <div className="officegear__row">
                {slider('bright')}
                {slider('colour')}
              </div>
              <fieldset className="officegear__row">
                <legend>{t('name.office.set.effects')}</legend>
                <div className="officegear__checks">
                  {EFFECTS.map((one) => (
                    <label key={one}>
                      <input type="checkbox" checked={look[one]} data-testid={`office-effect-${one}`} onChange={(event) => change({ [one]: event.target.checked })} />
                      {t(`name.office.effect.${one}`)}
                    </label>
                  ))}
                </div>
              </fieldset>
              {plain(t('do.office.plain'), 'office-plain', () => change(PLAIN_PAINT))}
            </>
          )}
          {page === 'layout' && (
            <>
              <fieldset className="officegear__row">
                <legend>{t('name.office.set.size')}</legend>
                <div className="officegear__cards" data-many="4">
                  {SIZES.map((size) => (
                    <button key={size} type="button" aria-pressed={look.size === size} data-testid={`office-size-${size}`} onClick={() => look.size !== size && rearrange({ size })}>
                      <span className="officegear__grow" style={{ width: `${(ROOMS[size].w / ROOMS.huge.w) * 100}%`, aspectRatio: `${ROOMS[size].w} / ${ROOMS[size].d}` }} />
                      <b>{t(`name.office.size.${size}`)}</b>
                      <small>{t('say.office.desks', { count: ROOMS[size].desks })}</small>
                    </button>
                  ))}
                </div>
              </fieldset>
              <fieldset className="officegear__row">
                <legend>{t('name.office.set.plan')}</legend>
                <div className="officegear__cards" data-many="3">
                  {PLANS.map((plan) => (
                    <button key={plan} type="button" aria-pressed={look.plan === plan && !look.pieces} data-testid={`office-plan-${plan}`} onClick={() => (look.plan !== plan || look.pieces) && rearrange({ plan })}>
                      <Above size={look.size} plan={plan} />
                      <b>{t(`name.office.plan.${plan}`)}</b>
                    </button>
                  ))}
                </div>
              </fieldset>
              <button
                type="button"
                className="officegear__move"
                data-testid="office-arrange"
                onClick={() => {
                  setOpen(false);
                  onArrange();
                }}
              >
                <Above size={look.size} plan={look.plan} pieces={look.pieces} />
                <span>
                  <b>{t('do.office.arrange')}</b>
                  <small>{look.pieces ? t('say.office.arranged') : t('say.office.arrange')}</small>
                </span>
              </button>
              {look.before && plain(t('do.office.takeBack'), 'office-take-back', () => change({ ...look.before!, before: look.pieces ? { size: look.size, plan: look.plan, pieces: look.pieces } : null }))}
            </>
          )}
          {page === 'walls' && (
            <>
              <p className="officegear__say">{t('say.office.walls')}</p>
              <div className="officegear__walls">
                {([2, 0] as const).map((wall) => {
                  const long = wall === 0 ? ROOMS[look.size].w : ROOMS[look.size].d;
                  return (
                    <div key={wall} className="officegear__wall" data-wall={wall} style={{ aspectRatio: `${long} / 2.8` }}>
                      {wall === 2 && <i style={{ left: `${((long / 2 - 0.8) / long) * 100}%`, width: `${(2.6 / long) * 100}%`, top: '16%', height: '50%' }} />}
                      {slots
                        .filter((one) => one.wall === wall)
                        .map((one) => (
                          <button
                            key={one.id}
                            type="button"
                            aria-pressed={shown === one.id}
                            data-testid={`office-slot-${one.id}`}
                            data-show={look.walls[one.id]}
                            title={t(`name.office.show.${look.walls[one.id]}`)}
                            aria-label={`${t(`name.office.slot.${one.id}`)}：${t(`name.office.show.${look.walls[one.id]}`)}`}
                            style={{ left: `${((long / 2 + one.x - one.w / 2) / long) * 100}%`, width: `${(one.w / long) * 100}%`, top: `${((2.8 - one.y - one.h / 2) / 2.8) * 100}%`, height: `${(one.h / 2.8) * 100}%` }}
                            onClick={() => setSlot(one.id)}
                          >
                            <Art name={look.walls[one.id]} size={18} />
                          </button>
                        ))}
                      <small>{t(wall === 0 ? 'name.office.wallBack' : 'name.office.wallSide')}</small>
                    </div>
                  );
                })}
              </div>
              <fieldset className="officegear__row">
                <legend>{t('name.office.set.show', { where: t(`name.office.slot.${shown}`) })}</legend>
                <div className="officegear__shows">
                  {SHOWS.map((show) => (
                    <button key={show} type="button" aria-pressed={look.walls[shown] === show} data-testid={`office-show-${show}`} onClick={() => hang(show)}>
                      <Art name={show} size={20} />
                      {t(`name.office.show.${show}`)}
                    </button>
                  ))}
                </div>
              </fieldset>
              {look.walls[shown] === 'note' && (
                <label className="officegear__note">
                  <span>{t('name.office.noteWords')}</span>
                  <textarea className="input" rows={2} maxLength={NOTE_MAX} value={look.note} data-testid="office-note" onChange={(event) => change({ note: event.target.value })} />
                </label>
              )}
              {plain(t('do.office.plainWalls'), 'office-plain-walls', () => change({ walls: PLAIN_WALLS }))}
            </>
          )}
          {page === 'camera' && (
            <fieldset className="officegear__row">
              <legend>{t('name.office.camera')}</legend>
              <div className="officegear__choices">
                {['iso', ...cameras].map((one, index) => (
                  <button key={one} type="button" aria-pressed={view === one} data-testid={`office-camera-${one}`} onClick={() => onView(one)}>
                    {one === 'iso' ? t('name.office.iso') : `CAM ${index}`}
                  </button>
                ))}
              </div>
              <p className="officegear__say">{t('say.office.camera')}</p>
            </fieldset>
          )}
        </section>
      )}
    </div>
  );
}

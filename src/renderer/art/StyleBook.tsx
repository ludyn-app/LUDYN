import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { diffContent } from '../../shared/style-diff.ts';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import type { LiveData } from '../data.ts';
import { getLocale, t } from '../i18n.ts';
import type { ArtMark } from '../../shared/art-marks.ts';
import { MarkView } from './MarkView.tsx';
import type { ArtRef, StyleBookAsk, StyleBookView, StyleContent, StyleDiff, StyleMark, StyleVersion } from './types.ts';
import './art.css';
import { useSidePanel } from '../PanelColumn.tsx';

// The style book on screen (art references, third version). Batch 1: asking a member (a side column, not a dialog, so
// the chosen direction stays in sight), the draft with its difference marked item by item (a first version unmarked),
// 收下，放上書架 and 退回再做 in its head, the version in effect with the versions column (one line a version, no restore),
// 請隊員改版.

/** The side column's width (the second version's 320 px; under 1100 px it goes on top). */
export const SIDE_WIDTH = 320;
/** How many main colours are worked out for the member (five). */
export const MAIN_COLOURS = 5;

/** The board's style book, read again when core says it changed. */
export function useStyleBook(client: ApiClient, data: LiveData, boardId: string | null): { view: StyleBookView | null; reload: () => void } {
  const [view, setView] = useState<StyleBookView | null>(null);
  const reload = useCallback(() => {
    if (!boardId) return setView(null);
    void client
      .styleBook(boardId)
      .then(setView)
      .catch(() => setView(null));
  }, [client, boardId]);
  useEffect(reload, [reload]);
  useEffect(() => data.onEvent((event) => event.topic === 'style-book.changed' && event.id === boardId && reload()), [data, boardId, reload]);
  return { view, reload };
}

export type Face = 'refs' | 'book';

/** Whether there is a style book to switch to (asked, drafted or taken). */
export const hasBook = (view: StyleBookView | null) => !!view && (view.live !== null || view.draft !== null || view.drafting !== null);

/** 參考 | 風格書 [state]: after the board chips. */
export function StyleFaces({ view, face, onFace }: { view: StyleBookView | null; face: Face; onFace(face: Face): void }) {
  if (!hasBook(view)) return null;
  const state = view!.draft || view!.drafting ? t('name.sb.draft') : view!.live ? t('name.sb.version', { v: view!.live.number }) : '';
  return (
    <span className="sbfaces" role="group" data-testid="sb-faces">
      <button type="button" className="sbface" aria-pressed={face === 'refs'} data-testid="sb-face-refs" onClick={() => onFace('refs')}>
        {t('name.sb.refs')}
      </button>
      <button type="button" className="sbface" aria-pressed={face === 'book'} data-testid="sb-face-book" onClick={() => onFace('book')}>
        {t('name.sb.book')}
        {state && <span className="sbface__state">{state}</span>}
      </button>
    </span>
  );
}

/** A reference's picture for the page (its file, or a 3D reference's kept angle), as an object URL; null when none. */
async function pictureOf(client: ApiClient, ref: ArtRef): Promise<string | null> {
  if (ref.kind === 'image') return client.artFileUrl(ref.id, 'file');
  if ((ref.kind === 'model' || ref.embedUid) && ref.angleFile) return client.artFileUrl(ref.id, 'angle');
  return null;
}

/** The board's references by ID with their pictures (revoked when the board changes). */
function useRefs(client: ApiClient, boardId: string): { refs: Map<string, ArtRef>; pictures: Record<string, string> } {
  const [refs, setRefs] = useState<Map<string, ArtRef>>(new Map());
  const [pictures, setPictures] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    void client.artBoard(boardId).then(async (view) => {
      if (!alive) return;
      setRefs(new Map(view.refs.map((ref) => [ref.id, ref])));
      const pairs = await Promise.all(view.refs.map(async (ref) => [ref.id, await pictureOf(client, ref).catch(() => null)] as const));
      for (const [, url] of pairs) if (url) made.push(url);
      if (alive) setPictures(Object.fromEntries(pairs.filter((pair): pair is readonly [string, string] => pair[1] !== null)));
      else for (const url of made) URL.revokeObjectURL(url);
    });
    return () => {
      alive = false;
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, [client, boardId]);
  return { refs, pictures };
}

/**
 * The main colours of the given pictures, worked out here (on this computer, as the first version's colours): all
 * pictures drawn small, their pixels counted in coarse bins (transparent and near-white left out), the most common
 * bins averaged, as #RRGGBB.
 */
export async function paletteOf(urls: string[], count = MAIN_COLOURS): Promise<string[]> {
  const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (const url of urls) {
    const image = new Image();
    await new Promise((resolve) => {
      image.onload = resolve;
      image.onerror = resolve;
      image.src = url;
    });
    if (!image.naturalWidth) continue;
    const size = 48;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) continue;
    context.drawImage(image, 0, 0, size, size);
    const data = context.getImageData(0, 0, size, size).data;
    for (let at = 0; at < data.length; at += 4) {
      const [r, g, b, a] = [data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!];
      if (a < 200 || (r > 232 && g > 232 && b > 232)) continue;
      const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
      const bin = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      bins.set(key, { n: bin.n + 1, r: bin.r + r, g: bin.g + g, b: bin.b + b });
    }
  }
  const hex = (value: number) => Math.round(value).toString(16).padStart(2, '0').toUpperCase();
  return [...bins.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, count)
    .map((bin) => `#${hex(bin.r / bin.n)}${hex(bin.g / bin.n)}${hex(bin.b / bin.n)}`);
}

/** "整理風格書": who, what the member gets, what the style book will have; 取消 and 交給{name}. */
export function AskSide({ client, boardId, onClose, onAsked }: { client: ApiClient; boardId: string; onClose(): void; onAsked(): void }) {
  // Resizable (resizable panels, batch 2).
  const styleSide = useSidePanel('planning', 'art.styleSide', t('name.panel.artStyleSide'), 'right', 360);
  const [options, setOptions] = useState<StyleBookAsk | null>(null);
  const [who, setWho] = useState<string>('');
  const [colours, setColours] = useState<string[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const { refs, pictures } = useRefs(client, boardId);
  useEffect(() => {
    void client.styleBookAsk(boardId).then((read) => {
      setOptions(read);
      setWho(read.defaultMemberId ?? '');
    });
  }, [client, boardId]);
  const givenUrls = useMemo(() => (options ? options.given.refs.map((ref) => pictures[ref.id]).filter((url): url is string => !!url) : []), [options, pictures]);
  useEffect(() => {
    if (!options || refs.size === 0) return;
    void paletteOf(givenUrls).then(setColours);
  }, [options, refs, givenUrls]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [onClose]);
  if (!options) return null;
  const member = options.members.find((one) => one.id === who);
  const give = async () => {
    setFailure(null);
    try {
      await client.askStyleBook(boardId, { memberId: who, colours: colours ?? [] });
      onAsked();
    } catch (error) {
      setFailure(failureText(error));
    }
  };
  const direction = t('name.art.direction', { letter: options.direction ?? '' });
  return (
    <>
    {styleSide.edge}
    <aside className="sbside" style={{ width: styleSide.width }} aria-label={t('name.sb.askTitle')} data-testid="sb-ask">
      <h3 className="sbside__title">{t('name.sb.askTitle')}</h3>
      <label className="sbfield">
        <span>{t('name.sb.who')}</span>
        <select className="artsel" value={who} data-testid="sb-who" onChange={(event) => setWho(event.target.value)}>
          {options.members.map((one) => (
            <option key={one.id} value={one.id} disabled={!one.usable}>
              {one.name}
            </option>
          ))}
        </select>
      </label>
      <div className="sbfield">
        <span>{t('name.sb.gets')}</span>
        <ul data-testid="sb-gets">
          <li>{t('say.sb.givenRefs', { direction, n: options.given.refs.length, c: colours?.length ?? 0 })}</li>
          <li>{t('say.sb.givenTakes')}</li>
        </ul>
        {options.given.noAi > 0 && (
          <p className="dsay" data-testid="sb-held-back">
            {t('say.sb.heldBack', { n: options.given.noAi })}
          </p>
        )}
      </div>
      <div className="sbfield">
        <span>{t('name.sb.willHave')}</span>
        <ul>
          <li>{t('name.sb.colours')}</li>
          <li>{t('name.sb.keywords')}</li>
          <li>
            {t('name.sb.do')}／{t('name.sb.dont')}
          </li>
          <li>{t('name.sb.takes')}</li>
        </ul>
      </div>
      {failure && (
        <p className="board__problem" role="alert">
          {failure}
        </p>
      )}
      <div className="sbside__end">
        <button type="button" className="button" data-testid="sb-ask-cancel" onClick={onClose}>
          {t('do.cancel')}
        </button>
        <button type="button" className="button button--primary" disabled={!member || colours === null} data-testid="sb-ask-give" onClick={() => void give()}>
          {t('do.sb.give', { name: member?.name ?? '' })}
        </button>
      </div>
    </aside>
    </>
  );
}

/** "請隊員整理風格書" beside 改選, or why it cannot be; "風格書" once there is one. */
export function AskButton({ client, boardId, view, asking, covered = false, onAsk, onSee }: { client: ApiClient; boardId: string; view: StyleBookView | null; asking: boolean; covered?: boolean; onAsk(): void; onSee(): void }) {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    void client
      .styleBookAsk(boardId)
      .then((read) => setBlocked(read.given.refs.length === 0))
      .catch(() => setBlocked(false));
  }, [client, boardId, view]);
  if (hasBook(view)) {
    return (
      <button type="button" className="button" data-testid="sb-see" onClick={onSee}>
        {t('name.sb.book')}
      </button>
    );
  }
  if (blocked) {
    return (
      <>
        <span className="dsay" id="sb-cannot" data-testid="sb-cannot">
          {t('say.sb.cannot')}
        </span>
        <button type="button" className="button" disabled aria-describedby="sb-cannot" data-testid="sb-ask-open">
          {t('do.sb.ask')}
        </button>
      </>
    );
  }
  return (
    // Plain while asking, and while a dialog lies over the page (the dialog's own button is the one vermilion, as the
    // design doc's 問隊員 does while its export dialog is open).
    <button type="button" className={asking || covered ? 'button' : 'button button--primary'} aria-expanded={asking} data-testid="sb-ask-open" onClick={onAsk}>
      {t('do.sb.ask')}
    </button>
  );
}

const MARK_KEY: Record<Exclude<StyleMark, 'same'>, 'name.sb.changed' | 'name.sb.added' | 'name.sb.removed'> = { changed: 'name.sb.changed', added: 'name.sb.added', removed: 'name.sb.removed' };

/** A mark: its word on a ground (not by colour alone). */
function Mark({ mark }: { mark: StyleMark | undefined }) {
  if (!mark || mark === 'same') return null;
  return (
    <span className="sbmark" data-mark={mark} data-testid="sb-mark">
      {t(MARK_KEY[mark])}
    </span>
  );
}

/** A sentence that reads like an instruction: tagged, not blocked. */
function Flag({ text, flagged }: { text: string; flagged: ReadonlySet<string> }) {
  if (!flagged.has(text)) return null;
  return (
    <span className="sbflag" data-testid="sb-flag">
      {t('name.sb.flag')}
    </span>
  );
}

/** One version's content, with marks when a difference is given, and flags on what reads like an instruction. */
function BookBody({ content, diff, direction, refs, pictures, flagged = new Set(), cite }: { content: StyleContent; diff: StyleDiff | null; direction: string; refs: Map<string, ArtRef>; pictures: Record<string, string>; flagged?: ReadonlySet<string>; /** A version taken, shown on its own: its citations can point at one mark. */ cite?: { marks: Record<string, number>; onCite(item: string, mark: number | null): void; onOpen(refId: string, n: number): void } }) {
  const [citing, setCiting] = useState<{ item: string; refId: string } | null>(null);
  const marked = diff ?? diffContent(null, content);
  const name = (refId: string) => {
    const ref = refs.get(refId);
    return ref ? (ref.file ?? ref.url) : refId;
  };
  const item = (one: { text: string; refId: string | null; mark: StyleMark }, no: boolean, index: number) => {
    const key = `${no ? 'dont' : 'do'}:${index}`;
    const ref = one.refId ? refs.get(one.refId) : undefined;
    const cited = cite && !diff ? cite.marks[key] : undefined;
    const mark = cited !== undefined ? ref?.marks.find((m) => m.n === cited) : undefined;
    return (
      <div key={`${one.text}:${one.mark}`} className={no ? 'sbitem sbitem--no' : 'sbitem'} data-mark={one.mark} data-testid={no ? 'sb-dont' : 'sb-do'}>
        {one.refId && pictures[one.refId] ? <i style={{ backgroundImage: `url(${pictures[one.refId]})` }} /> : null}
        <Mark mark={one.mark} />
        <span className={one.mark === 'removed' ? 'sbgone' : undefined}>{one.text}</span>
        <Flag text={one.text} flagged={flagged} />
        {cite && !diff && ref && (ref.marks.length > 0 || cited !== undefined) && (
          <button type="button" className="sbcite__pick" data-testid="sb-cite-pick" onClick={() => setCiting({ item: key, refId: ref.id })}>
            {t('name.art.citeWhere')}
          </button>
        )}
        {cited !== undefined && one.refId && (
          // 〈name〉標記 1：note; a mark deleted since says so, never another mark (numbers are not reused).
          <button type="button" className="sbcite" data-testid="sb-cite" data-n={cited} data-gone={mark ? undefined : true} disabled={!mark} onClick={() => cite?.onOpen(one.refId!, cited)}>
            〈{name(one.refId)}〉{mark ? t('name.art.citeMark', { n: cited, note: mark.note || '—' }) : t('say.art.markGone', { n: cited })}
          </button>
        )}
      </div>
    );
  };
  return (
    <>
      <section className="sbsec">
        <h4>
          {t('name.sb.colours')}
          <small>{t('say.sb.coloursFrom', { direction })}</small>
        </h4>
        <div className="sbswatches">
          {marked.colours.map((one, index) => (
            <div key={`${index}:${one.hex}:${one.mark}`} className="sbswatch" data-mark={one.mark} data-testid="sb-colour">
              <i style={{ background: one.hex }} />
              <Mark mark={one.mark} />
              <code className={one.mark === 'removed' ? 'sbgone' : undefined}>{one.hex}</code>
              {one.was && (
                <span className="sbwas" data-testid="sb-was">
                  {t('name.sb.was')} {one.was}
                </span>
              )}
              <span>{one.label}</span>
              <Flag text={one.label} flagged={flagged} />
            </div>
          ))}
        </div>
      </section>
      <section className="sbsec">
        <h4>{t('name.sb.keywords')}</h4>
        <div className="sbkeywords">
          {marked.keywords.map((one) => (
            <span key={`${one.text}:${one.mark}`} className="sbkeyword" data-mark={one.mark} data-testid="sb-keyword">
              <Mark mark={one.mark} />
              <span className={one.mark === 'removed' ? 'sbgone' : undefined}>{one.text}</span>
              <Flag text={one.text} flagged={flagged} />
            </span>
          ))}
        </div>
      </section>
      <section className="sbsec">
        <h4>
          {t('name.sb.do')}／{t('name.sb.dont')}
        </h4>
        <div className="sbdd">
          <div>
            <b>{t('name.sb.do')}</b>
            {marked.dos.map((one, index) => item(one, false, index))}
          </div>
          <div>
            <b className="sbdd__no">{t('name.sb.dont')}</b>
            {marked.donts.map((one, index) => item(one, true, index))}
          </div>
        </div>
      </section>
      <section className="sbsec">
        <h4>{t('name.sb.takes')}</h4>
        <dl className="sbtakes">
          {marked.takes.map((one) => (
            <div key={`${one.refId}:${one.mark}`} data-mark={one.mark} data-testid="sb-take-row">
              <dt>{name(one.refId)}</dt>
              <dd>
                <Mark mark={one.mark} />
                <span className={one.mark === 'removed' ? 'sbgone' : undefined}>{one.text}</span>
                <Flag text={one.text} flagged={flagged} />
                {one.was && (
                  <span className="sbwas">
                    {t('name.sb.was')} {one.was}
                  </span>
                )}
              </dd>
            </div>
          ))}
          {[...refs.values()]
            .filter((ref) => ref.noAi && !marked.takes.some((take) => take.refId === ref.id) && ref.directionId !== null)
            .map((ref) => (
              <div key={ref.id} data-testid="sb-take-off">
                <dt>{ref.file ?? ref.url}</dt>
                <dd className="dsay">{t('say.sb.notGiven')}</dd>
              </div>
            ))}
        </dl>
      </section>
      {citing && cite && (
        <CiteWhere
          name={name(citing.refId)}
          marks={refs.get(citing.refId)?.marks ?? []}
          chosen={cite.marks[citing.item] ?? null}
          onPick={(n) => (setCiting(null), cite.onCite(citing.item, n))}
          onCancel={() => setCiting(null)}
        />
      )}
    </>
  );
}

/** 引用哪裡: the whole picture, or one of its marks by number and note. */
function CiteWhere({ name, marks, chosen, onPick, onCancel }: { name: string; marks: readonly ArtMark[]; chosen: number | null; onPick(n: number | null): void; onCancel(): void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  return (
    <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <div className="dround" role="dialog" aria-modal="true" aria-label={t('name.art.citeWhere')} data-testid="sb-cite-where" style={{ width: 440 }}>
        <b className="dround__title">
          {t('name.art.citeWhere')}〈{name}〉
        </b>
        <div className="sbcitewhere">
          <button type="button" className="button" aria-pressed={chosen === null} data-testid="sb-cite-whole" onClick={() => onPick(null)}>
            {t('name.art.citeWhole')}
          </button>
          {[...marks]
            .sort((a, b) => a.n - b.n)
            .map((mark) => (
              <button key={mark.n} type="button" className="button" aria-pressed={chosen === mark.n} data-testid="sb-cite-one" data-n={mark.n} onClick={() => onPick(mark.n)}>
                {t('name.art.citeMark', { n: mark.n, note: mark.note || '—' })}
              </button>
            ))}
        </div>
        <div className="dround__end">
          <button type="button" className="button" data-testid="sb-cite-cancel" onClick={onCancel}>
            {t('do.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

const dateOf = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(getLocale() === 'en' ? 'en' : 'zh-TW', { month: '2-digit', day: '2-digit' }) : '');

/** The parts of a style book (S11-S15), as the quest log names what a newer version changed. */
export const PART_KEY = { colours: 'name.sb.colours', keywords: 'name.sb.keywords', dos: 'name.sb.do', donts: 'name.sb.dont', takes: 'name.sb.takes' } as const;

/** The style book face: being drafted, a draft to see, or the version in effect with its versions (S18-S38, S53-S55). */
export function StyleBookPage({
  client,
  view,
  boardId,
  boardName,
  head,
  onAskAgain,
  onOpenQuest,
  onOpenShelf,
  onChanged,
  compareFirst = false,
}: {
  client: ApiClient;
  view: StyleBookView;
  boardId: string;
  boardName: string;
  head: ReactNode;
  onAskAgain(): void;
  onOpenQuest?(questId: string): void;
  onOpenShelf?(lessonId: string): void;
  onChanged(): void;
  /** Open with 看和上一版的差異 on (from a quest's 風格書改版了). */
  compareFirst?: boolean;
}) {
  // Resizable (resizable panels, batch 2).
  const styleSide = useSidePanel('planning', 'art.styleSide', t('name.panel.artStyleSide'), 'right', 360);
  const { refs, pictures } = useRefs(client, boardId);
  const [failure, setFailure] = useState<string | null>(null);
  const [sendingBack, setSendingBack] = useState<string | null>(null);
  const [seen, setSeen] = useState<number | null>(null);
  const [compare, setCompare] = useState(compareFirst);
  // A cited mark opened from the style book: the mark view, that mark lit up.
  const [opened, setOpened] = useState<{ refId: string; n: number } | null>(null);
  const act = async (work: () => Promise<unknown>) => {
    setFailure(null);
    try {
      await work();
      onChanged();
    } catch (error) {
      setFailure(failureText(error));
    }
  };
  const direction = (version: StyleVersion) => t('name.art.direction', { letter: version.given.direction });
  const problem = failure && (
    <p className="board__problem" role="alert">
      {failure}
    </p>
  );

  let main: ReactNode;
  let side: ReactNode = null;
  if (view.draft) {
    const draft = view.draft;
    main = (
      <div className="sbbook" data-testid="sb-draft">
        <div className="sbbook__head">
          <h3>
            {t('name.sb.book')}：{boardName}
          </h3>
          <span className="sbver" data-state="draft">
            {t('name.sb.draftVersion', { v: draft.number })}
          </span>
          <span className="dsp" />
          <button type="button" className="button" data-testid="sb-send-back" onClick={() => setSendingBack(sendingBack === null ? '' : null)}>
            {t('do.desk.sendBack')}
          </button>
          <button type="button" className="button button--primary" data-testid="sb-take" onClick={() => void act(() => client.takeStyleBook(draft.id))}>
            {t('do.sb.take')}
          </button>
        </div>
        {sendingBack !== null && (
          <form className="sbsendback" onSubmit={(event) => (event.preventDefault(), void act(async () => (await client.sendBackStyleBook(draft.id, sendingBack), setSendingBack(null))))}>
            <input className="dfield" value={sendingBack} aria-label={t('do.desk.sendBack')} data-testid="sb-send-back-text" onChange={(event) => setSendingBack(event.target.value)} />
            <button type="submit" className="button" disabled={sendingBack.trim() === ''} data-testid="sb-send-back-go">
              {t('do.desk.sendBack')}
            </button>
          </form>
        )}
        <p className="dsay">{t('say.sb.notYet', { name: draft.memberName })}</p>
        <div className="sbsum" data-testid="sb-sum">
          {draft.against === null ? t('say.sb.first') : t('say.sb.against', { v: draft.against, c: draft.diff.counts.changed, a: draft.diff.counts.added, d: draft.diff.counts.removed })}
          {draft.against !== null && draft.citing > 0 && (
            <span className="sbsum__more" data-testid="sb-citing">
              {t('say.sb.citing', { v: draft.against, n: draft.citing })}
            </span>
          )}
        </div>
        {draft.flagged.length > 0 && (
          <div className="sbflagged" role="note" data-testid="sb-flagged">
            <b>{t('say.sb.flagged')}</b>
            <ul>
              {draft.flagged.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </div>
        )}
        {problem}
        <BookBody content={draft.content!} diff={draft.against === null ? null : draft.diff} direction={direction(draft)} refs={refs} pictures={pictures} flagged={new Set(draft.flagged)} />
      </div>
    );
  } else if (view.drafting && !view.live) {
    main = <Drafting version={view.drafting} boardName={boardName} onOpenQuest={onOpenQuest} />;
  } else if (view.live) {
    const shown = view.versions.find((one) => one.number === (seen ?? view.live!.number)) ?? view.live;
    const before = view.versions.find((one) => one.number === shown.number - 1) ?? null;
    const diff = compare && before ? diffContent(before.content, shown.content!) : null;
    main = (
      <div className="sbbook" data-testid="sb-live">
        <div className="sbbook__head">
          <h3>
            {t('name.sb.book')}：{boardName}
          </h3>
          <span className="sbver" data-state={shown.state === 'live' ? 'live' : 'old'}>
            {t('name.sb.version', { v: shown.number })}
            {shown.state === 'live' ? `・${t('name.sb.live')}` : ''}
          </span>
          <span className="dsp" />
          {view.drafting ? (
            <span className="dsay" data-testid="sb-drafting-line">
              {t('say.sb.drafting', { name: view.drafting.memberName, v: view.drafting.number })}
            </span>
          ) : (
            <button type="button" className="button" data-testid="sb-ask-again" onClick={onAskAgain}>
              {t('do.sb.askAgain')}
            </button>
          )}
        </div>
        {diff && (
          <div className="sbsum" data-testid="sb-sum">
            {t('say.sb.against', { v: before!.number, c: diff.counts.changed, a: diff.counts.added, d: diff.counts.removed })}
          </div>
        )}
        {problem}
        <BookBody
          content={shown.content!}
          diff={diff}
          direction={direction(shown)}
          refs={refs}
          pictures={pictures}
          cite={{ marks: shown.citeMarks ?? {}, onCite: (item, n) => void act(() => client.citeStyleMark(shown.id, item, n)), onOpen: (refId, n) => setOpened({ refId, n }) }}
        />
        {opened && refs.get(opened.refId) && (
          <MarkView floating client={client} refOf={refs.get(opened.refId)!} src={pictures[opened.refId]} name={refs.get(opened.refId)!.file ?? refs.get(opened.refId)!.url} focus={opened.n} onClose={() => (setOpened(null), onChanged())} onSaved={() => undefined} onFail={setFailure} />
        )}
      </div>
    );
    side = (
      <>
      {styleSide.edge}
      <aside className="sbside" style={{ width: styleSide.width }} aria-label={t('name.sb.versions')} data-testid="sb-versions">
        <h3 className="sbside__title">{t('name.sb.versions')}</h3>
        {view.versions.map((one) => (
          <button key={one.id} type="button" className="sbvline" aria-pressed={one.number === shown.number} data-testid="sb-version" data-number={one.number} onClick={() => (setSeen(one.number), setCompare(false))}>
            <b>{t('name.sb.version', { v: one.number })}</b>
            <i>｜</i>
            {t('say.sb.draftedBy', { name: one.memberName })}
            <i>｜</i>
            {t('say.sb.takenOn', { date: dateOf(one.takenAt) })}
            <i>｜</i>
            {one.counts ? (
              <>
                <span className="sbmark" data-mark="changed">{t('name.sb.changed')}</span>
                {one.counts.changed} <span className="sbmark" data-mark="added">{t('name.sb.added')}</span>
                {one.counts.added} <span className="sbmark" data-mark="removed">{t('name.sb.removed')}</span>
                {one.counts.removed}
              </>
            ) : (
              t('name.sb.firstVersion')
            )}
            {one.state === 'live' && (
              <span className="sbver" data-state="live">
                {t('name.sb.live')}
              </span>
            )}
          </button>
        ))}
        <button type="button" className="button" disabled={!before} aria-pressed={compare} data-testid="sb-compare" onClick={() => setCompare(!compare)}>
          {t('do.sb.compare')}
        </button>
        <p className="dsay">{t('say.sb.membersCannot')}</p>
        {view.lessonId && (
          <button type="button" className="button" data-testid="sb-on-shelf" onClick={() => onOpenShelf?.(view.lessonId!)}>
            {t('do.sb.onShelf')}
          </button>
        )}
      </aside>
      </>
    );
  } else if (view.drafting) {
    main = <Drafting version={view.drafting} boardName={boardName} onOpenQuest={onOpenQuest} />;
  }

  return (
    <>
      <main className="page bench art sbpage" data-testid="sb-page" data-board={boardId}>
        <header className="board__head">{head}</header>
        {main}
      </main>
      {side}
    </>
  );
}

function Drafting({ version, boardName, onOpenQuest }: { version: StyleVersion; boardName: string; onOpenQuest?(questId: string): void }) {
  return (
    <div className="sbbook" data-testid="sb-drafting">
      <div className="sbbook__head">
        <h3>
          {t('name.sb.book')}：{boardName}
        </h3>
        <span className="sbver" data-state="draft">
          {t('name.sb.draftVersion', { v: version.number })}
        </span>
      </div>
      <p>{t('say.sb.drafting', { name: version.memberName, v: version.number })}</p>
      {version.questId && (
        <div>
          <button type="button" className="button" data-testid="sb-see-quest" onClick={() => onOpenQuest?.(version.questId!)}>
            {t('do.sb.seeQuest')}
          </button>
        </div>
      )}
    </div>
  );
}

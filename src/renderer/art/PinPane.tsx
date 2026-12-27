import { useEffect, useState } from 'react';
import type { Project } from '../../shared/api-types.ts';
import { licenseOf, noAiReason, type PageFacts } from '../../shared/art-pin.ts';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import { t, type MessageKey } from '../i18n.ts';
import { ART_LICENSES, type ArtBoard, type ArtLicense } from './types.ts';
import './art.css';
import { useSidePanel } from '../PanelColumn.tsx';

// The pin pane (art references, second version). Beside the page in the play window, never a dialog, so the picture
// stays in sight. What to pin (the picture chosen with the right click, or what the page shows now), which board, which
// group, the source filled in from what the page says (what it does not say is "not known"; all can be changed), what
// to take, and 釘上去. Only the user's own press reaches it: members have no pin tool.

/** The pane's width. */
export const PIN_PANE_WIDTH = 340;

export interface PinStart {
  tabId: string;
  facts: PageFacts;
  page: string;
  picture: { dataUrl: string; name: string } | null;
}

const LICENSE_KEY: Record<ArtLicense, MessageKey> = {
  unknown: 'name.art.lic.unknown',
  own: 'name.art.lic.own',
  cc0: 'name.art.lic.cc0',
  ccby: 'name.art.lic.ccby',
  ccbysa: 'name.art.lic.ccbysa',
  ccbync: 'name.art.lic.ccbync',
  bought: 'name.art.lic.bought',
  custom: 'name.art.lic.custom',
};

const base64Of = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(',') + 1);
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

export function PinPane({ client, project, start, onClose, onOpenBoard }: { client: ApiClient; project: Project; start: PinStart; onClose(): void; onOpenBoard(boardId: string): void }) {
  // Resizable (resizable panels, batch 2).
  const pinSide = useSidePanel('play', 'play.pin', t('name.panel.playPin'), 'right', 360);
  const { facts } = start;
  const [what, setWhat] = useState<'picture' | 'page'>(start.picture ? 'picture' : 'page');
  const [boards, setBoards] = useState<ArtBoard[] | null>(null);
  const [boardId, setBoardId] = useState<string>('');
  const [newBoard, setNewBoard] = useState('');
  const [groups, setGroups] = useState<Array<{ id: string; letter: string }>>([]);
  const [group, setGroup] = useState<string>('');
  const [url, setUrl] = useState(facts.url);
  const [site, setSite] = useState(facts.siteName || hostOf(facts.url));
  const [author, setAuthor] = useState(facts.author);
  const [license, setLicense] = useState<ArtLicense>(licenseOf(facts));
  const [take, setTake] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<{ boardId: string; board: string; group: string } | null>(null);
  const why = noAiReason(facts);
  // What the page says about its licence that LUDYN cannot name: kept as the note of "not known".
  const pageSays = (facts.licenseText || facts.licenseUrl).trim();

  useEffect(() => {
    void client
      .artBoards(project.id)
      .then((read) => {
        setBoards(read.boards);
        setBoardId((was) => was || read.boards[0]?.id || '');
      })
      .catch(() => setBoards([]));
  }, [client, project.id]);
  useEffect(() => {
    if (!boardId) return setGroups([]);
    void client
      .artBoard(boardId)
      .then((view) => setGroups(view.directions))
      .catch(() => setGroups([]));
    setGroup('');
  }, [client, boardId]);

  const pin = async () => {
    setBusy(true);
    setFailure(null);
    try {
      // No board yet: the one named here is made first (the same 1-40 characters as anywhere).
      const board = boardId ? boards!.find((one) => one.id === boardId)! : await client.createArtBoard(project.id, newBoard.trim());
      const picture = what === 'picture' && start.picture ? start.picture : { dataUrl: start.page, name: facts.title || hostOf(facts.url) || 'page' };
      await client.pinArt(board.id, {
        picture: base64Of(picture.dataUrl),
        fileName: picture.name,
        url,
        site,
        author,
        license,
        licenseNote: license === 'unknown' ? pageSays : '',
        take,
        directionId: group || null,
        noAiPage: why === 'page',
      });
      const letter = groups.find((one) => one.id === group)?.letter;
      setDone({ boardId: board.id, board: board.name, group: letter ? t('name.art.direction', { letter }) : t('name.art.notGrouped') });
    } catch (error) {
      setFailure(failureText(error));
    }
    setBusy(false);
  };

  const canPin = !busy && url.trim() !== '' && (boardId !== '' || newBoard.trim() !== '');
  return (
    <>
    {pinSide.edge}
    <aside className="pinpane" style={{ width: pinSide.width }} aria-label={t('do.art.pin')} data-testid="pin-pane">
      <h3 className="pinpane__title">{t('do.art.pin')}</h3>
      {done ? (
        <div className="pinpane__done" role="status" data-testid="pin-done">
          <p>{t('say.art.pinned', { board: done.board, group: done.group })}</p>
          <button type="button" className="button" data-testid="pin-open-board" onClick={() => onOpenBoard(done.boardId)}>
            {t('do.art.openBoard')}
          </button>
          <button type="button" className="button button--quiet" data-testid="pin-close" onClick={onClose}>
            {t('do.close')}
          </button>
        </div>
      ) : (
        <>
          <div className="pinpane__fields">
            {/* Before anything else (the product's pane is shorter than the design's at 1366x768): the user sees it before pinning. */}
            {why && (
              <p className="pinpane__noai" data-testid="pin-no-ai" data-why={why}>
                {why === 'page' ? t('say.art.pinNoAiPage') : t('say.art.pinNoAiSite')}
              </p>
            )}
            <fieldset className="pinpane__what">
              <legend>{t('name.art.pinWhat')}</legend>
              {start.picture && (
                <label>
                  <input type="radio" name="pin-what" data-testid="pin-what-picture" checked={what === 'picture'} onChange={() => setWhat('picture')} /> {t('name.art.pinPicture')}
                </label>
              )}
              <label>
                <input type="radio" name="pin-what" data-testid="pin-what-page" checked={what === 'page'} onChange={() => setWhat('page')} /> {t('name.art.pinPage')}
              </label>
            </fieldset>
            <label className="pinpane__field">
              <span>{t('name.art.pinBoard')}</span>
              {boards && boards.length > 0 ? (
                <select className="input" data-testid="pin-board" value={boardId} onChange={(event) => setBoardId(event.target.value)}>
                  {boards.map((one) => (
                    <option key={one.id} value={one.id}>
                      {one.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input className="input" data-testid="pin-new-board" maxLength={40} placeholder={t('name.art.boardNameExample')} value={newBoard} onChange={(event) => setNewBoard(event.target.value)} />
              )}
            </label>
            <label className="pinpane__field">
              <span>{t('name.art.in')}</span>
              <select className="input" data-testid="pin-group" value={group} onChange={(event) => setGroup(event.target.value)}>
                <option value="">{t('name.art.notGrouped')}</option>
                {groups.map((one) => (
                  <option key={one.id} value={one.id}>
                    {t('name.art.direction', { letter: one.letter })}
                  </option>
                ))}
              </select>
            </label>
            <div className="pinpane__source">
              <span className="pinpane__label">{t('name.art.pinSource')}</span>
              <label>
                <span>{t('name.art.source')}</span>
                <input className="input" data-testid="pin-url" value={url} onChange={(event) => setUrl(event.target.value)} />
              </label>
              <label>
                <span>{t('name.art.site')}</span>
                <input className="input" data-testid="pin-site" value={site} onChange={(event) => setSite(event.target.value)} />
              </label>
              <label>
                <span>{t('name.art.author')}</span>
                <input className="input" data-testid="pin-author" placeholder={t('name.art.lic.unknown')} value={author} onChange={(event) => setAuthor(event.target.value)} />
              </label>
              <label>
                <span>{t('name.art.licenseField')}</span>
                <select className="input" data-testid="pin-license" value={license} onChange={(event) => setLicense(event.target.value as ArtLicense)}>
                  {ART_LICENSES.filter((one) => one !== 'own').map((one) => (
                    <option key={one} value={one}>
                      {one === 'unknown' && pageSays ? t('name.art.licenseFromPage', { text: pageSays.slice(0, 60) }) : t(LICENSE_KEY[one])}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="pinpane__note">{t('say.art.pinFromPage')}</p>
            <label className="pinpane__field">
              <span>{t('name.art.take')}</span>
              <input className="input" data-testid="pin-take" placeholder={t('say.art.takeHint')} value={take} onChange={(event) => setTake(event.target.value)} />
            </label>
            {failure && (
              <p className="board__problem" role="alert" data-testid="pin-failure">
                {failure}
              </p>
            )}
          </div>
          <div className="pinpane__buttons">
            <button type="button" className="button" data-testid="pin-cancel" onClick={onClose}>
              {t('do.cancel')}
            </button>
            <button type="button" className="button button--primary" data-testid="pin-it" disabled={!canPin} onClick={() => void pin()}>
              {t('do.art.pinIt')}
            </button>
          </div>
        </>
      )}
    </aside>
    </>
  );
}

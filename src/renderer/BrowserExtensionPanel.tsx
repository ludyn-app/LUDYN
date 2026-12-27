import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, useLocale } from './i18n.ts';
import { failureText } from './ui.tsx';
import { BROWSER_GATE_PORT, PAIR_CODE_MINUTES } from '../shared/browser-ext.ts';

// Settings › 瀏覽器插件. Three parts: the paired browsers, the install steps, what the extension may do. Pair the
// browser extension is the page's one main button until a browser is paired. LUDYN changes nothing in the browser:
// the user clicks the steps there (it cannot open chrome:// pages, so the address is copied).

type View = Awaited<ReturnType<ApiClient['browserExtension']>>;
type Browser = 'Chrome' | 'Edge';

/** The browsers' own address and button names (official help, English UI checked; the Chinese names are 〔待查〕). */
const STEPS: Record<Browser, { url: string; button: { 'zh-TW': string; en: string } }> = {
  Chrome: { url: 'chrome://extensions', button: { 'zh-TW': '載入未封裝項目', en: 'Load unpacked' } },
  Edge: { url: 'edge://extensions', button: { 'zh-TW': '載入解壓縮', en: 'Load unpacked' } },
};

/** The four permissions (and the host one), as manifest.json asks for them (checked against the manifest by tests). */
const PERMISSIONS = ['contextMenus', 'activeTab', 'scripting', 'storage', 'host'] as const;

const dateOf = (iso: string) => {
  const day = new Date(iso);
  return `${day.getMonth() + 1}/${day.getDate()}`;
};
const timeOf = (iso: string) => {
  const day = new Date(iso);
  return `${String(day.getHours()).padStart(2, '0')}:${String(day.getMinutes()).padStart(2, '0')}`;
};

export function BrowserExtensionPanel({ client, data }: { client: ApiClient; data: LiveData }) {
  const [view, setView] = useState<View | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [browser, setBrowser] = useState<Browser>('Chrome');
  const [coding, setCoding] = useState(false);
  const [unpairing, setUnpairing] = useState<View['pairings'][number] | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const language = useLocale() === 'en' ? 'en' : 'zh-TW';

  const load = useCallback(() => void client.browserExtension().then(setView).catch((error) => setProblem(failureText(error))), [client]);
  useEffect(() => load(), [load]);
  useEffect(
    () =>
      data.onEvent((event) => {
        if (event.topic !== 'browser.extension') return;
        load();
        const paired = (event.data as { paired?: Browser } | undefined)?.paired;
        if (paired) {
          setCoding(false);
          setSaid(t('say.ext.pairedNow', { browser: paired }));
        }
      }),
    [data, load],
  );

  if (!view) return problem ? <p className="notice" data-kind="error" role="status">{problem}</p> : null;
  const step = STEPS[browser];
  const anyPaired = view.pairings.length > 0;

  return (
    <div className="bext" data-testid="browser-extension">
      {problem && (
        <p className="notice" data-kind="error" role="status">
          {problem}
        </p>
      )}
      {said && (
        <p className="notice" data-kind="info" data-testid="bext-said" role="status">
          <span>{said}</span>
          <button className="button button--quiet" onClick={() => setSaid(null)}>
            {t('do.close')}
          </button>
        </p>
      )}
      {view.gate === 'port_taken' && (
        <p className="notice" data-kind="error" data-testid="bext-port-taken" role="status">
          {t('say.ext.portTaken', { port: String(view.port ?? BROWSER_GATE_PORT) })}
        </p>
      )}

      <section className="bext__part" data-testid="bext-paired">
        <div className="bext__head">
          <h3 className="bext__title">{t('name.ext.paired')}</h3>
          <button className={anyPaired ? 'button' : 'button button--primary'} data-testid="bext-pair" onClick={() => setCoding(true)}>
            {t('do.ext.pair')}
          </button>
        </div>
        {anyPaired ? (
          <ul className="bext__rows">
            {view.pairings.map((one) => (
              <li className="bext__row" key={one.id} data-testid="bext-row" data-browser={one.browser}>
                <span className="bext__browser">{one.browser}</span>
                <span className="bext__when">{one.lastSentAt ? t('say.ext.pairedSent', { date: dateOf(one.pairedAt), time: timeOf(one.lastSentAt) }) : t('say.ext.pairedNever', { date: dateOf(one.pairedAt) })}</span>
                <button className="button button--small" data-testid="bext-unpair" onClick={() => setUnpairing(one)}>
                  {t('do.ext.unpair')}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty" data-testid="bext-none">
            {t('say.ext.noneYet')}
          </p>
        )}
      </section>

      <section className="bext__part" data-testid="bext-install">
        <div className="bext__head">
          <h3 className="bext__title">{t('name.ext.install')}</h3>
          <div className="bext__switch" role="group" aria-label={t('name.ext.install')}>
            {(['Chrome', 'Edge'] as const).map((name) => (
              <button key={name} className="button button--small" aria-pressed={browser === name} data-testid={`bext-browser-${name}`} onClick={() => setBrowser(name)}>
                {name}
              </button>
            ))}
          </div>
        </div>
        <ol className="bext__steps">
          <li>
            <span>{t('say.ext.step1', { browser, url: step.url })}</span>
            <button className="button button--small" data-testid="bext-copy-address" onClick={() => void navigator.clipboard.writeText(step.url)}>
              {t('do.ext.copyAddress')}
            </button>
          </li>
          <li>{t('say.ext.step2')}</li>
          <li>{t('say.ext.step3', { button: step.button[language] })}</li>
          <li>{t('say.ext.step4')}</li>
        </ol>
        <div className="bext__folder">
          <span className="bext__label" data-testid="bext-folder-label">{t(view.folderInstalled ? 'name.ext.folder' : 'name.ext.folderDev')}</span>
          <code className="bext__path" data-testid="bext-folder">
            {view.folder ?? ''}
          </code>
          <div className="bext__buttons">
            <button className="button button--small" data-testid="bext-copy-path" disabled={!view.folder} onClick={() => view.folder && void navigator.clipboard.writeText(view.folder)}>
              {t('do.ext.copyPath')}
            </button>
            <button className="button button--small" data-testid="bext-open-folder" disabled={!view.folder} onClick={() => view.folder && void window.ludynShell.showFolder(view.folder)}>
              {t('do.art.openFolder')}
            </button>
          </div>
        </div>
        <p className="bext__yourself">{t('say.ext.yourself')}</p>
      </section>

      <section className="bext__part" data-testid="bext-permissions">
        <h3 className="bext__title">{t('name.ext.permissions')}</h3>
        <ul className="bext__perms">
          {PERMISSIONS.map((name) => (
            <li key={name} data-testid="bext-permission" data-permission={name}>
              <strong>{t(`name.ext.perm.${name}`)}</strong>
              <span>{t(`say.ext.perm.${name}`)}</span>
            </li>
          ))}
        </ul>
        <p className="bext__not">{t('say.ext.notTaken')}</p>
      </section>

      {coding && <PairingCode client={client} onClose={() => setCoding(false)} />}
      {unpairing && (
        <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setUnpairing(null)}>
          <div className="dround" role="alertdialog" aria-modal="true" aria-labelledby="bext-unpair-title" data-testid="bext-unpair-ask" style={{ width: 440 }}>
            <p className="dround__body" id="bext-unpair-title">
              {t('ask.ext.unpair', { browser: unpairing.browser })}
            </p>
            <div className="dround__end">
              <button className="button" data-testid="bext-unpair-keep" autoFocus onClick={() => setUnpairing(null)}>
                {t('do.ext.keep')}
              </button>
              <button
                className="button button--danger"
                data-testid="bext-unpair-yes"
                onClick={() => {
                  const one = unpairing;
                  setUnpairing(null);
                  void client.unpairBrowser(one.id).then(load, (error) => setProblem(failureText(error)));
                }}
              >
                {t('do.ext.unpair')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** The pairing code dialog: only while it is open does LUDYN take this code; closing it ends the code. */
function PairingCode({ client, onClose }: { client: ApiClient; onClose(): void }) {
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [problem, setProblem] = useState<string | null>(null);
  const closed = useRef(false);
  const fresh = useCallback(() => void client.openPairingCode().then(setCode, (error) => setProblem(failureText(error))), [client]);
  useEffect(() => {
    fresh();
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(tick);
      if (!closed.current) {
        closed.current = true;
        void client.closePairingCode().catch(() => undefined);
      }
    };
  }, [client, fresh]);
  // Never more than the ten minutes, even when this window's clock is a little behind core's.
  const left = code ? Math.min(PAIR_CODE_MINUTES * 60, Math.max(0, Math.ceil((Date.parse(code.expiresAt) - now) / 1000))) : 0;
  const expired = code !== null && left === 0;
  return (
    <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="dround" role="dialog" aria-modal="true" aria-labelledby="bext-code-title" data-testid="bext-code" style={{ width: 420 }}>
        <h3 className="dround__title" id="bext-code-title">
          {t('name.ext.code')}
        </h3>
        <div className="dround__body bext__codebody">
          {problem && (
            <p className="notice" data-kind="error" role="status">
              {problem}
            </p>
          )}
          <p className="bext__code" data-testid="bext-code-value" data-expired={expired || undefined}>
            {code?.code ?? ''}
          </p>
          {expired ? <p data-testid="bext-code-expired">{t('say.ext.codeExpired')}</p> : <p>{t('say.ext.codeHow', { min: String(PAIR_CODE_MINUTES) })}</p>}
          {!expired && code && <p className="bext__left">{t('say.ext.codeLeft', { left: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` })}</p>}
        </div>
        <div className="dround__end">
          <button className="button" data-testid="bext-code-cancel" onClick={onClose}>
            {t('do.cancel')}
          </button>
          {expired ? (
            <button className="button button--primary" data-testid="bext-code-new" onClick={fresh}>
              {t('do.ext.newCode')}
            </button>
          ) : (
            <button className="button button--primary" data-testid="bext-code-copy" disabled={!code} onClick={() => code && void navigator.clipboard.writeText(code.code)}>
              {t('do.sheet.copy')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

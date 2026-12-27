import { useEffect, useRef, useState } from 'react';
import type { ImportChoice, ImportPlan, ImportRead, TextOverview } from '../../shared/game-text.ts';
import type { ApiClient } from '../api.ts';
import { t, type MessageKey } from '../i18n.ts';
import { Dialog } from '../ui.tsx';

// 匯入: the file, which column is what, the differences, then 匯入. Nothing is written before that button; what the
// file does not have is kept, and the whole can be undone.

/** Different lines shown one by one for a language; the rest follow the choice for all. */
const SHOWN = 200;
const MAX_BYTES = 10 * 1024 * 1024;
type Read = Extract<ImportRead, { state: 'ok' }>;

export function ImportDialog({ client, projectId, view, nameOf, said, onTake, onClose }: {
  client: ApiClient;
  projectId: string;
  view: TextOverview;
  nameOf(code: string): string;
  said(error: unknown): string;
  onTake(choice: ImportChoice, keep: Record<string, string[]>): Promise<unknown>;
  onClose(): void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [read, setRead] = useState<ImportRead | null>(null);
  const [roles, setRoles] = useState<string[]>([]);
  const [madeFrom, setMadeFrom] = useState<ImportChoice['madeFrom'] | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Per language: the different lines whose own text stays. */
  const [keep, setKeep] = useState<Record<string, string[]>>({});
  const picker = useRef<HTMLInputElement>(null);

  const open = (picked: File, encoding?: string) => {
    setFile(picked);
    setRead(null);
    setPlan(null);
    setFailure(null);
    if (picked.size > MAX_BYTES) return setRead({ state: 'bad', problem: 'too_big', line: null });
    client.readGameTextFile(projectId, picked, encoding).then(
      (answer) => {
        setRead(answer);
        if (answer.state === 'ok') setRoles(answer.columns.map((one) => one.guess));
      },
      (error) => setFailure(said(error)),
    );
  };
  const table = read?.state === 'ok' ? (read as Read) : null;
  const choice: ImportChoice | null = table && { token: table.token, roles, madeFrom: madeFrom ?? 'unknown' };
  const asked = JSON.stringify(choice);
  useEffect(() => {
    if (!choice) return;
    let current = true;
    client.planGameTextImport(projectId, choice).then(
      (answer) => {
        if (!current) return;
        setPlan(answer);
        setKeep({});
        setFailure(null);
      },
      (error) => {
        if (!current) return;
        setPlan(null);
        setFailure(said(error));
      },
    );
    return () => void (current = false);
    // `asked` is the choice, compared by what it says.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, projectId, asked]);

  const taking = plan ? plan.languages.reduce((sum, one) => sum + one.added + one.different.length - (keep[one.language]?.length ?? 0), 0) + plan.notes : 0;
  const roleNames: Array<[string, string]> = [['', t('name.textimport.skip')], ['key', 'key'], ...[view.source, ...view.languages.map((one) => one.language)].map((code): [string, string] => [code, nameOf(code)]), ['note', t('name.text.note')], ['max', t('name.text.max')]];

  return (
    <Dialog title={t('name.textimport.title')} onClose={onClose} testId="text-import-dialog" wide>
      <div className="gtstep">
        <input ref={picker} type="file" accept=".json,.csv,.tsv,.txt" hidden data-testid="text-import-file" onChange={(event) => {
          const picked = event.target.files?.[0];
          event.target.value = '';
          if (picked) open(picked);
        }} />
        <button type="button" className="button" data-testid="text-import-pick" onClick={() => picker.current?.click()}>
          {file ? t('do.textimport.another') : t('do.textimport.pick')}
        </button>
        <span className="gtstep__file">{file ? file.name : t('say.textimport.kinds')}</span>
      </div>
      {failure && <p className="gtfield__bad" role="alert" data-testid="text-import-failure">{failure}</p>}
      {read?.state === 'bad' && (
        <p className="gtfield__bad" role="alert" data-testid="text-import-bad">
          {t(`say.textimport.${read.problem}` as MessageKey, { line: read.line ?? 0, key: read.key ?? '' })}
        </p>
      )}
      {read?.state === 'encoding' && file && (
        <div data-testid="text-import-encoding">
          <p>{t('say.textimport.encoding')}</p>
          {read.tries.map((one) => (
            <div key={one.encoding} className="gttry">
              <button type="button" className="button" data-testid={`text-encoding-${one.encoding}`} onClick={() => open(file, one.encoding)}>
                {{ big5: 'Big5', gb18030: 'GB18030', shift_jis: 'Shift_JIS' }[one.encoding] ?? one.encoding}
              </button>
              <pre>{one.text}</pre>
            </div>
          ))}
        </div>
      )}
      {table && (
        <>
          <h4 className="gtstep__title">{t('name.textimport.columns')}</h4>
          <div className="gtcolumns">
            {table.columns.map((column, n) => (
              <label key={n} className="gtfield">
                <span className="gtcolumns__head">{column.header || t('name.textimport.noHeader', { n: n + 1 })}</span>
                <select className="input" data-testid="text-import-role" data-column={n} value={roles[n]} onChange={(event) => setRoles(roles.map((role, at) => (at === n ? event.target.value : role)))}>
                  {roleNames.map(([role, name]) => (
                    <option key={role} value={role}>
                      {name}
                    </option>
                  ))}
                </select>
                <small>{column.sample.join(' ／ ')}</small>
              </label>
            ))}
          </div>
          {table.skipped > 0 && <p className="board__small">{t('say.textimport.notTexts', { n: table.skipped })}</p>}
        </>
      )}
      {table && plan && (
        <>
          {plan.askSource && (
            <fieldset className="gtfield" data-testid="text-import-from">
              <legend>{t('say.textimport.askSource')}</legend>
              {(['now', 'unknown'] as const).map((one) => (
                <label key={one} className="gtcheck">
                  <input type="radio" name="made-from" checked={madeFrom === one} data-testid={`text-import-from-${one}`} onChange={() => setMadeFrom(one)} />
                  {t(`do.textimport.${one}` as MessageKey)}
                </label>
              ))}
            </fieldset>
          )}
          <h4 className="gtstep__title">{t('name.textimport.differences')}</h4>
          {plan.languages.map((one) => {
            const kept = new Set(keep[one.language] ?? []);
            const set = (keys: string[]) => setKeep({ ...keep, [one.language]: keys });
            return (
              <section key={one.language} className="gtplan" data-testid="text-import-plan" data-language={one.language}>
                <b>{nameOf(one.language)}</b>
                <span>{t('say.textimport.counts', { added: one.added, different: one.different.length, same: one.same, absent: one.absent })}</span>
                {one.breaks > 0 && <span className="gtfield__bad">{t('say.textimport.breaks', { n: one.breaks })}</span>}
                {one.different.length > 0 && (
                  <details open={one.different.length <= 5}>
                    <summary>{t('say.textimport.different', { n: one.different.length })}</summary>
                    <p className="gtplan__all">
                      <button type="button" className="button" onClick={() => set([])}>
                        {t('do.textimport.allFile')}
                      </button>
                      <button type="button" className="button" onClick={() => set(one.different.map((line) => line.key))}>
                        {t('do.textimport.allMine')}
                      </button>
                    </p>
                    {one.different.slice(0, SHOWN).map((line) => (
                      <label key={line.key} className="gtplan__line">
                        <input type="checkbox" checked={!kept.has(line.key)} data-testid="text-import-use" data-key={line.key} onChange={(event) => set(event.target.checked ? [...kept].filter((key) => key !== line.key) : [...kept, line.key])} />
                        <code>{line.key}</code>
                        <del>{line.now}</del>
                        <ins>{line.next}</ins>
                      </label>
                    ))}
                    {one.different.length > SHOWN && <p className="board__small">{t('say.textimport.more', { n: one.different.length - SHOWN })}</p>}
                  </details>
                )}
              </section>
            );
          })}
          {plan.problems.length > 0 && (
            <details className="gtplan" data-testid="text-import-problems">
              <summary>{t('say.textimport.problems', { n: plan.problems.length })}</summary>
              <ul>
                {plan.problems.slice(0, SHOWN).map((one, n) => (
                  <li key={n}>
                    <code>{one.key}</code> {one.language && nameOf(one.language)} {t(`state.textimport.${one.problem}` as MessageKey)}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      <p className="gtdetail__row">
        <button type="button" className="button" onClick={onClose}>
          {t('do.cancel')}
        </button>
        <button
          type="button"
          className="button button--primary"
          data-testid="text-import-do"
          disabled={!choice || !plan || taking === 0 || busy || (plan.askSource && madeFrom === null)}
          onClick={() => {
            setBusy(true);
            void onTake(choice!, keep).finally(() => setBusy(false));
          }}
        >
          {t('do.textimport.take', { n: taking })}
        </button>
      </p>
    </Dialog>
  );
}

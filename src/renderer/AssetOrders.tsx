import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { QuestCost, ServiceMember } from '../shared/api-types.ts';
import { ASSET_BY_AI, ASSET_KINDS, ASSET_LICENSES, ASSET_PLANS, jobNeedsUser, type AssetDefaults, type AssetOrder, type AssetOrigin, type InboxStray, type InboxView, type OriginFacts, type TypedCost } from '../shared/asset-orders.ts';
import { ApiCallError, type ApiClient } from './api.ts';
import { costText } from './asset-cost.ts';
import { csvOf } from './asset-csv.ts';
import { useFollowed, usePress } from './asset-hooks.tsx';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import type { SentBack, TakenIn } from '../shared/lessons-from-work.ts';
import { addKeptLines, NO_SEND_BACK_CHOICE, sayKept, SendBackLessons, TurnInFindings, type FindingChoice, type KeptLine, type SendBackChoice } from './LessonsFromWork.tsx';
import { ModelPreview } from './ModelPreview.tsx';
import { ApiProgress, ApiSend } from './ServiceApi.tsx';
import { Dialog, failureText } from './ui.tsx';
import { YoloNotTag, YoloOn } from './Yolo.tsx';
import './service.css';

// Asset orders: the page of a service member who works by hand, the order that waits for "start" or a picture in the
// tray, and accepting what came, here and on the desk. LUDYN only copies the files that come; what it cost and under
// what rights it may be used is what the user says. An order for a service's official API has `api`: it is sent instead
// of started (ServiceApi.tsx), and accepted here like any other.

const PICTURES_LIMIT = 4;

const sizeOf = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const dateOf = (iso: string) => {
  const date = new Date(iso);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

function Picture({ client, orderId, file, reference }: { client: ApiClient; orderId: string; file?: string; reference?: number }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let alive = true;
    void client.assetPictureUrl(orderId, file !== undefined ? { file } : { reference: reference ?? 0 }).then(
      (got) => {
        made = got;
        if (alive) setUrl(got);
        else URL.revokeObjectURL(got);
      },
      () => undefined,
    );
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [client, orderId, file, reference]);
  const className = file !== undefined ? 'svc__pic' : 'svc__thumb';
  return url ? <img className={className} src={url} alt="" /> : <span className={`${className} ${className}--empty`} />;
}

// ---- the order itself ------------------------------------------------------------------------------------------------

/** The words of an order, as copied for the outside program. */
function contentOf(order: AssetOrder): string {
  const { spec } = order;
  const model = order.kind === 'model';
  return [
    order.title,
    order.text,
    ...(model && spec.format ? [`${t('name.asset.format')}: ${spec.format}`] : []),
    ...(model && spec.triangles !== null ? [`${t('name.asset.triangles')}: ${spec.triangles}`] : []),
    ...(model && spec.rig ? [t('name.asset.rig')] : []),
    ...(model && spec.textures ? [t('name.asset.textures')] : []),
    ...(spec.other ? [`${t('name.asset.other')}: ${spec.other}`] : []),
    ...(order.doneWhen ? [`${t('name.asset.doneWhen')}: ${order.doneWhen}`] : []),
  ]
    .filter((line) => line !== '')
    .join('\n');
}

function OrderWords({ client, order }: { client: ApiClient; order: AssetOrder }) {
  const { spec } = order;
  const wanted = order.kind === 'model' ? [spec.format, ...(spec.triangles !== null ? [`${t('name.asset.triangles')} ${spec.triangles}`] : []), ...(spec.rig && !order.api ? [t('name.asset.rig')] : []), ...(spec.textures ? [t('name.asset.textures')] : []), ...(spec.lowPoly && order.api ? [t('name.asset.lowPoly')] : [])].filter(Boolean) : [];
  return (
    <div className="svc__ask" data-testid="asset-words">
      <p>
        <b>{t(`name.asset.kind.${order.kind}`)}</b>
        {wanted.length > 0 && `・${wanted.join('・')}`}
      </p>
      <p data-testid="asset-text">{order.text || '—'}</p>
      {spec.other && (
        <p>
          {t('name.asset.other')}：{spec.other}
        </p>
      )}
      {order.doneWhen && (
        <p>
          {t('name.asset.doneWhen')}：{order.doneWhen}
        </p>
      )}
      {order.pictures.map((picture, index) => (
        <div className="svc__picline" key={picture.path} data-testid="asset-reference" data-problem={picture.problem ?? 'none'}>
          {picture.problem ? <span className="svc__thumb svc__thumb--empty" /> : <Picture client={client} orderId={order.id} reference={index} />}
          <span>
            {t('name.asset.reference')}：{picture.path}
            {picture.problem && <strong className="svc__problem"> {t(`say.service.picture.${picture.problem}` as MessageKey)}</strong>}
            {picture.board && !picture.board.usable && <strong className="svc__problem"> {t('say.asset.referenceOnly')}</strong>}
          </span>
        </div>
      ))}
      {order.writtenByName && <small className="svc__small">{t('say.service.writtenBy', { name: order.writtenByName })}</small>}
    </div>
  );
}

/** Writing an order, or changing its draft. `api`: for a service's official API, only what it can be asked for. */
function OrderForm({ order, api, outFolder, onSave, onCancel }: { order: AssetOrder | null; api: boolean; outFolder: string; onSave(input: Record<string, unknown>): Promise<unknown>; onCancel(): void }) {
  const [title, setTitle] = useState(order?.title ?? '');
  const [kind, setKind] = useState(order?.kind ?? 'model');
  const [text, setText] = useState(order?.text ?? '');
  const [format, setFormat] = useState(order?.spec.format ?? (api ? '' : 'GLB'));
  const [triangles, setTriangles] = useState(order?.spec.triangles?.toString() ?? '');
  const [rig, setRig] = useState(order?.spec.rig ?? false);
  const [textures, setTextures] = useState(order?.spec.textures ?? api);
  const [lowPoly, setLowPoly] = useState(order?.spec.lowPoly ?? false);
  const [other, setOther] = useState(order?.spec.other ?? '');
  const [doneWhen, setDoneWhen] = useState(order?.doneWhen ?? '');
  const [pictures, setPictures] = useState((order?.pictures ?? []).map((picture) => picture.path).join('\n'));
  const [folder, setFolder] = useState(order?.outFolder ?? outFolder);
  const { press, busy, shown } = usePress();
  const save = () =>
    press(() =>
      onSave({
        title,
        kind,
        text,
        spec: { format, triangles: triangles.trim() === '' ? null : Number(triangles), rig, textures, lowPoly, other },
        doneWhen,
        pictures: pictures.split('\n').map((line) => line.trim()).filter(Boolean),
        outFolder: folder,
      }),
    );
  return (
    <div className="svc__compose" data-testid="asset-form">
      <label className="svc__field">
        {t('name.service.quest')}
        <input className="input" data-testid="asset-form-title" maxLength={80} value={title} onChange={(event) => setTitle(event.target.value)} />
      </label>
      <label className="svc__field">
        {t('name.asset.kind')}
        <select className="input" data-testid="asset-form-kind" value={kind} onChange={(event) => setKind(event.target.value as AssetOrder['kind'])}>
          {/* An order a member wrote for something else keeps its kind until the user changes it. */}
          {ASSET_KINDS.filter((one) => !api || one === 'model' || one === order?.kind).map((one) => (
            <option key={one} value={one}>
              {t(`name.asset.kind.${one}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="svc__field">
        {t('name.asset.text')}
        <textarea className="input" data-testid="asset-form-text" rows={4} value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      {kind === 'model' && (
        <div className="svc__row">
          {!api && (
            <label className="svc__field">
              {t('name.asset.format')}
              <input className="input" data-testid="asset-form-format" maxLength={40} value={format} onChange={(event) => setFormat(event.target.value)} />
            </label>
          )}
          <label className="svc__field">
            {t('name.asset.triangles')}
            <input className="input" data-testid="asset-form-triangles" type="number" min={1} step={1} value={triangles} onChange={(event) => setTriangles(event.target.value)} />
          </label>
          {!api && (
            <label className="svc__check">
              <input type="checkbox" checked={rig} onChange={(event) => setRig(event.target.checked)} />
              {t('name.asset.rig')}
            </label>
          )}
          <label className="svc__check">
            <input type="checkbox" data-testid="asset-form-textures" checked={textures} onChange={(event) => setTextures(event.target.checked)} />
            {t('name.asset.textures')}
          </label>
          {api && (
            <label className="svc__check">
              <input type="checkbox" data-testid="asset-form-low-poly" checked={lowPoly} onChange={(event) => setLowPoly(event.target.checked)} />
              {t('name.asset.lowPoly')}
            </label>
          )}
        </div>
      )}
      {!api && (
        <label className="svc__field">
          {t('name.asset.other')}
          <input className="input" value={other} onChange={(event) => setOther(event.target.value)} />
        </label>
      )}
      <label className="svc__field">
        {t('name.asset.doneWhen')}
        <input className="input" data-testid="asset-form-done" value={doneWhen} onChange={(event) => setDoneWhen(event.target.value)} />
      </label>
      <label className="svc__field">
        {t('name.asset.reference')}
        <small className="svc__small">{api ? t('say.tripo.onePicture') : t('say.service.picturesHint', { n: PICTURES_LIMIT })}</small>
        <textarea className="input" data-testid="asset-form-pictures" rows={2} value={pictures} onChange={(event) => setPictures(event.target.value)} />
      </label>
      <label className="svc__field">
        {t('name.service.outFolder')}
        <input className="input" data-testid="asset-form-folder" value={folder} onChange={(event) => setFolder(event.target.value)} />
      </label>
      {shown}
      <div className="svc__row">
        <span className="svc__grow" />
        <button type="button" className="button" onClick={onCancel}>
          {t('do.cancel')}
        </button>
        <button type="button" className="button button--primary" data-testid="asset-form-save" disabled={busy} onClick={save}>
          {t('do.save')}
        </button>
      </div>
    </div>
  );
}

// ---- the folder ------------------------------------------------------------------------------------------------------

/** The folder, what came through it, and what still keeps it from being looked at. */
function Receiving({ client, order, inbox }: { client: ApiClient; order: AssetOrder; inbox: InboxView }) {
  const { press, busy, shown } = usePress();
  const [copied, setCopied] = useState<'path' | 'words' | null>(null);
  const copy = (which: 'path' | 'words') => void navigator.clipboard.writeText(which === 'path' ? inbox.folder : contentOf(order)).then(() => setCopied(which), () => undefined);
  return (
    <div className="svc__compose" data-testid="asset-receiving" data-phase={inbox.phase}>
      <p className="svc__said">{t('say.asset.putFiles')}</p>
      <p className="asset__path" data-testid="asset-folder">
        {inbox.folder}
      </p>
      <div className="svc__row">
        <button type="button" className="button button--primary" data-testid="asset-open-folder" onClick={() => void window.ludynShell.showFolder(inbox.folder)}>
          {t('do.asset.openFolder')}
        </button>
        <button type="button" className="button" data-testid="asset-copy-path" onClick={() => copy('path')}>
          {t('do.asset.copyPath')}
        </button>
        <button type="button" className="button" data-testid="asset-copy-words" onClick={() => copy('words')}>
          {t('do.asset.copyWords')}
        </button>
        {copied && (
          <small className="svc__small" role="status">
            {t('say.asset.copied')}
          </small>
        )}
      </div>
      {inbox.problem && (
        <p className="svc__problem" data-testid="asset-folder-problem">
          {t(`say.asset.problem.${inbox.problem}`)}
        </p>
      )}
      <FileList files={inbox.files} />
      {inbox.waiting.length > 0 && (
        <ul className="asset__files" data-testid="asset-waiting">
          {inbox.waiting.map((file) => (
            <li key={file.shown}>
              {file.shown} <small className="svc__small">{t(`say.asset.waiting.${file.why}`)}</small>
            </li>
          ))}
        </ul>
      )}
      <p className="svc__small" role="status" data-testid="asset-received">
        {inbox.files.length === 0 ? t('say.asset.noneYet') : inbox.phase === 'collecting' ? t('say.asset.checking', { n: inbox.files.length }) : t('say.asset.received', { n: inbox.files.length })}
      </p>
      {inbox.tooMany && (
        <div className="svc__row" data-testid="asset-too-many">
          <span>{t('say.asset.tooMany')}</span>
          <button type="button" className="button" disabled={busy} onClick={() => press(() => client.assetOrderAct(order.id, 'allow-more'))}>
            {t('do.asset.allowMore')}
          </button>
        </div>
      )}
      {inbox.phase === 'needs_picture' && <MissingPicture client={client} order={order} files={inbox.files} />}
      {order.stuck && <p className="svc__problem">{t('say.asset.partsOut')}</p>}
      <div className="svc__row">
        {inbox.phase === 'collecting' ? (
          <button type="button" className="button" data-testid="asset-that-is-all" disabled={busy || inbox.files.length === 0} onClick={() => press(() => client.assetOrderAct(order.id, 'that-is-all'))}>
            {t('do.asset.thatIsAll')}
          </button>
        ) : (
          <button type="button" className="button" data-testid="asset-not-yet" disabled={busy} onClick={() => press(() => client.assetOrderAct(order.id, 'not-yet'))}>
            {t('do.asset.notYet')}
          </button>
        )}
      </div>
      {shown}
    </div>
  );
}

/** What came: names, sizes, and what the user should know before taking a file. */
function FileList({ files, ticked, onTick }: { files: InboxView['files']; ticked?: ReadonlySet<string>; onTick?(id: string, on: boolean): void }) {
  if (files.length === 0) return null;
  return (
    <ul className="asset__files" data-testid="asset-files">
      {files.map((file) => {
        const words = (
          <span>
            {file.shown} <small className="svc__small">{sizeOf(file.size)}</small>
            {file.version > 1 && <span className="svctag"> {t('name.asset.version', { n: file.version })}</span>}
            {file.proof && <small className="svc__small"> {t('say.asset.proof')}</small>}
            {file.renamed && !file.proof && <small className="svc__small"> {t('say.asset.renamed', { name: file.name })}</small>}
            {!file.checked && !file.proof && <small className="svc__small"> {t('say.asset.unchecked')}</small>}
            {file.runs && <strong className="svc__problem"> {t('say.asset.runs')}</strong>}
          </span>
        );
        return (
          <li key={file.id} data-testid="asset-file" data-name={file.name} data-runs={file.runs}>
            {ticked && onTick && !file.proof ? (
              <label className="svc__check">
                <input type="checkbox" data-testid="asset-file-tick" checked={ticked.has(file.id)} onChange={(event) => onTick(file.id, event.target.checked)} />
                {words}
              </label>
            ) : (
              words
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** 還差一張圖: pasted, dropped or chosen, or a view of the model that came. */
function MissingPicture({ client, order, files }: { client: ApiClient; order: AssetOrder; files: InboxView['files'] }) {
  return (
    <>
      <DropPicture client={client} orderId={order.id} />
      <ModelPreview client={client} order={order} files={files} needsPicture />
    </>
  );
}

function DropPicture({ client, orderId }: { client: ApiClient; orderId: string }) {
  const { press, busy, shown } = usePress();
  const box = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const take = (list: FileList | null | undefined) => {
    const picture = [...(list ?? [])].find((file) => file.type.startsWith('image/'));
    if (picture) press(() => client.addAssetPicture(orderId, picture));
  };
  return (
    <div
      ref={box}
      className="asset__drop"
      data-testid="asset-missing-picture"
      tabIndex={0}
      role="group"
      aria-label={t('say.asset.missingPicture')}
      onPaste={(event) => (event.preventDefault(), take(event.clipboardData.files))}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => (event.preventDefault(), take(event.dataTransfer.files))}
    >
      <b>{t('say.asset.missingPicture')}</b>
      <small className="svc__small">{t('say.asset.missingPictureHow')}</small>
      <input
        ref={picker}
        type="file"
        hidden
        accept="image/png,image/jpeg,image/gif,image/webp"
        data-testid="asset-picture-file"
        onChange={(event) => {
          take(event.target.files);
          event.target.value = '';
        }}
      />
      <div className="svc__row">
        <button type="button" className="button" data-testid="asset-picture-choose" disabled={busy} onClick={() => picker.current?.click()}>
          {t('do.asset.choosePicture')}
        </button>
      </div>
      {shown}
    </div>
  );
}

// ---- cost and rights -------------------------------------------------------------------------------------------------

type CostChoice = { how: 'amount' | 'unknown' | 'none' | ''; amount: string; unit: string };
const typedOf = (cost: CostChoice): TypedCost | null => (cost.how === 'unknown' || cost.how === 'none' ? cost.how : cost.how === 'amount' && cost.amount.trim() !== '' && cost.unit.trim() !== '' ? { amount: Number(cost.amount), unit: cost.unit } : null);

function CostFields({ value, onChange }: { value: CostChoice; onChange(value: CostChoice): void }) {
  return (
    <div className="svc__row asset__cost" role="group" aria-label={t('name.asset.cost')} data-testid="asset-cost">
      <b>{t('name.asset.cost')}</b>
      <input className="input asset__amount" type="number" min={0} step="any" data-testid="asset-cost-amount" aria-label={t('name.asset.amount')} value={value.amount} onChange={(event) => onChange({ ...value, how: 'amount', amount: event.target.value })} />
      <input className="input asset__unit" data-testid="asset-cost-unit" maxLength={20} aria-label={t('name.asset.unit')} placeholder={t('say.asset.unitHint')} value={value.unit} onChange={(event) => onChange({ ...value, unit: event.target.value })} />
      {(['none', 'unknown'] as const).map((how) => (
        <label key={how} className="svc__check">
          <input type="checkbox" data-testid={`asset-cost-${how}`} checked={value.how === how} onChange={(event) => onChange({ ...value, how: event.target.checked ? how : value.amount ? 'amount' : '', amount: event.target.checked ? '' : value.amount })} />
          {t(`name.asset.cost.${how}`)}
        </label>
      ))}
    </div>
  );
}

export function FactsFields({ value, onChange }: { value: OriginFacts; onChange(value: OriginFacts): void }) {
  const set = (more: Partial<OriginFacts>) => onChange({ ...value, ...more });
  const text = (label: MessageKey, key: 'tool' | 'modelVersion' | 'licenseNote' | 'termsUrl', testId: string) => (
    <label className="svc__field">
      {t(label)}
      <input className="input" data-testid={testId} value={value[key]} onChange={(event) => set({ [key]: event.target.value })} />
    </label>
  );
  return (
    <div className="asset__facts" data-testid="asset-facts">
      <label className="svc__field">
        {t('name.art.licenseField')}
        <select className="input" data-testid="asset-license" value={value.license} onChange={(event) => set({ license: event.target.value as OriginFacts['license'] })}>
          {ASSET_LICENSES.map((one) => (
            <option key={one} value={one}>
              {one === 'terms' ? t('name.asset.license.terms') : t(`name.art.lic.${one}`)}
            </option>
          ))}
        </select>
      </label>
      {value.license === 'terms' && text('name.service.termsUrl', 'termsUrl', 'asset-terms-url')}
      {value.license === 'custom' && text('name.art.licenseNote', 'licenseNote', 'asset-license-note')}
      <label className="svc__field">
        {t('name.asset.byAi')}
        <select className="input" data-testid="asset-by-ai" value={value.byAi} onChange={(event) => set({ byAi: event.target.value as OriginFacts['byAi'] })}>
          {ASSET_BY_AI.map((one) => (
            <option key={one} value={one}>
              {t(`name.asset.byAi.${one}`)}
            </option>
          ))}
        </select>
      </label>
      {text('name.asset.tool', 'tool', 'asset-tool')}
      {text('name.asset.modelVersion', 'modelVersion', 'asset-model-version')}
      <label className="svc__field">
        {t('name.asset.plan')}
        <select className="input" data-testid="asset-plan" value={value.plan} onChange={(event) => set({ plan: event.target.value as OriginFacts['plan'] })}>
          {ASSET_PLANS.map((one) => (
            <option key={one} value={one}>
              {t(`name.asset.plan.${one}`)}
            </option>
          ))}
        </select>
      </label>
      <p className="svc__small">{t('say.art.licenseOnly')}</p>
    </div>
  );
}

// ---- accepting -------------------------------------------------------------------------------------------------------

/**
 * What came, to take or send back: the files with a tick each (one that can be run is not ticked), where they go, what it
 * cost and under what rights. Everything is one press; nothing is moved when something is not right.
 */
export function AssetReview({ client, order, inbox, mates, onKept }: { client: ApiClient; order: AssetOrder; inbox: InboxView; mates: Array<{ id: string; name: string }>; onKept?(lines: KeptLine[]): void }) {
  // Lessons from the work, as for any turn-in: the reason kept, the lessons that did it, the findings.
  const [remember, setRemember] = useState<SendBackChoice>(NO_SEND_BACK_CHOICE);
  const [findings, setFindings] = useState<FindingChoice>(new Map());
  const kept = (answer: Partial<SentBack & TakenIn>) => onKept && sayKept(client, order.projectId, order.id, answer, onKept);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [runsOn, setRunsOn] = useState<ReadonlySet<string>>(new Set());
  const [folder, setFolder] = useState(order.outFolder);
  const [cost, setCost] = useState<CostChoice>({ how: '', amount: '', unit: '' });
  const [facts, setFacts] = useState<AssetDefaults['facts'] | null>(null);
  const [to, setTo] = useState('');
  const [why, setWhy] = useState('');
  const [clash, setClash] = useState<string | null>(null);
  const { press, busy, shown, setProblem } = usePress();
  useEffect(() => {
    void client.assetDefaults(order.serviceId).then((got) => (setFacts(got.facts), setCost((now) => (now.unit === '' ? { ...now, unit: got.unit } : now))), (error: unknown) => setProblem(failureText(error)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, order.serviceId]);
  const ticked = new Set(inbox.files.filter((file) => !file.proof && (file.runs ? runsOn.has(file.id) : !off.has(file.id))).map((file) => file.id));
  const tick = (id: string, on: boolean) => {
    const file = inbox.files.find((one) => one.id === id);
    const flip = (set: ReadonlySet<string>, has: boolean) => new Set(has ? [...set, id] : [...set].filter((one) => one !== id));
    if (file?.runs) setRunsOn(flip(runsOn, on));
    else setOff(flip(off, !on));
  };
  // Through an API the cost is known already: nothing to fill in.
  const typed = order.api ? null : typedOf(cost);
  const costMissing = !order.api && typed === null;
  const accept = (replace: boolean) =>
    press(async () => {
      try {
        const keep = findings.size > 0 ? { keep_findings: [...findings].map(([number, kind]) => ({ number, kind })) } : {};
        kept(await client.acceptAssetOrder(order.id, { files: inbox.files.filter((file) => ticked.has(file.id)).map(({ id, sha256 }) => ({ id, sha256 })), folder, replace, cost: typed, facts, ...(to ? { to } : {}), ...keep }));
        setClash(null);
      } catch (error) {
        if (!(error instanceof ApiCallError) || error.code !== 'file_exists') throw error;
        setClash(String(error.details?.['names'] ?? ''));
      }
    });
  const pictures = inbox.files.filter((file) => file.picture);
  return (
    <div className="svc__compose" data-testid="asset-review" data-order={order.id}>
      {pictures.length > 0 && (
        <div className="svc__hand">
          {pictures.slice(0, 4).map((file) => (
            <Picture key={`${file.id}${file.sha256}`} client={client} orderId={order.id} file={file.id} />
          ))}
        </div>
      )}
      {order.doneWhen && (
        <p className="svc__said">
          {t('name.asset.doneWhen')}：{order.doneWhen}
        </p>
      )}
      <ModelPreview client={client} order={order} files={inbox.files} needsPicture={false} />
      <FileList files={inbox.files} ticked={ticked} onTick={tick} />
      {!order.api && <small className="svc__small">{t('say.asset.fromFolder')}</small>}
      {inbox.late.length > 0 && (
        <div className="svc__row" data-testid="asset-late">
          <span>{t('say.asset.late', { n: inbox.late.length })}</span>
          <button type="button" className="button" disabled={busy} onClick={() => press(() => client.assetOrderAct(order.id, 'that-is-all'))}>
            {t('do.asset.addLate')}
          </button>
        </div>
      )}
      <label className="svc__field svc__field--row">
        {t('name.service.acceptInto')}
        <input className="input" data-testid="asset-accept-folder" value={folder} onChange={(event) => setFolder(event.target.value)} />
      </label>
      {order.api ? (
        <p data-testid="asset-cost-shown">
          {t('name.asset.cost')}：{order.cost ? costText(order.cost) : t('say.asset.costUnknown')}
        </p>
      ) : (
        <CostFields value={cost} onChange={setCost} />
      )}
      {facts && (
        <details data-testid="asset-rights">
          <summary>
            {t('name.asset.rights')}：{licenseName(facts.license)}
            {facts.tool && `・${facts.tool}`}
          </summary>
          <FactsFields value={facts} onChange={setFacts} />
        </details>
      )}
      {order.questId && <TurnInFindings client={client} questId={order.questId} value={findings} onChange={setFindings} />}
      {clash !== null ? (
        <div className="svc__row" data-testid="asset-clash">
          <span>{t('say.service.replace', { names: clash })}</span>
          <span className="svc__grow" />
          <button type="button" className="button" onClick={() => setClash(null)}>
            {t('do.cancel')}
          </button>
          <button type="button" className="button button--primary" data-testid="asset-replace" disabled={busy} onClick={() => accept(true)}>
            {t('do.service.replace')}
          </button>
        </div>
      ) : (
        <div className="svc__row">
          <button type="button" className="button button--primary" data-testid="asset-accept" disabled={busy || costMissing || facts === null || ticked.size === 0} onClick={() => accept(false)}>
            {to ? t('do.desk.give') : t('do.desk.accept')}
          </button>
          {mates.length > 0 && (
            <select className="input" data-testid="asset-accept-to" aria-label={t('do.desk.acceptAndGive')} value={to} onChange={(event) => setTo(event.target.value)}>
              <option value="">{t('name.asset.justAccept')}</option>
              {mates.map((one) => (
                <option key={one.id} value={one.id}>
                  {t('name.asset.thenGive', { name: one.name })}
                </option>
              ))}
            </select>
          )}
          {!order.api && (
            <button type="button" className="button" data-testid="asset-not-yet" disabled={busy} onClick={() => press(() => client.assetOrderAct(order.id, 'not-yet'))}>
              {t('do.asset.notYet')}
            </button>
          )}
        </div>
      )}
      {costMissing &&<small className="svc__small">{t('say.asset.costFirst')}</small>}
      <div className="svc__row">
        <input className="input svc__grow" data-testid="asset-send-back-why" placeholder={t('say.desk.whyAgain')} value={why} onChange={(event) => setWhy(event.target.value)} />
        <button type="button" className="button" data-testid="asset-send-back" disabled={busy || why.trim() === ''} onClick={() => press(() => client.sendBackAssetOrder(order.id, { text: why, ...(order.api ? {} : { cost: typed ?? 'unknown' }), ...(remember.remember ? { remember: remember.remember } : {}), ...(remember.blame.length > 0 ? { blame: remember.blame } : {}) }).then(kept))}>
          {t('do.desk.sendBack')}
        </button>
      </div>
      {order.questId && <SendBackLessons client={client} questId={order.questId} reason={why} value={remember} onChange={setRemember} />}
      {shown}
    </div>
  );
}

const licenseName = (license: OriginFacts['license']): string => (license === 'terms' ? t('name.asset.license.terms') : t(`name.art.lic.${license}`));

/** The review of a quest on the desk, when it came from an asset order; `otherwise` for every other turn-in. */
export function useAssetReview(client: ApiClient, data: LiveData, questId: string | null): AssetOrder | null | undefined {
  const got = useFollowed(data, () => (questId ? client.questAssetOrder(questId) : Promise.resolve({ order: null })), questId ?? '');
  if (got === null) return questId ? undefined : null;
  return got.order?.state === 'handed_in' && got.order.inbox ? got.order : null;
}

// ---- cards -----------------------------------------------------------------------------------------------------------

/** One order in whatever state it is. */
export function AssetOrderCard({ client, order, mates = [], onKept }: { client: ApiClient; order: AssetOrder; mates?: Array<{ id: string; name: string }>; onKept?(lines: KeptLine[]): void }) {
  const [changing, setChanging] = useState(false);
  const { press, busy, shown } = usePress();
  const job = order.api?.job ?? null;
  const head = (
    <h4 className="svc__head">
      {order.title}
      <span className="svctag" data-testid="asset-state">
        {order.state === 'making' && order.inbox?.phase === 'needs_picture'
          ? t('name.service.status.needPicture')
          : order.api && order.state === 'draft'
            ? t('name.service.status.ready')
            : order.state === 'making' && job && jobNeedsUser(job)
              ? t('name.service.status.needsLook')
              : t(`name.asset.state.${order.state}`)}
      </span>
      <span className="svc__small">{order.serviceName}</span>
    </h4>
  );
  return (
    <article className="svccard" data-testid="asset-order" data-order={order.id} data-state={order.state} data-quest={order.questId ?? ''}>
      {head}
      {order.sentBackNote && (
        <p className="svc__problem" data-testid="asset-sent-back-note">
          {t('say.asset.sentBack', { why: order.sentBackNote })}
        </p>
      )}
      {changing ? (
        <OrderForm
          order={order}
          api={order.api !== null}
          outFolder={order.outFolder}
          onCancel={() => setChanging(false)}
          onSave={async (input) => {
            await client.changeAssetOrder(order.id, input);
            setChanging(false);
          }}
        />
      ) : (
        <OrderWords client={client} order={order} />
      )}
      {order.state === 'draft' && !changing && order.api && <ApiSend client={client} order={order} onChange={() => setChanging(true)} />}
      {order.state === 'draft' && !changing && !order.api && (
        <>
          <div className="svc__row">
            <button type="button" className="button button--primary" data-testid="asset-start" disabled={busy || order.pictures.some((picture) => picture.problem !== null)} onClick={() => press(() => client.assetOrderAct(order.id, 'start'))}>
              {t('do.asset.start')}
            </button>
            <button type="button" className="button" data-testid="asset-change" onClick={() => setChanging(true)}>
              {t('do.service.change')}
            </button>
            {order.questId === null && (
              <button type="button" className="svc__link" data-testid="asset-drop" disabled={busy} onClick={() => press(() => client.dropAssetOrder(order.id))}>
                {t('do.asset.drop')}
              </button>
            )}
          </div>
          <small className="svc__small">{t('say.asset.startRule')}</small>
        </>
      )}
      {order.state === 'making' && job && job.state !== 'done' && <ApiProgress client={client} order={order} job={job} />}
      {/* Its picture did not come with the model: the one thing a person still adds. */}
      {order.state === 'making' && order.api && order.inbox?.phase === 'needs_picture' && <MissingPicture client={client} order={order} files={order.inbox.files} />}
      {order.state === 'making' && order.api && order.stuck && <p className="svc__problem">{t('say.asset.partsOut')}</p>}
      {order.state === 'making' && !order.api && order.inbox && <Receiving client={client} order={order} inbox={order.inbox} />}
      {order.state === 'handed_in' && order.inbox && <AssetReview client={client} order={order} inbox={order.inbox} mates={mates} {...(onKept ? { onKept } : {})} />}
      {(order.state === 'accepted' || order.state === 'returned') && <Settled client={client} order={order} />}
      {shown}
    </article>
  );
}

/** Accepted or sent back: where the files are, and what it cost, which can be corrected. */
function Settled({ client, order }: { client: ApiClient; order: AssetOrder }) {
  const [fixing, setFixing] = useState<CostChoice | null>(null);
  const { press, busy, shown } = usePress();
  const typed = fixing ? typedOf(fixing) : null;
  return (
    <div className="svc__compose">
      {order.placed.length > 0 && (
        <ul className="asset__files" data-testid="asset-placed">
          {order.placed.map((file) => (
            <li key={file}>
              <code>{file}</code>
            </li>
          ))}
        </ul>
      )}
      {order.changedSince.length > 0 && (
        <p className="svc__problem" data-testid="asset-changed-since">
          {t('say.asset.changedSince', { names: order.changedSince.join(t('say.listSeparator')) })}
        </p>
      )}
      {fixing ? (
        <>
          <CostFields value={fixing} onChange={setFixing} />
          <div className="svc__row">
            <button type="button" className="button" onClick={() => setFixing(null)}>
              {t('do.cancel')}
            </button>
            <button type="button" className="button button--primary" data-testid="asset-cost-save" disabled={busy || typed === null} onClick={() => press(() => client.setAssetCost(order.id, typed!).then(() => setFixing(null)))}>
              {t('do.save')}
            </button>
          </div>
        </>
      ) : (
        <div className="svc__row">
          <span data-testid="asset-cost-shown">
            {t('name.asset.cost')}：{order.cost ? costText(order.cost) : '—'}
          </span>
          {order.cost?.source !== 'reported' && (
            <button type="button" className="svc__link" data-testid="asset-cost-fix" onClick={() => setFixing({ how: order.cost?.source === 'unknown' ? 'unknown' : 'amount', amount: order.cost?.amount?.toString() ?? '', unit: order.cost?.unit ?? '' })}>
              {t('do.asset.fixCost')}
            </button>
          )}
        </div>
      )}
      {shown}
    </div>
  );
}

// ---- the page --------------------------------------------------------------------------------------------------------

/** The page of one who works by hand, under its own card: what is being done first, then what was. */
export function AssetOrdersPage({ client, data, service, mates, onAssign }: { client: ApiClient; data: LiveData; service: ServiceMember; mates: Array<{ id: string; name: string }>; onAssign(): void }) {
  const orders = useFollowed(data, () => client.assetOrders(service.id), service.id) ?? [];
  const strays = useFollowed(data, () => client.assetStrays(service.projectId), service.projectId) ?? [];
  const [writing, setWriting] = useState(false);
  const [rights, setRights] = useState(false);
  const [kept, setKept] = useState<KeptLine[]>([]);
  const open = orders.filter((order) => order.state !== 'accepted' && order.state !== 'returned');
  const past = orders.filter((order) => order.state === 'accepted' || order.state === 'returned');
  return (
    <>
      {writing ? (
        <article className="svccard">
          <OrderForm
            order={null}
            api={service.way === 'api'}
            outFolder={service.outFolder}
            onCancel={() => setWriting(false)}
            onSave={async (input) => {
              await client.writeAssetOrder(service.id, input);
              setWriting(false);
            }}
          />
        </article>
      ) : (
        <div className="svc__row">
          <button type="button" className="button" data-testid="service-assign" onClick={onAssign}>
            {t('do.quest.assign')}
          </button>
          <button type="button" className="button" data-testid="asset-write" onClick={() => setWriting(true)}>
            {t('do.asset.write')}
          </button>
          <button type="button" className="button" data-testid="asset-origins-open" onClick={() => setRights(true)}>
            {t('name.asset.origins')}
          </button>
        </div>
      )}
      {strays.length > 0 && <Strays client={client} projectId={service.projectId} strays={strays} orders={open.filter((order) => order.state !== 'draft' && !order.api)} />}
      {orders.length === 0 && <p className="svc__small">{t('say.asset.noOrders')}</p>}
      {kept.map((line) => (
        <p className="svc__said" role="status" key={line.key} data-testid="asset-kept-lesson">
          {line.text}
        </p>
      ))}
      {open.map((order) => (
        <AssetOrderCard key={order.id} client={client} order={order} mates={mates} onKept={(lines) => setKept(addKeptLines(lines))} />
      ))}
      {past.length > 0 && <b>{t('name.asset.past')}</b>}
      {past.map((order) => (
        <AssetOrderCard key={order.id} client={client} order={order} />
      ))}
      {rights && <AssetOriginsDialog client={client} data={data} projectId={service.projectId} onClose={() => setRights(false)} />}
    </>
  );
}

/** Files put beside the orders' folders. */
function Strays({ client, projectId, strays, orders }: { client: ApiClient; projectId: string; strays: InboxStray[]; orders: AssetOrder[] }) {
  const { press, busy, shown } = usePress();
  return (
    <article className="svccard" data-testid="asset-strays">
      <b>{t('say.asset.strays')}</b>
      {strays.map((stray) => (
        <div className="svc__row" key={stray.key}>
          <span>
            {stray.shown} <small className="svc__small">{sizeOf(stray.size)}</small>
          </span>
          <select className="input" aria-label={t('name.asset.strayFor')} disabled={busy} value="" onChange={(event) => event.target.value && press(() => client.giveAssetStray(projectId, stray.key, event.target.value))}>
            <option value="">{t('name.asset.strayFor')}</option>
            {orders.map((order) => (
              <option key={order.id} value={order.id}>
                {order.title}
              </option>
            ))}
          </select>
        </div>
      ))}
      {shown}
    </article>
  );
}

/** In the tray: orders that wait for "start", Send, a picture, or a decision (one to accept is on the desk). */
export function AssetTray({ client, data, onCount }: { client: ApiClient; data: LiveData; onCount?(count: number): void }) {
  const yoloOn = useContext(YoloOn);
  const waiting = useFollowed(data, () => client.assetWaiting(), '') ?? [];
  const count = waiting.length;
  useEffect(() => onCount?.(count), [count, onCount]);
  if (count === 0) return null;
  return (
    <div className="svctray" data-testid="asset-tray">
      {waiting.map((order) => (
        <div key={order.id}>
          {yoloOn && order.api && order.state === 'draft' && <YoloNotTag reason="spending" />}
          <AssetOrderCard client={client} order={order} />
        </div>
      ))}
    </div>
  );
}

// ---- where files came from -------------------------------------------------------------------------------------------

function Origin({ client, origin }: { client: ApiClient; origin: AssetOrigin }) {
  const [facts, setFacts] = useState<OriginFacts | null>(null);
  const { press, busy, shown } = usePress();
  const { tool, modelVersion, plan, license, licenseNote, termsUrl, byAi } = origin;
  return (
    <article className="svccard" data-testid="asset-origin" data-license={license}>
      <div className="svc__row">
        <b className={license === 'unknown' ? 'svc__problem' : undefined}>{t('name.art.licenseIs', { license: licenseName(license) })}</b>
        <span className="svc__small">{[origin.questTitle, origin.serviceName, dateOf(origin.acceptedAt)].filter(Boolean).join('・')}</span>
        <span className="svc__grow" />
        {!facts && (
          <button type="button" className="svc__link" data-testid="asset-origin-change" onClick={() => setFacts({ tool, modelVersion, plan, license, licenseNote, termsUrl, byAi })}>
            {t('do.asset.changeOrigin')}
          </button>
        )}
      </div>
      <ul className="asset__files">
        {origin.files.map((file) => (
          <li key={file.path}>
            <code>{file.path}</code>
          </li>
        ))}
      </ul>
      {facts ? (
        <>
          <FactsFields value={facts} onChange={setFacts} />
          <div className="svc__row">
            <button type="button" className="button" onClick={() => setFacts(null)}>
              {t('do.cancel')}
            </button>
            <button type="button" className="button button--primary" data-testid="asset-origin-save" disabled={busy} onClick={() => press(() => client.changeAssetOrigin(origin.id, { ...facts }).then(() => setFacts(null)))}>
              {t('do.save')}
            </button>
          </div>
        </>
      ) : (
        <p className="svc__small">
          {[
            [tool, modelVersion].filter(Boolean).join(' '),
            t(`name.asset.byAiIs.${byAi}`),
            `${t('name.asset.plan')}：${t(`name.asset.plan.${plan}`)}`,
            ...(licenseNote ? [licenseNote] : []),
            ...(termsUrl ? [`${termsUrl}${origin.termsOn ? `（${origin.termsOn}）` : ''}`] : []),
            ...origin.pictures.map((picture) => `${t('name.asset.reference')} ${picture.name}（${[t(`name.art.lic.${picture.license as 'unknown'}`), picture.author].filter(Boolean).join('・')}）`),
          ]
            .filter(Boolean)
            .join('・')}
        </p>
      )}
      {shown}
    </article>
  );
}

/** The list as a table, a line for each file, for credits and for a store's questions. */
function originsCsv(origins: readonly AssetOrigin[]): string {
  const credit = (one: { license: OriginFacts['license']; licenseNote: string }) => [licenseName(one.license), one.licenseNote].filter(Boolean).join('：');
  return csvOf([
    [t('name.service.file'), t('name.service.quest'), t('name.service.member'), t('name.asset.tool'), t('name.asset.modelVersion'), t('name.asset.plan'), t('name.art.licenseField'), t('name.service.termsUrl'), t('name.asset.termsOn'), t('name.asset.byAi'), t('name.asset.reference'), t('name.asset.jobId'), t('name.asset.acceptedOn'), 'SHA-256'],
    ...origins.flatMap((origin) =>
      origin.files.map((file) => [
        file.path,
        origin.questTitle,
        origin.serviceName,
        origin.tool,
        origin.modelVersion,
        t(`name.asset.plan.${origin.plan}`),
        credit(origin),
        origin.termsUrl,
        origin.termsOn ?? '',
        t(`name.asset.byAi.${origin.byAi}`),
        origin.pictures.map((picture) => [picture.name, credit(picture), picture.author, picture.url].filter(Boolean).join('・')).join('\n'),
        origin.jobId,
        dateOf(origin.acceptedAt),
        file.sha256,
      ]),
    ),
  ]);
}

/** A project's accepted files and their rights; the ones nobody knows the license of come first. */
export function AssetOriginsDialog({ client, data, projectId, onClose }: { client: ApiClient; data: LiveData; projectId: string; onClose(): void }) {
  const origins = useFollowed(data, () => client.projectAssetOrigins(projectId), projectId);
  const { press, busy, shown } = usePress();
  const [saved, setSaved] = useState<string | null>(null);
  return (
    <Dialog title={t('name.asset.origins')} onClose={onClose} testId="asset-origins" className="svcreg">
      <div className="svcreg__scroll">
        <p className="svc__small">{t('say.art.licenseOnly')}</p>
        {origins?.length === 0 && <p>{t('say.asset.noOrigins')}</p>}
        {origins?.map((origin) => (
          <Origin key={origin.id} client={client} origin={origin} />
        ))}
        {shown}
        {saved !== null && (
          <p className="svc__said" role="status" data-testid="asset-origins-saved">
            {t('say.asset.originsSaved', { path: saved })}
          </p>
        )}
      </div>
      <div className="form__actions">
        <button type="button" className="button" data-testid="asset-origins-export" disabled={busy || !origins?.length} onClick={() => press(async () => setSaved(await window.ludynShell.askToSaveTextAt(`${t('name.asset.origins')}.csv`, originsCsv(origins!))))}>
          {t('do.asset.exportOrigins')}
        </button>
        <button type="button" className="button" onClick={onClose}>
          {t('do.close')}
        </button>
      </div>
    </Dialog>
  );
}

/** In a quest's details: what it cost so far, and where the files it ended in came from. */
export function QuestAssets({ client, data, questId, costs }: { client: ApiClient; data: LiveData; questId: string; costs: QuestCost[] }) {
  const load = useCallback(() => client.questAssetOrigins(questId), [client, questId]);
  const origins = useFollowed(data, load, questId) ?? [];
  if (costs.length === 0 && origins.length === 0) return null;
  return (
    <section data-testid="quest-assets">
      {costs.length > 0 && (
        <p data-testid="quest-costs">
          {t('name.asset.cost')}：{costs.map(costText).join('・')}
        </p>
      )}
      {origins.map((origin) => (
        <Origin key={origin.id} client={client} origin={origin} />
      ))}
    </section>
  );
}

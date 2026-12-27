import { useContext, useEffect, useRef, useState } from 'react';
import type { Quest, ServiceCall, ServiceMember, ServiceMoney } from '../shared/api-types.ts';
import { ApiCallError, type ApiClient, type OwnServerView } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { ask } from './Ask.tsx';
import { AssignServiceDialog } from './QuestBits.tsx';
import { heldByService, withUser } from './quest-holder.ts';
import { Dialog, failureText } from './ui.tsx';
import './service.css';
import { useWetInk } from './asset-hooks.tsx';
import { AssetOrdersPage } from './AssetOrders.tsx';
import { ApiAccount, FIRST_LIMITS, KeyField, LimitFields, limitsOf, type LimitChoice } from './ServiceApi.tsx';
import { YoloNotTag, YoloOn } from './Yolo.tsx';

// Service members. The window is the only place a send card is sent from: Send starts 3 s of wet ink (withdraw or Esc
// and nothing goes; no network call before it dries), then one call. Accepting moves what came back into the project;
// sending back sends nothing. The window never adds up money: balance and spent are the service's own numbers, or "not
// given".

/** The terms of the one service LUDYN knows the API of; the core keeps the same address with the service member. */
const TRIPO_TERMS = 'https://developers.tripo3d.ai/en/terms';
const PICTURES_LIMIT = 4;

/** A project's service members, reloaded when they or their cards change. */
export function useServices(client: ApiClient | null, data: LiveData, projectId: string | null): ServiceMember[] {
  return useServicesOf(client, data, projectId ? [projectId] : []);
}

/** The service members of several projects, in the projects' order. */
export function useServicesOf(client: ApiClient | null, data: LiveData, projectIds: readonly string[]): ServiceMember[] {
  const [services, setServices] = useState<ServiceMember[]>([]);
  const key = projectIds.join(' ');
  useEffect(() => {
    if (!client || key === '') return setServices([]);
    let alive = true;
    const load = () => void Promise.all(key.split(' ').map((projectId) => client.listServices(projectId))).then((lists) => alive && setServices(lists.flat()), () => undefined);
    load();
    const stop = data.onEvent((event) => (event.topic === 'service.changed' || event.topic === 'own-tools.changed' ? load() : undefined));
    return () => {
      alive = false;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, data.onEvent, key]);
  return services;
}

/** The square face: the role's first two characters, never a portrait (SV notes, 隊員頁). */
export function ServiceFace({ service, small = false }: { service: Pick<ServiceMember, 'role' | 'name'>; small?: boolean }) {
  const letters = Array.from(service.role.trim() || service.name.trim()).slice(0, 2).join('');
  return (
    <span className={`svcface${small ? ' svcface--small' : ''}`} aria-hidden="true">
      {letters}
    </span>
  );
}

const statusKey = (status: ServiceMember['status']): MessageKey | null => (status ? (`name.service.status.${status}` as MessageKey) : null);

/**
 * One service member in the lineup: the square face, its name, the 服務 tag and one of three states; with a quest in its
 * hands and no card yet, that the quest waits for the user to start it (it never starts by itself).
 */
export function ServiceLineupItem({ service, holding = false, current, onOpen }: { service: ServiceMember; holding?: boolean; current: boolean; onOpen(): void }) {
  const status = statusKey(service.status) ?? (holding ? 'name.service.status.toStart' : null);
  return (
    <li className="member member--service" data-testid="service-member" data-service={service.id} data-status={service.status ?? 'none'} data-holding={holding}>
      <button className="member__select svcmember" aria-current={current} onClick={onOpen}>
        <ServiceFace service={service} />
        <span className="svcmember__text">
          <span className="member__name">
            {service.name} <span className="svctag">{t('name.service.tag')}</span>
          </span>
          <small className="svcmember__state">{status ? t(status) : service.role}</small>
        </span>
      </button>
    </li>
  );
}

const dateOf = (iso: string) => {
  const date = new Date(iso);
  return `${date.getMonth() + 1}/${date.getDate()}`;
};

/** The line under a service member's name: its own tool, the key's last four, when the user agreed to the terms. */
function ConnectionLine({ service }: { service: ServiceMember }) {
  if (service.way === 'by_hand') {
    return (
      <p className="svc__small" data-testid="service-connection">
        {t('say.asset.byHandLine', { tool: service.tool || '—', plan: t(`name.asset.plan.${service.plan}`) })}
      </p>
    );
  }
  if (service.way === 'api') {
    return (
      <p className="svc__small" data-testid="service-connection">
        {t('say.service.apiLine', { tool: service.tool, plan: t(`name.asset.plan.${service.plan}`), date: dateOf(service.termsAgreedAt) })}
      </p>
    );
  }
  return (
    <p className="svc__small" data-testid="service-connection">
      {t('say.service.connectionLine', { tool: service.serverName, last4: service.lastFour ?? '—', date: dateOf(service.termsAgreedAt) })}
    </p>
  );
}

/** Balance and spent, as the service gives them; nothing is added up here. */
function useMoney(client: ApiClient, service: ServiceMember): ServiceMoney | null {
  const [money, setMoney] = useState<ServiceMoney | null>(null);
  useEffect(() => {
    let alive = true;
    void client.serviceMoney(service.id).then((got) => alive && setMoney(got), () => alive && setMoney({ given: false }));
    return () => {
      alive = false;
    };
  }, [client, service.id, service.status, service.balanceTool, service.fault]);
  return money;
}

function MoneyRow({ estimate, money }: { estimate?: string | null; money: ServiceMoney | null }) {
  return (
    <div className="svc__money" data-testid="service-money">
      {estimate !== undefined && estimate !== null && <span className="svc__money--big">{t('name.service.estimate', { cost: estimate })}</span>}
      {money?.given ? (
        <>
          {money.balance && <span>{t('name.service.balance', { n: money.balance })}</span>}
          {money.spent && <span>{t('name.service.spent', { n: money.spent })}</span>}
        </>
      ) : (
        money && <span data-testid="service-no-balance">{t('say.service.noBalance')}</span>
      )}
    </div>
  );
}

function Thumb({ client, callId, which }: { client: ApiClient; callId: string; which: number | 'hand-in' }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let alive = true;
    void client.servicePictureUrl(callId, which).then(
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
  }, [client, callId, which]);
  return url ? <img className={which === 'hand-in' ? 'svc__pic' : 'svc__thumb'} src={url} alt="" /> : <span className={which === 'hand-in' ? 'svc__pic svc__pic--empty' : 'svc__thumb svc__thumb--empty'} />;
}

const sizeOf = (bytes: number | null) => (bytes === null ? '' : bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Writing or changing what a card sends: the text and the project's pictures (one path a line). */
function Composer({
  initial,
  quests,
  onSave,
  onCancel,
}: {
  initial: { title: string; text: string; pictures: string[] } | null;
  quests?: Quest[];
  onSave(input: { title?: string; text: string; pictures: string[]; questId?: string }): Promise<void>;
  onCancel(): void;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [questId, setQuestId] = useState('');
  const [text, setText] = useState(initial?.text ?? '');
  const [pictures, setPictures] = useState((initial?.pictures ?? []).join('\n'));
  const [problem, setProblem] = useState<string | null>(null);
  const save = () =>
    void onSave({
      ...(initial === null ? { title: questId ? '' : title, ...(questId ? { questId } : {}) } : {}),
      text,
      pictures: pictures
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
    }).catch((error: unknown) => setProblem(failureText(error)));
  return (
    <div className="svc__compose" data-testid="service-compose">
      {initial === null && quests && (
        <label className="svc__field">
          {t('name.service.quest')}
          <select data-testid="service-compose-quest" value={questId} onChange={(event) => setQuestId(event.target.value)}>
            <option value="">{t('name.service.questNone')}</option>
            {quests.map((quest) => (
              <option key={quest.id} value={quest.id}>
                {quest.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {initial === null && !questId && <input className="input" data-testid="service-compose-title" placeholder={t('name.service.quest')} value={title} onChange={(event) => setTitle(event.target.value)} />}
      <label className="svc__field">
        {t('name.service.text')}
        <textarea className="input" data-testid="service-compose-text" rows={3} value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      <label className="svc__field">
        {t('name.service.picture')}
        <small className="svc__small">{t('say.service.picturesHint', { n: PICTURES_LIMIT })}</small>
        <textarea className="input" data-testid="service-compose-pictures" rows={2} value={pictures} onChange={(event) => setPictures(event.target.value)} />
      </label>
      {problem && (
        <p className="svc__problem" role="alert">
          {problem}
        </p>
      )}
      <div className="svc__row">
        <span className="svc__grow" />
        <button type="button" className="button" onClick={onCancel}>
          {t('do.cancel')}
        </button>
        <button type="button" className="button button--primary" data-testid="service-compose-save" onClick={save}>
          {t('do.save')}
        </button>
      </div>
    </div>
  );
}

/** Why a draft cannot be sent now, in words. */
function problemText(call: ServiceCall, service: ServiceMember): string | null {
  switch (call.problem) {
    case 'fault':
      return t('say.service.fault', { tool: service.serverName || service.name, state: service.fault && service.fault !== 'missing' ? t(`name.ownTools.state.${service.fault}` as MessageKey) : t('name.ownTools.state.disconnected') });
    case 'empty':
      return t('say.service.empty');
    case 'picture':
      return null;
    case 'no_estimate':
      // Still asking the service: a moment after the card was written or changed.
      return service.costMode === 'service' && service.estimateTool && Date.now() - new Date(call.createdAt).getTime() < 70_000 && !call.estimateFrom ? t('say.service.estimating') : t('say.service.noEstimate');
    default:
      return null;
  }
}

/**
 * One send card, in every state: the draft with its estimate and Send (3 s of wet ink first), working, handed in with
 * the picture and 收下／退回再做, accepted, sent back (改內容再送…) or failed.
 */
export function ServiceCard({ client, call, service, money }: { client: ApiClient; call: ServiceCall; service: ServiceMember; money: ServiceMoney | null }) {
  const [changing, setChanging] = useState(false);
  const ink = useWetInk();
  const [folder, setFolder] = useState(service.outFolder);
  const [clash, setClash] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = (action: () => Promise<unknown>) => void action().then(() => setProblem(null), (error: unknown) => setProblem(failureText(error)));
  // Send: nothing goes over the network until the ink dried; withdrawing (or Esc) sends nothing.
  const send = () => ink.start(() => run(() => client.sendServiceCall(call.id)));
  const accept = (replace: boolean) =>
    void client.acceptServiceCall(call.id, { folder, replace }).then(
      () => (setClash(null), setProblem(null)),
      (error: unknown) => {
        if (error instanceof ApiCallError && error.code === 'file_exists') setClash(String(error.details?.['names'] ?? ''));
        else setProblem(failureText(error));
      },
    );

  const head = (key: MessageKey) => (
    <h4 className="svc__head">
      <ServiceFace service={service} small />
      {t(key, { name: service.name, quest: call.title })}
    </h4>
  );
  const seal = call.state === 'accepted' ? <span className="svc__seal">{t('do.desk.accept')}</span> : call.state === 'returned' ? <span className="svc__seal svc__seal--no">{t('do.desk.sendBack')}</span> : null;
  const failure = problem && (
    <p className="svc__problem" role="alert">
      {problem}
    </p>
  );

  if (call.state === 'draft') {
    const why = problemText(call, service);
    return (
      <article className="svccard" data-testid="service-card" data-state={ink.wet ? 'inked' : 'draft'} data-call={call.id}>
        <h4 className="svc__head">
          <ServiceFace service={service} small />
          {t('name.service.toSend', { name: service.name, quest: call.title })}
          <span className="svctag svctag--money">{t('name.service.costsMoney')}</span>
        </h4>
        {changing ? (
          <Composer
            initial={{ title: call.title, text: call.text, pictures: call.pictures.map((picture) => picture.path) }}
            onCancel={() => setChanging(false)}
            onSave={async (input) => {
              await client.changeServiceCall(call.id, input);
              setChanging(false);
            }}
          />
        ) : (
          <div className="svc__ask">
            <b>{t('name.service.content')}</b>
            <p data-testid="service-card-text">
              {t('name.service.text')}：{call.text || '—'}
            </p>
            {call.pictures.map((picture, index) => (
              <div className="svc__picline" key={picture.path} data-testid="service-card-picture" data-problem={picture.problem ?? 'none'}>
                {picture.problem ? <span className="svc__thumb svc__thumb--empty" /> : <Thumb client={client} callId={call.id} which={index} />}
                <span>
                  {t('name.service.picture')}：{picture.path} {picture.size !== null && <small>（{sizeOf(picture.size)}）</small>}
                  {picture.problem && <strong className="svc__problem"> {t(`say.service.picture.${picture.problem}` as MessageKey)}</strong>}
                </span>
              </div>
            ))}
            {call.writtenByName && <small className="svc__small">{call.writtenBy === service.id ? t('say.service.nextStep', { name: call.writtenByName }) : t('say.service.writtenBy', { name: call.writtenByName })}</small>}
          </div>
        )}
        <MoneyRow estimate={call.estimate} money={money} />
        {why && (
          <p className="svc__problem" data-testid="service-card-problem">
            {why}
          </p>
        )}
        {ink.line || (
          !changing && (
            <div className="svc__row">
              <button type="button" className="button button--primary" data-testid="service-send" disabled={call.problem !== null} onClick={send}>
                {t('do.service.send', { cost: call.estimate ?? '—' })}
              </button>
              <button type="button" className="button" data-testid="service-change" onClick={() => setChanging(true)}>
                {t('do.service.change')}
              </button>
              <button type="button" className="svc__link" data-testid="service-not-now" onClick={() => run(() => client.dropServiceCall(call.id))}>
                {t('do.service.notNow')}
              </button>
            </div>
          )
        )}
        <small className="svc__small">{t('say.service.onlyYou')}</small>
        {failure}
      </article>
    );
  }

  if (call.state === 'running') {
    return (
      <article className="svccard" data-testid="service-card" data-state="running" data-call={call.id}>
        {head('name.service.working')}
        <p className="svc__row">
          <span className="svc__spin" aria-hidden="true" />
          {t('say.service.sent', { cost: call.estimate ?? '—' })}
        </p>
        <small className="svc__small">{t('say.service.workingRule')}</small>
      </article>
    );
  }

  if (call.state === 'failed') {
    return (
      <article className="svccard" data-testid="service-card" data-state="failed" data-call={call.id}>
        {head('name.service.toSend')}
        <p className="svc__problem" data-testid="service-card-failed">
          {call.notSent ? t(`say.service.notSent.${call.notSent}`) : t('say.service.failed', { error: call.error ?? '' })}
        </p>
        <div className="svc__row">
          <button type="button" className="svc__link" data-testid="service-again" onClick={() => run(() => client.againServiceCall(call.id))}>
            {t('do.service.again')}
          </button>
        </div>
        {failure}
      </article>
    );
  }

  // Handed in, accepted or sent back.
  const cost = call.cost ?? (call.estimate ? t('say.service.costUnknown', { cost: call.estimate }) : '—');
  return (
    <article className="svccard" data-testid="service-card" data-state={call.state} data-call={call.id}>
      {seal}
      {head('name.service.handedIn')}
      <div className="svc__hand">
        {call.state === 'handed_in' && (call.picture ? <Thumb client={client} callId={call.id} which="hand-in" /> : <p className="svc__small">{t('say.service.noPicture')}</p>)}
        <div className="svc__handtext">
          {call.files.map((file) => (
            <span key={file.name} data-testid="service-card-file">
              {t('name.service.file')}：{call.movedTo ? `${call.movedTo}/${file.name}` : file.name} <small>（{sizeOf(file.size)}）</small>
            </span>
          ))}
          {call.report && (
            <span>
              {t('name.service.report')}：{call.report}
            </span>
          )}
          <span data-testid="service-card-cost">
            {t('name.service.thisCost')}：{cost}
          </span>
          {call.state === 'handed_in' && <small className="svc__small">{t('say.service.holdingRule')}</small>}
        </div>
      </div>
      {call.state === 'handed_in' && (
        <>
          <label className="svc__field svc__field--row">
            {t('name.service.acceptInto')}
            <input className="input" data-testid="service-accept-folder" value={folder} onChange={(event) => setFolder(event.target.value)} />
          </label>
          {clash !== null ? (
            <div className="svc__row" data-testid="service-clash">
              <span>{t('say.service.replace', { names: clash })}</span>
              <span className="svc__grow" />
              <button type="button" className="button" onClick={() => setClash(null)}>
                {t('do.cancel')}
              </button>
              <button type="button" className="button button--primary" data-testid="service-replace" onClick={() => accept(true)}>
                {t('do.service.replace')}
              </button>
            </div>
          ) : (
            <div className="svc__row">
              <button type="button" className="button button--primary" data-testid="service-accept" onClick={() => accept(false)}>
                {t('do.desk.accept')}
              </button>
              <button type="button" className="button" data-testid="service-send-back" onClick={() => run(() => client.sendBackServiceCall(call.id))}>
                {t('do.desk.sendBack')}
              </button>
              <small className="svc__small">{t('say.service.sendBackRule')}</small>
            </div>
          )}
        </>
      )}
      {call.state === 'accepted' && (
        <p className="svc__said" data-testid="service-accepted">
          {t('say.service.accepted', { path: `${call.movedTo ?? ''}/`, quest: call.title })}
        </p>
      )}
      {call.state === 'returned' && (
        <div className="svc__said" data-testid="service-returned">
          <p>{t('say.service.returned')}</p>
          <button type="button" className="svc__link" data-testid="service-again" onClick={() => run(() => client.againServiceCall(call.id))}>
            {t('do.service.again')}
          </button>
        </div>
      )}
      {failure}
    </article>
  );
}

/** A service member's cards, newest first, reloaded when they change. */
function useCalls(client: ApiClient, data: LiveData, serviceId: string): ServiceCall[] {
  const [calls, setCalls] = useState<ServiceCall[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => void client.serviceCalls(serviceId).then((list) => alive && setCalls(list), () => undefined);
    load();
    const stop = data.onEvent((event) => (event.topic === 'service.changed' ? load() : undefined));
    return () => {
      alive = false;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, data.onEvent, serviceId]);
  return calls;
}

/** The service member's page, over the crew view: its card, money, writing a send card, and its cards. */
export function ServicePage({ client, data, service, quests, mates, onClose, onSettings }: { client: ApiClient; data: LiveData; service: ServiceMember; quests: Quest[]; mates: Array<{ id: string; name: string }>; onClose(): void; onSettings(): void }) {
  const calls = useCalls(client, data, service.id);
  const money = useMoney(client, service);
  // By hand, or through an official API: it works from asset orders and has no send cards.
  const withOrders = service.way !== 'own_tool';
  const [writing, setWriting] = useState(false);
  const [assigning, setAssigning] = useState(false);
  // What a card can go with: what is in its hands first, then the user's own.
  const held = quests.filter((quest) => heldByService(quest, service.id));
  const mine = [...held, ...quests.filter((quest) => quest.projectId === service.projectId && withUser(quest) && quest.acceptedAt === null)];
  return (
    <section className="svcpage" data-testid="service-page" data-service={service.id}>
      <div className="svcpage__scroll">
        <div className="svc__row">
          <button type="button" className="button" data-testid="service-close" onClick={onClose}>
            {t('do.service.close')}
          </button>
        </div>
        <article className="svccard">
          <h4 className="svc__head">
            <ServiceFace service={service} />
            {service.name}
            <span className="svctag">{t('name.service.member')}</span>
            <span className="svc__small">{service.role}</span>
            <span className="svc__grow" />
            <button type="button" className="svc__link" data-testid="service-settings" onClick={onSettings}>
              {t('name.setting.page')}
            </button>
          </h4>
          <ConnectionLine service={service} />
          {!withOrders && <MoneyRow money={money} />}
          {service.way === 'api' && <ApiAccount client={client} data={data} service={service} />}
          {service.fault && (
            <p className="svc__problem" data-testid="service-fault">
              {t('say.service.fault', { tool: service.serverName || service.name, state: service.fault !== 'missing' ? t(`name.ownTools.state.${service.fault}` as MessageKey) : t('name.ownTools.state.disconnected') })}
            </p>
          )}
          {held.length > 0 && (
            <div data-testid="service-quests">
              <b>{t('name.quest.inHand')}</b>
              <ul className="svc__small">
                {held.map((quest) => (
                  <li key={quest.id} data-testid="service-quest" data-quest={quest.id}>
                    {quest.title}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </article>
        {assigning && <AssignServiceDialog client={client} service={service} onClose={() => setAssigning(false)} />}
        {withOrders ? (
          <AssetOrdersPage client={client} data={data} service={service} mates={mates.filter((one) => one.id !== service.id)} onAssign={() => setAssigning(true)} />
        ) : writing ? (
          <article className="svccard">
            <Composer
              initial={null}
              quests={mine}
              onCancel={() => setWriting(false)}
              onSave={async (input) => {
                await client.draftServiceCall(service.id, input);
                setWriting(false);
              }}
            />
          </article>
        ) : (
          <div className="svc__row">
            <button type="button" className="button" data-testid="service-write" onClick={() => setWriting(true)}>
              {t('do.service.write')}
            </button>
            <button type="button" className="button" data-testid="service-assign" onClick={() => setAssigning(true)}>
              {t('do.quest.assign')}
            </button>
          </div>
        )}
        {!withOrders && calls.length === 0 && <p className="svc__small">{t('say.service.noCards')}</p>}
        {calls.map((call) => (
          <ServiceCard key={call.id} client={client} call={call} service={service} money={money} />
        ))}
      </div>
    </section>
  );
}

/** My desk's tray: send cards waiting for the user's press, and hand-ins waiting to be accepted. */
/** A service member's cards waiting for the user, inside the tray (counted in its number and shown in its list). */
export function ServiceTray({ client, data, onCount }: { client: ApiClient; data: LiveData; onCount?(count: number): void }) {
  const yoloOn = useContext(YoloOn);
  const [calls, setCalls] = useState<ServiceCall[]>([]);
  const [services, setServices] = useState<Map<string, ServiceMember>>(new Map());
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const waiting = await client.serviceWaiting();
      const projects = [...new Set(waiting.map((call) => call.projectId))];
      const lists = await Promise.all(projects.map((projectId) => client.listServices(projectId)));
      if (!alive) return;
      setServices(new Map(lists.flat().map((service) => [service.id, service])));
      setCalls(waiting);
      onCount?.(waiting.length);
    };
    void load().catch(() => undefined);
    const stop = data.onEvent((event) => (event.topic === 'service.changed' || event.topic === 'own-tools.changed' ? void load().catch(() => undefined) : undefined));
    return () => {
      alive = false;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, data.onEvent]);
  if (calls.length === 0) return null;
  return (
    <div className="svctray" data-testid="service-tray" data-yolo={yoloOn}>
      {calls.map((call) => {
        const service = services.get(call.serviceId);
        // While YOLO is on, a send card says YOLO does not press it (spending).
        return service ? (
          <div key={call.id}>
            {yoloOn && call.state === 'draft' && <YoloNotTag reason="spending" />}
            <ServiceCard client={client} call={call} service={service} money={null} />
          </div>
        ) : null;
      })}
    </div>
  );
}

/**
 * Adding (or changing) a service member, in three steps: who and how it works. With an own tool: which one; the terms;
 * the cost. By hand: the program; where files go; what adding it does. Through an official API: the key, the terms and the
 * limits; what adding it does (the key and limits are changed on its page later). How it works stays as it was added.
 */
export function ServiceRegister({ client, projectId, editing, onClose, onToOwnTools }: { client: ApiClient; projectId: string; editing: ServiceMember | null; onClose(): void; onToOwnTools(): void }) {
  const [step, setStep] = useState(1);
  const [servers, setServers] = useState<OwnServerView[] | null>(null);
  const [secrets, setSecrets] = useState<Array<{ name: string; last4: string }>>([]);
  const [name, setName] = useState(editing?.name ?? '');
  const [role, setRole] = useState(editing?.role ?? '');
  const [serverId, setServerId] = useState(editing?.serverId ?? '');
  const [callTool, setCallTool] = useState(editing?.callTool ?? '');
  const [estimateTool, setEstimateTool] = useState(editing?.estimateTool ?? '');
  const [balanceTool, setBalanceTool] = useState(editing?.balanceTool ?? '');
  const [termsUrl, setTermsUrl] = useState(editing?.termsUrl ?? '');
  const [agreed, setAgreed] = useState(false);
  const [costMode, setCostMode] = useState<'service' | 'own'>(editing?.costMode ?? 'service');
  const [costEach, setCostEach] = useState(editing?.costEach ?? '');
  const [outFolder, setOutFolder] = useState(editing?.outFolder ?? 'service-output');
  const [way, setWay] = useState<ServiceMember['way']>(editing?.way ?? 'own_tool');
  const [tool, setTool] = useState(editing?.tool ?? '');
  const [plan, setPlan] = useState<ServiceMember['plan']>(editing?.plan ?? 'unknown');
  const byHand = way === 'by_hand';
  const byApi = way === 'api';
  const ownTool = way === 'own_tool';
  const [key, setKey] = useState('');
  const [limits, setLimits] = useState<LimitChoice>(FIRST_LIMITS);
  /** Added, while its limits or key could not be kept yet: pressing again goes on from there. */
  const made = useRef<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    void client.listOwnTools(projectId).then((list) => setServers(list.filter((server) => server.tools.length > 0)), () => setServers([]));
    void client.listOwnToolSecrets().then(setSecrets, () => undefined);
  }, [client, projectId]);
  const server = servers?.find((one) => one.id === serverId) ?? null;
  const lastFour = server ? (secrets.find((secret) => secret.name === Object.values(server.secretFields)[0])?.last4 ?? '—') : null;
  const sameTerms = editing !== null && editing.serverId === serverId && editing.termsUrl === termsUrl.trim();
  const canNext = step === 1 ? name.trim() !== '' && role.trim() !== '' && (!ownTool || (server !== null && callTool !== '')) : step === 2 ? byHand || (byApi && editing !== null) || ((agreed || sameTerms) && (!byApi || limitsOf(limits) !== null)) : true;
  const joinApi = async () => {
    const input = { way, name, role, plan, outFolder, termsAgreed: agreed };
    if (made.current) await client.changeService(made.current, input);
    else made.current = (await client.addService(projectId, input)).id;
    await client.setServiceLimits(made.current, limitsOf(limits)!);
    if (key.trim() !== '') await client.setServiceKey(made.current, key);
    onClose();
  };
  const finish = () => {
    if (byApi && !editing) {
      setJoining(true);
      return void joinApi().catch((error: unknown) => (setJoining(false), setProblem(failureText(error))));
    }
    const input = !ownTool ? { way, name, role, tool, plan, outFolder } : { way, name, role, serverId, callTool, estimateTool, balanceTool, termsUrl: termsUrl.trim(), termsAgreed: agreed, costMode, costEach, outFolder };
    void (editing ? client.changeService(editing.id, input) : client.addService(projectId, input)).then(onClose, (error: unknown) => setProblem(failureText(error)));
  };
  const remove = async () => {
    if (!editing || !(await ask(t(byApi ? 'say.service.removeApiConfirm' : 'say.service.removeConfirm', { name: editing.name }), { yes: t('do.service.remove'), danger: true }))) return;
    void client.removeService(editing.id).then(onClose, (error: unknown) => setProblem(failureText(error)));
  };
  // The estimate and the balance are asked before any press: never the tool that costs money.
  const pickCallTool = (value: string) => {
    setCallTool(value);
    if (estimateTool === value) setEstimateTool('');
    if (balanceTool === value) setBalanceTool('');
  };
  const toolSelect = (label: MessageKey, value: string, set: (value: string) => void, testId: string, optional: boolean) => (
    <label className="svc__field">
      {t(label)}
      <select data-testid={testId} value={value} onChange={(event) => set(event.target.value)}>
        <option value="">{optional ? t('name.service.none') : '—'}</option>
        {server?.tools.filter((tool) => !optional || tool.name !== callTool).map((tool) => (
          <option key={tool.name} value={tool.name}>
            {tool.name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <Dialog title={editing ? t('name.service.settingsTitle', { name: editing.name }) : t('name.service.addTitle')} onClose={onClose} testId="service-register" className="svcreg">
      <div className="svcreg__scroll">
        <p className="svc__step" data-testid="service-step">
          {t('name.service.step', { n: step })}
        </p>
        {step === 1 && (
          <>
            <label className="svc__field">
              {t('name.service.name')}
              <input className="input" data-testid="service-name" data-first value={name} onChange={(event) => setName(event.target.value)} />
            </label>
            <label className="svc__field">
              {t('name.service.role')}
              <input className="input" data-testid="service-role" value={role} onChange={(event) => setRole(event.target.value)} />
            </label>
            <fieldset className="svc__ways" data-testid="service-way">
              <legend>{t('name.service.way')}</legend>
              {(['by_hand', 'own_tool', 'api', 'desktop'] as const).map((one) => {
                const ready = one !== 'desktop';
                return (
                  <label key={one} className="svc__check">
                    <input type="radio" name="svc-way" data-testid={`service-way-${one}`} checked={way === one} disabled={!ready || editing !== null || made.current !== null} onChange={() => ready && setWay(one)} />
                    <span>
                      {t(`name.service.way.${one}`)} {!ready && <span className="svctag">{t('state.service.notYet')}</span>}
                    </span>
                  </label>
                );
              })}
            </fieldset>
          </>
        )}
        {step === 1 && ownTool && (
          <>
            <label className="svc__field">
              {t('name.service.connection')}
              <select data-testid="service-server" value={serverId} onChange={(event) => (setServerId(event.target.value), setCallTool(''), setEstimateTool(''), setBalanceTool(''))}>
                <option value="">—</option>
                {servers?.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
            </label>
            {servers?.length === 0 && <p className="svc__small">{t('say.service.noTools')}</p>}
            <button type="button" className="svc__link" data-testid="service-register-tool" onClick={onToOwnTools}>
              {t('do.service.registerTool')}
            </button>
            {server && (
              <>
                {toolSelect('name.service.callTool', callTool, pickCallTool, 'service-call-tool', false)}
                {toolSelect('name.service.estimateTool', estimateTool, setEstimateTool, 'service-estimate-tool', true)}
                {toolSelect('name.service.balanceTool', balanceTool, setBalanceTool, 'service-balance-tool', true)}
                <p className="svc__small" data-testid="service-free-tools">
                  {t('say.service.freeTools')}
                </p>
                {/* Members stop getting this own tool, in every project: said before the user goes on. */}
                <p className="svc__small svc__warn" data-testid="service-not-relayed">
                  {t('say.service.notRelayed')}
                  {server.issuedTo.length > 0 && ` ${t('say.service.notRelayedWho', { names: server.issuedTo.join(t('say.listSeparator')) })}`}
                </p>
                <p className="svc__small" data-testid="service-last4">
                  {t('say.service.keyKept')} {lastFour && <b data-testid="service-last4-key">{t('say.service.lastFour', { last4: lastFour })}</b>}
                </p>
              </>
            )}
          </>
        )}
        {step === 2 && byApi && !editing && (
          <>
            <KeyField value={key} onChange={setKey} />
            <LimitFields value={limits} onChange={setLimits} />
            <h4 className="svc__h">{t('name.service.terms')}</h4>
            <p className="svc__small">{t('say.service.apiTerms')}</p>
            <button type="button" className="svc__link" data-testid="service-open-terms" onClick={() => window.open(TRIPO_TERMS)}>
              {t('do.service.openTerms')}
            </button>
            <label className="svc__check">
              <input type="checkbox" data-testid="service-agree" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
              <span>{t('say.service.agree')}</span>
            </label>
          </>
        )}
        {step === 2 && !ownTool && (
          <>
            {byHand && (
              <label className="svc__field">
                {t('name.asset.tool')}
                <input className="input" data-testid="service-hand-tool" data-first maxLength={80} placeholder={t('say.asset.toolHint')} value={tool} onChange={(event) => setTool(event.target.value)} />
              </label>
            )}
            <label className="svc__field">
              {t('name.asset.plan')}
              <select className="input" data-testid="service-hand-plan" value={plan} onChange={(event) => setPlan(event.target.value as ServiceMember['plan'])}>
                {(['unknown', 'free', 'paid'] as const).map((one) => (
                  <option key={one} value={one}>
                    {t(`name.asset.plan.${one}`)}
                  </option>
                ))}
              </select>
            </label>
            <p className="svc__small">{t('say.asset.planWhy')}</p>
            <label className="svc__field">
              {t('name.service.outFolder')}
              <input className="input" data-testid="service-out-folder" value={outFolder} onChange={(event) => setOutFolder(event.target.value)} />
            </label>
          </>
        )}
        {step === 3 && byHand && (
          <div data-testid="service-hand-does">
            <h4 className="svc__h">{t('name.asset.whatItDoes')}</h4>
            <ul>
              <li>{t('say.asset.does.folder')}</li>
              <li>{t('say.asset.does.git')}</li>
              <li>{t('say.asset.does.nothingSent')}</li>
              <li>{t('say.asset.does.accept', { folder: outFolder })}</li>
            </ul>
          </div>
        )}
        {step === 3 && byApi && (
          <div data-testid="service-api-does">
            <h4 className="svc__h">{t('name.asset.whatItDoes')}</h4>
            <ul>
              <li>{t('say.asset.does.apiPress')}</li>
              <li>{t('say.asset.does.apiSent')}</li>
              <li>{t('say.asset.does.apiOnce')}</li>
              <li>{t('say.asset.does.apiAccept', { folder: outFolder })}</li>
              {!editing && key.trim() === '' && <li>{t('say.service.noKey')}</li>}
            </ul>
          </div>
        )}
        {step === 2 && ownTool && (
          <>
            <h4 className="svc__h">{t('name.service.terms')}</h4>
            <p className="svc__small">{t('say.service.terms')}</p>
            <label className="svc__field">
              {t('name.service.termsUrl')}
              <input className="input" data-testid="service-terms-url" value={termsUrl} onChange={(event) => setTermsUrl(event.target.value)} />
            </label>
            <button type="button" className="svc__link" data-testid="service-open-terms" disabled={!/^https?:\/\//.test(termsUrl.trim())} onClick={() => window.open(termsUrl.trim())}>
              {t('do.service.openTerms')}
            </button>
            <label className="svc__check">
              <input type="checkbox" data-testid="service-agree" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
              <span>{t('say.service.agree')}</span>
            </label>
            {editing && !sameTerms && <p className="svc__small">{t('say.service.termsAgain')}</p>}
          </>
        )}
        {step === 3 && ownTool && (
          <>
            <h4 className="svc__h">{t('name.service.cost')}</h4>
            <label className="svc__check">
              <input type="radio" name="svc-cost" data-testid="service-cost-service" checked={costMode === 'service'} onChange={() => setCostMode('service')} />
              <span>{t('name.service.cost.service')}</span>
            </label>
            <label className="svc__check">
              <input type="radio" name="svc-cost" data-testid="service-cost-own" checked={costMode === 'own'} onChange={() => setCostMode('own')} />
              <span>{t('name.service.cost.own')}</span>
            </label>
            <label className="svc__field">
              {t('name.service.costEach')}
              <input className="input" data-testid="service-cost-each" value={costEach} onChange={(event) => setCostEach(event.target.value)} />
            </label>
            <p className="svc__small">{t('say.service.costRule')}</p>
            <label className="svc__field">
              {t('name.service.outFolder')}
              <input className="input" data-testid="service-out-folder" value={outFolder} onChange={(event) => setOutFolder(event.target.value)} />
            </label>
            <p className="svc__small">{t('say.service.holding')}</p>
          </>
        )}
        {problem && (
          <p className="svc__problem" role="alert" data-testid="service-register-problem">
            {problem}
          </p>
        )}
      </div>
      <div className="form__actions">
        {editing && step === 1 && (
          <button type="button" className="svc__link" data-testid="service-remove" onClick={remove}>
            {t('do.service.remove')}
          </button>
        )}
        <span className="svc__grow" />
        {step === 1 ? (
          <button type="button" className="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
        ) : (
          <button type="button" className="button" data-testid="service-back" onClick={() => setStep(step - 1)}>
            {t('do.service.back')}
          </button>
        )}
        {step < 3 ? (
          <button type="button" className="button button--primary" data-testid="service-next" disabled={!canNext} onClick={() => (setProblem(null), setStep(step + 1))}>
            {t('do.service.next')}
          </button>
        ) : (
          <button type="button" className="button button--primary" data-testid="service-join" disabled={joining} onClick={finish}>
            {editing ? t('do.save') : t('do.service.join')}
          </button>
        )}
      </div>
    </Dialog>
  );
}

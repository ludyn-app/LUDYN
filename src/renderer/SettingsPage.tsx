import { ArchivedProjectsPanel, ProjectEngineSetting } from './ArchivedProjects.tsx';
import { EnginePanel } from './EnginePanel.tsx';
import { StudioShelfPanel } from './StudioShelf.tsx';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BrowserExtensionPanel } from './BrowserExtensionPanel.tsx';
import { PhonePanel } from './PhonePanel.tsx';
import { OwnToolsPanel } from './OwnToolsPanel.tsx';
import { SkillCabinetPanel } from './SkillCabinetPanel.tsx';
import { CheckRecipesPanel } from './CheckRecipesPanel.tsx';
import { FixNotesTab } from './FixNotes.tsx';
import { SendingRows } from './FixNoteView.tsx';
import { MEANING_SEARCH } from './meaning.ts';
import { SearchProbe } from './SearchProbe.tsx';
import { UpdateBlock } from './UpdateBlock.tsx';
import { useUpdate } from './UpdateLine.tsx';
import type { About } from '../shared/api-types.ts';
import { bindingOf, canBeHeld, isOnlyModifier, type Press, type Refusal } from '../shared/key-binding.ts';
import {
  checkSettingValue,
  SETTING_KEYS,
  SETTING_TABS,
  SETTINGS,
  shortcutRefusal,
  type SettingEntry,
  type SettingKey,
  type SettingTab,
  type SettingValue,
} from '../shared/settings.ts';
import type { LiveData } from './data.ts';
import { hasMessage, t, type MessageKey } from './i18n.ts';
import { askFirst } from './Ask.tsx';
import { keyRecording } from './RollCall.tsx';
import { CliLogo } from './CliLogo.tsx';
import { SignInsPanel } from './SignIns.tsx';
import { CliExtrasPanel } from './CliExtrasPanel.tsx';
import { failureText } from './ui.tsx';
import { assistantOf } from './TriageAsk.tsx';
import type { ApiClient } from './api.ts';
import { QuotaBars, UsageByProject } from './Usage.tsx';
import { Art, Segments, ShortHint, type ArtName } from './restyle.tsx';
import { PlacesSettings } from './Places.tsx';
import { ProjectFilesSettings } from './ProjectFiles.tsx';
import type { UsageOverview } from '../shared/api-types.ts';
import { settingTermsNotice } from './cli-terms.ts';
import { usePanelColumn } from './PanelColumn.tsx';
import './panels-pages.css';

const label = (key: SettingKey) => t(`name.setting.item.${key}` as MessageKey);
/** The set-aside settings were seen in this run: said once only. */
let setAsideSeen = false;
const hint = (key: SettingKey) => t(`say.setting.item.${key}` as MessageKey);

/** The left column in four groups (the sticker restyle): every tab is in one, so none can be missed. */
const TAB_GROUPS: Array<{ name: MessageKey; art: ArtName; tabs: SettingTab[] }> = [
  { name: 'name.restyle.set.basic', art: 'gear', tabs: ['general', 'appearance', 'notifications', 'phone'] },
  { name: 'name.restyle.set.crew', art: 'crew', tabs: ['crew', 'signIns', 'cliExtras', 'terminal', 'skills', 'checkRecipes', 'ownTools'] },
  { name: 'name.restyle.set.data', art: 'box', tabs: ['browserExtension', 'studio', 'archive'] },
  { name: 'name.restyle.set.ludyn', art: 'key', tabs: ['fixNotes', 'about'] },
];
/** Which frame a setting is in: by its key, first match; one nothing matches goes in 其他. */
const FRAMES: Array<[MessageKey, RegExp]> = [
  ['name.restyle.frame.you', /^general\./],
  ['name.restyle.frame.language', /^language\./],
  ['name.restyle.frame.commit', /^git\./],
  ['name.restyle.frame.start', /^(startup|deskPet|update)\.|^appearance\.splash/],
  ['name.restyle.frame.open', /^editor\./],
  ['name.restyle.frame.keys', /^(rollCall|palette|messages|fixNotes)\.|^drawer\.key/],
  ['name.restyle.frame.quests', /^(quest|desk|worksheet|outside|team)\.|^drawer\./],
  ['name.restyle.frame.clis', /^(cli|members)\./],
  ['name.restyle.frame.sideSeats', /^(sideSeat|proofs)\./],
  ['name.restyle.frame.call', /^call\./],
  ['name.restyle.frame.terminal', /^terminal\./],
  ['name.restyle.frame.screen', /^(appearance|layout)\./],
];
/** A build made without a mailbox address has no phone: Settings and 關於 then say nothing about one. */
function useHasPhone(client: ApiClient): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => void client.phone().then((phone) => setHas(phone.link !== 'off'), () => undefined), [client]);
  return has;
}

/** A build made without the address new versions come from gets none: 關於 says so, and the setting for checking is not there. */
function useNoUpdates(client: ApiClient): boolean {
  const [none, setNone] = useState(false);
  useEffect(() => void client.updateState().then((view) => setNone(view.check === null), () => undefined), [client]);
  return none;
}

const framesOf = (entries: SettingEntry[]) => {
  const frames = new Map<MessageKey, SettingEntry[]>();
  for (const entry of entries) {
    const name = FRAMES.find(([, keys]) => keys.test(entry.key))?.[0] ?? 'name.restyle.frame.other';
    frames.set(name, [...(frames.get(name) ?? []), entry]);
  }
  return [...frames];
};
/** Two or three choices whose words are short enough go side by side; the rest stay a list. */
const SEGMENT_LETTERS = 14;
const width = (text: string) => [...text].reduce((sum, letter) => sum + (letter.charCodeAt(0) > 0x2e7f ? 1 : 0.5), 0);

function choiceLabel(key: SettingKey, choice: string): string {
  const messageKey = `name.setting.choice.${key}.${choice}`;
  return hasMessage(messageKey) ? t(messageKey) : choice;
}

/**
 * Records a key for LUDYN to take. Press the button, then the key: a key LUDYN must not take
 * is refused on the spot with the reason, and recording goes on. The side buttons of a mouse
 * count as keys.
 */
function KeyRecorder({ entry, optional, disabled, onChange }: { entry: SettingEntry; optional: boolean; disabled: boolean; onChange(value: SettingValue): void }) {
  const [recording, setRecording] = useState(false);
  const [refused, setRefused] = useState<{ binding: string; why: Refusal } | null>(null);
  const binding = String(entry.value);
  const testId = `setting-control-${entry.key}`;

  useEffect(() => {
    if (!recording) return;
    // While a key is being recorded it must not also do what it is bound to.
    keyRecording.on = true;
    const take = (press: Press, event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const pressed = bindingOf(press);
      const why = shortcutRefusal(SETTINGS[entry.key as SettingKey] as { type: string; notInTerminal?: boolean }, pressed);
      if (why) return setRefused({ binding: pressed, why });
      setRefused(null);
      setRecording(false);
      if (pressed !== binding) onChange(pressed);
    };
    const onKey = (event: KeyboardEvent) => {
      const press: Press = { key: event.key, ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey, metaKey: event.metaKey };
      // A modifier alone is the start of a combination; CapsLock alone is a key of its own.
      if (isOnlyModifier(press)) return event.preventDefault();
      take(press, event);
    };
    const onMouse = (event: MouseEvent) => {
      if (event.button === 3 || event.button === 4) {
        take({ key: event.button === 3 ? 'Mouse4' : 'Mouse5', ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey, metaKey: event.metaKey }, event);
      } else if (!(event.target as HTMLElement).closest('[data-recorder]')) {
        // A click anywhere else ends recording without a change.
        setRecording(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onMouse, true);
    return () => {
      keyRecording.on = false;
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onMouse, true);
    };
  }, [recording, binding, onChange]);

  return (
    <div className="recorder" data-recorder data-testid={testId} data-recording={recording} data-binding={binding}>
      <button id={`setting-${entry.key}`} className="button recorder__key" disabled={disabled} data-testid={`${testId}-record`} onClick={() => setRecording(!recording)}>
        {recording ? t('say.key.pressNow') : binding === '' ? t('state.key.none') : binding}
      </button>
      {optional && binding !== '' && !recording && (
        <button className="button button--quiet" disabled={disabled} data-testid={`${testId}-none`} onClick={() => onChange('')}>
          {t('do.key.none')}
        </button>
      )}
      {recording && refused && (
        <p className="recorder__refused" role="alert" data-testid={`${testId}-refused`} data-why={refused.why}>
          {t('say.key.refused', { key: refused.binding })} {t(`say.key.why.${refused.why}`)}
        </p>
      )}
      {!recording && entry.key === 'rollCall.key' && binding !== '' && !canBeHeld(binding) && (
        <p className="recorder__note" data-testid={`${testId}-stays`}>
          {t('say.key.cannotBeHeld')}
        </p>
      )}
    </div>
  );
}

/** One control, by the setting's type. Text-like controls commit when left or on Enter. */
function Control({ entry, disabled, onChange }: { entry: SettingEntry; disabled: boolean; onChange(value: SettingValue): void }) {
  const definition = SETTINGS[entry.key];
  const [draft, setDraft] = useState(String(entry.value));
  useEffect(() => setDraft(String(entry.value)), [entry.value]);
  const id = `setting-${entry.key}`;
  const testId = `setting-control-${entry.key}`;

  const commit = (raw: string) => {
    const value: SettingValue = definition.type === 'number' ? Number(raw) : raw;
    if (value === entry.value) return;
    if (checkSettingValue(entry.key, value) === null) onChange(value);
    else setDraft(String(entry.value));
  };

  switch (definition.type) {
    case 'shortcut':
      return <KeyRecorder entry={entry} optional={'optional' in definition && definition.optional === true} disabled={disabled} onChange={onChange} />;
    case 'boolean':
      return (
        <input
          id={id}
          data-testid={testId}
          type="checkbox"
          className="switch"
          disabled={disabled}
          checked={entry.value === true}
          onChange={(event) => onChange(event.target.checked)}
        />
      );
    case 'choice': {
      const options = definition.choices.map((choice) => ({ value: choice, label: choiceLabel(entry.key, choice).split(/[（(]/)[0]!.trim(), title: choiceLabel(entry.key, choice) }));
      if (options.length <= 3 && options.reduce((sum, option) => sum + width(option.label), 0) <= SEGMENT_LETTERS) return <Segments id={id} testId={testId} name={label(entry.key)} value={String(entry.value)} options={options} disabled={disabled} onChange={onChange} />;
      return (
        // The chosen item's whole words in the tooltip, for when the box is narrower than they are.
        <select id={id} data-testid={testId} className="input" disabled={disabled} value={String(entry.value)} title={choiceLabel(entry.key, String(entry.value))} onChange={(event) => onChange(event.target.value)}>
          {definition.choices.map((choice) => (
            <option key={choice} value={choice}>
              {choiceLabel(entry.key, choice)}
            </option>
          ))}
        </select>
      );
    }
    default:
      // The contact for game lookups goes to others and the user's name to members, so a wrong one is kept in the box and
      // said to be not saved.
      if ('contact' in definition || 'userName' in definition) {
        const text = draft.trim();
        const wrong = checkSettingValue(entry.key, text) !== null;
        const save = () => void (wrong || text === entry.value ? undefined : onChange(text));
        return (
          <div className="setting__contact">
            <input
              id={id}
              data-testid={testId}
              className="input"
              type="text"
              disabled={disabled}
              placeholder={t(`say.setting.placeholder.${entry.key}` as MessageKey)}
              value={draft}
              title={draft === '' ? undefined : draft}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={wrong}
              aria-describedby={wrong ? `${id}-wrong` : undefined}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={save}
              onKeyDown={(event) => {
                if (event.key === 'Enter') save();
              }}
            />
            {wrong && (
              <p id={`${id}-wrong`} className="form__error" role="status" data-testid={`${testId}-wrong`}>
                {'userName' in definition ? t('say.setting.userNameWrong') : t('say.setting.contactWrong')}
              </p>
            )}
          </div>
        );
      }
      return (
        <input
          id={id}
          data-testid={testId}
          className="input"
          disabled={disabled}
          type={definition.type === 'number' ? 'number' : 'text'}
          min={definition.type === 'number' ? definition.minimum : undefined}
          max={definition.type === 'number' ? definition.maximum : undefined}
          placeholder={definition.type === 'text' && 'placeholderKey' in definition && definition.placeholderKey ? t(`say.setting.placeholder.${entry.key}` as MessageKey) : undefined}
          value={draft}
          // The whole value in the tooltip, for when it is longer than the box.
          title={draft === '' ? undefined : draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => commit(draft)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit(draft);
          }}
        />
      );
  }
}

/**
 * Tabs, search, three levels, export/import, About. How a project or a member differs from
 * the level above is shown by one tick per item.
 */
/** "Send members' slips to {name} first", per project, off unless set. */
function TriageSetting({ client, data, projectId }: { client: ApiClient; data: LiveData; projectId: string }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void client.triageReady(projectId).then((ready) => alive && setOn(ready.slipsFirst)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client, projectId]);
  const { member } = assistantOf(data, projectId);
  if (!member || on === null) return null;
  return (
    // In the same card as the settings above it.
    <section className="setting settings__triage" data-testid="triage-setting">
      <div className="setting__text">
        <label className="setting__label" htmlFor="triage-slips-first">
          {t('name.triage.settings')}
        </label>
        <p className="setting__hint">{t('name.triage.slipsFirst', { name: member.name })}</p>
        <p className="setting__hint">{t('say.triage.settingsHint')}</p>
        {problem && (
          <p className="form__error" role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="setting__control">
        <input
          id="triage-slips-first"
          className="switch"
          type="checkbox"
          data-testid="triage-slips-first"
          checked={on}
          onChange={(event) => {
            const next = event.target.checked;
            setProblem(null);
            setOn(next);
            client
              .setTriageSlipsFirst(projectId, next)
              .then((ready) => setOn(ready.slipsFirst))
              .catch((error: unknown) => {
                setOn(!next);
                setProblem(failureText(error));
              });
          }}
        />
      </div>
    </section>
  );
}

export function SettingsPage({ data, usage, initialTab, initialSetting, onSettingShown }: { data: LiveData; usage?: UsageOverview | null; initialTab?: SettingTab; /** Brought into view and focused when the page opens, once. */ initialSetting?: SettingKey; onSettingShown?(): void }) {
  // A resizable side column (resizable panels, batch 2).
  const panelCol = usePanelColumn({ page: 'settings', panel: 'settings.nav', side: 'left', name: t('name.panel.settingsNav'), fillMin: 360, gap: 20, oneColumnUnder: 1000 });
  const client = data.client!;
  const [tab, setTab] = useState<SettingTab>(initialTab ?? 'general');
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState('global');
  const [entries, setEntries] = useState<SettingEntry[]>([]);
  const [about, setAbout] = useState<About | null>(null);
  const hasPhone = useHasPhone(client);
  const noUpdates = useNoUpdates(client);
  const [message, setMessage] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  // Values in the settings file that are no longer allowed (a key LUDYN now uses itself): not used, said once.
  const [setAside, setSetAside] = useState<Array<{ key: SettingKey; value: string }>>([]);
  useEffect(() => {
    if (setAsideSeen) return;
    void client
      .listSetAsideSettings()
      .then(setSetAside)
      .catch(() => undefined);
  }, [client]);

  const load = useCallback(() => client.listSettings(scope).then(setEntries).catch(() => setScope('global')), [client, scope]);
  useEffect(() => void load(), [load]);
  const listed = entries.length > 0;
  useEffect(() => {
    if (!listed || !initialSetting) return;
    const control = document.getElementById(`setting-${initialSetting}`);
    control?.scrollIntoView({ block: 'center' });
    control?.focus({ preventScroll: true });
    onSettingShown?.();
  }, [listed, initialSetting]);
  const { onEvent } = data;
  useEffect(() => onEvent((event) => event.topic === 'settings.changed' && void load()), [onEvent, load]);
  useEffect(() => {
    if (tab === 'about' && !about) void client.getAbout().then(setAbout);
  }, [tab, about, client]);

  const run = async (action: () => Promise<unknown>, done?: string) => {
    try {
      await action();
      setMessage(done ? { kind: 'info', text: done } : null);
    } catch (error) {
      setMessage({ kind: 'error', text: failureText(error) });
    }
  };

  const scopeKind = scope.split(':')[0] as 'global' | 'project' | 'member';
  const openProjects = data.projects.filter((project) => project.isOpen);

  const needle = search.trim().toLowerCase();
  const shown = useMemo(
    () =>
      entries.filter((entry) =>
        // A hidden setting has no control here (the always-allow list until the product owner agrees).
        !(SETTINGS[entry.key] as { hidden?: boolean }).hidden && (hasPhone || SETTINGS[entry.key].tab !== 'phone') && !(noUpdates && entry.key === 'update.autoCheck') && (needle === ''
          ? SETTINGS[entry.key].tab === tab
          : `${label(entry.key)} ${hint(entry.key)} ${t(`name.setting.tab.${SETTINGS[entry.key].tab}`)}`.toLowerCase().includes(needle)),
      ),
    // The language is part of what is searched, so `t` results must not be cached across it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entries, needle, tab, hasPhone, noUpdates, data.setting('language.interface')],
  );

  /** At a project or a member, an item that the level above also has is used from there unless ticked. */
  const canFollow = (entry: SettingEntry) => scopeKind !== 'global' && SETTINGS[entry.key].scopes.length > 1;
  const set = (entry: SettingEntry, value: SettingValue | null) => void run(() => client.updateSettings(scope, { [entry.key]: value }));

  const exportSettings = () =>
    run(async () => {
      const { text } = await client.exportSettings();
      if (await window.ludynShell.askToSaveText('ludyn-settings.jsonc', text)) setMessage({ kind: 'info', text: t('say.setting.exported') });
    });
  const importSettings = () =>
    run(async () => {
      const file = await window.ludynShell.askForTextFile();
      if (!file) return;
      await client.importSettings(file.content);
      setMessage({ kind: 'info', text: t('say.setting.imported', { name: file.name }) });
    });
  // Whose settings these are: everyone's, one project's or one member's. Only the pages with such settings show it.
  const front = openProjects.find((project) => project.id === data.activeProjectId) ?? openProjects[0];
  const crew = openProjects.flatMap((project) => (data.members[project.id] ?? []).map((member) => ({ project, member })));
  const scoped = needle !== '' || !['about', 'signIns', 'cliExtras', 'ownTools', 'skills', 'checkRecipes', 'browserExtension', 'studio', 'archive', 'fixNotes'].includes(tab);
  const resetSettings = () => {
    askFirst(t('ask.setting.clear'), { yes: t('do.setting.clearYes'), danger: true }, () => run(() => client.resetSettings(), t('say.setting.cleared')));
  };

  return (
    <main className="page settings" data-testid="settings-page">
      <div className="toolbar">
        <h2 className="toolbar__title">{t('name.setting.page')}</h2>
        <input
          className="input toolbar__search"
          type="search"
          data-testid="settings-search"
          placeholder={t('say.setting.search')}
          aria-label={t('say.setting.search')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {scoped && (
          <span className="settings__for" data-testid="settings-for">
            <Segments
              testId="settings-scope-kind"
              name={t('name.setting.level')}
              value={scopeKind}
              options={[
                { value: 'global', label: t('name.restyle.scope.all') },
                ...(front ? [{ value: 'project', label: t('name.restyle.scope.project') }] : []),
                ...(crew.length > 0 ? [{ value: 'member', label: t('name.restyle.scope.member') }] : []),
              ]}
              onChange={(kind) => setScope(kind === 'project' && front ? `project:${front.id}` : kind === 'member' && crew[0] ? `member:${(crew.find(({ project }) => project.id === front?.id) ?? crew[0]).member.id}` : 'global')}
            />
            {(scopeKind === 'member' || (scopeKind === 'project' && openProjects.length > 1)) && (
              <select className="input" data-testid="settings-scope" aria-label={t('name.setting.level')} value={scope} onChange={(event) => setScope(event.target.value)}>
                {scopeKind === 'project'
                  ? openProjects.map((project) => (
                      <option key={project.id} value={`project:${project.id}`}>
                        {project.name}
                      </option>
                    ))
                  : crew.map(({ project, member }) => (
                      <option key={member.id} value={`member:${member.id}`}>
                        {openProjects.length > 1 ? `${member.name}（${project.name}）` : member.name}
                      </option>
                    ))}
              </select>
            )}
          </span>
        )}
      </div>

      <div className="settings__body" ref={panelCol.ref} style={panelCol.style} data-panelcol="" data-stacked={panelCol.stacked}>
        {panelCol.splitter}
        <nav className="settings__tabs" aria-label={t('name.setting.page')}>
          {TAB_GROUPS.map((group) => (
          <span key={group.name} className="settings__group" role="group" aria-label={t(group.name)}>
          <span className="settings__groupname" aria-hidden="true"><Art name={group.art} size={26} /> {t(group.name)}</span>
          {group.tabs.filter((name) => name !== 'phone' || hasPhone).map((name) => (
            <button
              key={name}
              className="settings__tab"
              data-testid={`settings-tab-${name}`}
              aria-current={needle === '' && tab === name}
              onClick={() => {
                setTab(name);
                setSearch('');
              }}
            >
              {t(`name.setting.tab.${name}`)}
            </button>
          ))}
          </span>
          ))}
        </nav>

        <section className="settings__panel">
          {setAside.length > 0 && (
            <p className="notice" data-kind="info" data-testid="settings-set-aside" role="status">
              <span>{setAside.map(({ key, value }) => t('say.setting.setAside', { name: label(key), value })).join(' ')}</span>
              <button
                className="button button--quiet"
                data-testid="settings-set-aside-seen"
                onClick={() => {
                  setAsideSeen = true;
                  setSetAside([]);
                }}
              >
                {t('do.setting.setAsideSeen')}
              </button>
            </p>
          )}
          {message && (
            <p className="notice" data-kind={message.kind} data-testid="settings-message" role="status">
              <span>{message.text}</span>
              <button className="button button--quiet" onClick={() => setMessage(null)}>
                {t('do.close')}
              </button>
            </p>
          )}

          {/* Settings › 手機: the pairing panel, then its settings (phone.computerName) in the list below. */}
          {needle === '' && tab === 'phone' && <PhonePanel client={client} data={data} />}
          {needle === '' && tab === 'about' ? (
            <AboutPanel about={about} client={client} data={data} />
          ) : needle === '' && tab === 'signIns' ? (
            <SignInsPanel client={client} data={data} />
          ) : needle === '' && tab === 'cliExtras' ? (
            <CliExtrasPanel client={client} data={data} />
          ) : needle === '' && tab === 'ownTools' ? (
            <OwnToolsPanel client={client} data={data} />
          ) : needle === '' && tab === 'skills' ? (
            <SkillCabinetPanel client={client} data={data} />
          ) : needle === '' && tab === 'checkRecipes' ? (
            <CheckRecipesPanel client={client} data={data} />
          ) : needle === '' && tab === 'browserExtension' ? (
            <BrowserExtensionPanel client={client} data={data} />
          ) : needle === '' && tab === 'studio' ? (
            <StudioShelfPanel client={client} data={data} />
          ) : needle === '' && tab === 'archive' ? (
            <ArchivedProjectsPanel client={client} data={data} />
          ) : needle === '' && tab === 'fixNotes' ? (
            <FixNotesTab client={client} data={data} />
          ) : (
            <>
              {scopeKind !== 'global' && <p className="settings__scope"><small>{t(`say.setting.level.${scopeKind}`)}</small></p>}

              {shown.length === 0 ? (
                <p className="empty" data-testid="settings-empty">
                  {needle !== '' ? t('say.setting.noMatch', { search: search.trim() }) : scopeKind === 'global' ? t('say.setting.tabEmpty') : t('say.setting.tabEmptyAtLevel')}
                </p>
              ) : (
                <div data-testid="settings-list">
                {framesOf(shown).map(([frame, rows]) => (
                <section key={frame} className="settings__frame">
                <h3>{t(frame)}</h3>
                <ul className="settings__list">
                  {rows.map((entry) => (
                    <li className="setting" key={entry.key} data-testid="setting" data-key={entry.key} data-inherited={entry.inherited}>
                      <div className="setting__text">
                        <label className="setting__label" htmlFor={`setting-${entry.key}`}>
                          {label(entry.key)}
                        </label>
                        <ShortHint text={hint(entry.key)} />
                        {settingTermsNotice(entry.key, entry.value) && (
                          <p className="setting__hint" data-testid="cli-terms">
                            {t(settingTermsNotice(entry.key, entry.value)!)}
                          </p>
                        )}
                        {canFollow(entry) ? (
                          <label className="setting__own" data-testid="setting-source">
                            <input
                              type="checkbox"
                              data-testid="setting-own"
                              checked={!entry.inherited}
                              // Ticking starts from the value in use now; unticking goes back to the level above.
                              onChange={(event) => set(entry, event.target.checked ? entry.value : null)}
                            />
                            <span>{t(`do.setting.own.${scopeKind as 'project' | 'member'}`)}</span>
                            {entry.inherited && <small data-testid="setting-same-as">{t(entry.source === 'project' ? 'say.setting.sameAs.project' : 'say.setting.sameAs.global')}</small>}
                          </label>
                        ) : (
                          !entry.inherited &&
                          scopeKind === 'global' && (
                            <p className="setting__source" data-testid="setting-source">
                              {t('say.setting.changed')}
                              <button className="button button--quiet" data-testid="setting-clear" onClick={() => set(entry, null)}>
                                {t('do.setting.original')}
                              </button>
                            </p>
                          )
                        )}
                      </div>
                      <div className="setting__control">
                        <Control entry={entry} disabled={canFollow(entry) && entry.inherited} onChange={(value) => set(entry, value)} />
                      </div>
                    </li>
                  ))}
                </ul>
                </section>
                ))}
                </div>
              )}

              {needle === '' && tab === 'general' && scopeKind === 'project' && <ProjectEngineSetting client={client} data={data} projectId={scope.split(':')[1] ?? ''} />}
              {needle === '' && tab === 'general' && scopeKind === 'project' && <EnginePanel key={scope} client={client} data={data} projectId={scope.split(':')[1] ?? ''} />}
              {needle === '' && tab === 'general' && scopeKind === 'project' && <PlacesSettings key={`places ${scope}`} client={client} data={data} projectId={scope.split(':')[1] ?? ''} folder={data.projects.find((one) => one.id === scope.split(':')[1])?.folderPath ?? ''} />}
              {needle === '' && tab === 'general' && scopeKind === 'project' && <ProjectFilesSettings client={client} data={data} projectId={scope.split(':')[1] ?? ''} />}
              {/* It compares search with and without meaning, so it is there only where search by meaning is. */}
              {MEANING_SEARCH && needle === '' && tab === 'general' && scopeKind === 'global' && <SearchProbe client={client} />}
              {needle === '' && tab === 'general' && scopeKind === 'global' && (
                <section className="setting" data-testid="usage-section">
                  <h3>{t('name.usage.title')}</h3>
                  <QuotaBars overview={usage ?? null} />
                  <UsageByProject overview={usage ?? null} projects={data.projects} />
                </section>
              )}

              {needle === '' && tab === 'crew' && scopeKind === 'global' && (
                <ul className="settings__found" data-testid="cli-found">
                  {data.clis.map((cli) => (
                    <li key={cli.id}>
                      <span className="cli-named" title={cli.executablePath ?? undefined}>
                        <CliLogo cli={cli.id} decorative />
                        <span className="cli-named__text">
                          {cli.available
                            ? t('say.setting.cliFound', { cli: cli.displayName, path: cli.executablePath ?? '' })
                            : t('say.setting.cliMissing', { cli: cli.displayName })}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {needle === '' && tab === 'crew' && scopeKind === 'project' && <TriageSetting client={client} data={data} projectId={scope.slice('project:'.length)} />}

              {needle === '' && tab === 'general' && scopeKind === 'global' && (
                <div className="settings__file">
                  <p>{t('say.setting.file')}</p>
                  <button className="button" data-testid="settings-export" onClick={() => void exportSettings()}>
                    {t('do.setting.export')}
                  </button>
                  <button className="button" data-testid="settings-import" onClick={() => void importSettings()}>
                    {t('do.setting.import')}
                  </button>
                  <button className="button button--danger" data-testid="settings-reset" onClick={resetSettings}>
                    {t('do.setting.clear')}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </main>
  );
}

function AboutPanel({ about, client, data }: { about: About | null; client: ApiClient; data: LiveData }) {
  const updates = useUpdate(client, data).check !== null;
  const hasPhone = useHasPhone(client);
  const noUpdates = useNoUpdates(client);
  // What sending a fix note means is said only where this build has somewhere to send it to.
  const [sends, setSends] = useState(false);
  useEffect(() => void client.fixNoteSetup().then((one) => setSends(one.service), () => undefined), [client]);
  if (!about) return <p className="empty">{t('state.connection.connecting')}</p>;
  return (
    <div className="about" data-testid="about">
      <p className="about__version" data-testid="about-version">
        {t('name.about.version', { version: about.appVersion })}
        {about.commit !== '' && <code className="about__commit" data-testid="about-commit" title={t('name.about.commit')}>{about.commit}</code>}
      </p>

      <UpdateBlock client={client} data={data} />
      {noUpdates && (
        <section data-testid="about-no-updates">
          <h3>{t('name.update.block')}</h3>
          <p>{t('say.update.none')}</p>
        </section>
      )}

      <h3>{t('name.about.privacy')}</h3>
      <div className="about__privacy" data-testid="about-privacy">
        <p>{t('say.about.privacy')}</p>
        <p data-testid="about-privacy-proxy">{t('say.about.privacy.proxy')}</p>
        {(sends || updates) && <SendingRows rows={['itself']} />}
        <dl className="sending">
          <div>
            <dt>{t('name.about.privacy.used')}</dt>
            <dd data-testid="about-privacy-used">{t(hasPhone ? 'say.about.privacy.used' : 'say.about.privacy.usedNoPhone')}</dd>
          </div>
          {updates && (
            <div data-testid="about-privacy-github">
              <dt>{t('name.about.privacy.github')}</dt>
              <dd>{t('say.about.privacy.github')}</dd>
            </div>
          )}
          <div>
            <dt>{t('name.about.privacy.clis')}</dt>
            <dd>{t('say.about.privacy.clis')}</dd>
          </div>
        </dl>
        {sends && (
          <>
            <h4>{t('name.about.privacy.notes')}</h4>
            <SendingRows rows={['what', 'where', 'kept', 'long', 'address', 'ai', 'delete', 'remove']} />
          </>
        )}
      </div>

      <h3>{t('name.about.packages')}</h3>
      {about.packages.length === 0 ? (
        <p data-testid="about-no-packages">{t('say.about.packagesMissing')}</p>
      ) : (
        <>
          <p>{t('say.about.packagesIntro', { count: about.packages.length })}</p>
          <table className="about__table" data-testid="about-packages">
            <thead>
              <tr>
                <th>{t('name.about.package')}</th>
                <th>{t('name.about.packageVersion')}</th>
                <th>{t('name.about.license')}</th>
              </tr>
            </thead>
            <tbody>
              {about.packages.map((entry) => (
                <tr key={`${entry.name}@${entry.version}`} data-testid="about-package">
                  <td>
                    {entry.repository ? (
                      <a href={entry.repository} target="_blank" rel="noreferrer">
                        {entry.name}
                      </a>
                    ) : (
                      entry.name
                    )}
                  </td>
                  <td>{entry.version}</td>
                  <td>{entry.license}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {about.fontLicenses.length > 0 && <p data-testid="about-fonts">{t('say.about.fonts', { files: about.fontLicenses.join(t('say.listSeparator')) })}</p>}
          {about.notices && (
            <details>
              <summary>{t('name.about.notices')}</summary>
              <pre className="about__text" data-testid="about-notices">
                {about.notices}
              </pre>
            </details>
          )}
        </>
      )}

      <h3>{t('name.about.provenance')}</h3>
      {about.provenance ? (
        <details>
          <summary>{t('say.about.provenance')}</summary>
          <pre className="about__text" data-testid="about-provenance">
            {about.provenance}
          </pre>
        </details>
      ) : (
        <p>{t('say.about.provenanceMissing')}</p>
      )}
    </div>
  );
}


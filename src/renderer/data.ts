import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CliInfo,
  EventMessage,
  Member,
  MemberNow,
  Project,
  Role,
} from '../shared/api-types.ts';
import { evenView, type CrewView } from '../shared/crew-view.ts';
import { SETTINGS, type SettingEntry, type SettingKey, type SettingValue } from '../shared/settings.ts';
import { ApiClient, type ConnectionState, type ProjectChanges } from './api.ts';
import { applyLanguageSetting, getLocale } from './i18n.ts';
import { setUserName } from './user-name.ts';

export interface LiveData {
  client: ApiClient | null;
  connection: ConnectionState | 'failed';
  /** False until the first load has finished. */
  ready: boolean;
  projects: Project[];
  /** Members of every open project, by project ID, in lineup order. */
  members: Record<string, Member[]>;
  roles: Role[];
  clis: CliInfo[];
  /** The global value of a setting. */
  setting<T extends SettingValue>(key: SettingKey): T;
  /** Which tab is in front: a project ID, or null for the project list. */
  activeProjectId: string | null;
  setActiveProjectId(projectId: string | null): void;
  /** Looks for the CLIs on this computer again. */
  reloadClis(): Promise<void>;
  /** Loads a project's members if they are not loaded yet. */
  ensureMembers(projectId: string): Promise<void>;
  /** Raw events, for parts of the screen that keep their own data (message boxes, settings). */
  onEvent(listener: (event: EventMessage) => void): () => void;
}

const sortMembers = (members: Member[]) => [...members].sort((a, b) => a.position - b.position);

/**
 * Everything the screen shows, kept current by the events channel: loaded once when the
 * connection comes up, then changed only because an event said so.
 */
export function useLiveData(): LiveData {
  const [client, setClient] = useState<ApiClient | null>(null);
  const [connection, setConnection] = useState<LiveData['connection']>('connecting');
  const [ready, setReady] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [members, setMembers] = useState<Record<string, Member[]>>({});
  const [roles, setRoles] = useState<Role[]>([]);
  const [clis, setClis] = useState<CliInfo[]>([]);
  const [settings, setSettings] = useState<Partial<Record<SettingKey, SettingValue>>>({});
  const [activeProjectId, setActive] = useState<string | null>(null);
  const loadedProjects = useRef(new Set<string>());
  /** The first load after start has happened (the last project is reopened only then). */
  const startedOnce = useRef(false);
  // Who has the keyboard, and who is on screen, follow only this window's own choices. Once the window has chosen for a
  // project, the values core sends back (events, reloads) are replaced by that choice, so a late answer to an earlier
  // choice cannot move the keyboard or the arrangement. Core's values are used only until the window has chosen. Both
  // are kept because one decides the other: with one member on screen no view is stored and who is shown is the one
  // with the keyboard, so a remembered keyboard with core's older view would show the wrong arrangement.
  const screenChoice = useRef(new Map<string, { focusedMemberId?: string | null; view?: CrewView | null }>());
  const asChosen = (project: Project): Project => ({ ...project, ...screenChoice.current.get(project.id) });
  const rememberChoice = useCallback((projectId: string, changes: ProjectChanges) => {
    const chosen = { ...screenChoice.current.get(projectId) };
    if (changes.focusedMemberId !== undefined) chosen.focusedMemberId = changes.focusedMemberId;
    if (changes.view !== undefined) chosen.view = changes.view;
    if (changes.focusedMemberId === undefined && changes.view === undefined) return;
    screenChoice.current.set(projectId, chosen);
    setProjects((current) => current.map((project) => (project.id === projectId ? { ...project, ...chosen } : project)));
  }, []);
  /** A member was removed: like core (project-store #viewOf), a remembered view keeps only the others. */
  const forgetMember = (memberId: string) => {
    const pruned = (view: CrewView | null | undefined) => {
      if (!view || !view.shownMemberIds.includes(memberId)) return view;
      const shown = view.shownMemberIds.filter((id) => id !== memberId);
      return shown.length > 1 ? evenView(shown) : null;
    };
    for (const chosen of screenChoice.current.values()) if (chosen.view !== undefined) chosen.view = pruned(chosen.view);
    setProjects((current) => current.map((project) => ({ ...project, view: pruned(project.view) ?? null })));
  };
  const eventListeners = useRef(new Set<(event: EventMessage) => void>());

  useEffect(() => {
    window.ludynShell
      .getApiAccess()
      .then((access) => setClient(new ApiClient(access, getLocale, rememberChoice)))
      .catch(() => setConnection('failed'));
  }, []);

  const loadMembers = useCallback(async (api: ApiClient, projectId: string) => {
    loadedProjects.current.add(projectId);
    const list = await api.listMembers(projectId);
    setMembers((current) => ({ ...current, [projectId]: sortMembers(list) }));
  }, []);

  useEffect(() => {
    if (!client) return;

    const loadSettings = async () => {
      const entries: SettingEntry[] = await client.listSettings('global');
      const values = Object.fromEntries(entries.map((entry) => [entry.key, entry.value]));
      // The language is applied before anything language-dependent is fetched or drawn.
      applyLanguageSetting(String(values['language.interface'] ?? 'system'));
      setUserName(String(values['general.userName'] ?? ''));
      setSettings(values);
    };

    const reload = async () => {
      await loadSettings();
      const [projectList, roleList, cliList, workspace] = await Promise.all([
        client.listProjects(),
        client.listRoles(),
        client.listClis(),
        client.getWorkspace(),
      ]);
      setProjects(projectList.map(asChosen));
      setRoles(roleList);
      setClis(cliList);
      let open = projectList.filter((project) => project.isOpen);
      // Every project's members, closed ones too: the lobby's crew and the project tickets count the same
      // people.
      await Promise.all(projectList.map((project) => loadMembers(client, project.id)));
      // When LUDYN starts with no project in front (the last one was closed, or the list was in front), it goes back to
      // the project opened most recently, opening it again if needed, so work picks up where it was. Only once, at start:
      // later reloads keep whatever the user chose.
      let reopened: string | null = null;
      if (!startedOnce.current && !open.some((project) => project.id === workspace.activeProjectId)) {
        const latest = projectList
          .filter((project) => !project.folderMissing && project.lastOpenedAt !== null)
          .sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''))[0];
        if (latest) {
          if (!latest.isOpen) {
            const updated = await client.updateProject(latest.id, { isOpen: true }).catch(() => null);
            if (updated) {
              setProjects((current) => current.map((project) => (project.id === updated.id ? asChosen(updated) : project)));
              open = [...open, updated];
            }
          }
          if (open.some((project) => project.id === latest.id)) {
            reopened = latest.id;
            void client.setActiveProject(latest.id).catch(() => {});
          }
        }
      }
      startedOnce.current = true;
      setActive((current) => {
        const wanted = current ?? reopened ?? workspace.activeProjectId;
        return open.some((project) => project.id === wanted) ? wanted : null;
      });
      setReady(true);
    };

    const patchMember = (memberId: string, change: (member: Member) => Member) =>
      setMembers((current) => {
        const next: Record<string, Member[]> = {};
        for (const [projectId, list] of Object.entries(current)) {
          next[projectId] = list.map((member) => (member.id === memberId ? change(member) : member));
        }
        return next;
      });

    const onEvent = (event: EventMessage) => {
      switch (event.topic) {
        case 'project.created':
        case 'project.updated': {
          const project = asChosen(event.data as Project);
          setProjects((current) =>
            current.some((existing) => existing.id === project.id)
              ? current.map((existing) => (existing.id === project.id ? project : existing))
              : [...current, project],
          );
          break;
        }
        case 'project.removed':
          setProjects((current) => current.filter((project) => project.id !== event.id));
          screenChoice.current.delete(event.id);
          setMembers(({ [event.id]: _removed, ...rest }) => rest);
          loadedProjects.current.delete(event.id);
          setActive((current) => (current === event.id ? null : current));
          break;

        case 'member.created': {
          const member = event.data as Member;
          if (!loadedProjects.current.has(member.projectId)) break;
          setMembers((current) => {
            const list = current[member.projectId] ?? [];
            if (list.some((existing) => existing.id === member.id)) return current;
            return { ...current, [member.projectId]: sortMembers([...list, member]) };
          });
          break;
        }
        case 'member.updated': {
          const member = event.data as Member;
          patchMember(member.id, () => member);
          break;
        }
        case 'member.now': {
          const { memberId, now } = event.data as { memberId: string; now: MemberNow };
          patchMember(memberId, (member) => ({ ...member, now }));
          break;
        }
        case 'member.removed':
          forgetMember(event.id);
          setMembers((current) => {
            const next: Record<string, Member[]> = {};
            for (const [projectId, list] of Object.entries(current)) {
              next[projectId] = list.filter((member) => member.id !== event.id);
            }
            return next;
          });
          break;
        case 'member.reordered': {
          const { projectId, memberIds } = event.data as { projectId: string; memberIds: string[] };
          setMembers((current) => {
            const list = current[projectId];
            if (!list) return current;
            const ordered = memberIds
              .map((id, position) => {
                const member = list.find((candidate) => candidate.id === id);
                return member ? { ...member, position } : null;
              })
              .filter((member): member is Member => member !== null);
            return { ...current, [projectId]: ordered };
          });
          break;
        }

        case 'role.created':
        case 'role.updated':
        case 'role.removed':
          void client.listRoles().then(setRoles);
          break;

        case 'settings.changed':
          if (event.id === 'global') {
            void loadSettings().then(async () => {
              // Role names and CLI paths depend on settings.
              setRoles(await client.listRoles());
              setClis(await client.listClis());
            });
          }
          break;
      }
      for (const listener of eventListeners.current) listener(event);
    };

    return client.watchEvents(onEvent, (state) => {
      setConnection(state);
      if (state === 'live') void reload().catch(() => setConnection('failed'));
    });
  }, [client, loadMembers]);

  const setActiveProjectId = useCallback(
    (projectId: string | null) => {
      setActive(projectId);
      void client?.setActiveProject(projectId).catch(() => {});
    },
    [client],
  );

  const ensureMembers = useCallback(
    async (projectId: string) => {
      if (client && !loadedProjects.current.has(projectId)) await loadMembers(client, projectId);
    },
    [client, loadMembers],
  );

  const reloadClis = useCallback(async () => {
    if (client) setClis(await client.listClis());
  }, [client]);

  const onEvent = useCallback((listener: (event: EventMessage) => void) => {
    eventListeners.current.add(listener);
    return () => {
      eventListeners.current.delete(listener);
    };
  }, []);

  const setting = useCallback(
    <T extends SettingValue>(key: SettingKey) => (settings[key] ?? SETTINGS[key].default) as T,
    [settings],
  );

  // The same object until something in it changes: effects all over the window have `data` among what they depend on, and
  // some of them load something. A new object on every render made those load again on every render, and two of them
  // (usage, the desk's proof slips) render by loading: about 220 requests a second each, forever (found 2026-12-07).
  return useMemo(
    () => ({ client, connection, ready, projects, members, roles, clis, setting, activeProjectId, setActiveProjectId, ensureMembers, reloadClis, onEvent }),
    [client, connection, ready, projects, members, roles, clis, setting, activeProjectId, setActiveProjectId, ensureMembers, reloadClis, onEvent],
  );
}

/** A clock that re-renders the caller every second (for the turn timers). */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

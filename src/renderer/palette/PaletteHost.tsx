import { useEffect, useMemo, useRef, useState } from 'react';
import type { Project } from '../../shared/api-types.ts';
import { isPress } from '../../shared/key-binding.ts';
import type { ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { t, type MessageKey } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { railPages, type RailPage } from '../Rail.tsx';
import { keyRecording } from '../RollCall.tsx';
import type { TeamData } from '../team.ts';
import type { PaletteEntry } from './find.ts';
import { Palette } from './Palette.tsx';

/** Where the key is not LUDYN's to take: a terminal, and the boxes the user writes to a member in. */
const THEIRS = '.xterm-helper-textarea, [data-testid="composer-box"], [data-testid="outside-box"]';

interface Props {
  client: ApiClient;
  data: LiveData;
  team: TeamData;
  /** The project in front. */
  project: Project | null;
  /** What the window can do beside going somewhere, in the order shown. */
  actions: Array<{ id: string; text: string; run(): void }>;
  onPage(page: RailPage): void;
  onProjectList(): void;
  onMember(projectId: string, memberId: string): void;
  onQuest(questId: string): void;
  onChapter(chapterId: string): void;
  onLesson(lessonId: string): void;
}

/** The top bar's 找 and its key; what can be found is put together when it opens. */
export function PaletteHost({ data, ...props }: Props) {
  const [open, setOpen] = useState(false);
  const key = data.setting<string>('palette.key');
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (keyRecording.on || event.repeat || event.isComposing || !isPress(key, event)) return;
      if ((document.activeElement as HTMLElement | null)?.closest(THEIRS) || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [key]);
  const name = t('name.palette.button', { key });
  return (
    <>
      <button type="button" className="findbutton" aria-label={name} title={name} aria-haspopup="dialog" data-testid="open-palette" onClick={() => setOpen(true)}>
        <span className="findbutton__glass" aria-hidden="true">
          <Icon
            name="action/search"
            size={16}
            else={
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <circle cx="6.8" cy="6.8" r="4.6" />
                <path d="M10.3 10.3 14 14" />
              </svg>
            }
          />
        </span>
        <span>{t('do.palette.find')}</span>
      </button>
      {open && <Open data={data} {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function Open({ client, data, team, project, actions, onPage, onProjectList, onMember, onQuest, onChapter, onLesson, onClose }: Props & { onClose(): void }) {
  const projectId = project?.id ?? null;
  const [chapters, setChapters] = useState<Array<{ id: string; title: string }>>([]);
  const [lessons, setLessons] = useState<Array<{ id: string; title: string }>>([]);
  useEffect(() => {
    if (projectId === null) return;
    let gone = false;
    void client.getDesignDoc(projectId).then((doc) => !gone && setChapters(doc.exists ? doc.chapters.map((one) => ({ id: one.chapterId, title: one.title })) : []), () => undefined);
    void client.shelf(projectId).then((all) => !gone && setLessons(all.map((one) => ({ id: one.id, title: one.claim }))), () => undefined);
    return () => {
      gone = true;
    };
  }, [client, projectId]);
  // The acts as they are when one is chosen; the list itself only changes with what can be found.
  const acts = useRef({ actions, onPage, onProjectList, onMember, onQuest, onChapter, onLesson });
  acts.current = { actions, onPage, onProjectList, onMember, onQuest, onChapter, onLesson };
  const open = data.projects.filter((one) => one.isOpen);
  const entries = useMemo((): PaletteEntry[] => {
    const nameOf = (id: string) => (data.projects.length > 1 ? data.projects.find((one) => one.id === id)?.name : undefined);
    return [
      ...railPages(projectId !== null).map(({ page, label }): PaletteEntry => ({ id: `page:${page}`, kind: 'page', text: t(label as MessageKey), run: () => acts.current.onPage(page) })),
      { id: 'page:projects', kind: 'page', text: t('name.project.list'), run: () => acts.current.onProjectList() },
      ...open.flatMap((one) => (data.members[one.id] ?? []).map((member): PaletteEntry => ({ id: `member:${member.id}`, kind: 'member', text: member.name, where: nameOf(one.id), run: () => acts.current.onMember(one.id, member.id) }))),
      ...team.quests.filter((quest) => quest.parentId === null).map((quest): PaletteEntry => ({ id: `quest:${quest.id}`, kind: 'quest', text: quest.title, where: nameOf(quest.projectId), run: () => acts.current.onQuest(quest.id) })),
      ...chapters.map((one): PaletteEntry => ({ id: `chapter:${one.id}`, kind: 'chapter', text: one.title, run: () => acts.current.onChapter(one.id) })),
      ...lessons.map((one): PaletteEntry => ({ id: `lesson:${one.id}`, kind: 'lesson', text: one.title, run: () => acts.current.onLesson(one.id) })),
      ...actions.map((one): PaletteEntry => ({ id: `action:${one.id}`, kind: 'action', text: one.text, run: () => acts.current.actions.find((now) => now.id === one.id)?.run() })),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, data.projects, data.members, team.quests, chapters, lessons, actions.map((one) => one.id + one.text).join()]);
  return <Palette entries={entries} onClose={onClose} />;
}

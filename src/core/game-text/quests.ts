import type { DatabaseSync } from 'node:sqlite';
import { sameText, type TextQuestReport, type TextStatus } from '../../shared/game-text.ts';
import { conflict, notFound } from '../errors.ts';
import type { GameTextStore } from './store.ts';

// 交給隊員 from the game text page, and the numbers on the turn-in. The numbers are counted from the files, so the user
// need not take "all translated" on trust.

export const WAIVER = '遊戲文字是文字，沒有圖';
/** Changed source lines listed on a turn-in. */
const SHOWN = 50;

const SAY = {
  'zh-TW': {
    title: '遊戲文字：{language}，{n} 句',
    about: '請翻譯這個遊戲的文字，語言是{language}（{code}）。這次的範圍有 {n} 句：{scope}。',
    tools: '用 read_game_text 讀（{args}），用 write_game_text 存，每次最多 50 句。存好的句子會離開清單，再讀一次就是下一批；read_game_text 回的 left 是 0 就做完了。',
    care: '變數和標記要照原文保留。改原文會讓其他語言過期，除非原文真的有錯，不要改。',
    turnIn: '做完照一般的方式交件，這件不用附圖（遊戲文字是文字，沒有圖）。交件單上會有 LUDYN 自己算的數字。',
    missing: '還沒翻',
    outdated: '過期',
    unconfirmed: '待確認',
    done: '已翻',
    broken: '會壞',
    group: 'key 以 {group} 開頭',
    search: '搜尋「{search}」',
    and: '、',
  },
  en: {
    title: 'Game text: {language}, {n} lines',
    about: "Please translate this game's text into {language} ({code}). There are {n} lines in this quest: {scope}.",
    tools: 'Read them with read_game_text ({args}) and save them with write_game_text, at most 50 at a time. Saved lines leave the list, so reading again gives the next ones; when read_game_text says left is 0, you are done.',
    care: 'Keep the variables and tags of the source. Changing a source line makes the other languages outdated: do it only when the source itself is wrong.',
    turnIn: 'Turn it in as usual; it needs no picture (game text is words, there is nothing to picture). The turn-in shows numbers LUDYN counts itself.',
    missing: 'missing',
    outdated: 'outdated',
    unconfirmed: 'unconfirmed',
    done: 'done',
    broken: 'would break',
    group: 'keys that begin with {group}',
    search: 'search "{search}"',
    and: ', ',
  },
} as const;
const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (all, key: string) => String(values[key] ?? all));

export interface TextScope {
  language: string;
  statuses: TextStatus[];
  broken: boolean;
  group: string;
  search: string;
}

export interface TextQuestDeps {
  store: GameTextStore;
  assign(memberId: string, input: { title: string; text: string }): { id: string };
  waivePicture(questId: string, input: { reason: string }): unknown;
  member(memberId: string): { projectId: string | null } | undefined;
  languageOf(memberId: string): 'zh-TW' | 'en';
  /** The folder a quest is worked on in: its branch's, or the project's. */
  folderOf(questId: string): string | null;
  clock?: () => number;
}

export class GameTextQuests {
  #db: DatabaseSync;
  #deps: TextQuestDeps;

  constructor(db: DatabaseSync, deps: TextQuestDeps) {
    this.#db = db;
    this.#deps = deps;
  }

  give(project: { id: string; folder: string }, memberId: string, scope: TextScope): { questId: string; lines: number } {
    const member = this.#deps.member(memberId);
    if (!member || member.projectId !== project.id) throw notFound('member_not_found', 'No such member in this project.');
    const view = this.#deps.store.overview(project.folder, project.id);
    if (!view.languages.some((one) => one.language === scope.language)) throw notFound('no_such_language', 'Only a language to translate into can be given.');
    const problem = this.#deps.store.problemWith(project.folder, scope.language);
    if (problem) throw problem;
    const { lines, total } = this.#deps.store.list(project.folder, { language: scope.language, statuses: scope.statuses, broken: scope.broken, group: scope.group, search: scope.search, count: Infinity });
    if (total === 0) throw conflict('nothing_to_give', 'No line fits: there is nothing to give.');
    const speak = this.#deps.languageOf(memberId);
    const say = SAY[speak];
    const states = [...scope.statuses, ...(scope.broken ? (['broken'] as const) : [])].filter((one): one is Exclude<typeof one, 'blank'> => one !== 'blank');
    const name = new Intl.DisplayNames([speak], { type: 'language' }).of(scope.language) ?? scope.language;
    const parts = [states.map((one) => say[one]).join(say.and), ...(scope.group ? [fill(say.group, { group: scope.group })] : []), ...(scope.search ? [fill(say.search, { search: scope.search.slice(0, 100) })] : [])].filter(Boolean);
    const args = JSON.stringify({ language: scope.language, ...(states.length > 0 ? { status: states } : {}), ...(scope.group ? { group: scope.group } : {}), ...(scope.search ? { search: scope.search.slice(0, 100) } : {}) });
    const values = { language: name, code: scope.language, n: total, scope: parts.join(say.and), args };
    const quest = this.#deps.assign(memberId, { title: fill(say.title, values), text: [say.about, say.tools, say.care, say.turnIn].map((one) => fill(one, values)).join('\n') });
    this.#deps.waivePicture(quest.id, { reason: WAIVER });
    this.#db
      .prepare('INSERT INTO game_text_quests (quest_id, project_id, language, keys, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(quest.id, project.id, scope.language, JSON.stringify(lines.map((line) => line.key)), new Date((this.#deps.clock ?? Date.now)()).toISOString());
    return { questId: quest.id, lines: total };
  }

  /** For the turn-in: how the given lines stand now, and the source lines changed in the quest or its parts; null: neither. */
  report(questId: string): TextQuestReport | null {
    const edits = this.#db
      .prepare('SELECT key, kind, before, after FROM game_text_source_edits WHERE quest_id IN (SELECT id FROM quests WHERE id = ?1 OR parent_id = ?1) ORDER BY id')
      .all(questId) as Array<{ key: string; kind: 'added' | 'changed'; before: string; after: string }>;
    const lines = new Map<string, { added: boolean; before: string; after: string }>();
    for (const edit of edits) {
      const first = lines.get(edit.key);
      lines.set(edit.key, { added: first?.added ?? edit.kind === 'added', before: first?.before ?? edit.before, after: edit.after });
    }
    // Changed and changed back is no change.
    const changed = [...lines].filter(([, one]) => !one.added && !sameText(one.before, one.after));
    const added = [...lines.values()].filter((one) => one.added).length;
    const given = this.#given(questId);
    if (!given && changed.length === 0 && added === 0) return null;
    return { given, changed: changed.length, added, sources: changed.slice(0, SHOWN).map(([key, { before, after }]) => ({ key, before, after })) };
  }

  #given(questId: string): TextQuestReport['given'] {
    const row = this.#db.prepare('SELECT language, keys FROM game_text_quests WHERE quest_id = ?').get(questId) as { language: string; keys: string } | undefined;
    const folder = row && this.#deps.folderOf(questId);
    if (!row || !folder) return null;
    const keys = JSON.parse(row.keys) as string[];
    const count = { done: 0, missing: 0, outdated: 0, unconfirmed: 0, broken: 0 };
    const all = { language: row.language, total: keys.length };
    try {
      if (this.#deps.store.problemWith(folder, row.language)) return { ...all, ...count, gone: 0, unreadable: true };
      const { lines } = this.#deps.store.list(folder, { language: row.language, keys, count: Infinity });
      for (const line of lines) {
        if (line.status !== 'blank') count[line.status] += 1;
        if (line.breaks.length > 0 && !line.meant) count.broken += 1;
      }
      return { ...all, ...count, gone: keys.length - lines.length, unreadable: false };
    } catch {
      // The folder or a file cannot be read: said so, never shown as zeros.
      return { ...all, ...count, gone: 0, unreadable: true };
    }
  }
}

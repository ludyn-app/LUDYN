import type { DatabaseSync } from 'node:sqlite';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';
import { diffLines, type DiffLine } from '../design/store.ts';
import { STORE_ITEMS, type StoreItemId } from '../../shared/store-items.ts';

// 交給隊員 and the member's drafts (store preparation; as for the style book). Any item not still to look up can be given
// to a member: that is a quest. For a text item (name, descriptions, tags) the same act waives the quest's picture (a
// text has none), the member gives its text back with store_draft and LUDYN turns the quest in for it; the draft takes
// effect only when the user, after 看改稿, presses 用這份 on the store page (the desk cannot accept it); the item's state
// stays a draft (done is the user's to mark). Sent back, the draft is void.

/** The items whose content is a text the member drafts. */
export const TEXT_ITEMS: readonly StoreItemId[] = ['name', 'short', 'long', 'tags'];
/** The longest text a draft may be (implementer's number; Steam states none for the long description). */
export const DRAFT_MAX = 20_000;
export const WAIVER = '上架文字是文字，沒有圖';

/** Item names for members (the same as the window's, in both languages). */
const NAMES: Record<'zh-TW' | 'en', Record<StoreItemId, string>> = {
  'zh-TW': { name: '遊戲名稱', short: '短介紹', long: '長介紹', tags: '標籤', header: '形象宣傳圖 920×430', small: '小宣傳圖 462×174', main: '主宣傳圖 1232×706', vert: '垂直宣傳圖 748×896', shots: '螢幕擷圖（至少 5 張）', bg: '頁面背景 1438×810', lcap: '收藏庫宣傳圖 600×900', lheader: '收藏庫形象圖 920×430', lhero: '收藏庫主調圖 3840×1240', llogo: '收藏庫標誌', shortcutIcon: '捷徑圖示', appIcon: '應用程式圖示 184×184', trailer: '宣傳影片', rating: '年齡分級問卷', price: '價格', sysreq: '系統需求', build: '遊戲組建', assets: '第三方素材的出處', privacy: '隱私權說明' },
  en: { name: 'Game name', short: 'Short description', long: 'Long description', tags: 'Tags', header: 'Header capsule 920×430', small: 'Small capsule 462×174', main: 'Main capsule 1232×706', vert: 'Vertical capsule 748×896', shots: 'Screenshots (at least 5)', bg: 'Page background 1438×810', lcap: 'Library capsule 600×900', lheader: 'Library header 920×430', lhero: 'Library hero 3840×1240', llogo: 'Library logo', shortcutIcon: 'Shortcut icon', appIcon: 'App icon 184×184', trailer: 'Trailer', rating: 'Content survey', price: 'Price', sysreq: 'System requirements', build: 'Game build', assets: 'Sources of third-party assets', privacy: 'Privacy policy' },
};
const SAY = {
  'zh-TW': {
    title: '上架準備：{item}',
    intro: '請替這個專案的 Steam 商店頁準備「{item}」。',
    page: 'Steam 的官方說明：{url}',
    now: '現在用的內容：',
    none: '（還沒有內容）',
    text: '寫好後用 store_draft 交回文字（item 填 {id}）。使用者看過和現在內容的差異、用了才生效。',
    other: '做好後照一般的交件附上檔案。',
    turnIn: '上架準備「{item}」的文字草稿：到企劃室的上架準備看改稿。',
  },
  en: {
    title: 'Store prep: {item}',
    intro: 'Please prepare "{item}" for this project\'s Steam store page.',
    page: "Steam's own page about it: {url}",
    now: 'What is in use now:',
    none: '(nothing yet)',
    text: 'When it is ready, give the text back with store_draft (item: {id}). It takes effect only when the user has seen its difference from what is in use and used it.',
    other: 'When it is ready, turn it in as usual with the files attached.',
    turnIn: 'Store prep "{item}" text draft: see the changes in store prep, in the planning room.',
  },
} as const;
const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? `{${key}}`);

export interface DraftDeps {
  teamwork: {
    assign(memberId: string, input: { title: string; text: string }): { id: string };
    waivePicture(questId: string, input: { reason: string }): unknown;
    handOver(callerId: string, input: Record<string, unknown>): { result: string; reason?: string };
    desk(): Array<{ id: string; kind: string; questId: string | null }>;
    accept(itemId: string, via: 'desktop', seen: boolean): unknown;
  };
  member(memberId: string): { name: string; projectId: string; cli: string } | undefined;
  languageOf(memberId: string): 'zh-TW' | 'en';
  publish(projectId: string): void;
  clock?: () => number;
}

export interface ItemDrafts {
  text: string | null;
  asked: { memberName: string; questId: string } | null;
  waiting: { id: string; memberName: string; text: string; diff: DiffLine[] } | null;
}

interface DraftRow {
  id: string;
  project_id: string;
  item_id: StoreItemId;
  member_id: string;
  member_name: string;
  quest_id: string;
  text: string | null;
  state: 'asked' | 'waiting' | 'used' | 'void';
}

export class StoreDrafts {
  #db: DatabaseSync;
  #deps: DraftDeps;

  constructor(db: DatabaseSync, deps: DraftDeps) {
    this.#db = db;
    this.#deps = deps;
  }

  #now(): string {
    return new Date((this.#deps.clock ?? Date.now)()).toISOString();
  }

  #text(projectId: string, itemId: string): string | null {
    return (this.#db.prepare('SELECT text FROM store_texts WHERE project_id = ? AND item_id = ?').get(projectId, itemId) as { text: string } | undefined)?.text ?? null;
  }

  /** What the store page shows for an item: the text in use, who is drafting, and a draft waiting with its difference. */
  of(projectId: string, itemId: string): ItemDrafts {
    const rows = this.#db.prepare("SELECT * FROM store_drafts WHERE project_id = ? AND item_id = ? AND state IN ('asked', 'waiting') ORDER BY created_at DESC").all(projectId, itemId) as unknown as DraftRow[];
    const text = this.#text(projectId, itemId);
    const waiting = rows.find((row) => row.state === 'waiting');
    const asked = rows.find((row) => row.state === 'asked');
    return {
      text,
      asked: asked ? { memberName: asked.member_name, questId: asked.quest_id } : null,
      waiting: waiting ? { id: waiting.id, memberName: waiting.member_name, text: waiting.text!, diff: text === null ? waiting.text!.split('\n').map((line): DiffLine => ({ op: 'add', line })) : diffLines(text, waiting.text!) } : null,
    };
  }

  /** The items with a draft waiting (the list's own line), with who wrote it. */
  waitingIn(projectId: string): Array<{ itemId: StoreItemId; memberName: string }> {
    return (this.#db.prepare("SELECT item_id, member_name FROM store_drafts WHERE project_id = ? AND state = 'waiting'").all(projectId) as Array<{ item_id: StoreItemId; member_name: string }>).map((row) => ({ itemId: row.item_id, memberName: row.member_name }));
  }

  /** 交給隊員: a quest for the member; for a text item its picture is waived in the same act. */
  give(projectId: string, itemId: string, memberId: string): { questId: string } {
    const def = STORE_ITEMS.find((one) => one.id === itemId);
    if (!def) throw notFound('store_item_not_found', 'No such checklist item.');
    if (def.tbc) throw unprocessable('store_item_tbc', "This item is still to look up in Steam's documentation.");
    const member = this.#deps.member(memberId);
    if (!member || member.projectId !== projectId) throw notFound('member_not_found', 'No such member in this project.');
    const text = TEXT_ITEMS.includes(def.id);
    if (text && this.#db.prepare("SELECT 1 FROM store_drafts WHERE project_id = ? AND item_id = ? AND state IN ('asked', 'waiting')").get(projectId, itemId)) throw conflict('store_item_busy', 'A draft of this item is already being written or waits to be seen.');
    const language = this.#deps.languageOf(memberId);
    const say = SAY[language];
    const name = NAMES[language][def.id];
    const lines = [fill(say.intro, { item: name }), ...(def.page ? [fill(say.page, { url: def.page })] : [])];
    if (text) lines.push(say.now, this.#text(projectId, itemId) ?? say.none, fill(say.text, { id: def.id }));
    else lines.push(say.other);
    const quest = this.#deps.teamwork.assign(memberId, { title: fill(say.title, { item: name }), text: lines.join('\n') });
    if (text) this.#deps.teamwork.waivePicture(quest.id, { reason: WAIVER });
    this.#db
      .prepare("INSERT INTO store_drafts (id, project_id, item_id, member_id, member_name, quest_id, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'asked', ?)")
      .run(newId('sdft'), projectId, itemId, memberId, member.name, quest.id, this.#now());
    this.#deps.publish(projectId);
    return { questId: quest.id };
  }

  /** store_draft (member tool): the member writing a text item gives its text back; LUDYN turns the quest in for it. */
  draft(memberId: string, input: Record<string, unknown>): { item: StoreItemId } {
    const itemId = typeof input['item'] === 'string' ? input['item'] : '';
    if (!TEXT_ITEMS.includes(itemId as StoreItemId)) throw unprocessable('invalid_store_item', `item is one of ${TEXT_ITEMS.join(', ')}.`);
    const text = typeof input['text'] === 'string' ? input['text'].trim() : '';
    if (text === '' || text.length > DRAFT_MAX) throw unprocessable('invalid_store_text', `text must be 1 to ${DRAFT_MAX} characters.`);
    const row = this.#db.prepare("SELECT * FROM store_drafts WHERE member_id = ? AND item_id = ? AND state = 'asked' ORDER BY created_at DESC LIMIT 1").get(memberId, itemId) as DraftRow | undefined;
    if (!row) throw conflict('no_store_draft_asked', 'You were not asked to write this item.');
    this.#db.prepare("UPDATE store_drafts SET state = 'waiting', text = ?, drafted_at = ? WHERE id = ?").run(text, this.#now(), row.id);
    const language = this.#deps.languageOf(memberId);
    const turned = this.#deps.teamwork.handOver(memberId, { quest_id: row.quest_id, kind: 'done', note: fill(SAY[language].turnIn, { item: NAMES[language][row.item_id] }) });
    if (turned.result === 'refused') {
      this.#db.prepare("UPDATE store_drafts SET state = 'asked', text = NULL, drafted_at = NULL WHERE id = ?").run(row.id);
      throw conflict('store_draft_not_turned_in', turned.reason ?? 'The quest could not be turned in.');
    }
    this.#deps.publish(row.project_id);
    return { item: row.item_id };
  }

  /** 用這份 after 看改稿: the turn-in accepted (seen), the text in use, the item a draft. */
  use(projectId: string, draftId: string): void {
    const row = this.#db.prepare('SELECT * FROM store_drafts WHERE id = ? AND project_id = ?').get(draftId, projectId) as DraftRow | undefined;
    if (!row) throw notFound('store_draft_not_found', 'No such draft.');
    if (row.state !== 'waiting') throw conflict('store_draft_not_waiting', 'This draft is not waiting to be used.');
    const item = this.#deps.teamwork.desk().find((one) => one.kind === 'turned-in' && one.questId === row.quest_id);
    if (!item) throw conflict('store_draft_not_waiting', 'This draft is not waiting to be used.');
    this.#deps.teamwork.accept(item.id, 'desktop', true);
    const now = this.#now();
    this.#db.prepare("UPDATE store_drafts SET state = 'used' WHERE id = ?").run(row.id);
    this.#db.prepare('INSERT INTO store_texts (project_id, item_id, text, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (project_id, item_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at').run(projectId, row.item_id, row.text!, now);
    this.#db.prepare("INSERT INTO store_items (project_id, item_id, state, updated_at) VALUES (?, ?, 'draft', ?) ON CONFLICT (project_id, item_id) DO UPDATE SET state = 'draft', updated_at = excluded.updated_at").run(projectId, row.item_id, now);
    this.#deps.publish(projectId);
  }

  /** Whether a quest is a store text draft's (the desk then shows 到上架準備看改稿 and cannot accept it). */
  projectOfQuest(questId: string): { projectId: string; itemId: StoreItemId } | null {
    const row = this.#db.prepare("SELECT project_id, item_id FROM store_drafts WHERE quest_id = ? AND item_id IN ('name', 'short', 'long', 'tags')").get(questId) as { project_id: string; item_id: StoreItemId } | undefined;
    return row ? { projectId: row.project_id, itemId: row.item_id } : null;
  }

  guardAccept(questId: string): void {
    if (this.projectOfQuest(questId)) throw conflict('store_draft_use_in_store', 'A store text draft takes effect only on the store page, after its difference is seen.');
  }

  /** A turn-in sent back: the waiting draft is void; the member writes it again. */
  sentBack(questId: string): void {
    const row = this.#db.prepare("SELECT * FROM store_drafts WHERE quest_id = ? AND state = 'waiting'").get(questId) as DraftRow | undefined;
    if (!row) return;
    this.#db.prepare("UPDATE store_drafts SET state = 'asked', text = NULL, drafted_at = NULL WHERE id = ?").run(row.id);
    this.#deps.publish(row.project_id);
  }
}

import type { DatabaseSync } from 'node:sqlite';
import type { QuestHolder } from '../../shared/api-types.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { isServiceId, newId } from '../ids.ts';
import { comparable, headingPathOf, locatePassage, passageHash, pathList, type PassageState } from './passages.ts';
import { parseChapter, readableText } from './format.ts';
import { DOC_CHANGED, fill, QUESTION_REFUSAL, type Language } from './say.ts';
import type { DesignStore } from './store.ts';

// Start links of the design doc: where the passage a quest started from stands now, the "built differently" items on
// a chapter, and the links whose passage changed since the start. Making a link from the window comes with its route
// and dialog; `create` is what that route will call.

export interface LinkView {
  linkId: string;
  chapterId: string;
  /** The headings from the chapter title down, as a list (d); the screen joins them with " › ". */
  headingPath: string[];
  /** The passage's text when the work started (always shown, also when it is gone). */
  passage: string;
  /** The accepted version when the work started. */
  revision: number;
  questId: string | null;
  state: PassageState;
  /** For "changed": what is under the same heading now. */
  now?: string;
}

export interface LinkDeps {
  /** Who holds a quest now, whether it is finished, and its title (Teamwork.get). */
  questOf(questId: string): LinkedQuest;
  /** The member's language, for the line put in their terminal. */
  languageOf?(memberId: string): Language;
  /** Puts one line in a member's terminal (Teamwork.notice). */
  notice?(memberId: string, text: string): void;
  clock?: () => number;
}

/**
 * What the links read of a quest. `holder` says who has it (a service member too); without it, only a member or the user
 * can have it, as `holderMemberId` says.
 */
export interface LinkedQuest {
  holder?: QuestHolder;
  holderMemberId: string | null;
  acceptedAt: string | null;
  droppedAt?: string | null;
  title?: string;
  projectId?: string;
}

const withUser = (quest: LinkedQuest) => (quest.holder ? quest.holder.kind === 'boss' : quest.holderMemberId === null);

/**
 * A link with the work attached to it and who has that work now (stamps, the quest detail). `serviceName` is the
 * service member that has the quest, or that handed it in last while it waits on the user's desk: it has no terminal,
 * so nothing can be told to it, and `holderMemberId` and `turnedInBy` (members only) are null then.
 */
export type LinkWithWork = LinkView & { drawerNoteId: string | null; holderMemberId: string | null; finished: boolean; dropped: boolean; told: boolean; questTitle: string | null; turnedInBy: string | null; serviceName: string | null; waitingForUser: boolean; doneBy: string | null };

/** What the member said about a passage in hand_over's design_doc_report. */
export interface QuestReport {
  outcome: 'as_written' | 'differs' | 'not_used';
  note: string;
}

/** How a "built differently" item is closed. */
export type BuiltDifferentlyOutcome = 'doc_fixed' | 'doc_is_right';

/** A kept heading path: a JSON list, or one string joined with " › " from before the list (read either way). */
function keptPath(kept: string): string[] {
  if (kept.startsWith('[')) {
    try {
      const parsed = JSON.parse(kept) as unknown;
      if (Array.isArray(parsed) && parsed.every((part) => typeof part === 'string')) return parsed as string[];
    } catch {
      // not a list: read as the old joined string below
    }
  }
  return pathList(kept);
}

export class DesignLinks {
  #db: DatabaseSync;
  #store: DesignStore;
  #deps: LinkDeps;

  constructor(db: DatabaseSync, store: DesignStore, deps: LinkDeps) {
    this.#db = db;
    this.#store = store;
    this.#deps = deps;
  }

  #now(): string {
    return new Date((this.#deps.clock ?? Date.now)()).toISOString();
  }

  /** Records a start link to a passage of a chapter's accepted version (its heading path found from the text). */
  create(projectId: string, chapterId: string, passage: string, to: { questId?: string; drawerNoteId?: string }): string {
    // The chapter must be this project's (accepted looks it up by project and chapter), and so must the quest: a quest
    // of another project would have "tell the member" reach that project's member. Another project's quest is answered
    // as not found, like one that does not exist.
    const accepted = this.#store.accepted(projectId, chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'No such chapter.');
    if (to.questId !== undefined) {
      const quest = this.#questOrNull(to.questId);
      if (!quest || quest.projectId !== projectId) throw notFound('quest_not_found', 'No such quest in this project.');
    }
    if (to.drawerNoteId !== undefined) this.#checkDrawerNote(projectId, to.drawerNoteId);
    // The passage must be in the chapter's accepted version (white space aside), as a quoted question's.
    if (comparable(passage) === '' || !comparable(readableText(accepted.text)).includes(comparable(passage))) throw unprocessable('quote_not_found', QUESTION_REFUSAL.quote_not_found.en);
    const id = newId('dl');
    this.#db
      .prepare('INSERT INTO design_links (id, project_id, chapter_id, heading_path, passage, passage_hash, revision, quest_id, drawer_note_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, projectId, chapterId, JSON.stringify(headingPathOf(accepted.text, passage)), passage, passageHash(passage), accepted.revision, to.questId ?? null, to.drawerNoteId ?? null, this.#now());
    return id;
  }

  /** A drawer note named by a link must exist and be this project's (checked when a link is made). */
  #checkDrawerNote(projectId: string, drawerNoteId: string): void {
    const note = this.#db.prepare('SELECT project_id FROM drawer_notes WHERE id = ?').get(drawerNoteId) as { project_id: string | null } | undefined;
    if (!note || note.project_id !== projectId) throw notFound('note_not_found', 'No such drawer note in this project.');
  }

  /**
   * The window makes the link first (so the quest's text can name it), then starts the work as usual and attaches
   * the quest or the drawer note it made, once. Both must be this link's project's.
   */
  attach(linkId: string, to: { questId?: string; drawerNoteId?: string }): void {
    const row = this.#row(linkId);
    const projectId = row['project_id'] as string;
    if ((to.questId === undefined) === (to.drawerNoteId === undefined)) throw unprocessable('invalid_attach', 'Give questId or drawerNoteId, one of them.');
    if (row['quest_id'] !== null || row['drawer_note_id'] !== null) throw conflict('link_attached', 'This link is already attached to its work.');
    if (to.questId !== undefined) {
      const quest = this.#questOrNull(to.questId);
      if (!quest || quest.projectId !== projectId) throw notFound('quest_not_found', 'No such quest in this project.');
      // A quest already accepted is finished: no link is attached to it (teamwork's own code).
      if (quest.acceptedAt !== null) throw conflict('quest_finished', 'This quest is finished.');
      this.#db.prepare('UPDATE design_links SET quest_id = ? WHERE id = ?').run(to.questId, linkId);
    } else {
      this.#checkDrawerNote(projectId, to.drawerNoteId!);
      this.#db.prepare('UPDATE design_links SET drawer_note_id = ? WHERE id = ?').run(to.drawerNoteId!, linkId);
    }
  }

  #row(linkId: string): Record<string, unknown> {
    const row = this.#db.prepare('SELECT * FROM design_links WHERE id = ?').get(linkId) as Record<string, unknown> | undefined;
    if (!row) throw notFound('link_not_found', 'No such design doc link.');
    return row;
  }

  #view(row: Record<string, unknown>): LinkView {
    const projectId = row['project_id'] as string;
    const chapterId = row['chapter_id'] as string;
    // A deleted chapter has no accepted version; restored, it has the same id, so the link works again.
    const accepted = this.#store.accepted(projectId, chapterId);
    const headingPath = keptPath(row['heading_path'] as string);
    const found = locatePassage(accepted ? accepted.text : null, { headingPath, passage: row['passage'] as string });
    return {
      linkId: row['id'] as string,
      chapterId,
      headingPath,
      passage: row['passage'] as string,
      revision: Number(row['revision']),
      questId: (row['quest_id'] as string | null) ?? null,
      state: found.state,
      ...(found.now !== undefined ? { now: found.now } : {}),
    };
  }

  /** Where a link's passage stands in the chapter now. */
  where(linkId: string): LinkView {
    return this.#view(this.#row(linkId));
  }

  /**
   * The stamps under a passage: every link of a chapter that has its work attached, with who has it now.
   * `holderMemberId` is the member holding the quest (null when the quest is finished or nobody holds it) or the member
   * whose drawer the note is in; `finished` is the quest accepted; `told` is the member holding it already told about
   * this version of the chapter.
   */
  ofChapter(projectId: string, chapterId: string): LinkWithWork[] {
    const rows = this.#db.prepare('SELECT * FROM design_links WHERE project_id = ? AND chapter_id = ? AND (quest_id IS NOT NULL OR drawer_note_id IS NOT NULL) ORDER BY created_at, rowid').all(projectId, chapterId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.#withWork(row));
  }

  /**
   * The quest detail's "出處" (the questbook): the links a quest was started from, with the chapter's title now (or
   * as it was when deleted).
   */
  ofQuest(questId: string): Array<LinkWithWork & { chapterTitle: string; report: QuestReport | null; noted: string | null }> {
    const rows = this.#db.prepare('SELECT * FROM design_links WHERE quest_id = ? ORDER BY created_at, rowid').all(questId) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const projectId = row['project_id'] as string;
      const chapterId = row['chapter_id'] as string;
      const accepted = this.#store.accepted(projectId, chapterId);
      const chapterTitle = accepted ? parseChapter(accepted.text).title || accepted.file.replace(/.md$/i, '') : (this.#store.deletedTitle(projectId, chapterId) ?? chapterId);
      // report and noted: what the member said about this passage when handing it over (the latest), and the user's own
      // "built differently" note on it still open, for the hand-in slip.
      const said = this.#db.prepare('SELECT outcome, note FROM design_reports WHERE link_id = ? AND quest_id = ? ORDER BY at DESC, rowid DESC LIMIT 1').get(row['id'] as string, questId) as { outcome: QuestReport['outcome']; note: string } | undefined;
      const own = this.#db.prepare("SELECT question FROM design_questions WHERE link_id = ? AND asked_by = 'user' AND kind = 'built_differently' AND state = 'open' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(row['id'] as string) as { question: string } | undefined;
      return { ...this.#withWork(row), chapterTitle, report: said ? { outcome: said.outcome, note: said.note } : null, noted: own?.question ?? null };
    });
  }

  /**
   * The chapter's open "built differently" items for the right column: the passage, what was said, who said it ('user'
   * for the user's own note), and the quest and its member, who "請〈隊員〉把企劃書改成實際做法" asks (the member who said it, else
   * the quest's member).
   */
  openBuiltDifferently(projectId: string, chapterId: string): Array<{ id: string; quote: string; passageNow: string | null; note: string; by: string; linkId: string | null; questTitle: string | null; memberId: string | null }> {
    const rows = this.#db.prepare("SELECT id, quote, question, asked_by, link_id FROM design_questions WHERE project_id = ? AND chapter_id = ? AND kind = 'built_differently' AND state = 'open' ORDER BY created_at, rowid").all(projectId, chapterId) as Array<{ id: string; quote: string; question: string; asked_by: string; link_id: string | null }>;
    return rows.map((row) => {
      const link = row.link_id ? (this.#db.prepare('SELECT * FROM design_links WHERE id = ?').get(row.link_id) as Record<string, unknown> | undefined) : undefined;
      const questId = (link?.['quest_id'] as string | null | undefined) ?? null;
      const quest = questId ? this.#questOrNull(questId) : null;
      // passageNow: the passage as it reads now (what 我去改企劃書 marks), or null when it is gone.
      const view = link ? this.#view(link) : null;
      const passageNow = view ? (view.state === 'changed' ? (view.now ?? null) : view.state === 'unchanged' ? view.passage : null) : null;
      const byMember = row.asked_by !== 'user' && row.asked_by !== 'ludyn';
      // Nobody to ask when a service member has it or handed it in: it has no terminal.
      const handedIn = questId && quest && withUser(quest) && quest.acceptedAt === null ? this.#lastTurnedIn(questId).memberId : null;
      return { id: row.id, quote: row.quote, passageNow, note: row.question, by: row.asked_by, linkId: row.link_id, questTitle: quest?.title ?? null, memberId: byMember ? row.asked_by : (quest?.holderMemberId ?? handedIn) };
    });
  }

  #withWork(row: Record<string, unknown>): LinkWithWork {
    const view = this.#view(row);
    const version = this.#store.accepted(row['project_id'] as string, view.chapterId)?.revision ?? 0;
    const drawerNoteId = (row['drawer_note_id'] as string | null) ?? null;
    const quest = view.questId ? this.#questOrNull(view.questId) : null;
    const note = drawerNoteId ? (this.#db.prepare('SELECT target_member_id FROM drawer_notes WHERE id = ?').get(drawerNoteId) as { target_member_id: string | null } | undefined) : undefined;
    const holderMemberId = quest ? (quest.acceptedAt === null ? quest.holderMemberId : null) : (note?.target_member_id ?? null);
    let told = false;
    if (quest?.holderMemberId && row['told_revision'] !== null && row['told_revision'] !== undefined && Number(row['told_revision']) === version) {
      const kept = row['told_member_id'] as string | null;
      try {
        const list = kept ? (JSON.parse(kept) as unknown) : null;
        told = list === null || (Array.isArray(list) ? list.includes(quest.holderMemberId) : kept === quest.holderMemberId);
      } catch {
        told = true;
      }
    }
    // turnedInBy (option B): a quest handed in and waiting on the user's desk has no holder; the member who handed it
    // in last, for the stamp ("〈隊員〉・交差"), the questbook and 請〈隊員〉….
    const handedIn = quest && quest.acceptedAt === null && withUser(quest) && view.questId ? this.#lastTurnedIn(view.questId) : null;
    // doneBy: a finished quest has no holder; the stamp still names who handed it in last.
    const done = quest && quest.acceptedAt !== null && view.questId ? this.#lastTurnedIn(view.questId) : null;
    const serviceName = quest && quest.acceptedAt === null && quest.holder?.kind === 'service' ? quest.holder.name : (handedIn?.serviceName ?? done?.serviceName ?? null);
    const waitingForUser = handedIn !== null && (handedIn.memberId !== null || handedIn.serviceName !== null);
    return { ...view, drawerNoteId, holderMemberId, finished: quest !== null && quest.acceptedAt !== null, dropped: quest !== null && (quest.droppedAt ?? null) !== null, told, questTitle: quest?.title ?? null, turnedInBy: handedIn?.memberId ?? null, serviceName, waitingForUser, doneBy: done?.memberId ?? null };
  }


  /**
   * Links of quests not accepted yet whose passage is no longer as it was at the start: the chapter's accepted
   * version moved on and the passage is changed, gone, or its chapter deleted. Worked out when asked, which is the
   * same as checking every time a chapter's accepted version changes (a save, a redraft taken, an outside version
   * adopted, going back). The member is not told by itself (teamwork's "no runaway"); telling them is the user's
   * button.
   */
  changedSinceStart(projectId: string): LinkView[] {
    const rows = this.#db.prepare('SELECT * FROM design_links WHERE project_id = ? AND quest_id IS NOT NULL ORDER BY created_at, rowid').all(projectId) as Array<Record<string, unknown>>;
    return rows
      .filter((row) => {
        const quest = this.#questOrNull(row['quest_id'] as string);
        if (!quest || quest.acceptedAt !== null) return false;
        const accepted = this.#store.accepted(projectId, row['chapter_id'] as string);
        return !accepted || accepted.revision !== Number(row['revision']);
      })
      .map((row) => this.#view(row))
      .filter((view) => view.state !== 'unchanged');
  }

  /** Who last handed this quest in (the quest's stamps): a member, or the name of a service member; both null when nobody did. */
  #lastTurnedIn(questId: string): { memberId: string | null; serviceName: string | null } {
    const row = this.#db.prepare("SELECT actor, actor_name FROM stamps WHERE quest_id = ? AND kind = 'turned-in' AND actor NOT IN ('system', 'boss') ORDER BY rowid DESC LIMIT 1").get(questId) as { actor: string; actor_name: string } | undefined;
    if (!row) return { memberId: null, serviceName: null };
    return isServiceId(row.actor) ? { memberId: null, serviceName: row.actor_name } : { memberId: row.actor, serviceName: null };
  }

  #questOrNull(questId: string): LinkedQuest | null {
    try {
      return this.#deps.questOf(questId);
    } catch {
      return null;
    }
  }

  /**
   * A "built differently" item on the link's chapter (LUDYN's record; the chapter's file is not changed), so the
   * chapter shows "questions open" until the user deals with it. `by` is the member who said so in hand_over, or
   * 'user' when the user noticed it on the hand-over slip. The note is kept as the member or the user wrote it; the
   * quote is the passage at the start.
   */
  builtDifferently(linkId: string, note: string, by: string): string {
    const row = this.#row(linkId);
    const text = note.trim();
    if (text === '') throw unprocessable('empty_note', 'Say what was built differently.');
    // One open item per link and per who said it (c): a second "differs" on the same link (the link belongs to one
    // quest) updates the open item with the newer words instead of adding another. The member's item and the user's
    // own note stay apart, so neither overwrites the other's words.
    const open = this.#db.prepare("SELECT id FROM design_questions WHERE link_id = ? AND asked_by = ? AND kind = 'built_differently' AND state = 'open'").get(linkId, by) as { id: string } | undefined;
    if (open) {
      this.#db.prepare('UPDATE design_questions SET question = ? WHERE id = ?').run(text, open.id);
      return open.id;
    }
    const id = newId('dq');
    this.#db
      .prepare("INSERT INTO design_questions (id, project_id, chapter_id, round_id, kind, quote, question, answer_type, asked_by, state, created_at, link_id) VALUES (?, ?, ?, NULL, 'built_differently', ?, ?, 'free', ?, 'open', ?, ?)")
      .run(id, row['project_id'] as string, row['chapter_id'] as string, row['passage'] as string, text, by, this.#now(), linkId);
    return id;
  }

  /**
   * The line with the passage at the start and what is under its heading now, into the terminal of the member
   * holding the quest. Only for a link listed as changed since the start (changed, gone, or its chapter
   * deleted) whose quest is not accepted yet and is held by a member. Refused otherwise. One round of use, like
   * "tell the member why".
   */
  tellMember(linkId: string): void {
    const row = this.#row(linkId);
    const projectId = row['project_id'] as string;
    const view = this.#view(row);
    const quest = view.questId ? this.#questOrNull(view.questId) : null;
    // Checked again before sending: the quest must still be this project's.
    if (!quest || quest.projectId !== projectId || quest.acceptedAt !== null || !quest.holderMemberId) throw conflict('not_held_by_member', 'This link has no quest a member of this project is holding.');
    if (view.state === 'unchanged') throw conflict('passage_unchanged', 'The passage has not changed since the start.');
    const accepted = this.#store.accepted(projectId, view.chapterId);
    // Once per link, member and chapter version: 0 stands for "the chapter is deleted"; a restored chapter has a new
    // version, so it can be told again; after the quest passes to another member, the new holder can be told about
    // the same version once. A row told before the member was recorded (told_member_id empty) counts as told to
    // whoever holds it (refusing is the safe side).
    const version = accepted?.revision ?? 0;
    // told_member_id: a JSON list of the members told about told_revision (a quest that goes back to a member told
    // before is not told twice).
    const toldList = (() => {
      const kept = row['told_member_id'] as string | null | undefined;
      if (!kept) return null;
      try {
        const parsed = JSON.parse(kept) as unknown;
        return Array.isArray(parsed) ? (parsed as string[]) : [kept];
      } catch {
        return [kept];
      }
    })();
    const sameVersion = row['told_revision'] !== null && row['told_revision'] !== undefined && Number(row['told_revision']) === version;
    if (sameVersion && (toldList === null || toldList.includes(quest.holderMemberId))) throw conflict('already_sent', 'The member was already told about this version.');
    const toldNow = sameVersion && toldList ? [...toldList, quest.holderMemberId] : [quest.holderMemberId];
    const chapter = accepted ? parseChapter(accepted.text).title || accepted.file.replace(/\.md$/i, '') : (this.#store.deletedTitle(projectId, view.chapterId) ?? view.chapterId);
    const language = this.#deps.languageOf?.(quest.holderMemberId) ?? 'zh-TW';
    const sentence = view.state === 'changed' ? DOC_CHANGED.changed[language] : DOC_CHANGED.gone[language];
    this.#deps.notice?.(quest.holderMemberId, fill(sentence, { chapter, title: quest.title ?? view.questId ?? '', then: view.passage, now: view.now ?? '' }));
    this.#db.prepare('UPDATE design_links SET told_revision = ?, told_member_id = ? WHERE id = ?').run(version, JSON.stringify(toldNow), linkId);
  }

  /**
   * Closing a "built differently" item: "改好了" (doc_fixed) after the user fixed the doc, or "企劃書是對的，不用改"
   * (doc_is_right) with a reason. "請〈隊員〉把企劃書改成實際做法" starts a round on the chapter (the rounds route); the item
   * stays open until it is closed here.
   */
  closeBuiltDifferently(questionId: string, outcome: BuiltDifferentlyOutcome, reason?: string): void {
    const row = this.#db.prepare('SELECT kind, state FROM design_questions WHERE id = ?').get(questionId) as { kind: string; state: string } | undefined;
    if (!row || row.kind !== 'built_differently') throw notFound('question_not_found', 'No such question.');
    if (row.state === 'closed') throw conflict('question_closed', 'This question is closed.');
    const why = reason?.trim() ?? '';
    if (outcome === 'doc_is_right' && why === '') throw unprocessable('empty_reason', 'Give a reason the design doc is right.');
    this.#db.prepare("UPDATE design_questions SET state = 'closed', answer = ?, reason = ?, answered_at = ? WHERE id = ?").run(outcome, why || null, this.#now(), questionId);
  }
}

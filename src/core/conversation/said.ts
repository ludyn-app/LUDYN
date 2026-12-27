import path from 'node:path';
import { antigravityBriefMessage } from '../adapters/antigravity.ts';

// Who a message in a member's conversation is from. To the CLI all of them are the user's; LUDYN's own begin with a mark
// LUDYN put there (teamwork.ts, away.ts and the others that deliver), so they are told apart by it.

export interface Said {
  who: 'user' | 'ludyn' | 'quest' | 'brief';
  /** Without LUDYN's mark. */
  text: string;
  questId?: string;
  title?: string;
}

const BRIEF_HEAD = antigravityBriefMessage('').trim();
/** `[LUDYN quest qst_… "title" · assigned to you · from …]`, or the line that a quest is dropped (`[LUDYN 差事 qst_…「title」]`). */
const QUEST = /^\[LUDYN (?:quest|差事) (qst_[0-9a-z]+) ?(?:"([\s\S]*?)"|「([\s\S]*?)」)[^\n\]]*\][ \n]?([\s\S]*)$/;
const OURS = /^(?:\[LUDYN\]|（LUDYN）)\s*/;

export function whoSaid(text: string): Said {
  if (text.startsWith(BRIEF_HEAD)) return { who: 'brief', text: text.slice(BRIEF_HEAD.length).trim() };
  const quest = QUEST.exec(text);
  if (quest) return { who: 'quest', questId: quest[1]!, title: quest[2] ?? quest[3] ?? '', text: quest[4]!.trim() };
  if (OURS.test(text)) return { who: 'ludyn', text: text.replace(OURS, '') };
  return { who: 'user', text };
}

/** The pictures LUDYN put under the words, one path to a line (drafts.ts), taken out of them. */
export function picturesIn(text: string, folders: readonly string[]): { text: string; pictures: Array<{ name: string; path: string }> } {
  const ours = new Set(folders.map((folder) => folder.toLowerCase()));
  const lines = text.split('\n');
  const pictures: Array<{ name: string; path: string }> = [];
  while (lines.length > 0) {
    const last = lines.at(-1)!.trim();
    if (!/\.(?:png|jpe?g|webp|gif)$/i.test(last) || !ours.has(path.dirname(last).toLowerCase())) break;
    pictures.unshift({ name: path.basename(last), path: last });
    lines.pop();
  }
  return { text: lines.join('\n').trimEnd(), pictures };
}

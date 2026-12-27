import type { IntakeKind, IntakeTag } from '../../shared/intake.ts';
import { splitSentences, type Sentence } from './text.ts';

// The rules of the brain dump that work without AI. Both ways of splitting use the same points: what the side seat
// gets numbered is what these rules cut.

/**
 * Words that start a new point after a comma ("背包上限 30 格，且要能排序" is two points). "但" and the like are left
 * alone: "不做 PVP，但我想加競技場" is one thought.
 */
const JOINERS = ['而且', '並且', '另外', '還有', '然後', '且', '也'];
const JOINER = new RegExp(`^\\s*(${JOINERS.join('|')})`);

/** The text cut into points: sentences, and inside a sentence at a comma followed by one of the joining words. */
export function splitPoints(text: string): Sentence[] {
  const points: Sentence[] = [];
  for (const sentence of splitSentences(text)) {
    let start = sentence.start;
    for (let index = sentence.start; index < sentence.end; index++) {
      const character = text[index]!;
      if ((character === '，' || character === ',') && JOINER.test(text.slice(index + 1, sentence.end))) {
        let end = index + 1;
        // The comma stays with the point before it; spaces after it do not start the next one.
        while (start < end && /\s/.test(text[start]!)) start++;
        if (end > start) points.push({ start, end });
        start = end;
        while (start < sentence.end && /\s/.test(text[start]!)) start++;
      }
    }
    if (sentence.end > start) points.push({ start, end: sentence.end });
  }
  return points;
}

/** The kind sticker the rules put on a point (only a sticker). First that fits. */
export function kindOf(text: string): IntakeKind {
  const words = text.trim();
  if (/^(我發現|我有發現|我發覺|發現|目前)/.test(words) || /(壞了|錯誤|當掉|閃退|bug)/i.test(words)) return 'problem';
  if (/[?？]/.test(words)) return 'question';
  if (/(改成|改為|調整|換成)/.test(words)) return 'change';
  return 'request';
}

/** Units and target words that make a number a goal ("60 FPS", "3 秒內", "至少 10 關", "不超過 2 MB"). */
const UNITS = 'FPS|fps|ms|秒|分鐘|小時|天|關|格|個|次|%|％|MB|GB|KB|px|倍|人|張|隻|級';
const NUMBER_GOAL = new RegExp(`((至少|最多|不超過|不少於|低於|高於|達到|維持|控制在|上限|下限)\\s*)?\\d+(\\.\\d+)?\\s*(${UNITS})(\\s*(以內|以上|以下|內))?`, 'g');
/** "參考〇〇", "像〇〇一樣", "類似〇〇": the work is what follows, up to punctuation or a joining word. */
const REFERENCE = /(參考|參照|像|類似|仿照)\s*《?「?([^，。！？；,.!?;「」《》\s][^，。！？；,.!?;「」《》]{0,24}?)》?」?\s*(一樣|那樣|的感覺|的風格|那種)/;
const REFERENCE_PLAIN = /(參考|參照|仿照)\s*《?「?([^，。！？；,.!?;「」《》\s][^，。！？；,.!?;「」《》]{0,24})/;

/** The tags the rules find: a work to look at, and number goals (with the words that say it). */
export function tagsOf(text: string): IntakeTag[] {
  const tags: IntakeTag[] = [];
  const reference = REFERENCE.exec(text) ?? REFERENCE_PLAIN.exec(text);
  if (reference) tags.push({ kind: 'reference', text: reference[2]!.trim() });
  for (const match of text.matchAll(NUMBER_GOAL)) tags.push({ kind: 'number', text: match[0].trim() });
  return tags;
}

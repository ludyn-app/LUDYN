// Shared by core and the window: the fixed lines of the usage view and the effort words.

/** The context gauge changes at 80% (time to plan a new conversation) and 95% (act now). Fixed, no bell (the
    numbers). Only what is shown: when a member is reminded is carry-over.ts's. */
export const CONTEXT_WARN_PERCENT = 80;
export const CONTEXT_FULL_PERCENT = 95;

/** The quota bar changes at 80%; at 95% one line on 我的桌面, once per reset. */
export const QUOTA_WARN_PERCENT = 80;
export const QUOTA_NOTICE_PERCENT = 95;

export type EffortWord = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Each CLI's effort value as a word of its own, so two levels never read the same; null (ultra too): show the CLI's own spelling. */
export function effortWord(effort: string): EffortWord | null {
  if (effort === 'low') return 'low';
  if (effort === 'medium') return 'medium';
  if (effort === 'high') return 'high';
  if (effort === 'xhigh') return 'xhigh';
  if (effort === 'max') return 'max';
  return null;
}

export function level(percent: number, warn: number, full: number): 'ok' | 'warn' | 'full' {
  return percent >= full ? 'full' : percent >= warn ? 'warn' : 'ok';
}

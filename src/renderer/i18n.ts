import { useSyncExternalStore } from 'react';
import type { Language } from '../shared/api-types.ts';
import en from './locales/en.json';
import zhTW from './locales/zh-TW.json';
import { fill } from './fill.ts';

// Traditional Chinese is the source text; English mirrors it key for key
// (scripts/check-locales.mjs fails the test run when they drift apart).
export type MessageKey = keyof typeof zhTW;
export type Locale = Language;

const catalogs: Record<Locale, Partial<Record<MessageKey, string>>> = { 'zh-TW': zhTW, en };

/** Follow the system: Chinese systems get Traditional Chinese, every other language English. */
export function detectLocale(systemLanguage: string): Locale {
  return systemLanguage.toLowerCase().startsWith('zh') ? 'zh-TW' : 'en';
}

export const systemLocale: Locale = detectLocale(navigator.language);

let current: Locale = systemLocale;
const listeners = new Set<() => void>();
const warned = new Set<string>();

export const getLocale = (): Locale => current;

/** Switches the language at once; no restart. `choice` is the setting's value. */
export function applyLanguageSetting(choice: string): void {
  const next: Locale = choice === 'zh-TW' || choice === 'en' ? choice : systemLocale;
  if (next === current) return;
  current = next;
  document.documentElement.lang = next === 'zh-TW' ? 'zh-Hant-TW' : 'en';
  for (const listener of listeners) listener();
}

/** Re-renders the calling component when the language changes. Call it once, at the top. */
export function useLocale(): Locale {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getLocale,
  );
}

let own: Map<Locale, Set<string>> | null = null;
/** The text itself when it is LUDYN's own wording in the current language, and nothing otherwise (fix notes keep no one's words). */
export function ownWording(text: string): string {
  own ??= new Map((Object.keys(catalogs) as Locale[]).map((locale) => [locale, new Set(Object.values(catalogs[locale]))]));
  return own.get(current)!.has(text) ? text : '';
}

export function hasMessage(key: string): key is MessageKey {
  return key in zhTW;
}

export function t(key: MessageKey, values: Record<string, string | number> = {}): string {
  let text = catalogs[current][key];
  if (text === undefined) {
    // A key missing from the current language falls back to English.
    text = catalogs.en[key] ?? key;
    if (import.meta.env.DEV && !warned.has(`${current}:${key}`)) {
      warned.add(`${current}:${key}`);
      console.warn(`[i18n] "${key}" is missing in ${current}; showing English.`);
    }
  }
  return fill(text, values);
}

import { getLocale } from '../i18n.ts';

/** A language's name in the window's language; its code when there is none. */
export function languageName(code: string): string {
  try {
    return new Intl.DisplayNames([getLocale()], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

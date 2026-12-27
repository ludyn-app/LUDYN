import { nameUser, nameUserInJson } from '../shared/user-name.ts';
import { getLocale } from './i18n.ts';

// The user's name in what LUDYN wrote for members and the window shows (a quest's note, a refusal): put in as an answer
// or an event arrives, in the window's language.

let name = '';
export const setUserName = (value: string): void => {
  name = value;
};
/** The same for text the window writes into a file. */
export const nameUserIn = (text: string, language: 'zh-TW' | 'en'): string => nameUser(text, name, language);
export const withUserName = (json: string): string => nameUserInJson(json, name, getLocale() === 'en' ? 'en' : 'zh-TW');

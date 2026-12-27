// What members call the user (settings › 一般, "怎麼稱呼你"). Words LUDYN writes for members hold a mark where the name
// goes, never the name: it is put in at the moment they are sent, so a new name counts from the next message on and none
// is kept in the database. The marks are written so that nobody types them by chance: what the user or a member writes
// goes through the same places unchanged.

/** In the middle of a sentence, and at the start of an English one. */
export const USER = '⟦user⟧';
export const USER_AT_START = '⟦User⟧';
const MARK = /⟦([uU])ser⟧/g;

type Language = 'zh-TW' | 'en';
export const USER_NAME_LIMIT = 20;
const DEFAULT_NAME: Record<Language, string> = { 'zh-TW': '使用者', en: 'the user' };

/** The name itself; without one of the user's own, the default of the language. */
export const nameOrDefault = (name: string, language: Language): string => name.trim() || DEFAULT_NAME[language];

/** A name that may go into what members are told: one line, short, and nothing a prompt or a file could take for more than a name. */
export const isUserName = (value: string): boolean => value === value.trim() && [...value].length <= USER_NAME_LIMIT && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}`<>{}⟦⟧]/u.test(value);

/** The marks as the name. The default stands with a capital at the start of an English sentence; a name of the user's own is used as it is. */
export function nameUser(text: string, name: string, language: Language): string {
  if (!text.includes('⟦')) return text;
  const said = nameOrDefault(name, language);
  const atStart = name.trim() === '' && language === 'en' ? said[0]!.toUpperCase() + said.slice(1) : said;
  return text.replace(MARK, (_, first: string) => (first === 'U' ? atStart : said));
}

/** The same inside JSON text. */
export function nameUserInJson(json: string, name: string, language: Language): string {
  return json.includes('⟦') ? nameUser(json, JSON.stringify(name.trim()).slice(1, -1), language) : json;
}

// Fails when the language files disagree: different keys, different {placeholders},
// empty text, a key the renderer uses that does not exist, or a key or text that breaks
// the naming rule below. zh-TW is the source text; every other file must mirror it.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const localesDir = path.join(root, 'src/renderer/locales');
const SOURCE = 'zh-TW.json';

// A plural form ({count|# member|# members}) counts as its name.
const placeholders = (text) => [...text.matchAll(/\{(\w+)(?:\|[^|{}]*\|[^|{}]*)?\}/g)].map((match) => match[1]).sort();

// The first part of a key says what kind of text it is; the text has to fit that kind.
const KINDS = {
  do: 'a control that does something when pressed',
  name: 'what a thing is called: titles, field labels, choices',
  say: 'something LUDYN tells the user',
  ask: 'a question the user must answer before something happens',
  state: 'what state something is in right now',
  fail: 'why something did not work; the rest of the key is the API error code',
};
const ENDS_SENTENCE = /[。.！!]$/;

/** Problems with one key and its text under the naming rule. */
function ruleProblems(file, key, text) {
  const parts = key.split('.');
  const kind = parts[0];
  if (!(kind in KINDS)) return [`${file}: "${key}" must start with one of ${Object.keys(KINDS).join(', ')}.`];
  if (parts.length < 2 || parts.some((part) => part === '')) return [`${file}: "${key}" needs a subject after "${kind}.".`];
  const found = [];
  if (kind === 'fail' && !/^[a-z_]+$/.test(parts.slice(1).join('.'))) found.push(`${file}: "${key}" must be "fail." followed by an error code.`);
  if (kind === 'ask' && !/[？?]/.test(text)) found.push(`${file}: "${key}" is a question but has no question mark.`);
  if ((kind === 'do' || kind === 'name') && ENDS_SENTENCE.test(text.trim())) found.push(`${file}: "${key}" is a label and must not end like a sentence.`);
  // The part of the list that belongs to one project is shown under the project's name; the
  // interface has no word of its own for it.
  if (/房間|\brooms?\b/i.test(text) || /(^|[.])rooms?([.]|$)/i.test(key)) found.push(`${file}: "${key}" must not call anything a room.`);
  return found;
}

export function checkLocales() {
  const problems = [];
  const files = readdirSync(localesDir).filter((file) => file.endsWith('.json'));
  const catalogs = Object.fromEntries(
    files.map((file) => [file, JSON.parse(readFileSync(path.join(localesDir, file), 'utf8'))]),
  );
  const source = catalogs[SOURCE];
  if (!source) return { files, keyCount: 0, problems: [`${SOURCE} is missing.`] };
  if (files.length < 2) problems.push('Expected at least two language files.');

  for (const [file, catalog] of Object.entries(catalogs)) {
    for (const [key, text] of Object.entries(catalog)) {
      if (typeof text !== 'string' || text.trim() === '') problems.push(`${file}: "${key}" is empty.`);
      else problems.push(...ruleProblems(file, key, text));
    }
    if (file === SOURCE) continue;
    for (const key of Object.keys(source)) {
      if (!(key in catalog)) {
        problems.push(`${file}: missing "${key}".`);
      } else if (placeholders(source[key]).join() !== placeholders(String(catalog[key])).join()) {
        problems.push(`${file}: "${key}" has different {placeholders} than ${SOURCE}.`);
      }
    }
    for (const key of Object.keys(catalog)) {
      if (!(key in source)) problems.push(`${file}: "${key}" is not in ${SOURCE}.`);
    }
  }

  // Keys written literally in renderer code, e.g. t('do.project.add').
  const rendererDir = path.join(root, 'src/renderer');
  for (const file of readdirSync(rendererDir).filter((name) => /\.tsx?$/.test(name))) {
    const code = readFileSync(path.join(rendererDir, file), 'utf8');
    for (const match of code.matchAll(/\bt\(\s*'([^']+)'/g)) {
      if (!(match[1] in source)) problems.push(`${file}: uses unknown key "${match[1]}".`);
    }
  }

  // Every setting needs a label and a one-line explanation, a label for each of its
  // choices, and its placeholder when it declares one.
  const definitions = readFileSync(path.join(root, 'src/shared/settings.ts'), 'utf8');
  const blocks = [...definitions.matchAll(/^ {2}'([A-Za-z.]+)': \{([\s\S]*?)^ {2}\},/gm)];
  if (blocks.length === 0) problems.push('settings.ts: no setting definitions were found.');
  for (const [, key, body] of blocks) {
    const needed = [`name.setting.item.${key}`, `say.setting.item.${key}`];
    const choices = /choices: \[([^\]]*)\]/.exec(body);
    for (const choice of choices ? [...choices[1].matchAll(/'([^']+)'/g)] : []) {
      needed.push(`name.setting.choice.${key}.${choice[1]}`);
    }
    if (/placeholderKey: true/.test(body)) needed.push(`say.setting.placeholder.${key}`);
    for (const messageKey of needed) {
      if (!(messageKey in source)) problems.push(`settings.ts: "${key}" needs the text "${messageKey}".`);
    }
  }
  for (const tab of /SETTING_TABS = \[([^\]]*)\]/.exec(definitions)?.[1].matchAll(/'([^']+)'/g) ?? []) {
    if (!(`name.setting.tab.${tab[1]}` in source)) problems.push(`settings.ts: tab "${tab[1]}" needs "name.setting.tab.${tab[1]}".`);
  }

  return { files, keyCount: Object.keys(source).length, problems };
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const { files, keyCount, problems } = checkLocales();
  if (problems.length > 0) {
    console.error(`Language files are out of sync:\n- ${problems.join('\n- ')}`);
    process.exit(1);
  }
  console.log(`Language files agree: ${files.join(', ')} (${keyCount} keys each).`);
}

import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { checkSettingValue } from '../src/shared/settings.ts';
import { isUserName, nameUser, nameUserInJson, USER, USER_AT_START } from '../src/shared/user-name.ts';

// What members call the user: the name in LUDYN's words, what may be a name, and that nobody writes "boss" again.

const root = path.resolve(import.meta.dirname, '..');

test('the name stands where the mark is; the English default begins a sentence with a capital, a name of the user\'s own stays as it is', () => {
  const words = `${USER_AT_START} asks. Tell ${USER}: it is ${USER}'s.`;
  assert.equal(nameUser(words, '', 'en'), "The user asks. Tell the user: it is the user's.");
  assert.equal(nameUser(words, 'ming', 'en'), "ming asks. Tell ming: it is ming's.");
  assert.equal(nameUser(`${USER}決定了`, '', 'zh-TW'), '使用者決定了');
  assert.equal(nameUser(`${USER}決定了`, '小明', 'zh-TW'), '小明決定了');
  const own = '我是老闆 {user} the boss';
  assert.equal(nameUser(own, '小明', 'zh-TW'), own, 'what somebody wrote is not touched');
  assert.deepEqual(JSON.parse(nameUserInJson(JSON.stringify({ a: `${USER}！` }), 'A"B\\C', 'zh-TW')), { a: 'A"B\\C！' });
  assert.deepEqual(JSON.parse(nameUserInJson(JSON.stringify({ a: `${USER_AT_START}!` }), '', 'en')), { a: 'The user!' });
});

test('a name: at most 20 characters on one line, nothing that could be taken for more than a name', () => {
  for (const name of ['', '小明', 'Ana María', "O'Neil", '一二三四五六七八九十一二三四五六七八九十']) assert.ok(isUserName(name), name);
  for (const name of [' 小明', '小\n明', '小\r明', 'a\u2028b', '`rm`', '<b>', '{user}', '小\u200b明', '⟦user⟧', '一二三四五六七八九十一二三四五六七八九十一']) assert.ok(!isUserName(name), JSON.stringify(name));
  assert.equal(checkSettingValue('general.userName', '小明'), null);
  assert.notEqual(checkSettingValue('general.userName', 'a`b'), null);
});

// Left as they are: names in the code and values of the API (`boss`, "boss"), and what is looked for in the user's own
// words or belongs to a game.
const ALLOWED: Record<string, RegExp> = {
  'src/core/knowledge/shelf.ts': /^\s*\/.*\/[iu]*,?\s*$/,
  'src/core/teamwork/assign-advice.ts': /new Set\(\[/,
  'src/core/knowledge/probe-set.ts': /./,
  'src/renderer/restyle.tsx': /fight\|combat/,
};
test('nothing LUDYN says calls the user 老闆 or boss', () => {
  const found: string[] = [];
  for (const file of ['src/**/*.{ts,tsx,json}', 'assets/**/*.md', 'resources/**/*.{md,json,txt}'].flatMap((glob) => globSync(glob, { cwd: root })).map((one) => one.replaceAll('\\', '/'))) {
    if (file.startsWith('src/core/db/migrations/')) continue;
    let comment = false;
    readFileSync(path.join(root, file), 'utf8').split(/\r?\n/).forEach((line, index) => {
      let words = line;
      if (/\.tsx?$/.test(file)) {
        if (comment) {
          const end = words.indexOf('*/');
          if (end < 0) return;
          [words, comment] = [words.slice(end + 2), false];
        }
        words = words.replace(/\/\*.*?\*\//g, '');
        if (/^\s*\{?\/\*/.test(words)) return void (comment = true);
        words = words.replace(/(^|\s)\/\/ .*$/, '');
      }
      if (ALLOWED[file]?.test(line)) return;
      // In English only as it is said of a person: `boss` alone is a value or a name in the code.
      if (/老闆/.test(words) || /\b(?:[Tt]he|[Yy]our|[Mm]y|[Aa]n?|[Nn]ew) boss\b|\bboss's\b|\bboss\\'s\b|["'>]Boss\b(?!-)/.test(words.replace(/'boss'|"boss"/g, ''))) found.push(`${file}:${index + 1}: ${words.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(found, []);
});

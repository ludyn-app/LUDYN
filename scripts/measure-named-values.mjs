// Measures candidate words and settings for the "named value" rule of src/core/people/secrets.ts
// on tests/fixtures/named-value-samples.json.
//
//   node scripts/measure-named-values.mjs              per-word tables and every combined setting
//   node scripts/measure-named-values.mjs --missed     also list what each combined setting misses
//
// A candidate setting is:
//   position  "anywhere": the name contains the word; "suffix": the name ends with it (plural s allowed);
//             "part": it is the last part of the name: it ends the name and starts after the start,
//             _ - . or a lower-to-upper case change (DB_PASSWORD, apiKey; not Monkey, compass)
//   L         the shortest value
//   value     "alnum": the value has a letter or a digit; "mixed": it has both a letter and a digit
// A secret line counts as caught when the rule matches it; an ordinary line that matches is a
// false stop. Chinese words are not part of a name, so position does not apply to them.

import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const samples = JSON.parse(readFileSync(path.join(root, 'tests', 'fixtures', 'named-value-samples.json'), 'utf8'));

// English candidates, in alphabetical order. Each one is a word that a public, official document
// uses in the name of a setting key, environment variable, command-line option or API parameter
// that holds a secret; a word without such a source is not a candidate. [pattern, the name in
// the source, the source]
export const SOURCES = {
  'access key': ['access[_-]?key', 'AWS_SECRET_ACCESS_KEY', 'https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-envvars.html'],
  'api key': ['api[_-]?key', 'ANTHROPIC_API_KEY', 'https://code.claude.com/docs/en/env-vars'],
  auth: ['auth', '_auth (npmrc)', 'https://docs.npmjs.com/cli/v10/configuring-npm/npmrc'],
  credential: ['credential', 'GOOGLE_APPLICATION_CREDENTIALS', 'https://docs.cloud.google.com/docs/authentication/application-default-credentials'],
  key: ['key', 'SECRET_KEY (Django)', 'https://docs.djangoproject.com/en/6.1/ref/settings/'],
  pass: ['pass', '--pass <phrase> (curl)', 'https://curl.se/docs/manpage.html'],
  passphrase: ['passphrase', 'passphrase (Node.js tls options)', 'https://nodejs.org/api/tls.html'],
  passwd: ['passwd', "passwd='' (Python ftplib)", 'https://docs.python.org/3/library/ftplib.html'],
  password: ['password', 'PGPASSWORD', 'https://www.postgresql.org/docs/current/libpq-envars.html'],
  'private key': ['private[_-]?key', '"private_key" (service account key file)', 'https://docs.cloud.google.com/iam/docs/keys-create-delete'],
  pwd: ['pwd', 'PWD (ODBC connection string)', 'https://learn.microsoft.com/en-us/sql/connect/odbc/dsn-connection-string-attribute'],
  secret: ['secret', 'client_secret (OAuth 2.0)', 'https://datatracker.ietf.org/doc/html/rfc6749'],
  token: ['token', 'GITHUB_TOKEN', 'https://docs.github.com/en/actions/security-for-github-actions/security-guides/automatic-token-authentication'],
};
export const ENGLISH = Object.fromEntries(Object.entries(SOURCES).map(([word, [pattern]]) => [word, pattern]));
export const CHINESE = { 密碼: '密碼', 密鑰: '密鑰', 金鑰: '金鑰', 權杖: '權杖', 憑證: '憑證', 口令: '口令' };
const POSITIONS = ['anywhere', 'suffix', 'part'];
const LENGTHS = [4, 6, 8, 10, 12];
const VALUE = {
  alnum: '(?=\\S*[A-Za-z0-9])',
  mixed: '(?=\\S*[A-Za-z])(?=\\S*[0-9])',
};

/** A word pattern matching either case, letter by letter (the "part" rule has to be case-sensitive). */
const anyCase = (pattern) => pattern.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);

export function ruleFor(words, { position, length, value }) {
  const english = words.filter((word) => word in ENGLISH).map((word) => ENGLISH[word]);
  const chinese = words.filter((word) => word in CHINESE).map((word) => CHINESE[word]);
  const parts = [];
  if (english.length) {
    const separator = '\\s*(?:=|:)\\s*["\']?';
    if (position === 'part') {
      // The word starts a part of the name (after the start, _ - . or a lower-to-upper change) and ends the name.
      const start = '(?:(?<![A-Za-z0-9_.-])|(?<=[_.-])|(?<=[a-z0-9])(?=[A-Z]))';
      parts.push(`${start}(?:${english.map(anyCase).join('|')})[sS]?${separator}${VALUE[value]}\\S{${length},}`);
    } else {
      const tail = position === 'suffix' ? 's?' : '[A-Za-z0-9_.-]*';
      parts.push(`(?i:\\b[A-Za-z0-9_.-]*(?:${english.join('|')})${tail})${separator}${VALUE[value]}\\S{${length},}`);
    }
  }
  if (chinese.length) parts.push(`(?:${chinese.join('|')})\\s*(?:=|:|：|是|為)\\s*${VALUE[value]}\\S{${length},}`);
  return new RegExp(parts.join('|'));
}

const measure = (rule) => ({
  caught: samples.secret.filter((line) => rule.test(line)),
  stopped: samples.ordinary.filter((line) => rule.test(line)),
});

const words = [...Object.keys(ENGLISH), ...Object.keys(CHINESE)];
const settings = POSITIONS.flatMap((position) => Object.keys(VALUE).flatMap((value) => LENGTHS.map((length) => ({ position, value, length }))));
const label = (setting) => `${setting.position}/${setting.value}`;

console.log(`samples: ${samples.secret.length} secret lines, ${samples.ordinary.length} ordinary lines\n`);
console.log('English candidates and their sources:');
for (const [word, [, name, url]] of Object.entries(SOURCES)) console.log(`  ${word.padEnd(12)} ${name.padEnd(44)} ${url}`);
console.log('');
for (const position of POSITIONS) {
  for (const value of Object.keys(VALUE)) {
    console.log(`name: ${position}, value: ${value}   (caught/false stops)`);
    console.log(`  ${'word'.padEnd(12)} ${LENGTHS.map((length) => `L=${length}`.padEnd(7)).join('')}`);
    for (const word of words) {
      const cells = LENGTHS.map((length) => {
        const { caught, stopped } = measure(ruleFor([word], { position, value, length }));
        return `${caught.length}/${stopped.length}`.padEnd(7);
      });
      console.log(`  ${word.padEnd(12)} ${cells.join('')}`);
    }
    console.log('');
  }
}

console.log('Every setting, with only the words that stop nothing there and catch something:');
for (const setting of settings) {
  const clean = words.filter((word) => {
    const { caught, stopped } = measure(ruleFor([word], setting));
    return stopped.length === 0 && caught.length > 0;
  });
  const { caught, stopped } = measure(ruleFor(clean, setting));
  console.log(`  ${label(setting).padEnd(16)} L=${String(setting.length).padEnd(3)} ${caught.length}/${samples.secret.length} caught, ${stopped.length} false   words: ${clean.join(', ')}`);
  if (process.argv.includes('--missed')) for (const line of samples.secret.filter((secret) => !caught.includes(secret))) console.log(`        missed: ${line}`);
}

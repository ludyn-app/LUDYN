// Checks that a formal build has no development path to test keys. Scans everything that was built: main and core
// (dist/main), the preload (dist/preload) and the window's pages (dist/renderer). Finding any of these fails:
//   - the environment variables an unpackaged development run reads test keys and a fake server from;
//   - the test package's name (the update test package);
//   - the window's expression switch (src/renderer/HeadTest.tsx, its marker LUDYN_HEAD_TEST; 2026-12-13);
//   - the phone's stand-ins for tests: the fake mailbox (tests/fixtures/fake-mailbox.mjs, its marker
//     LUDYN_FAKE_MAILBOX), the fake phone (tests/fixtures/fake-phone.ts, LUDYN_FAKE_PHONE), and the variable a
//     development run will take a test mailbox's address from (LUDYN_TEST_MAILBOX);
//   - the variables a development run will take stand-ins from: for Tripo (LUDYN_TEST_TRIPO), the market's sources
//     (LUDYN_MARKET_FIXTURE), robots.txt (LUDYN_ROBOTS_FIXTURE) and the Unity CLI (LUDYN_UNITY_FIXTURE);
//   - the variables a development run takes the fix notes' service on this computer from (LUDYN_TEST_FEEDBACK_URL,
//     LUDYN_TEST_FEEDBACK_EVERY_MS), and the developer's key itself;
//   - the log of everything typed into the terminals (LUDYN_LOG_INPUT, its file input-log.txt; src/core/input-log.ts);
//   - a contact for market lookups: it is the user's own to fill in, so the setting's default must be empty;
//   - an address on this computer: http(s)://127.0.0.1 or localhost with a port written out (LUDYN's
//     own service is reached on a port chosen at run time, never written into the code).
//
//   node scripts/check-formal-build.mjs            after a formal compile (scripts/compile-formal.mjs runs it itself)

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { contactDefaults } from './lib/release-check.mjs';

const root = path.resolve(import.meta.dirname, '..');
// Any other LUDYN_ name in a formal build is one nobody looked at: it fails too. What each of these is for:
const KNOWN_NAMES = {
  LUDYN_FEEDBACK_KEY: 'the developer\'s own key for fetching fix notes, read once and taken out of the environment; without it there is no 收到的回報 (docs/api/feedback.md)',
  LUDYN_ANSWER_URL: 'given to a member\'s CLI by LUDYN, not read from the user\'s environment',
  LUDYN_ANSWER_TOKEN: 'given to a member\'s CLI by LUDYN',
  LUDYN_SIGNAL_URL: 'given to a member\'s CLI by LUDYN',
  LUDYN_SIGNAL_TOKEN: 'given to a member\'s CLI by LUDYN',
  LUDYN_TOOLS_URL: 'given to a member\'s CLI by LUDYN',
  LUDYN_TOOLS_TOKEN: 'given to a member\'s CLI by LUDYN',
  LUDYN_MEMBER_ID: 'given to a member\'s CLI by LUDYN',
  LUDYN_SESSION_ID: 'given to a member\'s CLI by LUDYN',
  LUDYN_USER_STATUSLINE: 'given to a member\'s CLI by LUDYN: the user\'s own status line command',
  LUDYN_KEYS: 'a name in the code (LUDYN\'s own keys), not from the environment',
  LUDYN_CITE: 'a name in the code (a citation\'s shape)',
  LUDYN_ONLY: 'a name in the code (two tools of the Unity line)',
  LUDYN_TEXT_LIMIT: 'a name in the code (the longest text to type in)',
  LUDYN_: 'the beginning of the names a member\'s CLI is never given from the user\'s environment',
};
const MARKERS = ['LUDYN_LOG_INPUT', 'input-log.txt', 'LUDYN_TEST_UPDATE', 'LUDYN_UPDATE_TEST', 'LUDYN_TEST_NO_SAFE_STORAGE', 'LUDYN_TEST_SAVE_DIR', 'LUDYN-UPDATE-TEST', 'LUDYN_HEAD_TEST', 'LUDYN_TEST_BROWSER_GATE_PORT', 'LUDYN_FAKE_MAILBOX', 'LUDYN_FAKE_PHONE', 'LUDYN_TEST_MAILBOX', 'LUDYN_TEST_TRIPO', 'LUDYN_MARKET_FIXTURE', 'LUDYN_ROBOTS_FIXTURE', 'LUDYN_PUBLIC_REPO_FIXTURE', 'LUDYN_UNITY_FIXTURE', 'LUDYN_TEST_FEEDBACK_URL', 'LUDYN_TEST_FEEDBACK_EVERY_MS', 'LUDYN_LOG_CLOSING', 'LUDYN_TEST_TOOLS', 'LUDYN_COUNT_INPUT', 'LUDYN_EMBED_MODEL_DIR'];
// The developer's key for fetching fix notes, when this computer has it: never printed, only said to be there.
const feedbackKey = process.env['LUDYN_FEEDBACK_KEY'] ?? '';
const LOCAL_ADDRESS = /https?:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}/;
const files = [];
const walk = (folder) => {
  for (const name of readdirSync(folder)) {
    const full = path.join(folder, name);
    if (statSync(full).isDirectory()) walk(full);
    else if (/\.(c?js|mjs|html|json)$/.test(name)) files.push(full);
  }
};
for (const folder of ['main', 'preload', 'renderer']) walk(path.join(root, 'dist', folder));
const found = [];
const names = new Set();
let contacts = 0;
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const where = path.relative(root, file);
  for (const name of new Set(text.match(/(?<!_)\bLUDYN_[A-Z0-9_]*/g))) {
    if (KNOWN_NAMES[name]) names.add(name);
    else if (!MARKERS.some((marker) => name.startsWith(marker))) found.push(`${where}: ${name}, which is not in KNOWN_NAMES (scripts/check-formal-build.mjs)`);
  }
  for (const marker of MARKERS) if (text.includes(marker)) found.push(`${where}: ${marker}`);
  if (feedbackKey !== '' && text.includes(feedbackKey)) found.push(`${where}: the developer's key for fetching fix notes`);
  for (const contact of contactDefaults(text)) {
    contacts += 1;
    if (contact !== '') found.push(`${where}: a contact for market lookups is built in (${contact})`);
  }
  const local = LOCAL_ADDRESS.exec(text);
  if (local) found.push(`${where}: ${local[0]}`);
}
// The setting must be seen, or a change in how it is compiled would pass unread.
if (contacts === 0) found.push('the setting market.contact was not found, so it is not known whether a contact is built in');
if (found.length > 0) {
  console.error(`Not a formal build: a development path to test keys, a contact or a local address is in it.\n  ${found.join('\n  ')}`);
  process.exit(1);
}
console.log(`LUDYN_ names in it, each known: ${[...names].sort().join(', ')}.`);
console.log(`Formal build check: no ${MARKERS.join(', ')}, no built-in contact for market lookups and no address on this computer in ${files.length} built files (dist/main, dist/preload, dist/renderer).`);

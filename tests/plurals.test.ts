import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fill } from '../src/renderer/fill.ts';

// English counts use singular and plural forms.
const root = path.resolve(import.meta.dirname, '..');
const en = JSON.parse(readFileSync(path.join(root, 'src/renderer/locales/en.json'), 'utf8')) as Record<string, string>;

// Placeholders that hold a number.
const NUMBERS = ['count', 'days', 'lessons', 'scraps', 'wiki', 'max', 'limit', 'used', 'done', 'total', 'shown', 'top', 'round', 'minutes', 'waiting'];
// Strings where a number is not followed by a noun of its own, so it needs no singular form: the word after
// it is "of", "in", "found", a unit's abbreviation ("min"), or the number stands alone. A new string with a
// bare number must either use the plural form or be added here on purpose.
const NO_NOUN = new Set([
  'say.work.parts', // {done} of {n} done (a big card's parts)
  'say.work.run.used', // 12 of {limit} minutes: the noun follows the limit
  'say.work.run.log.near', // the same
  'say.work.run.log.failed', // not passed, time 2
  'say.work.with.parts', // {done} of {n} parts done: the noun follows the whole, and a card with parts says so from 1 on
  'state.progress.onBoard', // {count} on the work board
  'do.fixNote.pickOpen', // All to do (3)
  'do.fixNote.copyCount', // Copy 3 for AI
  'name.progress.ofTotal', // 3 of {total} accepted (the progress page)
  'name.progress.done', // {done}/{total}
  'say.progress.chaptersWaiting', // 4 chapters; {waiting} ready with no quest yet
  'say.textexport.counts', // {done} done, {missing} missing, ...
  'say.textturnin.given', // {total|# line|# lines} at the start; now {done} done, ...
  'say.asset.trianglesOf', // "Triangles: {n} (at most {limit} asked for)"
  'fail.spend_limit_each', // "your limit of {limit} {unit}": an amount of money
  'fail.spend_limit_month',
  'say.project.count', // {count} in total
  'say.view.limit', // At most {count} on screen.
  'say.line.count', // {count} direct
  'say.fold.mapCount', // {count} picked to fold
  'say.fold.basket', // Fold basket: {count} picked to fold
  'say.fold.pickRange', // Pick {min} to {max} to fold together (the range follows FOLD_MIN, FOLD_MAX)
  'do.license.trial', // Start a {days}-day trial (a number before a hyphenated noun takes no plural)
  'do.intake.moreOptions', // {count} more (the brain dump's folded choices)
  'say.play.readThisTurnMore', // Read this turn: {sites} and {count} more
  'say.drawer.pile', // {count} dropped by {name}
  'say.deskpage.at', // {n} of {count}: which paper on the desk
  'say.hand.used', // {percent} used · {used} of {window} tokens: the unit follows the whole, which is never 1
  'say.deskpage.receipt', // {n} of {count}: a report on the desk
  'say.member.idleForDays', // idle {days} d
  'say.member.agoDays', // {days} d ago
  'say.team.count', // {count} of {limit}
  'say.team.objections', // Objections {count}
  'say.bench.results', // {count} found
  'do.bench.launch', // Start ({count})
  'say.bench.asideCount', // Set aside: {count}
  'say.shelf.doubts', // Doubts {count}
  'say.sysmap.change.remove', // {count} removed
  'say.tidy.state.ready', // {count} proposed; tick and apply
  'say.tidy.dropped', // LUDYN threw away {count} (kinds not asked for, ...)
  'do.tidy.applyChecked', // Apply the {count} ticked
  'name.graph.relations', // Relations ({count})
  'say.wobble.count', // Click here ({done}/{count})
  'say.wobble.result', // ... at most {max} px.
  'say.member.idleFor', // idle {minutes} min
  'say.copies.hits', // {at} of {count} (priority 8 search)
  'say.copies.usage', // {total} input (... {read} cache read ...): token counts, the unit is the column
  'say.member.ago', // {minutes} min ago
  'say.journal.worked', // {name} worked {minutes} min
  'say.quest.stamina', // Stamina: {used} of {limit|...}
  'say.graph.meaningOn', // each node's best {top} at similarity ...
  'say.graph.groupShown', // {shown} of {total}
  'say.lessonMap.perf', // drawn in {shown} ms ...
  'say.rt.running', // Under way: {round}
  'say.rt.endedEarly', // ..., in round {round}
  'say.probe.fullText', // Full text only: {hits}/{total} ({rate})
  'say.probe.hybrid', // Full text and meaning: {hits}/{total} ({rate})
  'say.terminal.inputDropped', // plural form; {count} not bare
  'fail.start_command_too_long', // (now {count})
  'say.usage.contextTotal', // ({used} / {window} tokens): the noun goes with the window, never 1
  // {minutes} min: the abbreviation is the same for one and many.
  'say.sheet.waitingTab',
  // A count in brackets after a list's heading (the Git page): no noun goes with it.
  'name.git.staged',
  'name.git.unstaged',
  'say.sheet.waited',
  'say.sheet.awaitingFor',
  // The one/other pairs chosen in code (TeamBoard's "ago"): each string is already the right form.
  'say.team.ago.minutes.one',
  'say.team.ago.minutes.other',
  'say.team.ago.hours.one',
  'say.team.ago.hours.other',
  'say.team.ago.days.one',
  'say.team.ago.days.other',
]);
const bare = new RegExp(`\\{(${NUMBERS.join('|')})\\}`);
// Not a /g regex kept around: test() and matchAll() on one carry lastIndex from one string to the next, so which strings
// got checked depended on the strings before them (it hid a broken say.usage.turnTokens check in one run).
const PLURAL_SOURCE = String.raw`\{(\w+)\|([^|{}]*)\|([^|{}]*)\}`;
const hasPlural = (text: string) => new RegExp(PLURAL_SOURCE).test(text);
const pluralsIn = (text: string) => [...text.matchAll(new RegExp(PLURAL_SOURCE, 'g'))];

test('every English number is either a singular/plural form or on the no-noun list', () => {
  const unchosen = Object.entries(en)
    .filter(([key, text]) => bare.test(text) && !NO_NOUN.has(key))
    .map(([key, text]) => `${key}: ${text}`);
  assert.deepEqual(unchosen, []);
});

test('no English string guesses with (s), (es) or (ies)', () => {
  const guessed = Object.entries(en)
    .filter(([, text]) => /\((s|es|ies)\)|\w\((s|es|ies)\)/.test(text))
    .map(([key, text]) => `${key}: ${text}`);
  assert.deepEqual(guessed, []);
});

test('with 1, a plural form reads in the singular; with 2, in the plural', () => {
  const forms = Object.entries(en).filter(([, text]) => hasPlural(text));
  assert.ok(forms.length >= 30, `only ${forms.length} strings use the plural form`);
  for (const [key, text] of forms) {
    const names = pluralsIn(text).map((match) => match[1]!);
    const values = (n: number) => Object.fromEntries([...NUMBERS, 'n', 'missing', 'outdated', 'unconfirmed', 'broken', ...names].map((name) => [name, n]));
    const one = fill(text, { name: 'Ann', language: 'English', project: 'Castle', cli: 'Codex', amount: '0.05', date: '11/24', text: 'Name', quest: 'Saving', claim: 'Save first', m: 1, title: 'Jump', chapter: 'Combat', when: 'today 14:20', milestone: 'Playable', code: 3, number: 4, ...values(1) });
    const two = fill(text, { name: 'Ann', language: 'English', project: 'Castle', cli: 'Codex', amount: '0.05', date: '11/24', text: 'Name', quest: 'Saving', claim: 'Save first', m: 1, title: 'Jump', chapter: 'Combat', when: 'today 14:20', milestone: 'Playable', code: 3, number: 4, ...values(2) });
    assert.notEqual(one, two, key);
    assert.doesNotMatch(one, /\{|\}/, `${key}: ${one}`);
    // "1 members", "1 times", "1 notes have": a 1 followed by a plural noun.
    assert.doesNotMatch(one, /\b1 [a-z-]+(s|ies)\b(?! of)/, `${key}: ${one}`);
    assert.match(two, /\b2\b/, `${key}: ${two}`);
  }
});

test('fill: the first part for 1, the second otherwise, # is the number', () => {
  assert.equal(fill('{count|# member|# members}', { count: 1 }), '1 member');
  assert.equal(fill('{count|# member|# members}', { count: 0 }), '0 members');
  assert.equal(fill('{count|# member|# members}', { count: 3 }), '3 members');
  assert.equal(fill('{count|once|# times}', { count: 1 }), 'once');
  assert.equal(fill('{name} has {count|# note|# notes}', { name: 'Ann', count: 2 }), 'Ann has 2 notes');
  assert.equal(fill('{count|# a|# b}', {}), '{count|# a|# b}');
});

test('the project ticket chooses "member" or "members" by the number', () => {
  assert.equal(en['name.ticket.member'], 'member');
  assert.equal(en['name.ticket.members'], 'members');
  const code = readFileSync(path.join(root, 'src/renderer/ProjectList.tsx'), 'utf8');
  assert.match(code, /memberCount === 1 \? 'name\.ticket\.member' : 'name\.ticket\.members'/);
});

test('what was written ends its own sentence: no second full stop after it', () => {
  assert.equal(fill('原因：「{why}」。', { why: '會撞到存檔。' }), '原因：「會撞到存檔。」');
  assert.equal(fill('原因：「{why}」。', { why: '會撞到存檔' }), '原因：「會撞到存檔」。');
  assert.equal(fill('He said “{why}”.', { why: 'It breaks.' }), 'He said “It breaks.”');
  assert.equal(fill('{why}。再看一次。', { why: '要改嗎？' }), '要改嗎？再看一次。');
  assert.equal(fill('{name}.txt', { name: 'a.' }), 'a..txt', 'a name with its ending is left as it is');
});

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { EDIT_REFUSAL, EDIT_REFUSAL_MORE, OPEN_REFUSAL, QUESTION_REFUSAL } from '../src/core/design/say.ts';

// Every code the core can refuse with has a sentence for the user in both languages (the common rule: no code, inner
// number or a program's own words on screen). The codes are read from the core's source. Where a code is worked out
// when it runs, the place is listed in WORKED_OUT with what it can give: a new such place fails this test until it is
// listed, so that no code goes by unseen.

const root = path.resolve(import.meta.dirname, '..');
const locale = (name: string) => JSON.parse(readFileSync(path.join(root, 'src/renderer/locales', `${name}.json`), 'utf8')) as Record<string, string>;
const each = (before: string, ...ends: string[]) => ends.map((end) => before + end);
const design = [EDIT_REFUSAL, EDIT_REFUSAL_MORE, OPEN_REFUSAL, QUESTION_REFUSAL].flatMap((words) => Object.keys(words));

/** Codes that go through a variable and are written elsewhere in the source as they are: nothing more to list. */
const PASSED_ON: string[] = [];
const WORKED_OUT: Record<string, string[]> = {
  'art/art.ts `paste_${refusal.why}`': each('paste_', 'too_big', 'too_wide', 'too_many_pixels', 'format', 'unreadable'),
  'design/docs.ts problem': ['conflict_markers', 'invalid_text'],
  'design/redrafts.ts code': design,
  'design/redrafts.ts applied.code': design,
  'design/redrafts.ts unsourced.code': design,
  'design/redrafts.ts problem': ['not_reopenable', 'chapter_not_found', 'chapter_changed_since', 'another_redraft_waiting'],
  'design/rounds.ts code': design,
  'errors.ts code': PASSED_ON,
  'knowledge/lessons-from-work.ts `invalid_${name}`': each('invalid_', 'findings', 'estimates'),
  'knowledge/studio.ts refused.code': ['lesson_not_found', 'style_reference', 'read_sites', 'not_confirmed', 'engine_unknown', 'already_in_studio'],
  'market/tools.ts error.code': PASSED_ON,
  'members/member-store.ts invalidCode(field)': each('invalid_', 'name', 'model', 'effort', 'extra_instructions'),
  'own-tools/own-tools.ts refused.reason': PASSED_ON,
  'play/tools.ts code': each('play_', 'pass_refused', 'sensitive_refused', 'tab_not_found'),
  'play/tools.ts error.code': PASSED_ON,
  'proofs/tools.ts error.code': PASSED_ON,
  'roles/role-store.ts invalidCode(field)': each('invalid_', 'name', 'specialty', 'instructions', 'personality', 'scope', 'delivery', 'member_name', 'ludyn_use'),
  'sent-copies/sent-copies.ts `copy_${block.code}`': each('copy_', 'sends_elsewhere', 'telemetry_off', 'project_otel'),
  'service/costs.ts problem.why': ['spend_limit_unset', 'spend_limit_each', 'spend_limit_month'],
  'service/service.ts `picture_${checked.problem}`': each('picture_', 'outside', 'secret', 'missing', 'not_picture', 'too_big'),
  'service/service.ts `service_${presented.problem}`': each('service_', 'fault', 'empty', 'picture', 'no_estimate'),
  "service/tripo-jobs.ts `tripo_${error instanceof TripoRefused ? error.why : 'answer'}`": each('tripo_', 'key', 'no_key', 'balance', 'busy', 'content', 'picture', 'request', 'not_found', 'expired', 'offline', 'server', 'answer'),
  'simulation/numbers.ts code': ['invalid_runs', 'invalid_seed'],
  'triage/triage.ts `assistant_${ready.why}`': each('assistant_', 'no_assistant', 'not_running', 'no_tools'),
  'version-control/quest-branches.ts code': PASSED_ON,
};

function readCodes(): { codes: Map<string, string>; workedOut: Map<string, string> } {
  const codes = new Map<string, string>();
  const workedOut = new Map<string, string>();
  const core = path.join(root, 'src/core');
  const walk = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(folder, entry.name)) : entry.name.endsWith('.ts') ? [path.join(folder, entry.name)] : []));
  for (const file of walk(core)) {
    const source = readFileSync(file, 'utf8');
    const name = path.relative(core, file).replaceAll('\\', '/');
    for (const match of source.matchAll(/\b(?:badRequest|notFound|conflict|unprocessable)\(\s*([^,]+?),|new ApiError\(\s*[^,]+,\s*([^,]+?),/g)) {
      const given = (match[1] ?? match[2] ?? '').trim();
      if (/\bstring\b/.test(given)) continue; // the helpers' own declarations
      const at = `${name}:${source.slice(0, match.index).split('\n').length}`;
      // A code as it is, or a choice between codes as they are.
      const plain = /^'([a-z][a-z0-9_]*)'$/.exec(given);
      const choice = /\? ?'([a-z][a-z0-9_]*)' : '([a-z][a-z0-9_]*)'$/.exec(given);
      if (plain) codes.set(plain[1]!, at);
      else if (choice) for (const code of [choice[1]!, choice[2]!]) codes.set(code, at);
      else workedOut.set(`${name} ${given}`, at);
    }
  }
  return { codes, workedOut };
}

test('every code the core refuses with has a sentence in both languages', () => {
  const { codes, workedOut } = readCodes();
  assert.ok(codes.size > 700, `the source was read: ${codes.size} codes`);
  assert.deepEqual([...workedOut].filter(([place]) => !(place in WORKED_OUT)).map(([place, at]) => `${at} ${place}`), [], 'a code worked out when it runs: list what it can be in WORKED_OUT');
  assert.deepEqual(Object.keys(WORKED_OUT).filter((place) => !workedOut.has(place)), [], 'listed, but no longer in the source');
  const all = new Set([...codes.keys(), ...Object.values(WORKED_OUT).flat()]);
  for (const language of ['zh-TW', 'en']) {
    const words = locale(language);
    assert.deepEqual([...all].filter((code) => !words[`fail.${code}`]).map((code) => `${code} (${codes.get(code) ?? 'worked out'})`), [], `without a sentence in ${language}`);
  }
});

test('no sentence shows a code: none has an underscore word or the bare code in it', () => {
  for (const language of ['zh-TW', 'en']) {
    const shown = Object.entries(locale(language)).filter(([key, words]) => key.startsWith('fail.') && /\b[a-z]+_[a-z_]+\b/.test(words.replace(/\{[^}]*\}/g, '')));
    assert.deepEqual(shown.map(([key, words]) => `${key}: ${words}`), [], language);
  }
});

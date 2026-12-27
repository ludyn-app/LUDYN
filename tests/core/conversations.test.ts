import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { antigravityBriefMessage } from '../../src/core/adapters/antigravity.ts';
import { COVER, coverKeys } from '../../src/core/conversation/cover.ts';
import { Conversations } from '../../src/core/conversation/conversations.ts';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { SessionStore } from '../../src/core/sessions/session-store.ts';
import { Worksheet } from '../../src/core/worksheet/worksheet.ts';
import type { CliId, SessionUsage } from '../../src/shared/api-types.ts';
import { fitToTotal, type TalkEntry } from '../../src/shared/conversation.ts';

// The conversation and on-hand pages' reading, with made-up records of the three CLIs in a temporary home folder. The
// shapes are the measured ones; Codex's calls and Claude Code's compaction are from their source and documentation, not
// from a record LUDYN saw.

let dir: string;
let db: ReturnType<typeof openDatabase>;
let store: SessionStore;
let sheet: Worksheet;
let talk: Conversations;
let running: string[];
let usage: SessionUsage | null;
let published: string[];
const members = new Map<string, { cli: CliId; folder: string }>();

const T0 = Date.parse('2026-12-19T02:00:00.000Z');
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
/** agy writes whole seconds. */
const whole = (s: number) => iso(s).replace('.000Z', 'Z');
const key = `sk-ant-${'api03'}-${'Zx9Qw7Er5Ty3Ui1Op8As6Df4Gh2Jk0Lz'}`;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-talk-'));
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  db.exec('PRAGMA foreign_keys = OFF');
  const events = new EventHub();
  published = [];
  const publish = events.publish.bind(events);
  events.publish = ((...args: Parameters<typeof publish>) => {
    published.push(`${args[0]} ${args[1]}`);
    publish(...args);
  }) as typeof events.publish;
  store = new SessionStore(db);
  sheet = new Worksheet(db, events);
  running = [];
  usage = null;
  members.clear();
  const env = { USERPROFILE: dir, CLAUDE_CONFIG_DIR: path.join(dir, '.claude'), CODEX_HOME: path.join(dir, '.codex') };
  talk = new Conversations({ env, store, worksheet: sheet, events, member: (id) => members.get(id), handoffDir: (id) => path.join(dir, 'handoff', id), pictureFolders: (id) => [path.join(members.get(id)!.folder!, 'message-pictures')], usage: () => usage, running: () => running });
});
afterEach(() => {
  talk.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const project = () => path.join(dir, 'my game');
function session(id: string, member: string, cli: CliId, conversation: string | null, at = 0, mode: 'fresh' | 'resume' = 'fresh'): void {
  members.set(member, { cli, folder: project() });
  const sequence = store.listOf(member).length;
  store.insert({ id, member_id: member, state: 'running', launch_mode: mode, conversation_id: conversation, columns: 80, rows: 24, exit_code: null, started_at: iso(at), ended_at: null, brief_digest: '', brief_stale: 0 });
  assert.equal(store.listOf(member).length, sequence + 1);
}
function turn(id: string, sessionId: string, member: string, from: number, to: number | null, prompt = '', report = ''): void {
  db.prepare('INSERT INTO sheet_turns (id, session_id, member_id, cli, started_at, ended_at, prompt, report) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, sessionId, member, members.get(member)!.cli, iso(from), to === null ? null : iso(to), prompt, report);
}
function item(id: string, turnId: string, member: string, at: number, kind: string, data: object, state = 'done'): void {
  db.prepare('INSERT INTO sheet_items (id, turn_id, member_id, kind, state, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, turnId, member, kind, state, JSON.stringify({ source: 'hook', ...data }), iso(at));
}
const write = (file: string, lines: object[]): string => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
  return file;
};

// ---- records ------------------------------------------------------------------------------------------------------------

const claudeFile = (id: string) => path.join(dir, '.claude', 'projects', project().replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`);
let n = 0;
const claude = {
  prompt: (at: number, content: unknown, more = {}) => ({ type: 'user', uuid: `u${++n}`, parentUuid: null, timestamp: iso(at), isSidechain: false, message: { role: 'user', content }, ...more }),
  said: (at: number, ...content: object[]) => ({ type: 'assistant', uuid: `u${++n}`, parentUuid: null, timestamp: iso(at), isSidechain: false, message: { role: 'assistant', content } }),
  text: (text: string) => ({ type: 'text', text }),
  call: (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input }),
  result: (at: number, id: string, content: unknown, more = {}) => ({ type: 'user', uuid: `u${++n}`, parentUuid: null, timestamp: iso(at), isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...more }] } }),
};
const agyFile = (id: string) => path.join(dir, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
const agy = {
  user: (at: number, text: string, more = {}) => ({ step_index: ++n, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: whole(at), content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nx\n</ADDITIONAL_METADATA>`, ...more }),
  said: (at: number, content: string, ...calls: Array<[string, Record<string, unknown>]>) => ({ step_index: ++n, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: whole(at), content, thinking: 'nobody sees this', tool_calls: calls.map(([name, args]) => ({ name, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, JSON.stringify(v)])) })) }),
  got: (at: number, content: string, more = {}) => ({ step_index: ++n, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: whole(at), content: `Created At: ${whole(at)}\nCompleted At: ${whole(at)}\n${content}`, ...more }),
};
const codexFile = (id: string) => {
  const day = new Date();
  return path.join(dir, '.codex', 'sessions', String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'), `rollout-2026-12-19T10-00-00-${id}.jsonl`);
};
const codex = (at: number, payload: object) => ({ timestamp: iso(at), type: 'response_item', payload });

const short = (entries: TalkEntry[]) =>
  entries.map((one) => (one.kind === 'said' ? `${one.who}: ${one.text}` : one.kind === 'did' ? `did ${one.steps}/${one.changed}/${one.failed}` : one.kind === 'quest' ? `quest ${one.questId} ${one.title}: ${one.about}` : one.kind === 'ruling' ? `ruling ${one.item.id}` : one.kind === 'brief' ? `brief ${one.text}` : one.kind));

// ---- the three CLIs ---------------------------------------------------------------------------------------------------------

describe('Claude Code: the hooks\' steps and the record\'s words', () => {
  beforeEach(() => {
    session('ses_1', 'mbr_c', 'claude-code', 'conv-c');
    mkdirSync(path.join(dir, 'handoff', 'mbr_c'), { recursive: true });
    writeFileSync(path.join(dir, 'handoff', 'mbr_c', 'instructions.md'), '你是程式隊員。');
    turn('trn_1', 'ses_1', 'mbr_c', 10, 60, '看一下存檔', '改好了。');
    item('itm_1', 'trn_1', 'mbr_c', 21, 'step', { tool: 'Read', summary: 'src/save.ts' });
    item('itm_2', 'trn_1', 'mbr_c', 31, 'change', { tool: 'Edit', path: 'src/save.ts' });
    item('itm_3', 'trn_1', 'mbr_c', 41, 'command', { tool: 'Bash', command: 'npm test', failed: true, tail: 'x' });
    item('itm_4', 'trn_1', 'mbr_c', 45, 'question', { tool: 'AskUserQuestion' }, 'answered');
  });
  const record = () => [
    { type: 'attachment', uuid: 'a', parentUuid: null, timestamp: iso(9), attachment: { type: 'instructions', files: [{ path: 'C:\\game\\CLAUDE.md', content: '# 規矩\n用繁體中文。' }] } },
    claude.prompt(10, '看一下存檔'),
    claude.said(20, { type: 'thinking', thinking: 'secret thoughts' }, claude.text('先讀檔案。'), claude.call('t1', 'Read', { file_path: 'src/save.ts' })),
    claude.result(21, 't1', '1\tlet a = 1;'),
    claude.said(30, claude.text('看到了，來改。'), claude.call('t2', 'Edit', { file_path: 'src/save.ts', old_string: 'a', new_string: 'b' })),
    claude.result(31, 't2', 'ok'),
    claude.said(40, claude.call('t3', 'Bash', { command: 'npm test' })),
    claude.result(41, 't3', 'boom', { is_error: true }),
    claude.said(59, claude.text('改好了。')),
  ];

  test('every sentence in its place between the steps; the steps add up to the round\'s own', async () => {
    write(claudeFile('conv-c'), record());
    const view = await talk.conversation('mbr_c');
    assert.equal(view.source, 'read');
    assert.deepEqual(short(view.entries), ['brief 你是程式隊員。', 'user: 看一下存檔', 'member: 先讀檔案。', 'did 1/0/0', 'member: 看到了，來改。', 'did 2/1/1', 'ruling itm_4', 'member: 改好了。']);
    const [round] = await talk.sheet('mbr_c');
    const steps = round!.items.filter((one) => ['command', 'change', 'step'].includes(one.kind));
    const did = view.entries.filter((one) => one.kind === 'did');
    assert.equal(did.reduce((sum, one) => sum + one.steps, 0), steps.length);
    assert.equal(did.reduce((sum, one) => sum + one.failed, 0), steps.filter((one) => one.failed).length);
    assert.ok(view.entries.every((one) => one.turnId === round!.id && one.round === round!.number));
    assert.ok(!JSON.stringify(view).includes('secret thoughts'));
  });

  test('a record that is behind: the hook\'s last words are there once, not twice', async () => {
    write(claudeFile('conv-c'), record().slice(0, -1));
    assert.equal(short((await talk.conversation('mbr_c')).entries).filter((one) => one === 'member: 改好了。').length, 1);
    appendFileSync(claudeFile('conv-c'), `${JSON.stringify(claude.said(59, claude.text('改好了。')))}\n`);
    assert.equal(short((await talk.conversation('mbr_c')).entries).filter((one) => one === 'member: 改好了。').length, 1);
  });

  test('the record gone: what the hooks told is still there, and nothing else', async () => {
    const view = await talk.conversation('mbr_c');
    assert.deepEqual([view.source, short(view.entries)], ['read', ['brief 你是程式隊員。', 'user: 看一下存檔', 'did 3/1/1', 'ruling itm_4', 'member: 改好了。']]);
    assert.equal((await talk.onHand('mbr_c')).unread, 'terminal');
  });

  test('a command of its own, a meta line and a helper\'s talk are not the user\'s words', async () => {
    write(claudeFile('conv-c'), [...record(), claude.prompt(70, '<command-name>/model</command-name>'), claude.prompt(71, 'Caveat', { isMeta: true }), claude.prompt(72, 'helper', { isSidechain: true }), claude.prompt(73, '[Request interrupted by user]')]);
    assert.equal((await talk.sheet('mbr_c')).length, 1);
  });

  test('compacted: what was before it is gone, its summary is on hand; without a summary that is said', async () => {
    const before = record();
    write(claudeFile('conv-c'), [...before, { type: 'system', subtype: 'compact_boundary', uuid: 'b', parentUuid: null, timestamp: iso(80) }, claude.prompt(81, '之前在改存檔。', { isCompactSummary: true }), claude.prompt(90, '繼續')]);
    const view = await talk.onHand('mbr_c');
    assert.equal(view.summaryUnread, false);
    assert.deepEqual(view.items.filter((one) => !one.gone).map((one) => one.kind), ['brief', 'summary', 'mine']);
    write(claudeFile('conv-c'), [...before, { type: 'system', subtype: 'compact_boundary', uuid: 'b', parentUuid: null, timestamp: iso(80) }, claude.prompt(90, '繼續')]);
    assert.equal((await talk.onHand('mbr_c')).summaryUnread, true);
  });

  test('went back and took another way: still in the conversation, no longer on hand', async () => {
    const [, first, ...rest] = record();
    const line = first as { uuid: string };
    const other = claude.prompt(100, '走這條不要了', { parentUuid: (rest.at(-1) as { uuid: string }).uuid });
    write(claudeFile('conv-c'), [first!, ...rest, other, claude.prompt(110, '改走這條', { parentUuid: line.uuid })]);
    assert.ok(short((await talk.conversation('mbr_c')).entries).includes('user: 走這條不要了'));
    const names = (await talk.onHand('mbr_c')).items.map((one) => one.name);
    assert.ok(names.includes('改走這條') && !names.includes('走這條不要了'));
  });

  test('on hand: in the order put in, each with its kind, its place and its text', async () => {
    write(claudeFile('conv-c'), record());
    usage = { context: { usedPercent: 10, usedTokens: 20_000, windowTokens: 200_000, parts: null } } as unknown as SessionUsage;
    const view = await talk.onHand('mbr_c');
    assert.deepEqual(view.items.map((one) => [one.kind, one.name]), [
      ['brief', '你是程式隊員。'],
      ['file', 'C:\\game\\CLAUDE.md'],
      ['mine', '看一下存檔'],
      ['member', '先讀檔案。'],
      ['file', 'src/save.ts'],
      ['member', '看到了，來改。'],
      ['tool', 'src/save.ts'],
      ['output', 'npm test'],
      ['member', '改好了。'],
    ]);
    const { sizes, unseen } = fitToTotal(view.items, view.usedTokens);
    assert.equal([...sizes.values()].reduce((a, b) => a + b, 0) + unseen!, 20_000);
    const entries = new Set((await talk.conversation('mbr_c')).entries.map((one) => one.id));
    for (const one of view.items) if (one.entryId !== null) assert.ok(entries.has(one.entryId), one.entryId);
    assert.equal(await talk.onHandText('mbr_c', view.items[4]!.id), '1\tlet a = 1;');
    assert.equal(await talk.onHandText('mbr_c', view.items[7]!.id), '$ npm test\nboom');
    assert.deepEqual(await talk.onHandSearch('mbr_c', 'BOOM'), [view.items[7]!.id]);
    assert.equal(await talk.onHandText('mbr_c', 'nothing'), undefined);
  });
});

describe('agy: everything from its record', () => {
  const lines = () => [
    agy.user(5, antigravityBriefMessage('你是美術隊員。')),
    agy.said(8, '收到。'),
    agy.user(20, '[LUDYN quest qst_abc123 "換圖示" · assigned to you · from boss]\n改成圓角'),
    agy.said(22, '先看檔案。', ['read_file', { Path: 'C:\\game\\icon.svg' }], ['run_command', { CommandLine: 'node check.mjs', toolSummary: 'Check' }]),
    agy.got(23, '<svg/>'),
    agy.got(24, 'bad', { exit_code: 1 }),
    agy.said(26, '', ['edit_file', { Path: 'C:\\game\\icon.svg', Target: 'a', Replacement: 'b' }]),
    agy.got(27, 'done'),
    agy.said(30, '換好了。'),
  ];
  beforeEach(() => {
    session('ses_a', 'mbr_a', 'antigravity', 'conv-a');
    turn('trn_0', 'ses_a', 'mbr_a', 6, 9);
    turn('trn_1', 'ses_a', 'mbr_a', 21, 31);
  });

  test('the quest as a card, the brief folded, the file it changed on the work page', async () => {
    write(agyFile('conv-a'), lines());
    assert.deepEqual(short((await talk.conversation('mbr_a')).entries), ['brief 你是美術隊員。', 'member: 收到。', 'quest qst_abc123 換圖示: 改成圓角', 'member: 先看檔案。', 'did 3/1/1', 'member: 換好了。']);
    const [first, second] = await talk.sheet('mbr_a');
    assert.deepEqual([first!.id, first!.brief, first!.unread], ['trn_0', true, undefined]);
    assert.deepEqual(second!.items.map((one) => [one.kind, one.path ?? one.command ?? one.summary, one.failed ?? false]), [['step', 'C:\\game\\icon.svg', false], ['command', 'node check.mjs', true], ['change', 'C:\\game\\icon.svg', false]]);
    assert.equal(second!.report, '換好了。');
    assert.equal(second!.unread, undefined);
  });

  test('a broken line, a missing field, no file: each time only the terminal, and the round says it is unread', async () => {
    const good = lines();
    for (const [what, make] of [
      ['a broken line', () => writeFileSync(write(agyFile('conv-a'), good), `{"step_index": 1, "sour\n${good.map((one) => JSON.stringify(one)).join('\n')}\n`)],
      ['a missing field', () => write(agyFile('conv-a'), good.map(({ type: _, ...rest }: Record<string, unknown>) => rest))],
      ['no file', () => rmSync(agyFile('conv-a'))],
    ] as const) {
      make();
      const view = await talk.conversation('mbr_a');
      assert.deepEqual([view.source, view.entries], ['terminal', []], what);
      assert.equal((await talk.onHand('mbr_a')).unread, 'terminal', what);
      assert.ok((await talk.sheet('mbr_a')).every((one) => one.unread === true && one.items.length === 0), what);
    }
    // Put right again, it is read again.
    write(agyFile('conv-a'), good);
    assert.equal((await talk.conversation('mbr_a')).source, 'read');
  });

  test('a message it kept only part of is marked; a line still being written waits for its end', async () => {
    write(agyFile('conv-a'), [...lines(), agy.user(50, '很長的話', { truncated_fields: ['content'] })]);
    appendFileSync(agyFile('conv-a'), JSON.stringify(agy.said(52, '還沒寫完')));
    const entries = (await talk.conversation('mbr_a')).entries;
    const last = entries.at(-1)!;
    assert.ok(last.kind === 'said' && last.cut === true && last.text === '很長的話');
    appendFileSync(agyFile('conv-a'), '\n');
    assert.equal(short((await talk.conversation('mbr_a')).entries).at(-1), 'member: 還沒寫完');
  });

  test('two agy members of one project see only their own; the folder is never searched', async () => {
    session('ses_b', 'mbr_b', 'antigravity', 'conv-b');
    session('ses_n', 'mbr_n', 'antigravity', null);
    write(agyFile('conv-a'), lines());
    write(agyFile('conv-b'), [agy.user(20, '我是另一個'), agy.said(21, '好')]);
    assert.deepEqual(short((await talk.conversation('mbr_b')).entries), ['user: 我是另一個', 'member: 好']);
    assert.ok(!JSON.stringify(await talk.conversation('mbr_a')).includes('我是另一個'));
    assert.deepEqual((await talk.conversation('mbr_n')).entries, []);
    assert.equal((await talk.onHand('mbr_n')).unread, 'not-started');
    for (const bad of ['..', '../conv-a', 'conv-a/..', '']) {
      session(`ses_${bad}`, `mbr_${bad}`, 'antigravity', bad);
      assert.deepEqual((await talk.conversation(`mbr_${bad}`)).entries, [], bad);
    }
  });

  test('a running member\'s record grows: the window is told', async () => {
    const file = write(agyFile('conv-a'), lines());
    running = ['mbr_a'];
    talk.look();
    talk.look();
    assert.deepEqual(published, []);
    appendFileSync(file, `${JSON.stringify(agy.said(60, '又說一句'))}\n`);
    talk.look();
    assert.deepEqual(published, ['sheet.changed mbr_a']);
  });
});

describe('Codex: its record, with and without LUDYN\'s hooks', () => {
  const lines = () => [
    { timestamp: iso(0), type: 'session_meta', payload: { id: 'conv-x' } },
    codex(1, { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'rules' }] }),
    codex(2, { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n<cwd>C:\\game</cwd>\n</environment_context>' }] }),
    codex(10, { type: 'message', role: 'user', content: [{ type: 'input_text', text: '改一下' }] }),
    codex(12, { type: 'reasoning', summary: [], encrypted_content: 'x' }),
    codex(13, { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: '先看看。' }] }),
    codex(14, { type: 'function_call', name: 'shell_command', arguments: JSON.stringify({ command: 'npm test' }), call_id: 'c1' }),
    codex(15, { type: 'function_call_output', call_id: 'c1', output: 'Exit code: 1\nWall time: 1 seconds\nOutput:\nboom' }),
    codex(16, { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-a\n+b\n+c\n*** Add File: src/b.ts\n+x\n*** End Patch', call_id: 'c2' }),
    codex(17, { type: 'custom_tool_call_output', call_id: 'c2', output: 'Success' }),
    codex(20, { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: '好了。' }] }),
    { timestamp: iso(21), type: 'event_msg', payload: { type: 'task_complete' } },
  ];
  beforeEach(() => session('ses_x', 'mbr_x', 'codex', 'conv-x'));

  test('without hooks: its steps, the files of a patch with their lines, the failed command', async () => {
    turn('trn_1', 'ses_x', 'mbr_x', 21, 21, '', '好了。');
    write(codexFile('conv-x'), lines());
    assert.deepEqual(short((await talk.conversation('mbr_x')).entries), ['user: 改一下', 'member: 先看看。', 'did 3/2/1', 'member: 好了。']);
    const rounds = await talk.sheet('mbr_x');
    assert.equal(rounds.length, 1, 'the round LUDYN saw and the one in the record are one');
    assert.deepEqual(rounds[0]!.items.map((one) => [one.kind, one.path ?? one.command, one.added ?? null, one.removed ?? null]), [['command', 'npm test', null, null], ['change', 'src/a.ts', 2, 1], ['change', 'src/b.ts', 1, 0]]);
  });

  test('with hooks: what they told counts, not the record\'s steps again', async () => {
    turn('trn_1', 'ses_x', 'mbr_x', 10, 21, '改一下', '好了。');
    item('itm_1', 'trn_1', 'mbr_x', 15, 'command', { tool: 'Bash', command: 'npm test' });
    write(codexFile('conv-x'), lines());
    assert.equal((await talk.sheet('mbr_x'))[0]!.items.length, 1);
    assert.deepEqual(short((await talk.conversation('mbr_x')).entries), ['user: 改一下', 'member: 先看看。', 'did 1/0/0', 'member: 好了。']);
  });
});

// ---- keys, size, and what stays here ------------------------------------------------------------------------------------------

describe('keys', () => {
  test('no page, name, text or search result has one, for any of the three', async () => {
    const env = `API_KEY=${key}\nDB_PASSWORD=hunter2hunter2`;
    const command = `curl -H "Authorization: Bearer ${key}" https://x.example`;
    write(claudeFile('conv-c'), [claude.prompt(10, `用這把 ${key}`), claude.said(11, claude.text(`收到 ${key}`), claude.call('t1', 'Read', { file_path: '.env' })), claude.result(12, 't1', env), claude.said(13, claude.call('t2', 'Bash', { command })), claude.result(14, 't2', `failed ${key}`, { is_error: true })]);
    write(agyFile('conv-a'), [agy.user(10, `用這把 ${key}`), agy.said(11, `收到 ${key}`, ['read_file', { Path: '.env' }], ['run_command', { CommandLine: command }]), agy.got(12, env), agy.got(13, `failed ${key}`, { exit_code: 1 })]);
    write(codexFile('conv-x'), [codex(10, { type: 'message', role: 'user', content: [{ type: 'input_text', text: `用這把 ${key}` }] }), codex(11, { type: 'function_call', name: 'shell_command', arguments: JSON.stringify({ command }), call_id: 'c' }), codex(12, { type: 'function_call_output', call_id: 'c', output: `Exit code: 1\n${env}` })]);
    for (const [member, cli, id] of [['mbr_c', 'claude-code', 'conv-c'], ['mbr_a', 'antigravity', 'conv-a'], ['mbr_x', 'codex', 'conv-x']] as const) {
      session(`ses_${member}`, member, cli, id);
      turn(`trn_${member}`, `ses_${member}`, member, 10, 20, cli === 'claude-code' ? `用這把 ${key}` : '', cli === 'claude-code' ? `完成 ${key}` : '');
      if (cli === 'claude-code') item('itm_k', 'trn_mbr_c', member, 14, 'command', { tool: 'Bash', command, failed: true, tail: `failed ${key}` });
      const hand = await talk.onHand(member);
      const texts = await Promise.all(hand.items.map((one) => talk.onHandText(member, one.id)));
      const all = JSON.stringify([await talk.conversation(member), await talk.sheet(member), sheet.turnsOf(member), hand, texts]);
      assert.ok(!all.includes(key) && !all.includes(key.slice(8)) && !all.includes('hunter2'), member);
      assert.ok(all.includes(COVER) && texts.some((one) => one?.includes('DB_PASSWORD=')), member);
      assert.deepEqual(await talk.onHandSearch(member, key), [], member);
      assert.deepEqual(await talk.onHandSearch(member, 'hunter2'), [], member);
      assert.ok((await talk.onHandSearch(member, 'DB_PASSWORD')).length > 0, member);
    }
  });

  test('the shapes that go and the ordinary text that stays', () => {
    const jwt = `eyJ${'hbGciOiJIUzI1NiJ9'}.eyJ${'zdWIiOiIxMjM0NTY3ODkwIn0'}.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U`;
    for (const [text, secret] of [
      [`token: "${'a1b2c3d4e5f6g7h8'}"`, 'a1b2c3d4e5f6g7h8'],
      ['{"password": "correct-horse-battery"}', 'correct-horse-battery'],
      ['mysql --password hunter2hunter2 -u root', 'hunter2hunter2'],
      ['postgres://me:hunter2hunter2@db.example/x', 'hunter2hunter2'],
      ['密碼是 hunter2hunter2', 'hunter2hunter2'],
      [`jwt ${jwt}`, jwt.slice(20, 40)],
      ['-----BEGIN ' + 'RSA PRIVATE KEY-----\nMIIEow\nabc', 'MIIEow'],
      ['STRIPE_KEY=abcdefgh12345678', 'abcdefgh12345678'],
      ['x-api-key: abcdefgh12345678', 'abcdefgh12345678'],
    ] as const) {
      const out = coverKeys(text);
      assert.ok(!out.includes(secret) && out.includes(COVER), `${text} → ${out}`);
    }
    for (const text of [
      'const token = request.signalToken;',
      'function f(password: string): void {}',
      'max_tokens: 12345678',
      'commit 9f68e3059f68e3059f68e3059f68e3059f68e305',
      'C:\\Users\\me\\Desktop\\my-game\\src\\renderer\\MemberPane.tsx',
      'docs/conversation/README.md and tests/core/conversations.test.ts',
      'https://code.claude.com/docs/en/sessions#export-session-data',
      'qst_3f8k2m9d7c6b5a4z3y2x',
      '6d0c250d-1a8b-4a42-bd27-08c06c738aaa',
      '改好了，測試都過了。',
    ])
      assert.equal(coverKeys(text), text);
  });

  test('speed: a long text takes a time that grows with its length, whatever it is made of', () => {
    for (const unit of ['--a-', '-token-', '-eyJaaaaaaaa', 'a.b-', 'token = ', 'A_KEY_', 'https://a:', 'Authorization: ', 'aB3+/=', 'a']) {
      const began = performance.now();
      coverKeys(unit.repeat(Math.ceil(200_000 / unit.length)));
      const took = performance.now() - began;
      // Going over it again from every place in it took 10 to 20 seconds at this length.
      assert.ok(took < 2000, `${unit}: ${took.toFixed(0)} ms`);
    }
  });
});

test('speed: two hundred rounds: the newest fifty come in under a second, and the older ones after', async () => {
  session('ses_1', 'mbr_c', 'claude-code', 'conv-c');
  const lines: object[] = [];
  for (let at = 0; at < 200; at += 1) {
    const s = at * 100;
    turn(`trn_${at}`, 'ses_1', 'mbr_c', s, s + 60, `第 ${at} 件事`, `第 ${at} 件好了`);
    lines.push(claude.prompt(s, `第 ${at} 件事`));
    for (let step = 0; step < 15; step += 1) {
      item(`itm_${at}_${step}`, `trn_${at}`, 'mbr_c', s + step * 2 + 2, 'command', { tool: 'Bash', command: `npm run step${step}` });
      lines.push(claude.said(s + step * 2 + 1, claude.text(`第 ${step} 步`), claude.call(`t${at}_${step}`, 'Bash', { command: `npm run step${step}` })), claude.result(s + step * 2 + 2, `t${at}_${step}`, 'line of output with some words in it\n'.repeat(60)));
    }
    lines.push(claude.said(s + 59, claude.text(`第 ${at} 件好了`)));
  }
  const file = write(claudeFile('conv-c'), lines);
  const began = performance.now();
  const view = await talk.conversation('mbr_c');
  const first = performance.now() - began;
  const again = performance.now();
  await talk.conversation('mbr_c');
  const second = performance.now() - again;
  const handFrom = performance.now();
  const hand = await talk.onHand('mbr_c');
  const handTook = performance.now() - handFrom;
  console.log(`[200 rounds, ${(statSync(file).size / 1e6).toFixed(1)} MB] first ${first.toFixed(0)} ms, again ${second.toFixed(0)} ms, on hand ${handTook.toFixed(0)} ms (${hand.items.length})`);
  assert.ok(first < 1000, `${first} ms`);
  assert.deepEqual([view.earlier, view.entries[0]!.round, view.entries.at(-1)!.round], [150, 151, 200]);
  const older = await talk.conversation('mbr_c', view.entries[0]!.turnId);
  assert.deepEqual([older.earlier, older.entries[0]!.round, older.entries.at(-1)!.round], [100, 101, 150]);
  // "Did n steps" in an old round leads to the work page, which gets the rounds from there on.
  assert.equal((await talk.sheet('mbr_c')).length, 20);
  assert.equal((await talk.sheet('mbr_c', 'trn_100'))[0]!.id, 'trn_100');
});

test('speed: looking for words in 8 MB on hand: within 300 ms, whether everything has them or nothing', async () => {
  session('ses_1', 'mbr_c', 'claude-code', 'conv-c');
  const lines: object[] = [];
  for (let at = 0; at < 200; at += 1) {
    const s = at * 100;
    turn(`trn_${at}`, 'ses_1', 'mbr_c', s, s + 60, `第 ${at} 件事`, '');
    lines.push(claude.prompt(s, `第 ${at} 件事`));
    for (let step = 0; step < 15; step += 1) lines.push(claude.said(s + step * 2 + 1, claude.text(`第 ${step} 步`), claude.call(`t${at}_${step}`, 'Bash', { command: `npm run step${step}` })), claude.result(s + step * 2 + 2, `t${at}_${step}`, 'line of output with some words in it\n'.repeat(60)));
  }
  const { size } = statSync(write(claudeFile('conv-c'), lines));
  assert.ok(size > 8_000_000, `${size} bytes`);
  assert.equal((await talk.onHand('mbr_c')).items.length, 200 * 31);
  for (const [words, found] of [['some words', 3000], ['nothing like it', 0]] as const) {
    const took: number[] = [];
    for (let round = 0; round < 5; round += 1) {
      const from = performance.now();
      assert.equal((await talk.onHandSearch('mbr_c', words)).length, found);
      took.push(performance.now() - from);
    }
    console.log(`[on-hand search, ${(size / 1e6).toFixed(1)} MB, ${found} found] ${took.map((ms) => ms.toFixed(0)).join(', ')} ms`);
    // The fastest of five is what the work itself takes; the others are printed, and say how busy the computer was.
    const fastest = Math.min(...took);
    assert.ok(fastest < 300, `"${words}": the fastest of five took ${fastest.toFixed(0)} ms`);
  }
});

test('looking for words finds what reading each thing by itself would, in the same order', async () => {
  session('ses_1', 'mbr_c', 'claude-code', 'conv-c');
  const lines: object[] = [];
  for (let at = 0; at < 12; at += 1) {
    const s = at * 100;
    turn(`trn_${at}`, 'ses_1', 'mbr_c', s, s + 60, `第 ${at} 件事`, '');
    // Two calls in one line, answered the other way round and in one line; and something long in between that is not on hand.
    lines.push(
      claude.prompt(s, `第 ${at} 件事 ${at % 3 === 0 ? key : 'plain'}`),
      claude.said(s + 1, claude.text('要看兩個'), claude.call(`a${at}`, 'Bash', { command: `echo ${at}` }), claude.call(`b${at}`, 'Read', { file_path: `src/${at}.ts` })),
      { type: 'progress', uuid: `p${at}`, parentUuid: null, timestamp: iso(s + 2), data: 'x'.repeat(at % 2 ? 100_000 : 10) },
      { type: 'user', uuid: `r${at}`, parentUuid: null, timestamp: iso(s + 3), isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `b${at}`, content: `const token = "${'abcd1234'.repeat(2)}"; // 檔案 ${at}` }, { type: 'tool_result', tool_use_id: `a${at}`, content: `Echo ${at}` }] } },
    );
  }
  write(claudeFile('conv-c'), lines);
  const { items } = await talk.onHand('mbr_c');
  assert.equal(items.length, 12 * 4);
  const texts = await Promise.all(items.map(async (one) => ({ id: one.id, text: (await talk.onHandText('mbr_c', one.id)) ?? '' })));
  for (const [words, atLeast] of [['件事', 12], ['echo 1', 3], ['檔案', 12], ['token', 12], ['abcd1234', 0], [key, 0], [key.slice(0, 12), 0], ['plain', 8], ['src/', 0]] as const) {
    const found = await talk.onHandSearch('mbr_c', words);
    assert.deepEqual(found, texts.filter((one) => one.text.toLowerCase().includes(words.toLowerCase())).map((one) => one.id), words);
    assert.ok(atLeast === 0 ? found.length === 0 : found.length >= atLeast, `${words}: ${found.length}`);
  }
});

test('an older conversation the CLI has cleared says so, and its rounds keep their numbers', async () => {
  session('ses_1', 'mbr_a', 'antigravity', 'conv-old');
  turn('trn_1', 'ses_1', 'mbr_a', 10, 20);
  session('ses_2', 'mbr_a', 'antigravity', 'conv-new', 1000);
  turn('trn_2', 'ses_2', 'mbr_a', 1010, 1020);
  write(agyFile('conv-new'), [agy.user(1010, '新的'), agy.said(1012, '好')]);
  assert.deepEqual((await talk.conversation('mbr_a')).entries.map((one) => [one.round, one.kind]), [[1, 'unread'], [2, 'said'], [2, 'said']]);
  write(agyFile('conv-old'), [agy.user(10, '舊的'), agy.said(12, '好')]);
  assert.deepEqual(short((await talk.conversation('mbr_a')).entries), ['user: 舊的', 'member: 好', 'user: 新的', 'member: 好']);
  assert.deepEqual((await talk.onHand('mbr_a')).items.map((one) => one.name), ['新的', '好'], 'only the current conversation is on hand');
});

test('nothing read is kept: not in the database, not in a file; the records are not touched', async () => {
  session('ses_a', 'mbr_a', 'antigravity', 'conv-a');
  turn('trn_1', 'ses_a', 'mbr_a', 10, 20);
  const said = '這一句只在紀錄裡';
  const file = write(agyFile('conv-a'), [agy.user(10, said), agy.said(12, said)]);
  const before = [readFileSync(file, 'utf8'), statSync(file).mtimeMs];
  const files = readdirSync(dir, { recursive: true }).length;
  await talk.conversation('mbr_a');
  await talk.sheet('mbr_a');
  await talk.onHand('mbr_a');
  await talk.onHandSearch('mbr_a', said);
  assert.deepEqual([readFileSync(file, 'utf8'), statSync(file).mtimeMs], before);
  assert.equal(readdirSync(dir, { recursive: true }).length, files);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  assert.ok(!readFileSync(path.join(dir, 'studio.sqlite')).includes(said));
});

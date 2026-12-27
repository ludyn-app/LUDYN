// A stand-in for Claude Code / Codex in automated tests, so no real CLI (and no quota) is used.
// It records how it was started, then obeys one-word commands typed into its terminal:
//
//   work [N] tell LUDYN a turn started, print a line, wait N seconds, tell LUDYN the turn finished
//   done     same as finish: tell LUDYN the turn finished
//   crash    exit with code 3, as a CLI that dies does
//   keys     from now on, show every key that arrives as its bytes (until "q")
//   ask      tell LUDYN it needs an answer
//   stuck    start a turn and stop in it on a question
//   question TEXT  a turn that ends by asking TEXT in words (no signal says it is a question)
//   (asked to say it plainly, it answers in one turn with a three-line restatement)
//   tool     tell LUDYN there was activity
//   ring     ring the terminal for attention (OSC 9) without any other signal
//   lines N  print N numbered lines
//   call NAME {json}  call one of LUDYN's member tools through its tool server, as a CLI does
//   tools    list the tools the tool server offers
//   quit     exit with code 0
//
// How it talks to LUDYN mirrors the real CLI it stands in for:
// - as "claude": reads the --settings file and POSTs to the hook URLs found there, sending the
//   token from the environment variable the settings name;
// - as "codex": runs the `notify` command from its -c overrides with a JSON argument.

import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const persona = process.env.FAKECLI_PERSONA ?? 'claude';
const args = process.argv.slice(2);

/** The folder this CLI keeps everything in, when it was pointed at one. */
const itsFolder = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME }[persona];
// FAKECLI_ASKED=<file>: every start, also those that only ask something and are not in the record: its words and the folder
// it was pointed at.
if (process.env.FAKECLI_ASKED) appendFileSync(process.env.FAKECLI_ASKED, JSON.stringify({ persona, args: args.slice(0, 5), folder: itsFolder ?? null }) + '\n');
// FAKECLI_KEEPS=1: as "codex", a session file under sessions/ in CODEX_HOME, or in .codex of the user's folder; none for a run
// with --ephemeral. As "claude", keeps a conversation where the real one does: under projects/ in CLAUDE_CONFIG_DIR, or in
// .claude of the user's folder; none for a run with --no-session-persistence.
if (process.env.FAKECLI_KEEPS && persona === 'claude' && !['--version', 'auth'].includes(args[0]) && !args.includes('--no-session-persistence')) {
  const kept = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.claude'), 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(kept, { recursive: true });
  writeFileSync(path.join(kept, (args[args.indexOf('--session-id') + 1] || randomUUID()) + '.jsonl'), '{}\n');
}

if (process.env.FAKECLI_KEEPS && persona === 'codex' && !['--version', 'login'].includes(args[0]) && !args.includes('--ephemeral')) {
  const now = new Date();
  const kept = path.join(process.env.CODEX_HOME ?? path.join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.codex'), 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'));
  mkdirSync(kept, { recursive: true });
  writeFileSync(path.join(kept, `rollout-${now.getTime()}-${randomUUID()}.jsonl`), '{}\n');
}

if (args[0] === '--version') {
  console.log((process.env.FAKECLI_VERSION ?? '2.1.400') + ' (Claude Code)');
  process.exit(0);
}

// Signing in, as the three CLIs do it: `auth status` / `login status` / `login --status` answer by exit code (0 signed in,
// 1 not); `auth login` / `login` prints a page's address, takes a code ("ok" is right) and ends. Signed out: a folder of
// LUDYN's own for one more account without the mark, or FAKECLI_SIGN_IN_FILE named and not there. Not in the record: no
// member was started.
{
  const words = args.join(' ');
  const home = itsFolder ?? '';
  const mark = path.basename(home).startsWith('sin_') ? path.join(home, 'fake-signed-in.json') : (process.env.FAKECLI_SIGN_IN_FILE ?? '');
  if (['auth status', 'login status', 'login --status'].includes(words)) process.exit(mark === '' || existsSync(mark) ? 0 : 1);
  if (['auth login', 'login'].includes(words)) {
    console.log('Open this page to sign in: https://sign-in.example/start');
    const lines = readline.createInterface({ input: process.stdin, output: process.stdout });
    const code = await new Promise((resolve) => lines.question('Paste the code here > ', resolve));
    lines.close();
    if (code.trim() !== 'ok') {
      console.log('That code is not right.');
      process.exit(1);
    }
    if (mark !== '') writeFileSync(mark, JSON.stringify({ cwd: process.cwd(), keys: Object.keys(process.env).filter((name) => /KEY|TOKEN/i.test(name)) }));
    console.log('Signed in.');
    process.exit(0);
  }
}

// FAKECLI_DIE_IF=<file>: while that file is there, end at once, as a CLI nobody is signed in to does.
if (process.env.FAKECLI_DIE_IF && existsSync(process.env.FAKECLI_DIE_IF)) {
  console.log('Not signed in.');
  process.exit(1);
}
// FAKECLI_HANG_IF=<file>: while it is there, ask something and report nothing, as a CLI that has not been told to trust the folder.
const hanging = Boolean(process.env.FAKECLI_HANG_IF && existsSync(process.env.FAKECLI_HANG_IF));
if (process.env.FAKECLI_RECORD) {
  // One record per start (yolo-cli-args hang, 2026-12-15): <FAKECLI_RECORD>.<when>-<pid>.json, a name nobody had
  // before. It used to be renamed over one shared file: held open for over 1 s (a test reading it, a virus scanner),
  // that rename ended the stand-in with EPERM before it did anything else. <when> is this process's start in
  // microseconds, zero-padded, so the names sort in the order the starts were made; the PID only keeps two starts in
  // one microsecond apart (Windows hands PIDs out again: a PID alone does not tell starts apart).
  const when = Math.round((performance.timeOrigin + performance.now()) * 1000).toString().padStart(17, '0');
  const record = `${process.env.FAKECLI_RECORD}.${when}-${process.pid}.json`;
  // Whole or not at all: written beside it, then given its name (nothing can be holding a name that did not exist).
  const writing = `${record}.part`;
  writeFileSync(
    writing,
    JSON.stringify({
      persona,
      pid: process.pid,
      args,
      cwd: process.cwd(),
      env: Object.fromEntries(
        Object.entries(process.env).filter(([name]) => /^(LUDYN_|CLAUDE|ELECTRON_|FAKECLI_|OTEL_)/.test(name)),
      ),
      isTerminal: process.stdout.isTTY === true,
      columns: process.stdout.columns,
      rows: process.stdout.rows,
      // FAKECLI_FULL_ENV=1: every variable the start had (yolo-cli-args compares them before and after YOLO is on).
      ...(process.env.FAKECLI_FULL_ENV === '1' ? { fullEnv: { ...process.env } } : {}),
    }),
  );
  renameSync(writing, record);
}

// A copied conversation (--fork-session) has an ID of its own.
const forkedId = randomUUID();
// --resume with no ID: as if the user chose this one in the CLI's own list.
const after = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : undefined;
const resumed = after?.startsWith('--') ? '0a0a0a0a-1111-4222-8333-444455556666' : after;
const valueAfter = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);

// ---- a copy of what is sent ---------------------------------------------------------------------------------------
// As "claude", with OTEL_LOG_RAW_API_BODIES=file:<folder> in its environment (Claude Code's documented switch), each
// turn writes <uuid>.request.json (model, system, tools, messages) and <request id>.response.json (with usage), and,
// from version 2.1.274, a line in index.jsonl naming both. The usage is the one in the saved real statusLine report
// (tests/fixtures/cli-recordings/claude-statusline.jsonl): 46,071 input tokens.
//   FAKECLI_COPY_HEADER=1   the request file also has a header with a bearer token (what LUDYN must catch)
const copyFolder = persona === 'claude' && /^file:/.test(process.env.OTEL_LOG_RAW_API_BODIES ?? '') ? process.env.OTEL_LOG_RAW_API_BODIES.slice('file:'.length) : null;
const copyHistory = [];
const versionAtLeast = (wanted) => {
  const have = (process.env.FAKECLI_VERSION ?? '2.1.400').split('.').map(Number);
  const want = wanted.split('.').map(Number);
  for (let index = 0; index < want.length; index++) if ((have[index] ?? 0) !== want[index]) return (have[index] ?? 0) > want[index];
  return true;
};
function keepCopy(said, answer) {
  if (!copyFolder) return;
  const instructionsFile = valueAfter('--append-system-prompt-file');
  const model = valueAfter('--model') ?? 'claude-sonnet-5-5';
  copyHistory.push({ role: 'user', content: [{ type: 'text', text: said }] });
  const request = {
    model,
    max_tokens: 32000,
    system: [
      { type: 'text', text: 'You are a stand-in for Claude Code, used in LUDYN tests.' },
      { type: 'text', text: instructionsFile && existsSync(instructionsFile) ? readFileSync(instructionsFile, 'utf8') : '' },
    ],
    tools: [
      { name: 'Read', description: 'Reads a file from the computer.', input_schema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } },
      { name: 'Bash', description: 'Runs a command in a shell.', input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
      { name: 'mcp__ludyn__post_note', description: 'Leaves a note on the team board.', input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
    ],
    messages: [...copyHistory],
    ...(process.env.FAKECLI_COPY_HEADER === '1' ? { headers: { Authorization: 'Bearer stand-in-0123456789abcdef' } } : {}),
  };
  const requestFile = path.join(copyFolder, `${randomUUID()}.request.json`);
  writeFileSync(requestFile, JSON.stringify(request));
  const requestId = `req_standin${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const message = { id: `msg_standin${copyHistory.length}`, type: 'message', role: 'assistant', model, content: [{ type: 'text', text: answer }], stop_reason: 'end_turn', usage: { input_tokens: 2, cache_creation_input_tokens: 23638, cache_read_input_tokens: 22431, output_tokens: 5 } };
  copyHistory.push({ role: 'assistant', content: message.content });
  const responseFile = path.join(copyFolder, `${requestId}.response.json`);
  writeFileSync(responseFile, JSON.stringify(message));
  if (versionAtLeast('2.1.274')) {
    appendFileSync(path.join(copyFolder, 'index.jsonl'), JSON.stringify({ timestamp: new Date().toISOString(), session_id: valueAfter('--session-id') ?? 'unknown', query_source: 'repl_main_thread', model, request_id: requestId, message_id: message.id, request_file: requestFile, response_file: responseFile }) + '\n');
  }
}

// ---- side seat (non-interactive) ----------------------------------------------------------------------------------
// "claude -p …" or "codex … exec …": the prompt comes on standard input with a line "[[LUDYN side seat: <activity>]]"
// and the activity's data between <<<INPUT and INPUT>>>. The answer is fixed, made from that data, and fits the shape
// LUDYN asked for.
//   FAKECLI_SIDE_DELAY_MS=n      wait n ms before answering
//   FAKECLI_SIDE_BAD_FIRST=1     the first critique quotes a sentence nobody wrote (a retry is right)
//   FAKECLI_SIDE_ABSENT=<name>   the seat with this name fails (exit 1)
//   FAKECLI_SIDE_TOUCH=1         write a file into the project folder (what LUDYN must notice)
//   FAKECLI_PROMPT_COPY=<file>   write the prompt it got to this file (what LUDYN sent)
//   FAKECLI_COMMIT_ENGLISH=1     a commit message in English whatever was asked (#30)
//   FAKECLI_COMMIT_BAD=1         a commit-message answer that does not fit the shape (#30)
//   FAKECLI_GROW_BAD_FIRST=1     the first napkin.grow answer uses a key twice (a retry is right)
//   FAKECLI_SIDE_ASK=1           print a trust question and wait for an answer forever
// As Codex, the answer shape must be strict (every object closed, every property required), or the
// stand-in fails the way the real Codex does: an invalid_json_schema error and exit code 1.
const strictProblem = (schema, at = 'schema') => {
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === 'object') {
    if (schema.additionalProperties !== false) return `'${at}.additionalProperties' is required to be supplied and to be false`;
    for (const key of Object.keys(schema.properties ?? {})) {
      if (!(schema.required ?? []).includes(key)) return `'${at}.required' is required to include every key; missing '${key}'`;
      const problem = strictProblem(schema.properties[key], `${at}.properties.${key}`);
      if (problem) return problem;
    }
  }
  if (type === 'array' && schema.items) return strictProblem(schema.items, `${at}.items`);
  return null;
};
// ---- a call: a copy of a conversation that answers ----------------------------------------------------------------------
// "claude -p --resume <id> --fork-session …" answers every line on standard input; "codex exec … fork <id> -" answers once.
// It fails, as nothing real would tell LUDYN, when what keeps it from writing is not there. The answer says the question
// back and how many it was asked.
//   FAKECLI_CALL_DELAY_MS=n   wait n ms before answering
//   FAKECLI_CALL_LEAVES=1     leaves a conversation file with the copy's ID all the same
//   FAKECLI_CALL_DIES=1       ends instead of answering
if (args.includes('--fork-session') && args.includes('-p') || (persona === 'codex' && args.includes('exec') && args.includes('fork'))) {
  const needed = persona === 'claude' ? ['--no-session-persistence', '--strict-mcp-config', '--tools'] : ['--ephemeral', 'read-only', '--ask-for-approval'];
  const missing = needed.filter((one) => !args.includes(one));
  if (missing.length > 0) {
    process.stderr.write(`stand-in: a call without ${missing.join(', ')}\n`);
    process.exit(1);
  }
  const copyId = randomUUID();
  if (process.env.FAKECLI_CALL_LEAVES === '1') {
    const day = new Date().toISOString().slice(0, 10).split('-');
    const at = persona === 'claude' ? path.join(itsFolder, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-')) : path.join(itsFolder, 'sessions', ...day);
    mkdirSync(at, { recursive: true });
    writeFileSync(path.join(at, persona === 'claude' ? `${copyId}.jsonl` : `rollout-2026-12-27T00-00-00-${copyId}.jsonl`), '{}\n');
    if (persona === 'claude') mkdirSync(path.join(at, copyId, 'tool-results'), { recursive: true });
  }
  const say = (line) => process.stdout.write(JSON.stringify(line) + '\n');
  const answerTo = async (prompt, nth) => {
    if (process.env.FAKECLI_PROMPT_COPY) appendFileSync(process.env.FAKECLI_PROMPT_COPY, prompt + '\n=====\n');
    const delay = Number(process.env.FAKECLI_CALL_DELAY_MS ?? 0);
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    if (process.env.FAKECLI_CALL_DIES === '1') process.exit(7);
    return `第 ${nth} 個回答：你問的是「${prompt.trim().split('\n').at(-1)}」。照我記得的，存檔那段已經寫好，還沒測。`;
  };
  if (persona === 'codex') {
    say({ type: 'thread.started', thread_id: copyId });
    const prompt = readFileSync(0, 'utf8');
    const text = await answerTo(prompt, (prompt.match(/^答：/gm) ?? []).length + 1);
    say({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text } });
    say({ type: 'turn.completed', usage: { input_tokens: 1200, cached_input_tokens: 1000, output_tokens: 80 } });
    process.exit(0);
  }
  let nth = 0;
  for await (const line of readline.createInterface({ input: process.stdin })) {
    if (nth === 0) say({ type: 'system', subtype: 'init', session_id: copyId, tools: ['Read', 'Grep', 'Glob'] });
    nth += 1;
    const text = await answerTo(JSON.parse(line).message.content[0].text, nth);
    say({ type: 'assistant', session_id: copyId, message: { role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 10, cache_creation_input_tokens: 990, cache_read_input_tokens: 45_000 + nth * 2000 } } });
    say({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: copyId, total_cost_usd: Number((nth * 0.02).toFixed(4)), modelUsage: { 'claude-sonnet-5-5': { contextWindow: 200_000 } } });
  }
  process.exit(0);
}
if (((persona === 'claude' || persona === 'agy') && args.includes('-p')) || (persona === 'codex' && args.includes('exec'))) {
  if (persona === 'codex' && valueAfter('--output-schema')) {
    const problem = strictProblem(JSON.parse(readFileSync(valueAfter('--output-schema'), 'utf8')));
    if (problem) {
      process.stderr.write('OpenAI Codex (stand-in)\n--------\n');
      process.stderr.write(`ERROR: {"type":"error","error":{"message":"Invalid schema for response_format 'codex_output_schema': ${problem} when strict is true.","type":"invalid_request_error","code":"invalid_json_schema"},"status":400}\n`);
      process.exit(1);
    }
  }
  // The Antigravity CLI takes the prompt on the command line (it does not read standard input).
  const prompt = persona === 'agy' ? valueAfter('-p') ?? '' : readFileSync(0, 'utf8');
  const activity = /\[\[LUDYN side seat: ([\w.-]+)\]\]/.exec(prompt)?.[1] ?? '';
  // A batch file cannot take a line break in an argument, so the agy stand-in also reads the input on one line.
  const input = JSON.parse(/<<<INPUT\s([\s\S]*?)\sINPUT>>>/.exec(prompt)?.[1] ?? '{}');
  const retry = prompt.includes('[LUDYN] Your previous answer');
  const delay = Number(process.env.FAKECLI_SIDE_DELAY_MS ?? 0);
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  if (process.env.FAKECLI_SIDE_ABSENT && input.seat?.name === process.env.FAKECLI_SIDE_ABSENT) {
    process.stderr.write('stand-in: this seat is set to fail\n');
    process.exit(1);
  }
  if (persona === 'agy' && process.env.FAKECLI_SIDE_DENIED === '1') {
    // What agy 1.6.1 printed when it reached for a shell command with nobody to ask (2026-12-25).
    process.stdout.write(JSON.stringify({ conversation_id: 'agy-fake', status: 'SUCCESS', response: '', num_turns: 1, denied_actions: [{ action: 'command', display_name: 'Bash' }] }) + '\n');
    process.exit(0);
  }
  if (process.env.FAKECLI_SIDE_TOUCH === '1') writeFileSync('side-seat-was-here.txt', 'oops\n');
  if (process.env.FAKECLI_PROMPT_COPY) writeFileSync(process.env.FAKECLI_PROMPT_COPY, prompt);
  if (process.env.FAKECLI_SIDE_ASK === '1') {
    // A question in a folder it has not seen, waiting for an answer that never comes (what LUDYN must not answer).
    process.stdout.write('Do you trust the files in this folder? (y/n) ');
    // A timer keeps it alive: an await with nothing pending would let node end at once.
    setInterval(() => {}, 1000);
    await new Promise(() => {});
  }
  const firstSentence = (text) => (text.split('。')[0] ?? text).trim() + '。';
  let answer;
  if (activity === 'roundtable.draft') {
    const speech = `${input.seat.name}（${input.seat.stance}）認為：${input.topic}，應該先做一個可以玩的原型。理由是先看到手感再決定細節。${(input.chimes ?? []).length ? `也記得主辦人說的：${input.chimes.join('、')}。` : ''}`;
    // At a round table it is said in points; the first one rests on what it was offered (or on FAKECLI_SIDE_SOURCE).
    const source = process.env.FAKECLI_SIDE_SOURCE ?? input.citable?.[0]?.ref ?? null;
    answer = input.citable ? { points: speech.split(/(?<=。)/).filter(Boolean).map((text, index) => ({ text, source: index === 0 ? source : null })) } : { speech };
  } else if (activity === 'roundtable.critique') {
    answer = {
      critiques: (input.others ?? []).map((other, index) => ({
        to: other.seat_id,
        quote: process.env.FAKECLI_SIDE_BAD_FIRST === '1' && !retry && index === 0 ? '這句話其實沒有人說過。' : firstSentence(other.speech),
        problem: `${input.seat.name}認為這一點沒有考慮成本。`,
        source: index === 0 ? 'file:there-is-no-such-file.txt' : null,
      })),
    };
  } else if (activity === 'roundtable.rebuttal') {
    const chimes = input.chimes ?? [];
    answer = { points: [{ source: null, about: input.critiques?.at(-1)?.id ?? null, text: `${input.seat.name}回應：收到 ${(input.critiques ?? []).length} 個問題，成本的部分會先做最小版本。${chimes.length ? `關於主辦人插話的「${chimes.join('、')}」：會一起考慮。` : ''}` }] };
  } else if (activity === 'roundtable.swap') {
    answer = { points: [{ source: null, about: input.proposal?.points?.[0]?.id ?? null, text: `${input.seat.name}替${input.proposal?.name}說：這樣最快看得到結果。` }] };
  } else if (activity === 'roundtable.failure') {
    answer = { points: ['一', '二'].map((n) => ({ source: null, about: input.discussion?.[0]?.id ?? null, text: `${input.seat.name}：失敗的原因${n}，半年後沒有人維護。` })) };
  } else if (activity === 'roundtable.outside') {
    answer = { points: [{ source: null, about: input.discussion?.[0]?.id ?? null, text: `沒有人提到存到一半斷電。（看了 ${input.discussion?.length ?? 0} 點）` }] };
  } else if (activity === 'roundtable.verdict') {
    const turns = input.turns ?? [];
    const ids = turns.map((turn) => turn.id);
    answer = {
      consensus: [{ point: '先做可以玩的原型再決定細節。', from: ids.slice(0, 2) }],
      disagreements: [{ issue: '成本要算多少', positions: turns.slice(0, 2).map((turn) => ({ who: turn.name, stance: turn.text.slice(0, 30) })), from: ids.slice(0, 2) }],
      recommendation: { text: '下週先做一個最小原型。', from: ids.slice(-1) },
      open_questions: [{ text: '手機版要不要一起做？', from: ids.slice(-1) }],
    };
  } else if (activity === 'tidy') {
    const scraps = input.scraps ?? [];
    const items = [];
    const seen = new Map();
    for (const scrap of scraps) {
      const key = scrap.title.replace(/\s+/g, '');
      if (seen.has(key)) items.push({ kind: 'merge', scraps: [seen.get(key), scrap.id], why: '標題相同，是同一件事' });
      else seen.set(key, scrap.id);
    }
    for (const scrap of scraps) if ([...scrap.title].length > 16) items.push({ kind: 'retitle', scrap: scrap.id, title: [...scrap.title].slice(0, 10).join(''), why: '標題太長' });
    for (const scrap of scraps) if (/戰鬥|攻擊|Boss/.test(scrap.title) && scrap.pile !== '戰鬥') items.push({ kind: 'move', scrap: scrap.id, to_pile: '戰鬥', why: '和戰鬥有關' });
    for (const scrap of scraps) for (const entry of input.common_ground ?? []) if (entry.text.includes(scrap.title)) items.push({ kind: 'conflict', scrap: scrap.id, entry: entry.id, why: `共識簿說「${entry.title}」` });
    for (const scrap of scraps) for (const quest of scrap.quests ?? []) if (quest.done) items.push({ kind: 'done', scrap: scrap.id, quest: quest.id, why: `差事「${quest.title}」收下了` });
    if (input.wants?.includes('tag')) {
      for (const scrap of scraps) items.push({ kind: 'tag', scrap: scrap.id, title: /鏟/.test(scrap.title) ? '鏟子' : '其他', why: '分類' });
      items.push({ kind: 'tag', scrap: 'scr_nobody', title: '不存在', why: '測試' });
    }
    // Something LUDYN has to throw away: a scrap that does not exist.
    if (process.env.FAKECLI_TIDY_JUNK === '1') items.push({ kind: 'retitle', scrap: 'scr_nobody', title: '不存在', why: '測試' });
    answer = { items: items.map((item) => ({ kind: item.kind, scraps: item.scraps ?? null, scrap: item.scrap ?? null, to_pile: item.to_pile ?? null, title: item.title ?? null, entry: item.entry ?? null, quest: item.quest ?? null, why: item.why })) };
  } else if (activity === 'proof-judge') {
    // #19 judging seat: every item passed, unless FAKECLI_JUDGE=failed; FAKECLI_JUDGE=unjudged gives no ruling (not
    // enough in the exhibits).
    const items = input.items ?? [];
    const ruling = process.env.FAKECLI_JUDGE === 'failed' ? 'failed' : 'passed';
    answer = process.env.FAKECLI_JUDGE === 'unjudged'
      ? { rulings: [], unjudged: items.map((item) => ({ item, missing: 'The exhibit has no line about the menu.' })) }
      : { rulings: items.map((item) => ({ item, ruling, reason: ruling === 'passed' ? 'The exhibit shows the expected line.' : 'The exhibit does not show the expected line.' })), unjudged: [] };
  } else if (activity === 'lesson-fold') {
    // #21: lessons whose claims start with the same two characters say the same thing; the rest are apart.
    //   FAKECLI_FOLD_GROUPS=2   one group is split in two halves (two groups)
    //   FAKECLI_FOLD_JUNK=1     two more groups LUDYN must throw away: an id it did not send, a lesson already grouped
    //   FAKECLI_FOLD_LONG=1     the first answer's claim is too long (LUDYN asks again)
    const lessons = input.lessons ?? [];
    const byStart = new Map();
    for (const lesson of lessons) byStart.set([...lesson.claim].slice(0, 2).join(''), [...(byStart.get([...lesson.claim].slice(0, 2).join('')) ?? []), lesson]);
    let sets = [...byStart.values()].filter((set) => set.length >= 2);
    if (process.env.FAKECLI_FOLD_GROUPS === '2') sets = sets.flatMap((set) => (set.length >= 4 ? [set.slice(0, Math.ceil(set.length / 2)), set.slice(Math.ceil(set.length / 2))] : [set]));
    const groups = sets.map((set) => ({
      lessons: set.map((lesson) => lesson.id),
      why: '開頭相同，講的是同一件事',
      claim: process.env.FAKECLI_FOLD_LONG === '1' && !retry ? '太長'.repeat(120) : [...`整併：${set[0].claim}`].slice(0, 200).join(''),
      detail: [...set.map((lesson) => lesson.claim).join('\n')].slice(0, 1500).join(''),
    }));
    if (process.env.FAKECLI_FOLD_JUNK === '1' && groups.length > 0) {
      groups.push({ lessons: [groups[0].lessons[0], 'lsn_nobody'], why: '測試', claim: '不存在', detail: '' });
      groups.push({ lessons: groups[0].lessons.slice(0, 2), why: '測試', claim: '重複', detail: '' });
    }
    const grouped = new Set(sets.flat().map((lesson) => lesson.id));
    answer = { groups, apart: lessons.filter((lesson) => !grouped.has(lesson.id)).map((lesson) => ({ lesson: lesson.id, why: '和其他幾則講的不是同一件事' })) };
  } else if (activity === 'intake') {
    // #25: one item per point, except a point starting with 「而且」 or 「另外」 joins the one before; a vague point
    // (「可能」「之類」「不知道」) gets a choice question; a point like a scrap it was shown is marked alike; a point about an
    // arena goes against a "no PVP" entry of the common ground.
    //   FAKECLI_INTAKE_BAD=1    the first item names a point that does not exist
    //   FAKECLI_INTAKE_MANY=1   the choice has 7 options
    const points = input.points ?? [];
    const groups = [];
    for (const point of points) {
      if (/^(而且|另外)/.test(point.text) && groups.length > 0) groups[groups.length - 1].push(point);
      else groups.push([point]);
    }
    const items = groups.map((group, index) => {
      const words = group.map((point) => point.text).join('');
      const vague = /(可能|之類|不知道)/.test(words);
      const scrap = (input.scraps ?? []).find((candidate) => candidate.text.slice(0, 6) !== '' && words.includes(candidate.text.slice(0, 6)));
      const entry = /競技場/.test(words) ? (input.common_ground ?? []).find((candidate) => /PVP/.test(candidate.title + candidate.text)) : undefined;
      const options = process.env.FAKECLI_INTAKE_MANY === '1' ? ['一關', '三關', '五關', '十關', '二十關', '五十關', '無限'] : ['一個', '三個', '五個'];
      return {
        title: words.slice(0, 20),
        body: words,
        sentences: process.env.FAKECLI_INTAKE_BAD === '1' && index === 0 ? [999] : group.map((point) => point.n),
        kind: /存檔/.test(words) && group[0].rule_kind !== 'problem' ? 'problem' : null,
        kind_why: /存檔/.test(words) && group[0].rule_kind !== 'problem' ? '聽起來是壞掉的東西' : null,
        tags: [],
        pile: /戰鬥|Boss/.test(words) ? '戰鬥' : null,
        pile_why: /戰鬥|Boss/.test(words) ? '和戰鬥有關' : null,
        alike_scrap: scrap ? scrap.id : null,
        alike_why: scrap ? '講的是同一件事' : null,
        conflict_entry: entry ? entry.id : null,
        conflict_why: entry ? `共識簿說「${entry.title}」` : null,
        questions: vague ? [{ text: '要做幾個？', why: '數量決定要花多少時間', type: 'choice', options }] : [],
      };
    });
    answer = { items };
  } else if (activity === 'commit-message') {
    // #30: the file names from the changed-files lines (one per line, the path in quotes); the language asked for.
    const files = [...prompt.matchAll(/^- ("(?:[^"\\]|\\.)*"): \d+ lines? added, \d+ lines? removed$/gm)].map((match) => JSON.parse(match[1]));
    const chinese = /Traditional Chinese/.test(prompt) && process.env.FAKECLI_COMMIT_ENGLISH !== '1';
    answer = process.env.FAKECLI_COMMIT_BAD === '1' ? { title: 'wrong shape' } : chinese ? { subject: `更新 ${files.join('、')}`, body: `改了 ${files.length} 個檔。` } : { subject: `Update ${files.join(', ')}`, body: null };
  } else if (activity === 'napkin.to-map') {
    const texts = input.texts ?? [];
    answer = { name: `從草圖：${texts[0] ?? '結構'}`, nodes: texts.map((text, index) => ({ ref: `t${index}`, label: text })), edges: (input.arrows ?? []).map((arrow) => ({ from: `t${texts.indexOf(arrow.from)}`, to: `t${texts.indexOf(arrow.to)}`, label: '' })) };
  } else if (activity === 'napkin.grow') {
    // A node for each piece of writing, an edge for each arrow between two of them.
    // FAKECLI_GROW_BAD_FIRST=1: the first answer uses one key twice (LUDYN must ask again).
    const texts = (input.texts ?? []).map((one) => one.text);
    const key = (text) => (texts.indexOf(text) >= 0 ? `k${texts.indexOf(text)}` : '');
    const doubled = process.env.FAKECLI_GROW_BAD_FIRST === '1' && !retry;
    const nodes = texts.map((text, index) => ({ key: doubled ? 'k0' : `k${index}`, label: text, note: null }));
    const edges = (input.arrows ?? []).filter((one) => key(one.from) && key(one.to)).map((one) => ({ from: key(one.from), to: key(one.to), kind: 'flow', sign: null }));
    answer = { name: `${input.title ?? ''}的結構`, nodes, edges };
  } else {
    answer = {};
  }
  // A copy of exactly what the stand-in answered (a sample of the judging seat).
  if (process.env.FAKECLI_ANSWER_COPY) writeFileSync(process.env.FAKECLI_ANSWER_COPY, JSON.stringify(answer, null, 2));
  if (persona === 'codex') writeFileSync(valueAfter('--output-last-message'), JSON.stringify(answer));
  else if (persona === 'agy') process.stdout.write(JSON.stringify({ conversation_id: 'agy-fake', status: 'SUCCESS', response: JSON.stringify(answer), num_turns: 1, structured_output: answer }) + '\n');
  else process.stdout.write(JSON.stringify({ type: 'result', result: JSON.stringify(answer), structured_output: answer }) + '\n');
  process.exit(0);
}

// ---- signalling ---------------------------------------------------------------------------

const claudeHookFor = { 'turn-started': 'UserPromptSubmit', activity: 'PostToolUse', 'needs-answer': 'Notification', 'turn-finished': 'Stop' };

// FAKECLI_TRANSCRIPT=1: as "claude", what is said and done is also written down the way Claude Code does, in
// <CLAUDE_CONFIG_DIR>/projects/<folder>/<conversation>.jsonl (measured).
let transcriptLine = 0;
function transcript(type, message) {
  if (process.env.FAKECLI_TRANSCRIPT !== '1' || persona !== 'claude' || !process.env.CLAUDE_CONFIG_DIR) return;
  const folder = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(folder, { recursive: true });
  const conversation = valueAfter('--session-id') ?? (args.includes('--fork-session') ? forkedId : resumed) ?? 'unknown';
  appendFileSync(path.join(folder, `${conversation}.jsonl`), `${JSON.stringify({ type, uuid: `fake-${process.pid}-${++transcriptLine}`, parentUuid: null, isSidechain: false, timestamp: new Date().toISOString(), message })}\n`);
}
const keepWords = (text) => transcript('assistant', { role: 'assistant', content: [{ type: 'text', text }] });
function keepTranscript(event, body) {
  if (event === 'UserPromptSubmit' && body.prompt) transcript('user', { role: 'user', content: body.prompt });
  if (event === 'Stop' && body.last_assistant_message) keepWords(body.last_assistant_message);
  if (event !== 'PostToolUse' && event !== 'PostToolUseFailure') return;
  const id = `toolu_fake${process.pid}x${transcriptLine}`;
  transcript('assistant', { role: 'assistant', content: [{ type: 'tool_use', id, name: body.tool_name, input: body.tool_input }] });
  transcript('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: body.error ?? body.tool_response?.stdout ?? 'ok', ...(event === 'PostToolUseFailure' ? { is_error: true } : {}) }] });
}

/**
 * Calls one of the hooks in the --settings file the way Claude Code does: POST the event's JSON to its URL, with its
 * headers (${VAR} filled in from the environment when allowed), and return the answer. `matcher`: which group.
 * `abortAfterMs`: give up waiting, as Claude Code does when the user answered in the terminal meanwhile.
 * Like Claude Code, every event carries the common field cwd (the folder the CLI runs in).
 */
async function claudeHook(event, body, { matcher, abortAfterMs } = {}) {
  keepTranscript(event, body);
  const settings = JSON.parse(readFileSync(valueAfter('--settings'), 'utf8'));
  const groups = settings.hooks[event] ?? [];
  const group = groups.find((candidate) => (matcher ? candidate.matcher === matcher : true)) ?? groups[0];
  const hook = group.hooks[0];
  const headers = { 'Content-Type': 'application/json' };
  for (const [name, value] of Object.entries(hook.headers ?? {})) {
    headers[name] = value.replace(/\$\{?(\w+)\}?/g, (_, variable) => ((hook.allowedEnvVars ?? []).includes(variable) ? (process.env[variable] ?? '') : ''));
  }
  const conversation = valueAfter('--session-id') ?? (args.includes('--fork-session') ? forkedId : resumed) ?? 'unknown';
  const controller = new AbortController();
  if (abortAfterMs) setTimeout(() => controller.abort(), abortAfterMs);
  // Diagnostic: FAKECLI_HOOK_LOG=<file> notes when each hook was sent and answered.
  const note = (what) => {
    if (process.env.FAKECLI_HOOK_LOG) appendFileSync(process.env.FAKECLI_HOOK_LOG, `${JSON.stringify({ at: Date.now(), pid: process.pid, event, what })}\n`);
  };
  note('sent');
  try {
    const response = await fetch(hook.url, { method: 'POST', headers, body: JSON.stringify({ session_id: conversation, hook_event_name: event, cwd: process.cwd(), ...body }), signal: controller.signal });
    const text = await response.text();
    note(`answered ${response.status}`);
    return text ? JSON.parse(text) : {};
  } catch {
    note('given up');
    return null; // given up
  }
}

const COLOR_QUESTION = { questions: [{ question: 'Which color?', header: 'Color', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }], multiSelect: false }] };

// A question has to be the last thing on screen, as it is with a real CLI, so that call is quiet.
async function signalAsClaude(kind, quiet = false) {
  const settings = JSON.parse(readFileSync(valueAfter('--settings'), 'utf8'));
  const hook = settings.hooks[claudeHookFor[kind]][0].hooks[0];
  const headers = { 'Content-Type': 'application/json' };
  for (const [name, value] of Object.entries(hook.headers)) {
    headers[name] = value.replace(/\$\{?(\w+)\}?/g, (_, variable) =>
      hook.allowedEnvVars.includes(variable) ? (process.env[variable] ?? '') : '',
    );
  }
  const conversation = valueAfter('--session-id') ?? (args.includes('--fork-session') ? forkedId : resumed) ?? 'unknown';
  const response = await fetch(hook.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ session_id: conversation, hook_event_name: claudeHookFor[kind] }),
  });
  if (!quiet) console.log(`signal ${kind} -> ${response.status}`);
}

function signalAsCodex(kind, quiet = false) {
  if (kind !== 'turn-finished') {
    console.log(`(codex has no signal for ${kind})`);
    return;
  }
  const override = args.find((argument) => argument.startsWith('notify='));
  const command = JSON.parse(override.slice('notify='.length));
  const payload = JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 'fake-thread-0001' });
  const result = spawnSync(command[0], [...command.slice(1), payload], { encoding: 'utf8' });
  if (!quiet) console.log(`signal ${kind} -> exit ${result.status}`);
}

// As the Antigravity CLI: its status line is a command (Windows' curl) given in the --settings file; the
// stand-in posts the same JSON a status line update carries, with agent_state, the way that curl would. Waiting
// for the user is the bell, as with the real one.
async function signalAsAgy(kind, quiet = false) {
  if (kind === 'needs-answer') {
    // What the real one prints for an approval (measured).
    process.stdout.write('\x1b]9;Antigravity CLI needs tool confirmation\x07');
    if (!quiet) console.log('rang');
    return;
  }
  const settings = JSON.parse(readFileSync(valueAfter('--settings'), 'utf8'));
  const command = settings.statusLine.command;
  const url = /(http\S+)$/.exec(command)?.[1];
  const token = /--oauth2-bearer (\S+)/.exec(command)?.[1];
  const states = { 'turn-started': 'working', activity: 'tool_use', 'turn-finished': 'idle' };
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ agent_state: states[kind] ?? 'idle', conversation_id: 'agy-fake-0001', model: { id: 'Gemini 4 Neon (Low)', display_name: 'Gemini 4 Neon (Low)', effort: 'low' } }),
  });
  if (!quiet) console.log(`signal ${kind} -> ${response.status}`);
}

const signal = async (kind, quiet = false) => (persona === 'codex' ? signalAsCodex(kind, quiet) : persona === 'agy' ? signalAsAgy(kind, quiet) : signalAsClaude(kind, quiet));

// ---- LUDYN's tools (MCP over HTTP) --------------------------------------------------------------------------------
// The address and the token are found the way the real CLI is given them: Claude Code from the --mcp-config file
// (with ${VAR} filled in from the environment), Codex from its -c overrides.

function toolServer() {
  if (persona === 'codex') {
    const value = (key) => {
      const found = args.find((argument) => argument.startsWith(`mcp_servers.ludyn.${key}=`));
      return found ? JSON.parse(found.slice(found.indexOf('=') + 1)) : undefined;
    };
    return { url: value('url'), headers: { Authorization: `Bearer ${process.env[value('bearer_token_env_var')] ?? ''}` } };
  }
  const server = JSON.parse(readFileSync(valueAfter('--mcp-config'), 'utf8')).mcpServers.ludyn;
  const headers = {};
  for (const [name, value] of Object.entries(server.headers ?? {})) headers[name] = value.replace(/\$\{(\w+)\}/g, (_, variable) => process.env[variable] ?? '');
  return { url: server.url, headers };
}

let rpcId = 0;

// agy reads MCP servers from <project>/.agents/mcp_config.json and runs the program named there, speaking over its
// stdin and stdout, one JSON message per line. FAKECLI_PLAIN_TOOL_ENV=1: that program does not get what LUDYN set in
// agy's environment (whether the real one does is not documented).
let agyServer = null;
function agyTools() {
  if (agyServer) return agyServer;
  const file = path.join(process.cwd(), '.agents', 'mcp_config.json');
  if (!existsSync(file)) return null;
  const { command, args: commandArgs } = JSON.parse(readFileSync(file, 'utf8')).mcpServers.ludyn;
  const env = { ...process.env };
  if (env.FAKECLI_PLAIN_TOOL_ENV === '1') for (const name of Object.keys(env)) if (name.startsWith('LUDYN_')) delete env[name];
  const child = spawn(command, commandArgs, { windowsHide: true, env, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (text) => {
    const message = JSON.parse(text);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  agyServer = {
    end: () => new Promise((resolve) => (child.on('close', resolve), child.stdin.end())),
    ask: (message) => new Promise((resolve) => {
      if (message.id !== undefined) waiting.set(message.id, resolve);
      child.stdin.write(`${JSON.stringify(message)}\n`);
      if (message.id === undefined) resolve(null);
    }),
  };
  return agyServer;
}
async function connectAgyTools() {
  const server = persona === 'agy' ? agyTools() : null;
  if (!server) return;
  await server.ask({ jsonrpc: '2.0', id: ++rpcId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-agy', version: '0' } } });
  await server.ask({ jsonrpc: '2.0', method: 'notifications/initialized' });
  await server.ask({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/list', params: {} });
}

async function rpc(method, params) {
  if (persona === 'agy') {
    const server = agyTools();
    if (!server) return { tools: [], content: [{ type: 'text', text: 'no tool server' }], isError: true };
    const { result, error } = await server.ask({ jsonrpc: '2.0', id: ++rpcId, method, params });
    return result ?? { content: [{ type: 'text', text: error.message }], isError: true };
  }
  const server = toolServer();
  const response = await fetch(server.url, {
    method: 'POST',
    headers: { ...server.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  if (!response.ok) return { httpStatus: response.status };
  return (await response.json()).result;
}

// ---- the "conversation" -------------------------------------------------------------------

if (hanging) {
  console.log('Do you trust the files in this folder?');
  for await (const line of readline.createInterface({ input: process.stdin })) {
    console.log(`answered:${line}`);
    if (line.trim() === 'yes') break;
  }
}
// FAKECLI_UPDATE_IF=<file>: while it is there, the question the real Codex 0.166.0 asks when there is a newer version, with
// its first choice marked. Enter takes the marked one, whatever was typed before it.
if (process.env.FAKECLI_UPDATE_IF && existsSync(process.env.FAKECLI_UPDATE_IF)) {
  console.log('Update available 0.166.0 -> 0.180.0\n> 1. Update now\n  2. Skip\nenter continue, esc skip');
  for await (const line of readline.createInterface({ input: process.stdin })) {
    if (line.trim() === '2') break;
    console.log(`UPDATING (typed: ${line})`);
  }
}
// FAKECLI_NO_CONVERSATION_IF=<file>: while it is there, Claude Code does not have the conversation it is to go on with.
if (persona === 'claude' && resumed && process.env.FAKECLI_NO_CONVERSATION_IF && existsSync(process.env.FAKECLI_NO_CONVERSATION_IF)) {
  console.log(`No conversation found with session ID: ${resumed}`);
  process.exit(1);
}
await connectAgyTools();
// Claude Code runs its status line once when the session starts, past the questions of its start: READY says it did.
if (persona === 'claude' && valueAfter('--settings')) {
  const line = JSON.parse(readFileSync(valueAfter('--settings'), 'utf8')).statusLine?.command ?? '';
  const relay = Buffer.from(/-EncodedCommand (\S+)/.exec(line)?.[1] ?? '', 'base64').toString('utf16le');
  const [url, token] = [/Create\('([^']+)'\)/.exec(relay)?.[1], /'Bearer ([^']+)'/.exec(relay)?.[1]];
  if (url) await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
}
console.log(`FAKE ${persona} READY`);
// Codex begins with the prompt on its command line, past the same questions.
if (persona === 'codex' && args.includes('--')) {
  console.log(`echo:${args[args.indexOf('--') + 1]}`);
  await signal('turn-finished', true);
}
// agy answers the words of -i once it is past the questions of its start: its first turn.
if (persona === 'agy' && args.includes('-i') && process.env.FAKECLI_NO_FIRST_TURN !== '1') {
  await signal('turn-started', true);
  await signal('turn-finished', true);
}

const input = readline.createInterface({ input: process.stdin });
let rewriteCarryOver = false;
// The resident assistant's triage: LUDYN's ask, then the line with the matter's ID.
let triageAsk = '';
const triageSlips = new Map();
// Two request slips a member can raise (`ask-slip art`, `ask-slip save`), answered through PreToolUse like ask-card.
const SLIPS = {
  art: { questions: [{ question: '立繪的檔名要不要統一？', header: '檔名', options: [{ label: '小寫加底線', description: 'wuli_01.png' }, { label: '照舊', description: '兩種都留' }], multiSelect: false }] },
  save: { questions: [{ question: '存檔要不要現在就支援雲端同步？', header: '存檔', options: [{ label: '現在就做', description: '改存檔格式' }, { label: '之後再說', description: '先不動' }], multiSelect: false }] },
  // The crew pick: one marked option; two marked (no pick); two questions with a pick each; two questions, one without;
  // a multiple-choice question with a pick.
  pick: { questions: [{ question: '快取要放哪裡？', header: '快取', options: [{ label: '存檔案', description: '重開還在' }, { label: '存記憶體，10 分鐘過期（建議）', description: '最快' }, { label: '不快取', description: '每次重讀' }], multiSelect: false }] },
  twopicks: { questions: [{ question: '地圖要不要分區載入？', header: '地圖', options: [{ label: '分區（建議）', description: '省記憶體' }, { label: '整張 (Recommended)', description: '程式簡單' }], multiSelect: false }] },
  both: { questions: [
    { question: '音效檔用什麼格式？', header: '音效', options: [{ label: 'OGG (Recommended)', description: '檔案小' }, { label: 'WAV', description: '不壓縮' }], multiSelect: false },
    { question: '音量預設幾成？', header: '音量', options: [{ label: '五成', description: '' }, { label: '八成（建議）', description: '' }], multiSelect: false },
  ] },
  half: { questions: [
    { question: '存檔欄位幾格？', header: '欄位', options: [{ label: '三格（建議）', description: '' }, { label: '五格', description: '' }], multiSelect: false },
    { question: '自動存檔多久一次？', header: '自動', options: [{ label: '每關', description: '' }, { label: '每五分鐘', description: '' }], multiSelect: false },
  ] },
  several: { questions: [{ question: '要支援哪些手把？', header: '手把', options: [{ label: 'Xbox（建議）', description: '' }, { label: 'PlayStation', description: '' }, { label: 'Switch', description: '' }], multiSelect: true }] },
};

// FAKECLI_DEMO=1 (scripts/try-ludyn.mjs, for a person to try LUDYN with): anything said is a turn that goes slowly, and
// every other one stops for a clearance. "要放行" in the words asks for one at once.
let demoTurns = 0;
async function demoTurn(said) {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const slowly = async (text) => {
    for (const letter of text) {
      process.stdout.write(letter);
      await wait(45);
    }
    process.stdout.write('\n');
  };
  const asks = said.includes('要放行') || ++demoTurns % 2 === 0;
  if (persona === 'claude') await claudeHook('UserPromptSubmit', { prompt: said });
  await slowly(`（示範）收到：${said.slice(0, 40)}`);
  if (asks && persona === 'claude') {
    await slowly('要先跑一次建置，請放行。');
    const tool_input = { command: 'npm run build' };
    const answer = await claudeHook('PermissionRequest', { tool_name: 'Bash', tool_input });
    if (answer?.hookSpecificOutput?.decision?.behavior !== 'allow') {
      await slowly('沒有放行，這一步先不做。');
      await claudeHook('Stop', { last_assistant_message: '沒有放行，這一步先不做。' });
      return;
    }
    await claudeHook('PostToolUse', { tool_name: 'Bash', tool_input, tool_response: { stdout: 'ok' }, duration_ms: 1200 });
    await slowly('建置過了。');
  }
  for (const step of ['先看 src/player.js 現在怎麼跳。', '落地前 0.1 秒按下跳躍鍵也要算。', '改好了，再檢查一次邊界。']) {
    await slowly(step);
    keepWords(step);
    await wait(700);
  }
  const file_path = path.join(process.cwd(), 'src', 'player.js');
  if (persona === 'claude') await claudeHook('PostToolUse', { tool_name: 'Edit', tool_input: { file_path }, tool_response: { filePath: file_path, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-old', '+new 1', '+new 2'] }] } });
  await slowly('這一輪做完了。');
  if (persona === 'claude') await claudeHook('Stop', { last_assistant_message: '這一輪做完了：落地前 0.1 秒也收得到跳躍鍵。（示範，沒有真的改檔案）' });
  else await signal('turn-finished', true);
}

// The member outside every project: each thing said is a turn, answered by the tool its words ask for.
const confined = persona === 'claude' && args.includes('--restricted');
async function asOutside(line) {
  await claudeHook('UserPromptSubmit', { prompt: line });
  const use = async (name, input) => (await rpc('tools/call', { name, arguments: input })).content?.[0]?.text ?? '';
  let say = `你說：${line}`;
  let found;
  if ((found = /記一下：(.+?)可以加「(.+)」/.exec(line))) {
    await use('jot_for_project', { project: found[1], text: found[2] });
    say = '記好了。';
  } else if (/各專案/.test(line)) {
    await use('projects_now', {});
    say = '各專案現在是這樣。';
  } else if ((found = /請(.+?)的(.+?)把(.+?)。/.exec(line))) {
    await use('send_quest_draft', { project: found[1], to: found[2], title: found[3], text: line });
    say = `草稿送到${found[1]}的差事簿了，你在那裡確認才會成立。`;
  } else if ((found = /讀(.+?)的(.+)/.exec(line))) {
    const asked = await use('ask_to_read_project', { project: found[1], why: '看' + found[2] });
    say = /"allowed": true/.test(asked) ? await use('read_project_file', { project: found[1], path: found[2] }) : '你沒有讓我讀，所以我沒讀。';
  }
  console.log(say);
  await claudeHook('Stop', { last_assistant_message: say });
}
if (confined && args.includes('--')) await asOutside(args[args.indexOf('--') + 1]);

for await (const line of input) {
  if (confined && line.trim() !== '' && !/^(call|start|finish|ask|crash|quit)\b/.test(line.trim())) {
    await asOutside(line.trim());
    continue;
  }
  // LUDYN asks for a carry-over note: one round that hands it in with the tool, then stops. Asked again, the
  // progress names the failing test.
  if (persona === 'claude' && /請重寫接續單|write the carry-over note again/.test(line)) rewriteCarryOver = true;
  if (persona === 'claude' && /hand_in_triage|matter_id: tri_/.test(line)) {
    if (!/matter_id: (tri_\w+)/.test(line)) {
      triageAsk = line;
      continue;
    }
    const matterId = /matter_id: (tri_\w+)/.exec(line)[1];
    const asked = triageAsk || line;
    triageAsk = '';
    const slip = /「(.+?)」（選項：(.+?)／/.exec(asked);
    if (slip && !triageSlips.has(matterId)) triageSlips.set(matterId, { question: slip[1], option: slip[2] });
    const known = triageSlips.get(matterId);
    await signal('turn-started');
    const big = /雲端/.test(asked) && !/改成寫信/.test(line);
    const letter = {
      matter_id: matterId,
      impact: 'small',
      title: known?.question.includes('存檔') ? '雲端同步先不做' : '角色立繪的檔名要不要統一？',
      body: '現在 art 裡有兩種寫法。以後每加一張都會再問一次，所以我寫成一條方針，你採用之後就不用再問。',
      points: { files: { paths: ['art/hero.png', '../secret.txt'], note: '0 個（舊檔不改名）' }, members: { names: ['小薰'], note: '1 位（美術）' }, undo: { easy: true, note: '之後到書架把這則心得退役' }, cost: { note: '沒有' } },
      rule: known?.question.includes('存檔') ? '存檔格式這個月不動，雲端同步之後再說。' : '角色立繪的檔名一律小寫加底線，例如 wuli_01.png。',
      scope: '只在這個專案',
      answers: known ? { [known.question]: known.option } : {},
    };
    const table = {
      matter_id: matterId,
      impact: 'big',
      title: '存檔要不要支援雲端同步？',
      body: '這件事會改到存檔格式和讀檔流程，美術的畫面也要跟著改；改了之後舊存檔要轉換。我建議開一場圓桌。',
      points: { files: { paths: ['src/save.ts'], note: '約 14 個（Save/、UI/SaveScreen）' }, members: { names: ['小薰', '霧莉'], note: '2 位（美術、助理）' }, undo: { easy: false, note: '存檔格式改了，舊存檔要轉換' }, cost: { note: '圓桌會多用幾輪額度' } },
      table_topic: '存檔要不要現在就支援雲端同步？',
      table_members: ['小薰', '霧莉'],
    };
    const result = await rpc('tools/call', { name: 'hand_in_triage', arguments: big ? table : letter });
    console.log(`triage -> ${result.isError ? 'ERROR ' : ''}${result.content?.[0]?.text ?? ''}`);
    await signal('turn-finished');
    continue;
  }
  // While the user is away: ask for a round table, ASCII keys for the topics.
  if (persona === 'claude' && line.trim().startsWith('raise-table ')) {
    const [key, ...names] = line.trim().slice('raise-table '.length).split(/\s+/);
    const topics = { tutorial: '第一關要不要教學？', savepoints: '存檔點放幾個？', encrypt: '存檔要不要加密？' };
    const crew = { d: '企劃', e: '程式', a: '美術' };
    await signal('turn-started');
    const result = await rpc('tools/call', { name: 'raise_round_table', arguments: { topic: topics[key] ?? key, members: names.map((name) => crew[name] ?? name) } });
    console.log(`table -> ${result.isError ? 'ERROR ' : ''}${result.content?.[0]?.text ?? ''}`);
    await signal('turn-finished');
    continue;
  }
  if (persona === 'claude' && line.trim().startsWith('drop-draft')) {
    await signal('turn-started');
    const result = await rpc('tools/call', { name: 'drawer_drop', arguments: { text: '教學可以跳過：第一關加一顆「跳過」' } });
    console.log(`drawer -> ${result.isError ? 'ERROR ' : ''}${result.content?.[0]?.text ?? ''}`);
    await signal('turn-finished');
    continue;
  }
  if (persona === 'claude' && line.trim().startsWith('ask-slip ')) {
    const body = SLIPS[line.trim().slice('ask-slip '.length)] ?? SLIPS.art;
    const answer = await claudeHook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: body }, { matcher: 'AskUserQuestion' });
    const answers = answer?.hookSpecificOutput?.updatedInput?.answers ?? null;
    console.log(`answers -> ${JSON.stringify(answers)}`);
    if (answers) await claudeHook('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: body, tool_response: { answers } });
    // The turn ends once the slip is answered, as a real CLI's would, so the next line can be sent (smoke-yolo).
    await signal('turn-finished');
    continue;
  }
  if (persona === 'claude' && line.includes('hand_in_carry_over')) {
    await signal('turn-started');
    const parts = { doing: '做存檔系統的讀檔', progress: rewriteCarryOver ? 'load 的測試 test_load_slot3 沒過' : 'SaveSlot.ts 寫好了，測試還沒過', next: '修 load 的測試', watch: '不要動 v1 的存檔格式' };
    const result = await rpc('tools/call', { name: 'hand_in_carry_over', arguments: parts });
    console.log(`carry-over -> ${result.isError ? 'ERROR ' : ''}${result.content?.[0]?.text ?? ''}`);
    rewriteCarryOver = false;
    await signal('turn-finished');
    continue;
  }
  if (process.env.FAKECLI_DEMO === '1' && line.trim() !== '') {
    await demoTurn(line.trim());
    continue;
  }
  const [command, argument] = line.trim().split(/\s+/);
  // Everything after the command word (for the commands that take a whole line).
  const words = line.trim().slice((command ?? '').length).trim();
  try {
    if (command === 'work') {
      await signal('turn-started');
      console.log('working on it');
      keepCopy(line.trim(), 'working on it');
      if (argument) await new Promise((resolve) => setTimeout(resolve, Number(argument) * 1000));
      await signal('turn-finished');
    } else if (command === 'question') {
      await signal('turn-started');
      console.log(line.trim().slice('question'.length).trim());
      await signal('turn-finished', true);
    } else if (/請用三行以內重講|Say it again in three lines/.test(line)) {
      await signal('turn-started');
      console.log('要決定：存檔要不要加密。');
      console.log('加密：安全但慢一點；不加密：快但可被改。');
      console.log('你不回的話我先做加密。要加密嗎？');
      await signal('turn-finished', true);
    } else if (line.trim().startsWith('[LUDYN quest')) {
      // Something LUDYN handed over is work, as it is for a real CLI: one short turn.
      await signal('turn-started');
      console.log(`echo:${line.trim()}`);
      await signal('turn-finished');
    } else if (command === 'stuck') {
      // A turn that stops on a question, as a CLI asking for permission does.
      await signal('turn-started');
      await signal('needs-answer');
    } else if (command === 'permission' && persona === 'claude') {
      // A permission request for a command, held until LUDYN answers. Allowed: the command "runs".
      const tool_input = { command: words || 'npm test' };
      const answer = await claudeHook('PermissionRequest', { tool_name: 'Bash', tool_input });
      const behavior = answer?.hookSpecificOutput?.decision?.behavior ?? 'none';
      const reason = answer?.hookSpecificOutput?.decision?.message;
      console.log(`permission -> ${behavior}${reason ? ` (${reason})` : ''}`);
      if (behavior === 'allow') await claudeHook('PostToolUse', { tool_name: 'Bash', tool_input, tool_response: { stdout: 'ok' } });
    } else if (command === 'permission-edit' && persona === 'claude') {
      // A permission request to change a file (named from the folder it was started in).
      const tool_input = { file_path: words, old_string: 'a', new_string: 'b' };
      await signal('turn-started');
      const answer = await claudeHook('PermissionRequest', { tool_name: 'Edit', tool_input });
      console.log(`permission -> ${answer?.hookSpecificOutput?.decision?.behavior ?? 'none'}`);
      await signal('turn-finished');
    } else if (command === 'permission-gives-up' && persona === 'claude') {
      // A permission request whose hook the CLI gives up after 2 s, as when the user answers in the terminal (wet ink).
      const tool_input = { command: words || 'npm test' };
      const answer = await claudeHook('PermissionRequest', { tool_name: 'Bash', tool_input }, { abortAfterMs: 2000 });
      console.log(`permission -> ${answer === null ? 'given up' : (answer?.hookSpecificOutput?.decision?.behavior ?? 'none')}`);
    } else if (command === 'ask-card' && persona === 'claude') {
      // AskUserQuestion, answered through PreToolUse's updatedInput.answers. The prompt is reported first, as a real
      // CLI does: without it LUDYN takes the message as not submitted and presses Enter again, on top of the question.
      await signal('turn-started');
      // Both hooks of the tool run at once, as with the real one: the report of each tool comes after the question here.
      const answering = claudeHook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: COLOR_QUESTION }, { matcher: 'AskUserQuestion' });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await claudeHook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: COLOR_QUESTION }, { matcher: '*' });
      const answer = await answering;
      const answers = answer?.hookSpecificOutput?.updatedInput?.answers ?? null;
      console.log(`answers -> ${JSON.stringify(answers)}`);
      if (answers) await claudeHook('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: COLOR_QUESTION, tool_response: { answers } });
    } else if (command === 'ask-card-in-terminal' && persona === 'claude') {
      // The user answers in the terminal first: the hook is given up, and the CLI reports what it really got.
      const answer = await claudeHook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: COLOR_QUESTION }, { matcher: 'AskUserQuestion', abortAfterMs: 800 });
      console.log(`hook -> ${answer === null ? 'given up' : JSON.stringify(answer)}`);
      await claudeHook('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: COLOR_QUESTION, tool_response: { answers: { 'Which color?': argument || 'Red' } } });
    } else if (command === 'run' && persona === 'claude') {
      await claudeHook('PostToolUse', { tool_name: 'Bash', tool_input: { command: words }, tool_response: { stdout: '' }, duration_ms: 1200 });
      console.log(`ran ${words}`);
    } else if (command === 'busy' && persona === 'claude') {
      // A command starting (PreToolUse for every tool): the round's step under way.
      await claudeHook('PreToolUse', { tool_name: 'Bash', tool_input: { command: words } }, { matcher: '*' });
      console.log(`busy ${words}`);
    } else if (command === 'fail' && persona === 'claude') {
      // A command that fails (PostToolUseFailure), saying 12 lines.
      const said = Array.from({ length: 12 }, (_, index) => `error line ${index + 1}`).join('\n');
      await claudeHook('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: words }, error: said, duration_ms: 3400 });
      console.log(`failed ${words}`);
    } else if (command === 'read' && persona === 'claude') {
      await claudeHook('PostToolUse', { tool_name: 'Read', tool_input: { file_path: words }, tool_response: {}, duration_ms: 20 });
      console.log(`read ${words}`);
    } else if (command === 'create' && persona === 'claude') {
      // A new file of three lines (Write's tool_response type "create").
      await claudeHook('PostToolUse', { tool_name: 'Write', tool_input: { file_path: words, content: 'a\nb\nc\n' }, tool_response: { type: 'create', filePath: words, content: 'a\nb\nc\n', structuredPatch: [] } });
      console.log(`created ${words}`);
    } else if (command === 'say-code' && persona === 'claude') {
      // Last words with a 20-line code block.
      const code = Array.from({ length: 20 }, (_, index) => `const line${index + 1} = ${index + 1};`).join('\n');
      await claudeHook('Stop', { last_assistant_message: `改好了，程式如下：\n\n\`\`\`ts\n${code}\n\`\`\`\n\n就這樣。` });
      console.log('said with code');
    } else if (command === 'prompt' && persona === 'claude') {
      // A turn that starts with these words (with FAKECLI_TRANSCRIPT, they are in the record too).
      await claudeHook('UserPromptSubmit', { prompt: words });
      console.log(`prompted ${words}`);
    } else if (command === 'mid' && persona === 'claude') {
      // Words said in the middle of a turn: only the record has them.
      keepWords(words);
      console.log(`mid ${words}`);
    } else if (command === 'edit' && persona === 'claude') {
      // Two lines in, one out (Edit's tool_response structuredPatch).
      await claudeHook('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: words }, tool_response: { filePath: words, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-old', '+new 1', '+new 2'] }] } });
      console.log(`edited ${words}`);
    } else if (command === 'say' && persona === 'claude') {
      // The turn ends with these last words (Stop.last_assistant_message).
      await claudeHook('Stop', { last_assistant_message: words });
      console.log('said');
    } else if (command === 'start') {
      await signal('turn-started');
    } else if (command === 'finish' || command === 'done') {
      await signal('turn-finished');
    } else if (command === 'ask') {
      await signal('needs-answer');
    } else if (command === 'tool') {
      await signal('activity');
    } else if (command === 'ring') {
      process.stdout.write('\x1b]9;attention\x07');
      console.log('rang');
    } else if (command === 'lines') {
      for (let number = 1; number <= Number(argument); number++) console.log(`line ${number}`);
    } else if (command === 'crash') {
      console.log('something went wrong');
      process.exit(3);
    } else if (command === 'keys') {
      // Raw mode: nothing is line-edited or echoed by the terminal, so what is printed is
      // exactly what arrived. Each chunk is shown as hexadecimal bytes; "q" goes back.
      input.close();
      process.stdin.setRawMode(true);
      process.stdin.resume();
      console.log('KEYS ON');
      await new Promise((resolve) => {
        const onData = (chunk) => {
          if (chunk.toString() === 'q') {
            process.stdin.off('data', onData);
            resolve();
            return;
          }
          console.log(`key:${[...chunk].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')}`);
        };
        process.stdin.on('data', onData);
      });
      console.log('KEYS OFF');
      process.exit(0);
    } else if (command === 'tools-again') {
      // As after the CLI restarts its tool server: the program named in the file is run again.
      await agyServer?.end();
      agyServer = null;
      await connectAgyTools();
      console.log('tools started again');
    } else if (command === 'tools') {
      const listed = await rpc('tools/list', {});
      console.log(`tools: ${listed.tools.map((tool) => tool.name).join(' ')}`);
    } else if (command === 'call') {
      const rest = line.trim().slice(line.trim().indexOf(argument) + argument.length).trim();
      const result = await rpc('tools/call', { name: argument, arguments: rest === '' ? {} : JSON.parse(rest) });
      // Every text item, in order (LUDYN's own tools answer with one; an own tool's answer starts with its source).
      const text = result.content ? result.content.filter((item) => item.type === 'text').map((item) => item.text).join(' | ').replace(/\s+/g, ' ') : JSON.stringify(result);
      console.log(`call ${argument} -> ${result.isError ? 'ERROR ' : ''}${text}`);
    } else if (command === 'quit') {
      console.log('bye');
      process.exit(0);
    } else if (command) {
      console.log(`echo:${line.trim()}`);
      keepCopy(line.trim(), `echo:${line.trim()}`);
    }
  } catch (error) {
    console.log(`fake-cli error: ${error.message}`);
  }
}

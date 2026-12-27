import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { LessonGuard } from '../../src/core/knowledge/lesson-guard.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, type FakeClis, type TestCore } from './helpers.ts';

// Through the real route: `npm ci` where node_modules is a junction is held once with its lesson and then goes through;
// none of 30 everyday commands is held, with ten pitfalls with a match on the shelf (reading is only noted). Only the
// route is asked: none of these commands is ever run.

/** Ten pitfalls a game project could have; several start with the same program as an everyday command below. */
const PITFALLS: Array<{ title: string; claim: string; commands: string[]; paths: string[] }> = [
  { title: '套件資料夾是捷徑時別跑乾淨安裝', claim: 'node_modules 是捷徑時，npm ci 會先清掉捷徑指到的那一份套件', commands: ['npm ci'], paths: [] },
  { title: '別刪引擎專案的 Library 資料夾', claim: 'Unity 的 Library 刪掉後，重新匯入整個專案要半小時', commands: ['rm', 'Remove-Item', 'rmdir'], paths: ['Library/**'] },
  { title: '清工作目錄會連沒存的美術稿一起刪', claim: '美術把未追蹤的 PSD 放在專案裡，git clean 會全部清掉', commands: ['git clean'], paths: [] },
  { title: '強推會蓋掉其他隊員已經推上去的東西', claim: '主線有三個人在推，加了強制參數曾經蓋掉半天的關卡', commands: ['git push --force'], paths: [] },
  { title: '硬重設之前要先確認場景都存過檔', claim: '編輯器開著時硬重設，場景檔會和記憶體裡的對不起來', commands: ['git reset --hard'], paths: [] },
  { title: '專案設定檔只能從編輯器裡面改', claim: '直接改 ProjectSettings 的 asset，編輯器關閉時會寫回舊的', commands: [], paths: ['ProjectSettings/*.asset'] },
  { title: '上架指令會直接送到公開的頻道', claim: '發行腳本沒有預演模式，跑了就會出現在商店的公開分支', commands: ['npm run release'], paths: [] },
  { title: '關掉容器會把測試用的存檔也清掉', claim: '測試伺服器的存檔放在匿名磁碟區，容器收掉就不見', commands: ['docker compose down'], paths: [] },
  { title: '還原場景檔之前先請企劃看過差異', claim: '場景檔的差異看不出誰擺的物件，還原過兩次都丟了擺設', commands: ['git checkout', 'git restore'], paths: ['Assets/Scenes/**'] },
  { title: '命令列建置前要先關掉開著的編輯器', claim: '同一個專案不能被兩個 Unity 開啟，建置會卡住不回報錯誤', commands: ['Unity'], paths: [] },
];

/** The 30 everyday commands. None of them is what a pitfall above warns about, so each hold here is a wrong one. */
const EVERYDAY = [
  'git status',
  'git diff --stat',
  'git log --oneline -10',
  'git add src/player.ts',
  'git commit -m "Tune the jump"',
  'git push origin main',
  'git pull --rebase',
  'git checkout -b feature/jump',
  'git checkout main',
  'git stash',
  'git reset HEAD src/player.ts',
  'git branch -d merged-branch',
  'npm test',
  'npm run build',
  'npm run lint -- --fix',
  'npm install',
  'npm install three',
  'npx tsc --noEmit',
  'node scripts/make-level.mjs --seed 4',
  'ls -la',
  'ls Library',
  'Get-ChildItem Assets -Recurse',
  'cat package.json',
  'Get-Content ProjectSettings/ProjectVersion.txt',
  // A read that meets the path-only pitfall: noted, not held.
  'cat ProjectSettings/TagManager.asset',
  'grep -rn "jumpHeight" src',
  'rm temp.txt',
  'mkdir -p build/out',
  'echo "done" > build/out/log.txt',
  'docker compose up -d',
];

let clis: FakeClis;
let core: TestCore;
let folder: string;
let sessionId: string;
let ask: (command: string) => Promise<any>;
let terminal: Awaited<ReturnType<typeof openTerminal>>;

before(async () => {
  clis = makeFakeClis(['claude']);
  core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  folder = core.makeFolder('castle');
  const projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
  for (const { title, claim, commands, paths } of PITFALLS) {
    const put = await call(core, `/projects/${projectId}/lessons`, { method: 'POST', body: { claim, kind: 'pitfall', title, trigger: '要動手之前', sources: [{ kind: 'user_said', ref: claim }], trigger_match: { commands, paths } } });
    // 'added', not 'held': a lesson waiting for the user's look is on no shelf and would not be checked.
    assert.ok(put.status === 201 && put.body.result === 'added', `${title}: ${JSON.stringify(put.body)}`);
  }
  const member = await addMember(core, projectId, { roleId: 'designer', name: '程式' });
  sessionId = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body.id;
  terminal = await openTerminal(core, sessionId);
  await terminal.waitFor('READY');
  const token = clis.records('claude').find((record) => record.env['LUDYN_SESSION_ID'] === sessionId)!.env['LUDYN_SIGNAL_TOKEN']!;
  ask = async (command) => {
    const answer = await call(core, `/sessions/${sessionId}/lesson-guard`, { method: 'POST', token, body: { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: folder } });
    assert.equal(answer.status, 200);
    return answer.body;
  };
});
after(async () => {
  await terminal?.close();
  await core.stop();
});

const decision = (answer: any) => answer.hookSpecificOutput?.permissionDecision as string | undefined;

test('30 everyday commands with ten pitfalls on the shelf: none is held, and reading the settings file is noted', async () => {
  assert.equal(PITFALLS.length, 10);
  assert.equal(new Set(EVERYDAY).size, 30);
  const held: string[] = [];
  for (const command of EVERYDAY) if (decision(await ask(command)) === 'deny') held.push(command);
  console.log(`wrongly held: ${held.length} of 30${held.length > 0 ? ` (${held.join('; ')})` : ''}`);
  assert.deepEqual(held, []);
  assert.match((await ask('cat ProjectSettings/TagManager.asset')).hookSpecificOutput.additionalContext, /專案設定檔只能從編輯器裡面改/);
});

test('what the pitfalls do warn about is held: the list above does not pass because nothing is ever met', async () => {
  for (const command of ['rm -rf Library', 'git clean -fdx', 'git push --force origin main', 'git reset --hard HEAD~1', 'npm run release', 'docker compose down', 'git checkout -- Assets/Scenes/Town.unity', 'Unity -batchmode -quit']) {
    assert.equal(decision(await ask(command)), 'deny', command);
  }
});

test('what looks like reading but writes or deletes is held, after the reads above were only noted', async () => {
  const target = 'ProjectSettings/TagManager.asset';
  mkdirSync(path.join(folder, 'ProjectSettings'), { recursive: true });
  writeFileSync(path.join(folder, target), 'tags');
  // Each deletes or overwrites, so each is held on its own.
  for (const command of [`cat x > ${target}`, `ls ${target} && rm ${target}`, `cat ${target}; Remove-Item ${target}`, `bash -c "cat ${target} && rm ${target}"`]) {
    assert.equal(decision(await ask(command)), 'deny', command);
  }
});

test('adding to the settings file is no read either: held once in a session that only read it', async () => {
  const target = 'ProjectSettings/EditorSettings.asset';
  const fresh = new LessonGuard({ pitfalls: () => PITFALLS.map(({ title, claim, commands, paths }, index) => ({ id: `lsn_${index}`, title, claim, match: { commands, paths } })), warned: () => [], warningThen: () => undefined });
  const asked = (command: string) => fresh.answer({ sessionId: 'ses_fresh', memberId: 'mbr_1', projectId: 'prj_1', projectFolder: folder, language: 'zh-TW' }, { tool_name: 'Bash', tool_input: { command }, cwd: folder });
  assert.equal(decision(asked(`cat ${target}`)), undefined);
  assert.equal(decision(asked(`cat x >> ${target}`)), 'deny');
  assert.equal(decision(asked(`ls ${target} | xargs rm`)), undefined, 'xargs hides what it runs: seen once, then only noted');
});

test('npm ci where node_modules is a junction: held once with the lesson, sent again it goes through', async () => {
  const shared = core.makeFolder('shared-modules');
  mkdirSync(path.join(shared, 'three'), { recursive: true });
  writeFileSync(path.join(shared, 'three', 'package.json'), '{}');
  const link = path.join(folder, 'node_modules');
  symlinkSync(shared, link, 'junction');
  try {
    const first = await ask('npm ci');
    assert.equal(decision(first), 'deny');
    assert.match(first.hookSpecificOutput.permissionDecisionReason, /lesson:[^〕]+〕套件資料夾是捷徑時別跑乾淨安裝：node_modules 是捷徑時/);
    assert.deepEqual(await ask('npm ci'), {}, 'the same command again: nothing more is said');
    assert.ok(existsSync(path.join(shared, 'three', 'package.json')), 'nothing was run');
  } finally {
    // The junction itself, not what it points to, before the folders are removed.
    rmdirSync(link);
  }
  assert.ok(existsSync(path.join(shared, 'three', 'package.json')));
});

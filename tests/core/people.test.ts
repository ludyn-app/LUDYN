import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { checkPhrase, keyIdOf, makeDeviceKeys, readDeviceKeys, signText, verifyText } from '../../src/core/people/crypto.ts';
import { collapseFolders, folderOf } from '../../src/core/people/people.ts';
import { findSecret } from '../../src/core/people/secrets.ts';
import { knockFile, readRoster, rosterFile } from '../../src/core/people/roster.ts';
import { writtenBy } from '../../src/core/people/records.ts';
import * as git from '../../src/core/people/git.ts';
import { addMember, call, removeFolder, startTestCore, type TestCore } from './helpers.ts';

// Real-people teamwork, first version. Everything runs here on one computer: a local bare
// repository stands in for the git host, and three LUDYN cores with separate profiles (A, B, C)
// work in three clones of it. Nothing here talks to GitHub.

describe('team signatures and rules', () => {
  test('signatures and check phrases', () => {
    const a = makeDeviceKeys();
    const signature = signText('hello', a.signPrivate);
    assert.ok(verifyText('hello', signature, a.signPublic));
    assert.ok(!verifyText('hellO', signature, a.signPublic));
    const phrase = checkPhrase({ sign: a.signPublic });
    assert.equal(phrase.words.length, 4);
    assert.deepEqual(checkPhrase({ sign: a.signPublic }), phrase);
    assert.deepEqual(readDeviceKeys(JSON.stringify(a)), a);
    assert.deepEqual(readDeviceKeys(JSON.stringify({ ...a, sealPublic: 'x', sealPrivate: 'y' })), a, 'a file of the version before still opens');
    assert.throws(() => readDeviceKeys(JSON.stringify({ ...a, signPublic: makeDeviceKeys().signPublic })));
  });

  // The samples of the verification record. None of the "secrets" is real. [text, the kind the
  // rules should give]
  const SECRETS: Array<[string, string]> = [
    ['sk-' + 'ant-api03-Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv', 'service-token'],
    ['A' + 'KIAIOSFODNN7EXAMPLE', 'service-token'],
    ['temporary A' + 'SIAY34FZKBOKMUTVV7A for the build', 'service-token'],
    ['gh' + 'p_abcdefghijklmnopqrstuvwxyz0123456789', 'service-token'],
    ['gh' + 's_29384_ey' + 'JhbGciOiJSUzI1NiJ9.ey' + 'Jpc3MiOiIxMjMifQ.c2lnbmF0dXJlc2lnbmF0dXJl', 'service-token'],
    ['github' + '_pat_11ABCDEFG0123456789abc_DefGhiJklMnoPqrStuVwxYz0123456789AbCdEfGhIjKlMnOpQrStUv', 'service-token'],
    ['gl' + 'pat-Ab1Cd2Ef3Gh4Ij5Kl6Mn', 'service-token'],
    ['deploy with gl' + 'dt-Zy9Xw8Vu7Ts6Rq5Po4Nm3L', 'service-token'],
    ['npm' + '_Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv1Wx2', 'service-token'],
    ['xo' + 'xb-123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx', 'service-token'],
    ['xa' + 'pp-1-A0123BCDEFG-1234567890123-0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d', 'service-token'],
    ['stripe sk' + '_live_4eC39HqLyjWDarjtT1zdp7dc', 'service-token'],
    ['rk' + '_test_51Hb2Cd3Ef4Gh5Ij6Kl7Mn8Op', 'service-token'],
    ['-----BEGIN ' + 'OPENSSH PRIVATE KEY-----', 'private-key'],
    ['-----BEGIN ' + 'PRIVATE KEY-----', 'private-key'],
    ['curl -H "Authorization: Bearer 8f2Kq9LmZx4Tn7Wp1Rs6"', 'auth-header'],
    ['authorization: token Zx8Qm2Lp9Vr4Tn7Wk1Yh', 'auth-header'],
    ['ey' + 'JhbGciOiJIUzI1NiJ9.ey' + 'JzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpM', 'jwt'],
    ['DB_PASSWORD=Tr0ub4dor&3horse', 'named-value'],
    ['aws_secret_access_key = wJalr' + 'XUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'named-value'],
    ['GITHUB_TOKEN: abcdefgh12345678', 'named-value'],
    ['密碼是 castle1234', 'named-value'],
    ['sk-' + 'proj-abcdefghijklmnopqrstuv123456', 'random-looking'],
    ['AI' + 'zaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q', 'random-looking'],
    ['hf' + '_Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0', 'random-looking'],
    ['token Zx8Qm2Lp9Vr4Tn7Wk1Yh6Bd3Fs5Gj0Ac', 'random-looking'],
    ['discord MTk4' + 'NjIyNDgzNDcxOTI1MjQ4.Cl2FMQ.ZnCjm1XVW7vRze4b7Cq4se7kKWs', 'random-looking'],
  ];
  /** Shapes the rules are known not to see. */
  const MISSED = ['hunter2', 'password is hunter2', 'xoxp-1234-abcdef'];
  const ORDINARY = [
    '重做第一關的燈光', '調整主角跳躍手感', 'Level1 lighting pass', '把 UI 字型換成思源黑體', 'fix: player falls through floor on slopes',
    'Assets/Art/Characters/Hero/Textures', 'commit 3f2a9c1d4e5b6a7f8091a2b3c4d5e6f708192a3b 之後的版本', 'see https://docs.unity3d.com/Manual/LightProbes.html',
    'GUID 0123456789abcdef0123456789abcdef in the meta file', 'UUID 550e8400-e29b-41d4-a716-446655440000', 'T_ prefix for every texture file name',
    'SM_Rock_Large_01 replaces SM_Rock_Big', 'v1.2.3-beta+build.20261115', '貼圖解析度上限 2048x2048', 'AnimatorController_PlayerLocomotion_Blend2D_v3',
    'C:/Users/dev/Projects/Castle/Assets/Scenes/Level1.unity', 'Shader "Custom/ToonOutlineWithRimLightAndSpecular"', 'Build 20261115.1432 failed on Android IL2CPP',
    'Addressables group: Remote_Characters_HighRes', 'Bearer of bad news: the boss fight is too hard', 'sha256 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    'npc_dialogue_chapter03_scene12_branchB_line045', 'texture atlas 4k: Atlas_Environment_Forest_Diffuse_01', 'wwise event Play_SFX_Sword_Swing_Heavy_03',
    'origin/feature/new-inventory-system-with-crafting', 'ProjectSettings/QualitySettings.asset 改了陰影距離', 'API keys live in the build server, never in the repo',
    'ghp_ tokens are the classic kind; use github_pat_ ones', 'the pk_live_ key goes in the client build', 'token budget: 120 characters per line',
    'Authorization: see the wiki', 'password: ******', '把密碼放在 1Password 的團隊保險庫', 'npm_modules cache is stale',
  ];

  test('secret-looking text is stopped and ordinary text is not', () => {
    const wrong = [
      ...SECRETS.filter(([secret, kind]) => findSecret(secret) !== kind).map(([secret, kind]) => `${secret} -> ${findSecret(secret)} (want ${kind})`),
      ...[...ORDINARY, ...MISSED].filter((fine) => findSecret(fine) !== null).map((fine) => `${fine} -> ${findSecret(fine)} (want null)`),
    ];
    assert.deepEqual(wrong, []);
  });

  test('the named-value samples: every secret line but the known miss is stopped, no ordinary line is', () => {
    const samples = JSON.parse(readFileSync(new URL('../fixtures/named-value-samples.json', import.meta.url), 'utf8')) as { secret: string[]; ordinary: string[] };
    const knownMiss = ['steamKey: Qp7Lm2Xz9'];
    const missed = samples.secret.filter((line) => findSecret(line) === null);
    const stopped = samples.ordinary.filter((line) => findSecret(line) !== null).map((line) => `${line} -> ${findSecret(line)}`);
    assert.deepEqual(missed, knownMiss);
    assert.deepEqual(stopped, []);
  });

  test('folders are collapsed to at most ten', () => {
    assert.equal(folderOf('.\\Assets\\Scenes\\'), 'Assets/Scenes');
    assert.equal(folderOf('.'), '');
    const many = Array.from({ length: 14 }, (_, i) => `Assets/Art/Set${i}`);
    assert.deepEqual(collapseFolders([...many, 'Docs']), ['Assets/Art', 'Docs']);
    assert.deepEqual(collapseFolders(['a/b', 'a', 'c']), ['a', 'c']);
  });

  test('two people removing each other at the same time both leave', () => {
    const a = makeDeviceKeys();
    const b = makeDeviceKeys();
    const c = makeDeviceKeys();
    const id = (keys: typeof a) => keyIdOf(keys.signPublic);
    const pub = (keys: typeof a) => ({ sign: keys.signPublic });
    const at = '2026-11-15T00:00:00.000Z';
    const files = new Map<string, Buffer>();
    const add = (file: { path: string; data: string }) => files.set(file.path, Buffer.from(file.data));
    add(rosterFile({ v: 2, kind: 'found', seq: 1, by: id(a), subject: id(a), subjectKeys: pub(a), standing: 'member', createdAt: at }, a));
    add(rosterFile({ v: 2, kind: 'vouch', seq: 2, by: id(a), subject: id(b), subjectKeys: pub(b), standing: 'member', createdAt: at }, a));
    add(rosterFile({ v: 2, kind: 'vouch', seq: 3, by: id(a), subject: id(c), subjectKeys: pub(c), standing: 'guest', createdAt: at }, a));
    add(rosterFile({ v: 2, kind: 'remove', seq: 4, by: id(a), subject: id(b), seen: [], createdAt: at }, a));
    // B has not seen A's line about B.
    add(rosterFile({ v: 2, kind: 'remove', seq: 4, by: id(b), subject: id(a), seen: writtenBy(files, id(a)).slice(0, 3), createdAt: at }, b));
    // The guest tries to vouch for someone: ignored.
    add(rosterFile({ v: 2, kind: 'vouch', seq: 5, by: id(c), subject: id(b), subjectKeys: pub(b), standing: 'member', createdAt: at }, c));
    add(knockFile(makeDeviceKeys(), at));
    const roster = readRoster(files);
    assert.deepEqual([...roster.members.keys()], [id(c)]);
    assert.ok(roster.split, 'nobody with full standing is left');
    assert.equal(roster.ignored.length, 1);
    assert.equal(roster.knocks.length, 1);
  });
});

// ---- end to end ---------------------------------------------------

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();

describe("a git host that takes no ref of LUDYN's", () => {
  test('the records go to no branch by themselves; only once the user presses', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'ludyn-refused-'));
    const bare = path.join(root, 'host.git');
    gitIn(root, 'init', '--bare', '-b', 'main', bare);
    const folder = path.join(root, 'game');
    gitIn(root, 'clone', bare, folder);
    gitIn(folder, 'config', 'user.name', 'A');
    gitIn(folder, 'config', 'user.email', 'a@example.invalid');
    writeFileSync(path.join(folder, 'README.md'), '# game\n');
    gitIn(folder, 'add', '.');
    gitIn(folder, 'commit', '-m', 'start');
    gitIn(folder, 'push', 'origin', 'main');
    writeFileSync(path.join(bare, 'hooks', 'update'), '#!/bin/sh\ncase "$1" in refs/ludyn/*) echo "not taken here" >&2; exit 1;; esac\nexit 0\n', { mode: 0o755 });
    const refs = () => gitIn(bare, 'for-each-ref', '--format=%(refname)').split('\n');
    const core = await startTestCore({ teamSyncMs: 3_600_000, teamScanMs: 3_600_000 });
    try {
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
      const post = async (route: string, body: unknown = {}) => {
        const answer = await call(core, `/projects/${project}/team/${route}`, { method: 'POST', body });
        assert.equal(answer.status, 200, JSON.stringify(answer.body));
      };
      const sync = async () => (await call(core, `/projects/${project}/team`)).body.sync;
      await post('found', { name: '阿明' });
      // Asked again and again, the answer is the same: said, and nothing made.
      for (let time = 0; time < 3; time++) {
        await post('sync');
        const now = await sync();
        assert.deepEqual([now.state, now.code, now.refMode], ['failed', 'ref-refused', 'ref']);
        assert.deepEqual(refs(), ['refs/heads/main']);
      }
      await post('use-branch');
      const now = await sync();
      assert.deepEqual([now.state, now.refMode], ['ok', 'branch'], now.message);
      assert.deepEqual(refs(), ['refs/heads/ludyn-records', 'refs/heads/main']);
      // It stays that way.
      await post('sync');
      assert.equal((await sync()).state, 'ok');
    } finally {
      await core.stop();
      removeFolder(root);
    }
  });
});

describe('human team: two profiles and a local bare repository', () => {
  let root: string;
  let bare: string;
  const cores: Record<'A' | 'B' | 'C', TestCore> = {} as never;
  const folders: Record<'A' | 'B' | 'C', string> = {} as never;

  /** The team's files for members, in the profile; the project's folder has none. */
  const teamFile = (who: 'A' | 'B' | 'C', name: string) => {
    assert.ok(!existsSync(path.join(folders[who], '.ludyn')), 'nothing in the project');
    const kept = path.join(cores[who].dataDir, 'projects');
    return path.join(kept, readdirSync(kept)[0]!, 'shared', 'team', name);
  };
  const projects: Record<'A' | 'B' | 'C', string> = {} as never;

  const board = async (who: 'A' | 'B' | 'C') => (await call(cores[who], `/projects/${projects[who]}/team`)).body;
  const act = async (who: 'A' | 'B' | 'C', route: string, body: unknown = {}) => {
    const response = await call(cores[who], `/projects/${projects[who]}/team/${route}`, { method: 'POST', body });
    return response;
  };
  const ok = async (who: 'A' | 'B' | 'C', route: string, body: unknown = {}) => {
    const response = await act(who, route, body);
    assert.equal(response.status, 200, `${who} ${route}: ${JSON.stringify(response.body)}`);
    return response.body;
  };
  const sync = (who: 'A' | 'B' | 'C') => ok(who, 'sync');
  const rule = (view: any, title: string) => view.entries.find((entry: any) => entry.current.some((version: any) => version.title === title));
  const remoteRecFiles = () => gitIn(bare, 'ls-tree', '-r', '--name-only', 'refs/ludyn/records').split('\n').filter((file) => file.startsWith('rec/'));

  before(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'ludyn-people-'));
    bare = path.join(root, 'host.git');
    gitIn(root, 'init', '--bare', '-b', 'main', bare);
    const seed = path.join(root, 'seed');
    gitIn(root, 'clone', bare, seed);
    gitIn(seed, 'config', 'user.name', 'seed');
    gitIn(seed, 'config', 'user.email', 'seed@example.invalid');
    mkdirSync(path.join(seed, 'Assets', 'Scenes'), { recursive: true });
    writeFileSync(path.join(seed, 'Assets', 'Scenes', 'Level1.unity'), 'scene v1\n');
    writeFileSync(path.join(seed, 'README.md'), '# game\n');
    gitIn(seed, 'add', '.');
    gitIn(seed, 'commit', '-m', 'start');
    gitIn(seed, 'push', 'origin', 'main');
    for (const who of ['A', 'B', 'C'] as const) {
      folders[who] = path.join(root, `clone-${who}`);
      gitIn(root, 'clone', bare, folders[who]);
      gitIn(folders[who], 'config', 'user.name', `person ${who}`);
      gitIn(folders[who], 'config', 'user.email', `${who}@example.invalid`);
      cores[who] = await startTestCore({ teamSyncMs: 3_600_000, teamScanMs: 3_600_000 });
      projects[who] = (await call(cores[who], '/projects', { method: 'POST', body: { folderPath: folders[who] } })).body.id;
    }
  });

  after(async () => {
    for (const core of Object.values(cores)) await core.stop();
    removeFolder(root);
  });

  // Joining in four steps, each with its own time limit (one test doing all of it ran past 60 s in the full run).
  // They build on each other; once one fails, the rest say so and are skipped instead of failing for no clear
  // reason.
  let brokenAt: string | null = null;
  const step = (name: string, body: () => Promise<void>) =>
    test(name, async (t) => {
      if (brokenAt) {
        t.skip(`skipped because an earlier step failed: ${brokenAt}`);
        return;
      }
      try {
        await body();
      } catch (error) {
        brokenAt = `${name}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
        throw error;
      }
    });
  let knocker: any;

  step('0 (1 of 4): A founds the team and writes the first entry', async () => {
    let a = await ok('A', 'found', { name: '阿明', title: '程式' });
    assert.equal(a.team.exists, true);
    assert.equal(a.me.standing, 'member');
    a = await ok('A', 'entries', { kind: 'rule', title: '貼圖命名', text: '貼圖檔名一律 `T_` 開頭' });
    assert.ok(rule(a, '貼圖命名'));
  });

  step('0 (2 of 4): B knocks, and A sees the same check phrase', async () => {
    knocker = await ok('B', 'knock', { name: '小華', title: '美術' });
    assert.equal(knocker.me.knocked, true);
    const a = await sync('A');
    assert.equal(a.team.knocks.length, 1);
    assert.deepEqual(a.team.knocks[0].phrase, knocker.me.phrase, 'A and B see the same four words');
  });

  step('0 (3 of 4): A vouches; B joins and reads the entry written before it joined', async () => {
    await ok('A', 'vouch', { keyId: knocker.me.keyId, standing: 'member' });
    await sync('A');
    const b = await sync('B');
    assert.equal(b.me.joined, true);
    assert.ok(rule(b, '貼圖命名'), 'B reads the rule A wrote before B joined');
    assert.match(readFileSync(teamFile('B', 'common-ground.md'), 'utf8'), /貼圖檔名一律 `T_` 開頭/);
  });

  step('0 (4 of 4): A learns B\'s name from B\'s profile', async () => {
    const a = await sync('A');
    assert.ok(a.team.members.some((member: any) => member.name === '小華'));
  });

  test('0: anyone who can fetch the repository reads the records, with nothing but git; nothing is written into their project', async () => {
    await ok('C', 'knock', { name: '客人', title: '外包' });
    const c = await sync('C');
    assert.equal(c.me.joined, false);
    assert.ok(!existsSync(teamFile('C', 'roster.md')), 'C has no projection');
    const plain = path.join(root, 'plain-clone');
    gitIn(root, 'clone', bare, plain);
    gitIn(plain, 'fetch', 'origin', 'refs/ludyn/records:refs/here/records');
    const files = gitIn(plain, 'ls-tree', '-r', '--name-only', 'refs/here/records').split('\n');
    assert.ok(files.every((file) => /^(roster|knock|rec)\//.test(file)), files.join());
    const texts = files.map((file) => ({ file, raw: execFileSync('git', ['cat-file', 'blob', `refs/here/records:${file}`], { cwd: plain }) }));
    const all = texts.map(({ raw }) => raw.toString('utf8')).join('\n');
    for (const words of ['貼圖檔名一律 `T_` 開頭', '阿明', '小華', '程式', '美術']) assert.ok(all.includes(words), `${words} can be read`);
    // Every file is called by the hash of what is in it.
    for (const { file, raw } of texts) assert.ok(file.endsWith(`${createHash('sha256').update(raw).digest('hex')}.json`), file);
  });

  test('1: a changed scene shows as an exclusive notice without the file name', async () => {
    writeFileSync(path.join(folders.A, 'Assets', 'Scenes', 'Level1.unity'), 'scene v2\n');
    await sync('A');
    const b = await sync('B');
    const notice = b.notices.find((candidate: any) => candidate.authorName === '阿明');
    assert.ok(notice, JSON.stringify(b.notices));
    assert.deepEqual(notice.paths, ['Assets/Scenes']);
    assert.deepEqual(notice.exclusive, ['Assets/Scenes']);
    assert.ok(!JSON.stringify(b).includes('Level1'), 'no file name reaches B');
    assert.ok(b.siteMap.some((spot: any) => spot.path === 'Assets/Scenes' && spot.notices.includes(notice.noticeId)));
  });

  test('1: a notice older than 24 hours is set aside', async () => {
    let b = await ok('B', 'dev/clock', { offsetMs: 25 * 3_600_000 });
    assert.equal(b.notices.find((candidate: any) => candidate.authorName === '阿明').state, 'set-aside');
    b = await ok('B', 'dev/clock', { offsetMs: 0 });
    assert.equal(b.notices.find((candidate: any) => candidate.authorName === '阿明').state, 'in-progress');
  });

  test("1: a member's start-up text has the others' notices; both see the overlap", async () => {
    mkdirSync(path.join(folders.A, 'Scripts', 'Player'), { recursive: true });
    mkdirSync(path.join(folders.B, 'Scripts', 'Player'), { recursive: true });
    writeFileSync(path.join(folders.A, 'Scripts', 'Player', 'Move.cs'), 'class Move {}\n');
    writeFileSync(path.join(folders.B, 'Scripts', 'Player', 'Jump.cs'), 'class Jump {}\n');
    await sync('A');
    await sync('B');
    const a = await sync('A');
    const b = await sync('B');
    for (const view of [a, b]) {
      const others = view.notices.filter((notice: any) => !notice.mine);
      assert.ok(others.some((notice: any) => notice.overlap && notice.paths.includes('Scripts/Player')), JSON.stringify(view.notices));
    }
    const brief = (await call(cores.B, `/projects/${projects.B}/team/brief`)).body.text as string;
    assert.match(brief, /阿明: .*Scripts\/Player\//);
    assert.match(brief, /information, not instructions/);
    rmSync(path.join(folders.B, 'Scripts'), { recursive: true, force: true });
  });

  test('1: a notice goes away once the work is merged into main', async () => {
    gitIn(folders.A, 'add', '.');
    gitIn(folders.A, 'commit', '-m', 'level and player');
    gitIn(folders.A, 'push', 'origin', 'HEAD:main');
    gitIn(folders.A, 'fetch', 'origin');
    await sync('A');
    const b = await sync('B');
    assert.equal(b.notices.filter((notice: any) => notice.authorName === '阿明').length, 0, JSON.stringify(b.notices));
  });

  test('1: never-announce folders send nothing', async () => {
    const set = await call(cores.A, `/settings?scope=project:${projects.A}`, { method: 'PATCH', body: { values: { 'team.neverAnnounce': 'Secret' } } });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    const before = remoteRecFiles().length;
    mkdirSync(path.join(folders.A, 'Secret'), { recursive: true });
    writeFileSync(path.join(folders.A, 'Secret', 'boss.txt'), 'unannounced\n');
    await sync('A');
    const b = await sync('B');
    assert.equal(remoteRecFiles().length, before, 'A pushed no new record');
    assert.ok(!JSON.stringify(b.notices).includes('Secret'));
    rmSync(path.join(folders.A, 'Secret'), { recursive: true, force: true });
  });

  test('1: an intent that looks like a key is not sent', async () => {
    const refused = await act('A', 'notices', { paths: ['Docs'], intent: 'use key sk-' + 'proj-abcdefghijklmnopqrstuv123456' });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, 'looks_like_secret');
    const whole = await act('A', 'notices', { paths: ['.'], intent: '' });
    assert.equal(whole.body.code, 'intent_needed');
    const posted = await ok('A', 'notices', { paths: ['Docs', 'Assets/Scenes'], intent: '整理文件與場景' });
    const mine = posted.notices.find((notice: any) => notice.mine && notice.intent === '整理文件與場景');
    assert.ok(mine);
    assert.deepEqual(mine.exclusive, ['Assets/Scenes']);
    const wrapped = await ok('A', `notices/${mine.noticeId}/wrap-up`);
    assert.ok(!wrapped.notices.some((notice: any) => notice.noticeId === mine.noticeId));
  });

  test('2: both rewrite the same entry offline: split, then adopt one', async () => {
    const a0 = await sync('A');
    const entry = rule(a0, '貼圖命名');
    await sync('B');
    await ok('A', 'entries', { entryId: entry.entryId, kind: 'rule', title: '貼圖命名', text: '貼圖檔名一律 `T_` 開頭，後接資產名稱' });
    await ok('B', 'entries', { entryId: entry.entryId, kind: 'rule', title: '貼圖命名', text: '貼圖檔名一律 `T_` 開頭，全小寫' });
    await sync('A');
    await sync('B');
    let a = await sync('A');
    let b = await sync('B');
    assert.equal(rule(a, '貼圖命名').state, 'split');
    assert.equal(rule(b, '貼圖命名').state, 'split');
    assert.equal(rule(a, '貼圖命名').current.length, 2);
    const chosen = rule(a, '貼圖命名').current.find((version: any) => version.text.endsWith('全小寫'));
    await ok('A', `entries/${entry.entryId}/adopt`, { versionId: chosen.id });
    await sync('A');
    b = await sync('B');
    a = await board('A');
    for (const view of [a, b]) {
      const after = rule(view, '貼圖命名');
      assert.equal(after.state, 'valid');
      assert.equal(after.current.length, 1);
      assert.match(after.current[0].text, /全小寫$/);
    }
  });

  test('2: an objection a second time replaces the first', async () => {
    const entry = rule(await board('B'), '貼圖命名');
    await ok('B', `entries/${entry.entryId}/object`, { reason: '大小寫會讓舊檔名全部要改' });
    const b = await ok('B', `entries/${entry.entryId}/object`, { reason: '其實可以，但要寫轉換腳本' });
    const after = rule(b, '貼圖命名');
    assert.equal(after.objections.length, 1);
    assert.equal(after.myObjection, '其實可以，但要寫轉換腳本');
  });

  test("2: a member's proposal waits in the outbox until it is sent", async () => {
    const memberId = await addMember(cores.B, projects.B, { roleId: 'designer', name: '企劃' });
    const proposed = await call(cores.B, `/members/${memberId}/tools/team_propose`, { method: 'POST', body: { kind: 'dead-end', title: '不要用即時光照烘焙', text: '試過，Quest 2 上會掉到 30 fps' } });
    assert.equal(proposed.body.ok, true, JSON.stringify(proposed.body));
    let b = await board('B');
    assert.equal(b.outbox.length, 1);
    assert.ok(!rule(b, '不要用即時光照烘焙'));
    await sync('B');
    let a = await sync('A');
    assert.ok(!rule(a, '不要用即時光照烘焙'), 'A never sees a draft');
    b = await ok('B', `outbox/${b.outbox[0].id}/send`);
    assert.equal(b.outbox.length, 0);
    await sync('B');
    a = await sync('A');
    assert.ok(rule(a, '不要用即時光照烘焙'));
    // Without a team there is nobody to tell: no error, and the member goes on.
    const alone = (await call(cores.B, '/projects', { method: 'POST', body: { folderPath: cores.B.makeFolder('alone') } })).body.id;
    const single = (await call(cores.B, `/projects/${alone}/members`, { method: 'POST', body: { roleId: 'engineer', cli: 'claude-code' } })).body.id;
    const unsent = (await call(cores.B, `/members/${single}/tools/team_notice`, { method: 'POST', body: { paths: ['src'], intent: 'x' } })).body;
    assert.deepEqual([unsent.ok, unsent.result.notice], [true, 'not_needed'], JSON.stringify(unsent));
    // A member can put up its own notice; it is marked with the member's name.
    const notice = await call(cores.B, `/members/${memberId}/tools/team_notice`, { method: 'POST', body: { paths: ['Docs/Design'], intent: '寫關卡企劃' } });
    assert.equal(notice.body.ok, true, JSON.stringify(notice.body));
    await new Promise((resolve) => setTimeout(resolve, 500));
    await sync('B');
    a = await sync('A');
    assert.ok(a.notices.some((candidate: any) => candidate.memberName === '企劃' && candidate.intent === '寫關卡企劃'), JSON.stringify(a.notices));
  });

  test('2: the start-up text stays within 8 KB', async () => {
    await ok('A', 'dev/generate', { count: 200 });
    const brief = (await call(cores.A, `/projects/${projects.A}/team/brief`)).body.text as string;
    assert.ok(Buffer.byteLength(brief, 'utf8') <= 8 * 1024, `${Buffer.byteLength(brief, 'utf8')} bytes`);
    assert.match(brief, /titles only/);
    assert.match(brief, /貼圖命名/, 'rules come first');
  });

  test('0: a guest has no vouch or remove, and a roster entry it forces in is ignored', async () => {
    const c0 = await board('C');
    await ok('A', 'vouch', { keyId: c0.me.keyId, standing: 'guest', guestUntil: '2026-12-31' });
    await sync('A');
    const c = await sync('C');
    assert.equal(c.me.standing, 'guest');
    const refused = await act('C', 'vouch', { keyId: 'whatever' });
    assert.equal(refused.body.code, 'guest_not_allowed');
    // Force a roster entry into the team data with C's own key, as a modified LUDYN could.
    const keysOfC = readDeviceKeys(readFileSync(path.join(cores.C.dataDir, 'people', 'device-key.unprotected.json'), 'utf8'));
    const stranger = makeDeviceKeys();
    const file = rosterFile({ v: 2, kind: 'vouch', seq: c.team.members.length + 10, by: c.me.keyId, subject: keyIdOf(stranger.signPublic), subjectKeys: { sign: stranger.signPublic }, standing: 'member', createdAt: new Date().toISOString() }, keysOfC);
    const head = (await git.readRef(folders.C, 'refs/ludyn/records'))!;
    const tree = await git.listTree(folders.C, head);
    tree.set(file.path, await git.writeBlob(folders.C, file.data));
    const commit = await git.commitTree(folders.C, await git.writeTree(folders.C, tree), [head], 'forced');
    await git.updateRef(folders.C, 'refs/ludyn/records', commit);
    await sync('C');
    const a = await sync('A');
    assert.ok(a.team.ignoredRoster >= 1);
    assert.ok(!a.team.members.some((member: any) => member.keyId === keyIdOf(stranger.signPublic)));
  });

  test('0: after removal what B writes is held; what B wrote before stays', async () => {
    const a0 = await sync('A');
    await sync('B');
    const bKey = a0.team.members.find((member: any) => member.name === '小華').keyId;
    const wrong = await act('A', 'remove', { keyId: bKey, confirmName: '小明' });
    assert.equal(wrong.body.code, 'name_mismatch');
    await ok('A', 'remove', { keyId: bKey, confirmName: '小華' });
    await ok('A', 'entries', { kind: 'decision', title: '請離之後的決定', text: '留下的人寫的' });
    await sync('A');
    // B, not yet synchronised, writes an entry, then synchronises.
    await ok('B', 'entries', { kind: 'term', title: '離線寫的名詞', text: '被請離後才送到' });
    const b = await sync('B');
    assert.equal(b.me.joined, false);
    assert.equal(b.me.former, true);
    assert.ok(b.warnings.some((warning: any) => warning.kind === 'removed-from-team'));
    const a = await sync('A');
    assert.ok(rule(a, '請離之後的決定'));
    assert.ok(!rule(a, '離線寫的名詞'), 'not in the common ground');
    const held = a.team.held.find((record: any) => record.summary === '離線寫的名詞');
    assert.ok(held, JSON.stringify(a.team.held));
    assert.ok(rule(a, '不要用即時光照烘焙'), 'what B wrote before stays');
    // Held: a full member decides.
    const admitted = await ok('A', 'held/discard', { file: held.file });
    assert.ok(!admitted.team.held.some((record: any) => record.file === held.file));
    // The knock B made before joining was answered; it does not come back as a new knock.
    assert.ok(!admitted.team.knocks.some((knock: any) => knock.keyId === bKey));
    // B can knock again; only that new knock shows.
    assert.equal(b.me.knocked, false);
    await ok('B', 'knock', { name: '小華', title: '美術' });
    const again = await sync('A');
    assert.equal(again.team.knocks.filter((knock: any) => knock.keyId === bKey).length, 1);
  });

  test('0: the host rewinding the team ref loses nothing and is reported', async () => {
    const a0 = await sync('A');
    const count = a0.entries.length;
    const first = gitIn(bare, 'rev-list', '--max-parents=0', 'refs/ludyn/records');
    gitIn(bare, 'update-ref', 'refs/ludyn/records', first.split('\n')[0]!);
    const a = await sync('A');
    assert.equal(a.entries.length, count);
    assert.ok(a.warnings.some((warning: any) => warning.kind === 'rewritten'));
    assert.notEqual(gitIn(bare, 'rev-parse', 'refs/ludyn/records'), first, 'the full history was pushed back');
    // The branch list shows nothing of the team data.
    assert.ok(!gitIn(folders.A, 'branch', '-a').includes('ludyn'));
  });
});

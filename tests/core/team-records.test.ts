import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { keyIdOf, makeDeviceKeys, readDeviceKeys, type DeviceKeys } from '../../src/core/people/crypto.ts';
import * as git from '../../src/core/people/git.ts';
import type { Publicity } from '../../src/core/people/public-repo.ts';
import { readRecords, recordFile, writtenBy } from '../../src/core/people/records.ts';
import { peopleIn, personOf, readRoster, rosterFile, TEAM_LIMIT, type RosterBody } from '../../src/core/people/roster.ts';
import { readNamed, type NamedFile } from '../../src/core/people/signed-file.ts';
import { call, removeFolder, startTestCore, type TestCore } from './helpers.ts';

// Team records that are signed and not locked.

const at = '2026-12-20T00:00:00.000Z';
const id = (keys: DeviceKeys) => keyIdOf(keys.signPublic);
/** Short enough for a name. */
const SHORT_SECRET = 'A' + 'KIAIOSFODNN7EXAMPLE';
const SECRET = 'sk-' + 'ant-api03-Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv';

describe('the team list', () => {
  const [a, b, c, d, b2, a2] = Array.from({ length: 6 }, makeDeviceKeys) as [DeviceKeys, DeviceKeys, DeviceKeys, DeviceKeys, DeviceKeys, DeviceKeys];
  const line = (by: DeviceKeys, body: Partial<RosterBody> & Pick<RosterBody, 'kind' | 'seq' | 'subject'>, newcomer?: DeviceKeys) =>
    rosterFile({ v: 2, by: id(by), createdAt: at, ...(newcomer ? { subjectKeys: { sign: newcomer.signPublic } } : {}), ...body }, by);
  const found = line(a, { kind: 'found', seq: 1, subject: id(a), standing: 'member' }, a);
  const vouch = (by: DeviceKeys, seq: number, who: DeviceKeys, standing: 'member' | 'guest' = 'member') => line(by, { kind: 'vouch', seq, subject: id(who), standing }, who);
  const set = (...files: NamedFile[]) => new Map(files.map((file) => [file.path, Buffer.from(file.data)]));
  const on = (files: Map<string, Buffer>) => [...readRoster(files).members.keys()].sort();
  const are = (...keys: DeviceKeys[]) => keys.map(id).sort();

  test('4: a removed person cannot let a friend in afterwards, with whatever number the line has', () => {
    const removed = line(a, { kind: 'remove', seq: 3, subject: id(b), seen: [] });
    for (const seq of [2, 3, 4, 9]) assert.deepEqual(on(set(found, vouch(a, 2, b), removed, vouch(b, seq, c))), are(a), `number ${seq}`);
  });

  test('4: the friend of a removed person cannot undo it either', () => {
    const removed = line(a, { kind: 'remove', seq: 3, subject: id(b), seen: [] });
    const files = set(found, vouch(a, 2, b), removed, vouch(b, 2, c), line(c, { kind: 'remove', seq: 3, subject: id(a), seen: [found.path] }));
    assert.deepEqual(on(files), are(a));
  });

  test('what a removed person had done before stays', () => {
    const before = set(found, vouch(a, 2, b), vouch(b, 3, c));
    assert.deepEqual(on(new Map([...before, ...set(line(a, { kind: 'remove', seq: 4, subject: id(b), seen: writtenBy(before, id(b)) }))])), are(a, c));
  });

  test('a removed person let in again counts from there on', () => {
    const removed = line(a, { kind: 'remove', seq: 3, subject: id(b), seen: [] });
    assert.deepEqual(on(set(found, vouch(a, 2, b), removed, vouch(a, 4, b), vouch(b, 5, c))), are(a, b, c));
  });

  test('a file under a name that is not the hash of it does not count; the same text written another way neither', () => {
    const friend = vouch(a, 2, b);
    const other = vouch(a, 2, c);
    const swapped = set(found);
    swapped.set(friend.path, Buffer.from(other.data));
    const roster = readRoster(swapped);
    assert.deepEqual([...roster.members.keys()], are(a));
    assert.deepEqual(roster.ignored, [friend.path]);
    assert.equal(readNamed(friend.hash, Buffer.from(JSON.stringify(JSON.parse(friend.data), null, 1))), undefined);
  });

  test('a line signed by somebody else than it says does not count', () => {
    const forged = rosterFile({ v: 2, kind: 'vouch', seq: 2, by: id(a), subject: id(b), subjectKeys: { sign: b.signPublic }, standing: 'member', createdAt: at }, b);
    assert.deepEqual(on(set(found, forged)), are(a));
  });

  test('2: a teammate says it is them: new key in, old one out, one person', () => {
    const before = set(found, vouch(a, 2, b));
    const record = (title: string, keys: DeviceKeys) => recordFile({ type: 'cg', body: { title }, rosterHead: 2, createdAt: at }, keys);
    const written = record('before', b);
    const seen = writtenBy(new Map([...before, ...set(written)]), id(b));
    const files = new Map([...before, ...set(written, record('after', b), record('new', b2), line(a, { kind: 'replace', seq: 3, subject: id(b2), was: id(b), seen }, b2))]);
    const roster = readRoster(files);
    assert.deepEqual([...roster.members.keys()].sort(), are(a, b2));
    assert.equal(personOf(roster, id(b)), id(b2));
    assert.equal(roster.former.get(id(b))?.replacedBy, id(b2));
    const { records, held } = readRecords(files, roster);
    assert.deepEqual(records.map((one) => [one.body['title'], one.author, one.standing]).sort(), [['before', id(b2), 'member'], ['new', id(b2), 'member']]);
    assert.deepEqual(held.map((one) => one.body['title']), ['after'], 'what the old computer writes later is held');
  });

  test('nobody says it for themselves while others are there', () => {
    const says = line(b2, { kind: 'continue', seq: 3, subject: id(b2), was: id(b) }, b2);
    assert.deepEqual(on(set(found, vouch(a, 2, b), says)), are(a, b));
    const replace = line(b2, { kind: 'replace', seq: 3, subject: id(b2), was: id(b), seen: [] }, b2);
    assert.deepEqual(on(set(found, vouch(a, 2, b), replace)), are(a, b));
  });

  test('3: the only full member goes on with a new key; the old one stays and can put it out', () => {
    const files = set(found, vouch(a, 2, b, 'guest'), line(a2, { kind: 'continue', seq: 3, subject: id(a2), was: id(a) }, a2));
    const roster = readRoster(files);
    assert.deepEqual([...roster.members.keys()].sort(), are(a, a2, b));
    assert.equal(peopleIn(roster).size, 2);
    assert.equal(roster.members.get(id(a2))!.claims, id(a));
    const after = readRoster(new Map([...files, ...set(line(a, { kind: 'remove', seq: 4, subject: id(a2), seen: writtenBy(files, id(a2)) }))]));
    assert.deepEqual([...after.members.keys()].sort(), are(a, b));
    assert.equal(personOf(after, id(a2)), id(a2), 'it was not them');
  });

  test('a guest, or a key that was removed, cannot go on as the only member', () => {
    const guest = line(b, { kind: 'continue', seq: 3, subject: id(b), was: id(a) }, b);
    assert.deepEqual([...readRoster(set(found, vouch(a, 2, b, 'guest'), guest)).members.values()].map((one) => one.standing).sort(), ['guest', 'member']);
    const removed = line(a, { kind: 'remove', seq: 3, subject: id(b), seen: [] });
    const back = line(b, { kind: 'continue', seq: 4, subject: id(b), was: id(a) }, b);
    assert.deepEqual(on(set(found, vouch(a, 2, b), removed, back)), are(a));
  });

  test('at most six people, however many computers', () => {
    const more = Array.from({ length: TEAM_LIMIT }, makeDeviceKeys);
    const roster = readRoster(set(found, line(a2, { kind: 'continue', seq: 2, subject: id(a2), was: id(a) }, a2), ...more.map((who, i) => vouch(a, 3 + i, who))));
    assert.equal(peopleIn(roster).size, TEAM_LIMIT);
    assert.equal(roster.members.size, TEAM_LIMIT + 1);
  });

  test('a team once joined stays that one, whatever other founding line turns up', () => {
    const other = line(d, { kind: 'found', seq: 1, subject: id(d), standing: 'member' }, d);
    assert.deepEqual([...readRoster(set(found, other), found.path).members.keys()], are(a));
    assert.deepEqual([...readRoster(set(found, other), other.path).members.keys()], are(d));
  });
});

// ---- end to end, with a local bare repository as the host --------------------------------------

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
const REF = 'refs/ludyn/records';

interface Side {
  core: TestCore;
  folder: string;
  project: string;
  answer: Publicity;
  board(): Promise<any>;
  act(route: string, body?: unknown): Promise<{ status: number; body: any }>;
  ok(route: string, body?: unknown): Promise<any>;
  /** Closes and starts again; 'lost': with what it signs with gone. */
  again(change?: 'lost'): Promise<void>;
}

describe('team records between computers', () => {
  let root = '';
  const sides: Side[] = [];

  before(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'ludyn-records-'));
  });
  after(async () => {
    for (const side of sides) await side.core.stop();
    removeFolder(root);
  });

  const host = (name: string) => {
    const bare = path.join(root, `${name}.git`);
    gitIn(root, 'init', '--bare', '-b', 'main', bare);
    return bare;
  };
  const join = async (bare: string, name: string, answer: Publicity = 'not-public'): Promise<Side> => {
    const folder = path.join(root, name);
    gitIn(root, 'clone', '-q', bare, folder);
    gitIn(folder, 'config', 'user.name', name);
    gitIn(folder, 'config', 'user.email', `${name}@example.invalid`);
    const side = { folder, answer } as Side;
    side.core = await startTestCore({ teamSyncMs: 3_600_000, teamScanMs: 3_600_000, askPublic: async () => side.answer });
    sides.push(side);
    side.project = (await call(side.core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    side.board = async () => (await call(side.core, `/projects/${side.project}/team`)).body;
    side.act = (route, body = {}) => call(side.core, `/projects/${side.project}/team/${route}`, { method: 'POST', body });
    side.ok = async (route, body = {}) => {
      const response = await side.act(route, body);
      assert.equal(response.status, 200, `${name} ${route}: ${JSON.stringify(response.body)}`);
      return response.body;
    };
    side.again = async (change) => {
      await side.core.core.close();
      if (change === 'lost') rmSync(path.join(side.core.dataDir, 'people', 'device-key.unprotected.json'));
      await side.core.reopen();
      await side.ok('sync');
    };
    return side;
  };
  const titles = (view: any) => view.entries.flatMap((entry: any) => entry.current.map((version: any) => version.title)).sort();
  const kinds = (view: any) => view.warnings.map((warning: any) => warning.kind);
  /** A and B on one team, both up to date. */
  const two = async (name: string) => {
    const bare = host(name);
    const a = await join(bare, `${name}-a`);
    const b = await join(bare, `${name}-b`);
    await a.ok('found', { name: '阿明', title: '程式' });
    await b.ok('knock', { name: '小華', title: '美術' });
    await a.ok('sync');
    await a.ok('vouch', { keyId: (await b.board()).me.keyId, standing: 'member' });
    await a.ok('sync');
    await b.ok('sync');
    return { bare, a, b };
  };

  // One story in three tests, each with its own minute: side by side with everything else its many calls of git take 48 s.
  let lost: Awaited<ReturnType<typeof two>>;
  let oldKey = '';
  test('2: two on one team, and B has written something', async () => {
    lost = await two('lost');
    const { b } = lost;
    await b.ok('entries', { kind: 'rule', title: '以前寫的', text: '貼圖一律 T_ 開頭' });
    await b.ok('sync');
    oldKey = (await b.board()).me.keyId;
    assert.deepEqual(titles(await b.board()), ['以前寫的']);
  });

  test('2: B loses what it signs with: everything stays, and it cannot go on by itself', async () => {
    const { b } = lost;
    await b.again('lost');
    const view = await b.board();
    assert.notEqual(view.me.keyId, oldKey);
    assert.equal(view.me.joined, false);
    assert.equal(view.me.wasHere, '小華');
    assert.equal(view.me.onlyMember, null);
    assert.deepEqual(titles(view), ['以前寫的'], 'the earlier records are all there');
    assert.equal((await b.act('go-on')).body.code, 'not_the_only_member');
  });

  test('2: a teammate confirms, and B is one person', async () => {
    const { a, b } = lost;
    let view = await b.ok('knock', { asBefore: true });
    assert.equal(view.me.knocked, true);
    let other = await a.ok('sync');
    assert.equal(other.team.knocks.length, 1);
    assert.equal(other.team.knocks[0].saysItWas, '小華');
    assert.deepEqual(other.team.knocks[0].phrase, view.me.phrase);
    await a.ok('confirm-same', { keyId: view.me.keyId });
    await a.ok('sync');
    view = await b.ok('sync');
    assert.equal(view.me.joined, true);
    assert.equal(view.me.name, '小華');
    await b.ok('entries', { kind: 'rule', title: '之後寫的', text: '聲音一律 S_ 開頭' });
    await b.ok('sync');
    other = await a.ok('sync');
    assert.deepEqual(other.team.members.map((person: any) => person.name).sort(), ['小華', '阿明'].sort());
    assert.deepEqual(titles(other), ['之後寫的', '以前寫的'].sort());
    const authors = new Set(other.entries.flatMap((entry: any) => entry.current.map((version: any) => version.author.keyId)));
    assert.equal(authors.size, 1, 'old and new are one person');
    assert.equal(other.team.held.length, 0);
  });

  test('3: A alone loses what it signs with, says it is them, and goes on', async () => {
    const a = await join(host('alone'), 'alone-a');
    await a.ok('found', { name: '阿明', title: '程式' });
    await a.ok('entries', { kind: 'rule', title: '以前寫的', text: '貼圖一律 T_ 開頭' });
    await a.ok('sync');
    await a.again('lost');
    assert.equal((await a.board()).me.onlyMember, '阿明');
    let view = await a.ok('go-on');
    assert.equal(view.me.joined, true);
    assert.equal(view.me.name, '阿明');
    assert.equal(view.team.people, 1);
    view = await a.ok('entries', { kind: 'rule', title: '之後寫的', text: '聲音一律 S_ 開頭' });
    assert.deepEqual(titles(view), ['之後寫的', '以前寫的'].sort());
    const old = view.team.members.find((person: any) => !person.me);
    assert.equal(old.mineToo, true);
    assert.deepEqual(view.team.members.map((person: any) => person.saysItIs), [null, null], 'this computer is not told that it says it is you');
    // Lost once more: the key in between was this computer's own too.
    await a.again('lost');
    view = await a.ok('go-on');
    assert.equal(view.team.members.length, 3);
    assert.deepEqual(view.team.members.map((person: any) => person.saysItIs), [null, null, null]);
    for (const between of view.team.members.filter((person: any) => !person.me && person.keyId !== old.keyId)) await a.ok('remove', { keyId: between.keyId, confirmName: '阿明' });
    view = await a.ok('remove', { keyId: old.keyId, confirmName: '阿明' });
    assert.equal(view.team.members.length, 1);
    assert.deepEqual(titles(view), ['之後寫的', '以前寫的'].sort(), 'still there once the old computer is out');
  });

  test('3: the computer that is still there is told that another one says it is it', async () => {
    const bare = host('posing');
    const a = await join(bare, 'posing-a');
    const x = await join(bare, 'posing-x');
    await a.ok('found', { name: '阿明', title: '' });
    await x.ok('sync');
    assert.equal((await x.board()).me.onlyMember, '阿明');
    await x.ok('go-on');
    const view = await a.ok('sync');
    const posing = view.team.members.find((person: any) => !person.me);
    assert.equal(posing.saysItIs, 'me');
    await a.ok('remove', { keyId: posing.keyId, confirmName: '阿明' });
    await a.ok('sync');
    const out = await x.ok('sync');
    assert.equal(out.me.joined, false);
    assert.equal(out.me.former, true);
    assert.equal((await x.act('go-on')).body.code, 'not_the_only_member', 'a key that was removed cannot go on');
  });

  test('a key file that cannot be read: everything to read, nothing to write', async () => {
    const a = await join(host('unread'), 'unread-a');
    await a.ok('found', { name: '阿明', title: '' });
    await a.ok('entries', { kind: 'rule', title: '讀得到', text: '照樣' });
    await a.ok('sync');
    await a.core.core.close();
    const closed = gitIn(a.folder, 'rev-parse', REF);
    await a.core.reopen({ deviceKeys: null });
    const view = await a.ok('sync');
    assert.equal(view.me.readOnly, true);
    assert.deepEqual(titles(view), ['讀得到']);
    for (const [route, body] of [['entries', { kind: 'rule', title: '寫不了', text: '' }], ['knock', { name: '阿明' }], ['go-on', {}], ['found', { name: '阿明' }]] as const) {
      assert.equal((await a.act(route, body)).status, 409, route);
    }
    await a.core.core.close();
    assert.equal(gitIn(a.folder, 'rev-parse', REF), closed);
    await a.core.reopen();
    assert.equal((await a.ok('sync')).me.joined, true, 'the next start is as before');
  });

  test('4: a name used again for another content, a bad signature and a late vouch change nothing anywhere', async () => {
    const { bare, a, b } = await two('forged');
    const bKey = (await b.board()).me.keyId;
    await b.ok('entries', { kind: 'rule', title: '原本的', text: '第一版' });
    await b.ok('sync');
    await a.ok('sync');
    await a.ok('remove', { keyId: bKey, confirmName: '小華' });
    await a.ok('sync');

    // B, with a changed LUDYN, pushes what it likes on top of what is there.
    gitIn(b.folder, 'fetch', '-q', 'origin', `${REF}:refs/forged`);
    const head = gitIn(b.folder, 'rev-parse', 'refs/forged');
    const keys = readDeviceKeys(readFileSync(path.join(b.core.dataDir, 'people', 'device-key.unprotected.json'), 'utf8'));
    const tree = await git.listTree(b.folder, head);
    const entry = [...tree.keys()].find((file) => gitIn(b.folder, 'cat-file', 'blob', `${head}:${file}`).includes('第一版'))!;
    const now = new Date().toISOString();
    const page = (title: string, by: DeviceKeys) => recordFile({ type: 'cg', body: { entryId: title, kind: 'rule', title, text: '', paths: [], source: '', retired: false }, rosterHead: 2, createdAt: now }, by);
    const friend = makeDeviceKeys();
    for (const file of [
      { path: entry, data: page('換過的', keys).data },
      page('假冒的', makeDeviceKeys()),
      rosterFile({ v: 2, kind: 'vouch', seq: 3, by: bKey, subject: id(friend), subjectKeys: { sign: friend.signPublic }, standing: 'member', createdAt: at }, keys),
      page('請離之後寫的', keys),
    ]) tree.set(file.path, await git.writeBlob(b.folder, file.data));
    const forged = await git.commitTree(b.folder, await git.writeTree(b.folder, tree), [head], 'forced');
    gitIn(b.folder, 'push', '-q', 'origin', `${forged}:${REF}`);

    const view = await a.ok('sync');
    assert.deepEqual(titles(view), ['原本的']);
    assert.deepEqual(view.team.held.map((record: any) => record.summary), ['請離之後寫的']);
    assert.equal(view.team.members.length, 1);
    assert.ok(gitIn(bare, 'cat-file', 'blob', `${REF}:${entry}`).includes('第一版'), 'the changed file went back to the host as it was');
    assert.ok(kinds(view).includes('rewritten'));
    const c = await join(bare, 'forged-c');
    assert.deepEqual((await c.ok('sync')).team.members.length, 1, 'somebody who first comes now sees the same');
  });

  test('5: public: nothing reaches the host before the user said so; not known: as usual, and it is said', async () => {
    const bare = host('public');
    const a = await join(bare, 'public-a', 'public');
    await a.ok('sync');
    assert.equal((await a.act('found', { name: '阿明', title: '' })).body.code, 'repository_public');
    let view = await a.board();
    assert.deepEqual([view.visibility.answer, view.visibility.waiting, view.team.exists], ['public', true, false]);
    assert.equal(gitIn(bare, 'for-each-ref'), '');
    assert.ok(!gitIn(a.folder, 'for-each-ref').includes('ludyn'), 'nothing here either');
    await a.ok('found', { name: '阿明', title: '', evenIfPublic: true });
    assert.ok(gitIn(bare, 'for-each-ref').includes(REF));

    const unknown = await join(host('unknown'), 'unknown-a', 'unknown');
    await unknown.ok('sync');
    await unknown.ok('found', { name: '阿明', title: '' });
    view = await unknown.board();
    assert.deepEqual([view.visibility.answer, view.visibility.waiting, view.team.exists], ['unknown', false, true]);
  });

  test('5: a repository that became public: reading goes on, sending waits for the user, also when LUDYN closes', async () => {
    const bare = host('opened');
    const a = await join(bare, 'opened-a');
    const b = await join(bare, 'opened-b');
    await a.ok('found', { name: '阿明', title: '' });
    await b.ok('knock', { name: '小華', title: '' });
    await a.core.core.close();
    a.answer = 'public';
    await a.core.reopen();
    let view = await a.ok('sync');
    assert.equal(view.visibility.waiting, true);
    assert.equal(view.team.knocks.length, 1, 'reading goes on');
    const onHost = gitIn(bare, 'rev-parse', REF);
    await a.ok('entries', { kind: 'rule', title: '還沒送', text: '' });
    await a.ok('sync');
    assert.equal(gitIn(bare, 'rev-parse', REF), onHost);
    view = await a.ok('send-to-public', { send: false });
    assert.equal(view.visibility.saidNo, true);
    await a.again();
    assert.equal(gitIn(bare, 'rev-parse', REF), onHost, 'closing sent nothing');
    assert.equal((await a.board()).visibility.waiting, true);
    await a.ok('send-to-public', { send: true });
    assert.notEqual(gitIn(bare, 'rev-parse', REF), onHost);
    await a.again();
    assert.equal((await a.board()).visibility.waiting, false, 'asked once');
    a.answer = 'not-public';
    await a.again();
    a.answer = 'public';
    await a.again();
    assert.equal((await a.board()).visibility.waiting, true, 'closed and opened again: asked again');
  });

  test('6: only records of the version before: said, founded again, and they stay as they are', async () => {
    const bare = host('earlier');
    const a = await join(bare, 'earlier-a');
    const blob = await git.writeBlob(a.folder, 'locked by the version before');
    const old = await git.commitTree(a.folder, await git.writeTree(a.folder, new Map([['roster/000001-aaaa.json', blob]])), [], 'old team data');
    gitIn(a.folder, 'update-ref', 'refs/ludyn/team', old);
    gitIn(a.folder, 'push', '-q', 'origin', 'refs/ludyn/team', `${old}:refs/heads/ludyn-team`);
    let view = await a.ok('sync');
    assert.deepEqual([view.team.exists, view.team.earlier], [false, true]);
    const b = await join(bare, 'earlier-b');
    assert.equal((await b.ok('sync')).team.earlier, true, 'somebody who only cloned the repository is told as well');
    view = await a.ok('found', { name: '阿明', title: '' });
    assert.deepEqual([view.team.exists, view.team.earlier], [true, false]);
    for (const [where, ref] of [[a.folder, 'refs/ludyn/team'], [bare, 'refs/ludyn/team'], [bare, 'refs/heads/ludyn-team']] as const) assert.equal(gitIn(where, 'rev-parse', ref), old);
  });

  test('7: what is shaped like a credential is not sent on any path, and what LUDYN sends by itself says so', async () => {
    const bare = host('secret');
    const a = await join(bare, 'secret-a');
    writeFileSync(path.join(a.folder, 'readme.md'), 'x\n');
    gitIn(a.folder, 'add', '.');
    gitIn(a.folder, 'commit', '-q', '-m', 'start');
    gitIn(a.folder, 'push', '-q', 'origin', 'HEAD:main');
    assert.equal((await a.act('found', { name: SHORT_SECRET, title: '' })).body.code, 'looks_like_secret');
    await a.ok('found', { name: '阿明', title: '' });
    for (const [route, body] of [
      ['profile', { name: '阿明', title: SHORT_SECRET }],
      ['entries', { kind: 'rule', title: SECRET, text: '' }],
      ['entries', { kind: 'rule', title: '規則', text: SECRET }],
      ['entries', { kind: 'rule', title: '規則', text: '', source: SECRET }],
      ['notices', { paths: ['Docs'], intent: SECRET }],
      ['notices', { paths: [`Docs/${SECRET}`], intent: '整理' }],
    ] as const) {
      const answer = await a.act(route, body);
      assert.equal(answer.body.code, 'looks_like_secret', `${route} ${JSON.stringify(body)}: ${JSON.stringify(answer.body).slice(0, 200)}`);
    }
    // The automatic notice.
    mkdirSync(path.join(a.folder, SECRET));
    writeFileSync(path.join(a.folder, SECRET, 'one.txt'), 'x\n');
    let view = await a.ok('sync');
    assert.ok(kinds(view).includes('notice-not-sent'), JSON.stringify(view.warnings));
    assert.equal(view.notices.length, 0);
    view = await a.ok('sync');
    assert.equal(kinds(view).filter((kind: string) => kind === 'notice-not-sent').length, 1, 'said once');
    // The automatic shift note at closing: it names the branch.
    gitIn(a.folder, 'checkout', '-q', '-b', `fix/${SECRET}`);
    await a.again();
    view = await a.board();
    assert.ok(kinds(view).includes('note-not-sent'), JSON.stringify(view.warnings));
    for (const where of [a.folder, bare]) {
      for (const file of gitIn(where, 'ls-tree', '-r', '--name-only', REF).split('\n')) assert.ok(!gitIn(where, 'cat-file', 'blob', `${REF}:${file}`).includes(SECRET), file);
    }
  });
});

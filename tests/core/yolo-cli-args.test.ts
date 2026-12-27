import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { antigravityAdapter } from '../../src/core/adapters/antigravity.ts';
import type { LaunchRequest } from '../../src/core/adapters/adapter.ts';
import { claudeCodeAdapter } from '../../src/core/adapters/claude-code.ts';
import { codexAdapter } from '../../src/core/adapters/codex.ts';
import { call, makeFakeClis, ptyHost, startTestCore, until } from './helpers.ts';

// Turning YOLO on gives no CLI any flag (no --yolo, --dangerously-…, auto approve) and changes no CLI setting. Each of
// the three CLIs is started before and after YOLO is on, through the real launch path with the stand-in CLI; what each
// was started with (arguments, the files they point at, and every environment variable) is the same apart from the
// per-start IDs and secrets.

const clis = makeFakeClis(['claude', 'codex', 'agy']);
const env = { ...clis.env, FAKECLI_FULL_ENV: '1' };
const NAMES = { 'claude-code': 'claude', codex: 'codex', antigravity: 'agy' } as const;

/** One start's arguments with what differs on every start (IDs, tokens, ports) put in words. */
function normalized(args: string[]): string[] {
  return args.map((argument) =>
    argument
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
      .replace(/\b(ses|mbr|prj)_[A-Za-z0-9_-]+/g, '<$1>')
      .replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:<port>')
      .replace(/[A-Za-z0-9_-]{32,}/g, '<secret>'),
  );
}

/** The files a start points at (the settings file Claude Code gets, for one), read as they were, normalized too. */
function filesOf(args: string[]): string[] {
  return args.filter((argument) => /\.(json|md|toml)$/i.test(argument)).map((file) => {
    try {
      return normalized([readFileSync(file, 'utf8')])[0]!;
    } catch {
      return '';
    }
  });
}

describe('YOLO gives the CLIs nothing', () => {
  test('Claude Code, Codex and Antigravity are started with the same arguments, setting files and environment before and after YOLO is on', async () => {
    // The stand-in is a batch file, which cannot take a line break in an argument (antigravity.test.ts does the same).
    const oneLine = { ...antigravityAdapter, plan: (input: LaunchRequest) => { const plan = antigravityAdapter.plan(input); return { ...plan, args: plan.args.map((arg) => arg.replace(/\n/g, ' ⏎ ')) }; } };
    const core = await startTestCore({ terminalHost: ptyHost(), env, adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: oneLine } });
    try {
      const api = async (method: string, route: string, body?: unknown) => {
        const answer = await call(core, route, { method, body });
        assert.ok(answer.status < 400, `${method} ${route}: ${answer.status} ${JSON.stringify(answer.body)}`);
        return answer.body;
      };
      const project = (await api('POST', '/projects', { folderPath: core.makeFolder('stardust') })).id as string;
      const members: Array<{ id: string; cli: keyof typeof NAMES }> = [];
      for (const cli of Object.keys(NAMES) as Array<keyof typeof NAMES>) {
        members.push({ id: (await api('POST', `/projects/${project}/members`, { roleId: 'engineer', cli, name: cli })).id, cli });
      }
      const startAll = async () => {
        const seen: Record<string, { args: string[]; files: string[]; env: Record<string, string> }> = {};
        for (const member of members) {
          await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' });
          const session = (await until(() => api('GET', `/members/${member.id}`), (body) => body.session?.state === 'running', `${member.cli} running`, 30_000)).session.id as string;
          // This start's own record, found by its session (a PID can be handed out again: yolo-cli-args hang, 2026-12-15).
          const record = (await until(async () => clis.records(NAMES[member.cli]).find((one) => one.env['LUDYN_SESSION_ID'] === session), (found) => found !== undefined, `${member.cli} recorded`, 10_000))!;
          const full = (record as { fullEnv?: Record<string, string> }).fullEnv ?? {};
          seen[member.cli] = { args: normalized(record.args), files: filesOf(record.args), env: Object.fromEntries(Object.keys(full).sort().map((name) => [name, normalized([full[name]!])[0]!])) };
          await api('DELETE', `/sessions/${session}`);
          await until(() => api('GET', `/members/${member.id}`), (body) => body.session?.state !== 'running', `${member.cli} stopped`, 30_000);
        }
        return seen;
      };
      const before = await startAll();
      await api('POST', '/yolo', { length: '1h' });
      assert.ok((await api('GET', '/yolo')).now, 'YOLO is on');
      const after = await startAll();
      for (const member of members) {
        console.log(`${member.cli}: ${before[member.cli]!.args.length} arguments, ${before[member.cli]!.files.filter(Boolean).length} setting files, ${Object.keys(before[member.cli]!.env).length} environment variables`);
        assert.ok(before[member.cli]!.args.length >= 4, `${member.cli}: something to compare`);
        assert.ok(Object.keys(before[member.cli]!.env).length >= 5, `${member.cli}: an environment to compare`);
        assert.equal(Object.keys(after[member.cli]!.env).some((name) => /yolo|dangerously|auto[-_ ]?approve|bypass/i.test(name)), false, `${member.cli}: no such variable`);
        assert.deepEqual(after[member.cli], before[member.cli], member.cli);
        assert.equal(after[member.cli]!.args.some((argument) => /yolo|dangerously|auto[-_ ]?approve|approve-for-me|bypass/i.test(argument)), false, `${member.cli}: no such flag`);
      }
      await api('DELETE', '/yolo');
    } finally {
      await core.stop();
    }
  });
});

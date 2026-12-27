import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { gitProcessesStarted } from '../../src/core/people/git.ts';
import { call, startTestCore } from '../../tests/core/helpers.ts';

// Diagnostic: how many git processes the core starts while LUDYN sits idle with ten projects of each kind. The first
// look at a project is not idling, so each kind settles for 45 seconds and is then counted for 120. Not part of npm
// test (about 12 minutes): node --test scripts/diagnostics/design-git-processes.test.ts. Asserts nothing. (Until
// 2026-12-08 it counted the first look too: the 30 it gave were that, three for each project, once.)

const PROJECTS = 10;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const KINDS = ['design doc only', 'wiki quoting a file', 'team, no remote', 'team, with a remote'] as const;

for (const kind of KINDS) {
  test(kind, { timeout: 400_000 }, async () => {
    const core = await startTestCore();
    try {
      for (let index = 0; index < PROJECTS; index += 1) {
        const folder = core.makeFolder(`game-${index}`);
        const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: folder, windowsHide: true, stdio: 'pipe' });
        git('init', '-q', '-b', 'main');
        mkdirSync(path.join(folder, 'src'));
        writeFileSync(path.join(folder, 'src', 'save.txt'), 'one\ntwo\n');
        git('add', '.');
        git('commit', '-q', '-m', 'first');
        if (kind === 'team, with a remote') {
          const bare = core.makeFolder(`remote-${index}`);
          execFileSync('git', ['init', '-q', '--bare', '-b', 'main'], { cwd: bare, windowsHide: true });
          git('remote', 'add', 'origin', bare);
          git('push', '-q', 'origin', 'main');
        }
        const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
        const ok = async (route: string, body: unknown) => {
          const answer = await call(core, route, { method: 'POST', body });
          if (answer.status >= 300) throw new Error(`${route}: ${JSON.stringify(answer.body)}`);
          return answer.body;
        };
        if (kind === 'design doc only') await ok(`/projects/${project}/design-doc`, { title: 'x', chapters: [{ title: '核心循環', numbers: false }] });
        if (kind === 'wiki quoting a file') {
          const page = await ok(`/projects/${project}/wiki`, { titleZh: 'x' });
          await ok(`/wiki/${page.id}/blocks`, { content: 'x', sources: [{ kind: 'file', ref: 'src/save.txt#L1-L2' }] });
        }
        if (kind.startsWith('team')) await ok(`/projects/${project}/team/found`, { name: 't', title: '' });
      }
      await wait(45_000);
      const before = gitProcessesStarted();
      await wait(120_000);
      console.log(`[git-processes] ${kind}: ${PROJECTS} projects, ${((gitProcessesStarted() - before) / 2).toFixed(1)} a minute`);
    } finally {
      await core.stop();
    }
  });
}

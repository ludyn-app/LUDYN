// The formal compile: the same as `npm run compile`, with LUDYN_FORMAL_BUILD=1, so the development path to test keys is
// left out; then scripts/check-formal-build.mjs makes sure. `npm run build` uses this.

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { SETTINGS } from '../src/shared/settings.ts';

const root = path.resolve(import.meta.dirname, '..');
const env = { ...process.env, LUDYN_FORMAL_BUILD: '1' };
const run = (command, args) => spawnSync(command, args, { cwd: root, env, stdio: 'inherit', shell: true }).status ?? 1;
if (run('npx', ['electron-vite', 'build']) !== 0) process.exit(1);
// What was built in, for packaging for release to check (scripts/lib/release-check.mjs): whether each key is there, and
// the addresses themselves (not secret).
writeFileSync(path.join(root, 'dist', 'build-info.json'), JSON.stringify({
  formal: true,
  updatePublicKey: !!env.LUDYN_BUILD_UPDATE_PUBLIC_KEY,
  feedbackUrl: env.LUDYN_BUILD_FEEDBACK_URL ?? '',
  marketContact: SETTINGS['market.contact'].default,
}, null, 2));
process.exit(run('node', ['scripts/check-formal-build.mjs']));

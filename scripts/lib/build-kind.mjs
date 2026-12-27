// Which build the smokes are about to run (2026-12-06). A formal build (npm run build) has no development path
// to test keys, a fake update server, or other test switches (scripts/check-formal-build.mjs); a development
// build (npm run compile) has. The built main process is read for one of those switch names.
//   import { isFormalBuild, skipOnFormalBuild } from './lib/build-kind.mjs';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');

/** True when dist/main was built by npm run build (no LUDYN_TEST_UPDATE_GITHUB anywhere in it). */
export function isFormalBuild() {
  const folder = path.join(root, 'dist', 'main');
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(c?js|mjs)$/.test(name)) files.push(full);
    }
  };
  walk(folder);
  return !files.some((file) => readFileSync(file, 'utf8').includes('LUDYN_TEST_UPDATE_GITHUB'));
}

/** 設定 › 手機 is there only with a mailbox. One nobody answers at is enough to look at the page. */
export const mailboxEnv = { LUDYN_TEST_MAILBOX: 'http://127.0.0.1:10' };
export const settingsTabs = (tabs) => (skipsStepOnFormalBuild('設定 › 手機', 'this tab is there only with a mailbox built in') ? tabs.filter((tab) => tab !== 'phone') : tabs);

/**
 * For a smoke whose every step needs a development-only switch: on a formal build it says so, as it is, and ends
 * without running (scripts/smoke-all.mjs lists it as "skip": neither passed nor failed). On a development build it
 * returns and the smoke runs.
 */
export function skipOnFormalBuild(name, why) {
  if (!isFormalBuild()) return;
  console.log(`SKIPPED on the formal build: ${name} needs the development build (${why}). Run it after npm run compile.`);
  process.exit(0);
}

/**
 * For one step that needs a development-only switch, in a smoke whose other steps run on both builds: true on a formal
 * build, and says so in its own words ("STEP SKIPPED", not "SKIPPED": scripts/smoke-all.mjs counts the smoke by its
 * other steps and lists the step).
 */
export function skipsStepOnFormalBuild(step, why) {
  if (!isFormalBuild()) return false;
  console.log(`STEP SKIPPED on the formal build: ${step} needs the development build (${why}).`);
  return true;
}

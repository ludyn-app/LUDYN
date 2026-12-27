// Which CLI did each leftover smoke or test profile start? Reads only LUDYN's own temporary profiles in
// %TEMP% (folders named ludyn-*, smoke-*), never a CLI's files. For every session in a profile's database it
// reads that session's saved terminal screen:
// - the stand-in prints "FAKE claude|codex|agy READY";
// - a real CLI's screen title is its own executable (claude.exe, codex.exe, agy.exe);
// - anything else is counted as "neither" (a terminal that showed only its first control codes, or cmd.exe).
// Prints counts only: no path, no screen text, no user name.
//   node scripts/diagnostics/scan-cli-sessions.mjs
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const temp = process.env.TEMP;
const databases = [];
const walk = (dir, depth) => {
  if (depth > 4) return;
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const full = path.join(dir, name);
    if (name === 'studio.sqlite' && path.basename(dir) === 'state') databases.push(full);
    else {
      try {
        if (statSync(full).isDirectory() && name !== 'node_modules' && name !== '.git') walk(full, depth + 1);
      } catch {
        // gone meanwhile
      }
    }
  }
};
for (const name of readdirSync(temp)) if (name.startsWith('ludyn-') || name.startsWith('smoke-')) walk(path.join(temp, name), 1);

const groups = {};
let sessions = 0;
for (const file of databases) {
  let rows = [];
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    rows = db.prepare('SELECT s.id, m.cli FROM sessions s JOIN members m ON m.id = s.member_id').all();
    db.close();
  } catch {
    continue;
  }
  const group = path.relative(temp, file).split(path.sep)[0].replace(/-[A-Za-z0-9]{6}$/, '');
  groups[group] ??= { profiles: 0, sessions: 0, standIn: 0, realExecutable: 0, neither: 0, noScreen: 0 };
  groups[group].profiles++;
  for (const row of rows) {
    sessions++;
    const entry = groups[group];
    entry.sessions++;
    const screen = path.join(path.dirname(path.dirname(file)), 'state', 'screens', `${row.id}.txt`);
    if (!existsSync(screen)) {
      entry.noScreen++;
      continue;
    }
    const text = readFileSync(screen, 'utf8');
    if (/FAKE (claude|codex|agy) READY/.test(text)) entry.standIn++;
    else if (/\b(claude|codex|agy)\.exe\b/i.test(text)) entry.realExecutable++;
    else entry.neither++;
  }
}
const withSessions = Object.fromEntries(Object.entries(groups).filter(([, entry]) => entry.sessions > 0).sort());
console.log(JSON.stringify({ scannedAt: new Date().toISOString(), profiles: databases.length, sessions, groupsWithSessions: withSessions }, null, 2));

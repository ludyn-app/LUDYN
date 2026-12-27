import { readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

// Where LUDYN keeps things.
//
//   %LOCALAPPDATA%\LUDYN\            the profile: one whole set of the user's LUDYN data.
//   │                                Local, not Roaming: what is in here (folder paths, terminal
//   │                                screens, files for CLIs) only makes sense on this PC.
//   ├─ settings.jsonc                the one file a person is meant to open; named like its screen
//   ├─ projects\<project>\          one project: settings.jsonc, shared\ (what members' CLIs read) and files\
//   ├─ state\                        what LUDYN remembers. Back this up; do not delete it.
//   │   ├─ studio.sqlite             projects, members, sessions, drafts
//   │   └─ screens\<session>.txt     what each member's terminal last showed
//   ├─ handoff\<member>\             files handed to a CLI at start; rewritten every start
//   ├─ agy-seats\                    which running agy belongs to which session; emptied at every start
//   └─ browser\                     the browser engine's own files; safe to delete
//
// In a project's own folder LUDYN writes nothing the user did not ask for there (places/places.ts).
//
// Another profile is chosen when LUDYN starts: LUDYN.exe --profile=<folder>

export const PROFILE_SWITCH = '--profile=';

/** The profile folder for this run: the one named on the command line, or the usual place. */
export function resolveProfile(argv: readonly string[], localAppData: string): string {
  const named = argv.find((argument) => argument.startsWith(PROFILE_SWITCH))?.slice(PROFILE_SWITCH.length).trim();
  return named ? path.resolve(named) : path.join(localAppData, 'LUDYN');
}

export interface ProfilePlaces {
  home: string;
  settingsFile: string;
  database: string;
  screensDir: string;
  browserDir: string;
  handoffDir(memberId: string): string;
  screenFile(sessionId: string): string;
  /** Everything LUDYN keeps about one project outside the database. */
  projectDir(projectId: string): string;
  projectSettingsFile(projectId: string): string;
}

export function placesIn(home: string): ProfilePlaces {
  const state = path.join(home, 'state');
  const projectDir = (projectId: string) => path.join(home, 'projects', projectId);
  return {
    home,
    settingsFile: path.join(home, 'settings.jsonc'),
    database: path.join(state, 'studio.sqlite'),
    screensDir: path.join(state, 'screens'),
    browserDir: path.join(home, 'browser'),
    handoffDir: (memberId) => path.join(home, 'handoff', memberId),
    screenFile: (sessionId) => path.join(state, 'screens', `${sessionId}.txt`),
    projectDir,
    projectSettingsFile: (projectId) => path.join(projectDir(projectId), 'settings.jsonc'),
  };
}

// ---- pictures attached to messages -----------------------------------------------------------

/** Named for what is in it, so someone who finds it in their project knows what it is. */
export const PICTURES_FOLDER = 'message-pictures';
/** A conversation is rarely continued after a month; until then the CLI may read a picture again. */
export const KEEP_PICTURES_FOR_DAYS = 30;

/** `base`: the project's shared part of the profile; an earlier LUDYN's were in the project's own folder. */
export const picturesDir = (base: string) => path.join(base, PICTURES_FOLDER);

/** Deletes pictures older than KEEP_PICTURES_FOR_DAYS. Returns how many were deleted. */
export function removeOldPictures(base: string, now: number = Date.now()): number {
  const dir = picturesDir(base);
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      if (now - statSync(file).mtimeMs > KEEP_PICTURES_FOR_DAYS * 24 * 60 * 60 * 1000) {
        rmSync(file, { force: true });
        removed++;
      }
    } catch {
      // Gone or locked: leave it for next time.
    }
  }
  return removed;
}

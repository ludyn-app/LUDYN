import type { ApiRequest, Router } from '../http/router.ts';
import { ApiError, unprocessable } from '../errors.ts';
import { dataLossOf, meetsMatch, onlyReads } from './before-acting.ts';
import type { LessonGuard, Who } from './lesson-guard.ts';

// The check before acting: Claude Code's PreToolUse hook asks here, and the lesson panel's 「試試看」 tries a match on a
// command line.

export interface LessonGuardRouteDeps {
  guard: LessonGuard;
  /** Who a running session is: its member, project, the project's folder, the member's language. */
  who(sessionId: string): Who | undefined;
  projectFolder(projectId: string): string;
}

// 試試看 is the user's: a member must not use it to learn which commands would be held.
function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can do this.");
}

const words = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string' && one.trim() !== '').slice(0, 10).map((one) => one.slice(0, 80)) : []);

export function registerLessonGuardRoutes(router: Router, deps: LessonGuardRouteDeps): void {
  // Called by the member's own CLI (Claude Code; Codex and Antigravity CLI through a hook file the user agreed to) with
  // the session's token, as the design doc guard is. Whatever goes wrong, the answer is {} and the command goes on: a
  // body that does not read included.
  router.add(
    'POST',
    '/sessions/:sessionId/lesson-guard',
    async (request) => {
      const body = await request.readJsonObject().catch(() => ({}) as Record<string, unknown>);
      let who: Who | undefined;
      try {
        who = deps.who(request.params['sessionId']!);
      } catch {
        who = undefined;
      }
      return { status: 200, body: deps.guard.answer(who, body) };
    },
    { access: 'session-signal' },
  );

  // 「試試看」: would this command line meet this match, and would it delete or overwrite (so be held each time,
  // not once in a session)? The match is the one typed in the panel, saved or not. Nothing is recorded.
  // LUDYN's own window only.
  router.add('POST', '/projects/:projectId/lesson-match-test', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const line = typeof body['line'] === 'string' ? body['line'].slice(0, 2000) : '';
    if (line.trim() === '') throw unprocessable('invalid_line', 'line is the command to try.');
    const match = (body['match'] && typeof body['match'] === 'object' ? body['match'] : {}) as Record<string, unknown>;
    const commands = words(match['commands']);
    const paths = words(match['paths']);
    if (commands.length + paths.length === 0) throw unprocessable('invalid_match', 'match needs commands or paths.');
    const folder = deps.projectFolder(request.params['projectId']!);
    const met = meetsMatch({ kind: 'command', line }, { commands, paths }, { projectFolder: folder, cwd: folder });
    // Files are not looked at here: a > is told as "would overwrite" only for a file that is there when it runs.
    // reads: a match that is only paths notes a command that only reads, and does not hold it.
    return { status: 200, body: { met, loses: dataLossOf(line, () => false), reads: commands.length === 0 && onlyReads(line) } };
  });
}

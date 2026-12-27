import { ApiError, conflict, unprocessable } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import { DesignIncompleteError, DesignProblemsError, type DesignDocs } from './docs.ts';
import { exportDoc, type ExportLabels } from './export.ts';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chapterState, DEFAULT_FOLDER, frontMatterKeyCount, hasConflictMarkers, normalize, parseChapter, parseToc, readableText, sha256 } from './format.ts';
import type { DesignLinks } from './links.ts';
import { startingForApi } from './starting.ts';
import type { DesignTemplates } from './templates.ts';
import type { DesignWatch } from './watch.ts';
import type { DesignScraps } from './scraps.ts';
import { settleProblem, splitConflict } from './conflicts.ts';
import type { DesignRedrafts } from './redrafts.ts';
import type { AnswerInput, DesignRounds } from './rounds.ts';
import { guardDecision } from './guard.ts';
import { fill, LINK_QUEST_NOTE, README_LINE, type Language } from './say.ts';
import { designFolderPlace, diffLines, type DesignStore } from './store.ts';

// The design doc's HTTP routes for LUDYN's window (docs/api/design-doc.md). Everything that changes the doc or a
// decision on it answers only LUDYN's own window (members have no route to it; the phone app, which sends the API
// revision header, cannot either). Reads are open to the app's token.

export interface DesignRouteDeps {
  store: DesignStore;
  docs: DesignDocs;
  rounds: DesignRounds;
  redrafts: DesignRedrafts;
  links: DesignLinks;
  templates: DesignTemplates;
  watch: DesignWatch;
  scraps: DesignScraps;
  /** Throws not found for an unknown project. */
  projectId(id: string): string;
  interfaceLanguage(): Language;
  /** The member and project of a running session (for the write guard hook), or undefined. */
  sessionMember(sessionId: string): { memberId: string; projectId: string } | undefined;
  memberLanguage(memberId: string): Language;
  /** The user pressed Fetch on the Git page for this project in this run. */
  fetched(projectId: string): boolean;
  /** A chapter's number goals as lines for the export. */
  goalLines?(projectId: string, chapterId: string): string[];
}

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can change the design doc.");
}

const str = (value: unknown) => (typeof value === 'string' ? value : undefined);

export function registerDesignRoutes(router: Router, deps: DesignRouteDeps): void {
  const { store, docs, rounds, redrafts, links, templates, watch, scraps } = deps;
  const line = () => README_LINE[deps.interfaceLanguage()];
  const pid = (request: ApiRequest) => deps.projectId(request.params['projectId']!);

  // conflict: the file on disk has git conflict markers. The accepted version never has them: a save or adopting an
  // outside change with them is refused.
  const diskConflict = (projectId: string, chapterId: string) => {
    const disk = store.diskState(projectId, chapterId);
    return disk.state === 'changed' && hasConflictMarkers(disk.text);
  };

  // redraftId: a redraft written again replaces the one waiting, so "one waits" alone does not change.
  const redraftOf = (projectId: string, chapterId: string) => {
    const waiting = redrafts.waitingFor(projectId, chapterId);
    return { redraftWaiting: waiting !== null, ...(waiting ? { redraftId: waiting.redraftId } : {}) };
  };

  /** The doc for the window: the contents, every chapter with its state, open items and disk state. */
  const overview = (projectId: string) => {
    const doc = store.doc(projectId);
    // files: chapter files not taken in yet, each with conflict (git conflict markers on disk), so the screen can show
    // them before the first confirmation or before adding them to the contents (new field).
    const fileView = (folder: string, names: string[]) => names.map((file) => ({ file, conflict: hasConflictMarkers(readFileSync(path.join(folder, file), 'utf8')) }));
    if (!doc) {
      // Not recorded yet: a doc already in the default folder waits for its first confirmation. The same two
      // checks as a recorded folder: a design-doc that is a junction out of the project is refused, not read.
      const folder = designFolderPlace(store.docBase(projectId), DEFAULT_FOLDER);
      const names = existsSync(folder) ? readdirSync(folder).filter((name) => name.toLowerCase().endsWith('.md') && name.toLowerCase() !== 'readme.md') : [];
      return names.length > 0 ? { exists: true, folder: DEFAULT_FOLDER, confirmed: false, chapters: [], files: fileView(folder, names) } : { exists: false };
    }
    const contents = docs.contents(projectId);
    // earlierFolders: earlier folders whose files LUDYN gave front matter, kept until the user dismisses them.
    // Present only when there are any.
    const earlier = store.earlierFolders(projectId);
    return {
      exists: true,
      folder: doc.folder,
      confirmed: doc.confirmedAt !== null,
      ...(earlier.length > 0 ? { earlierFolders: earlier } : {}),
      files: fileView(store.folderPath(projectId), contents.notListed),
      title: contents.title,
      targetPlayTime: contents.targetPlayTime,
      order: contents.files,
      notListed: contents.notListed,
      chapters: store.chapters(projectId).map((c) => {
        const accepted = store.accepted(projectId, c.chapterId)!;
        const chapter = parseChapter(accepted.text);
        const open = rounds.openItems(projectId, c.chapterId);
        return { chapterId: c.chapterId, file: c.file, title: chapter.title, revision: c.revision, state: chapterState(chapter, open), openItems: open, numbers: chapter.numbers, ...(chapter.market ? { market: true } : {}), disk: store.diskState(projectId, c.chapterId).state, conflict: diskConflict(projectId, c.chapterId), ...redraftOf(projectId, c.chapterId) };
      }),
    };
  };

  router.add('GET', '/projects/:projectId/design-doc', (request) => {
    const projectId = pid(request);
    // Reading the overview also looks at HEAD once (from the reflog; a git process only when there is none).
    void watch.headTick(projectId).catch(() => {});
    return { status: 200, body: overview(projectId) };
  });
  // What a folder the user picks for a new design doc holds (the start form): free; a README.md already there (Create
  // would answer file_exists); or a design doc already there (chapter files listed in a README.md: "use it?"). Read
  // only; the folder name is checked like everywhere (invalid_folder).
  router.add('GET', '/projects/:projectId/design-doc/folder-state', (request) => {
    const projectId = pid(request);
    const folder = request.query.get('folder') ?? DEFAULT_FOLDER;
    const place = designFolderPlace(store.docBase(projectId), folder);
    const readme = path.join(place, 'README.md');
    // A chapter file: one with its chapter: line, or one the README's contents lists (a doc written elsewhere may have
    // no first lines yet). Other .md files in the folder do not count.
    const listed = existsSync(readme) ? new Set(parseToc(readFileSync(readme, 'utf8')).files.map((file) => file.toLowerCase())) : new Set<string>();
    const chapters = existsSync(place)
      ? readdirSync(place).filter((name) => {
          const lower = name.toLowerCase();
          if (!lower.endsWith('.md') || lower === 'readme.md') return false;
          if (listed.has(lower)) return true;
          try {
            return frontMatterKeyCount(readFileSync(path.join(place, name), 'utf8'), 'chapter') === 1;
          } catch {
            return false;
          }
        }).length
      : 0;
    const state = !existsSync(readme) ? 'free' : chapters > 0 ? 'doc' : 'readme';
    return { status: 200, body: { folder, state, chapters } };
  });
  // The window has the design doc page open (open: true) or not (open: false); while open, HEAD is looked at every 5
  // seconds for this project only, lapsing unless said again within 2 minutes.
  router.add('POST', '/projects/:projectId/design-doc/viewing', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    if (typeof body['open'] !== 'boolean') throw unprocessable('invalid_viewing', 'open must be true or false.');
    watch.viewing(pid(request), body['open']);
    return { status: 204 };
  });
  router.add('POST', '/projects/:projectId/design-doc', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const chapters = Array.isArray(body['chapters']) ? (body['chapters'] as Array<Record<string, unknown>>).map((c) => ({ title: String(c?.['title'] ?? ''), numbers: c?.['numbers'] === true, market: c?.['market'] === true })) : [];
    const folder = str(body['folder']);
    const target = body['targetPlayTime'] === null ? null : str(body['targetPlayTime']);
    docs.create(pid(request), { inProject: body['inProject'] === true, ...(folder !== undefined ? { folder } : {}), title: String(body['title'] ?? ''), ...(target !== undefined ? { targetPlayTime: target } : {}), chapters, readingLine: line() });
    return { status: 201, body: overview(pid(request)) };
  });
  // The user dismissed the earlier folders' lists (the button's words come with the screen).
  router.add('DELETE', '/projects/:projectId/design-doc/earlier-folders', (request) => {
    windowOnly(request);
    store.dismissEarlierFolders(pid(request));
    return { status: 204 };
  });
  // The first-open page: a design doc not confirmed yet, read only.
  router.add('GET', '/projects/:projectId/design-doc/first-look', (request) => ({ status: 200, body: docs.firstLook(pid(request), request.query.get('folder') ?? undefined) }));
  router.add('POST', '/projects/:projectId/design-doc/confirm', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    try {
      // earlierFolder: after switching folders, the earlier folder's files LUDYN had given front matter. Present only
      // when there are such files.
      const report = docs.confirmWithReport(pid(request), str(body['folder']));
      return { status: 200, body: { confirmed: true, chapters: report.chapters, ...(report.earlierFolder ? { earlierFolder: report.earlierFolder } : {}) } };
    } catch (error) {
      // Nothing confirmed: which files to fix first, each with its problem (new response fields).
      if (error instanceof DesignProblemsError) return { status: 422, body: { code: error.code, confirmed: false, problems: error.problems } };
      // Stopped while writing: which files are done and which are not; running it again goes on.
      if (error instanceof DesignIncompleteError) return { status: 500, body: { code: error.code, confirmed: false, written: error.written, notWritten: error.notWritten, ...(error.earlierFolder ? { earlierFolder: error.earlierFolder } : {}) } };
      throw error;
    }
  });
  router.add('PATCH', '/projects/:projectId/design-doc', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const input: { title?: string; targetPlayTime?: string | null } = {};
    if (body['title'] !== undefined) input.title = String(body['title']);
    if (body['targetPlayTime'] !== undefined) input.targetPlayTime = body['targetPlayTime'] === null ? null : String(body['targetPlayTime']);
    docs.setDoc(pid(request), input, line());
    return { status: 200, body: overview(pid(request)) };
  });
  router.add('POST', '/projects/:projectId/design-doc/chapters', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 201, body: docs.addChapter(pid(request), { title: String(body['title'] ?? ''), numbers: body['numbers'] === true, market: body['market'] === true }, line()) };
  });
  router.add('POST', '/projects/:projectId/design-doc/contents', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 200, body: docs.addToContents(pid(request), String(body['file'] ?? ''), line()) };
  });
  router.add('PUT', '/projects/:projectId/design-doc/order', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    if (!Array.isArray(body['files']) || !(body['files'] as unknown[]).every((f) => typeof f === 'string')) throw unprocessable('invalid_order', 'files must be a list of file names.');
    docs.reorder(pid(request), body['files'] as string[], line());
    return { status: 200, body: overview(pid(request)) };
  });

  // ---- one chapter ----
  router.add('GET', '/projects/:projectId/design-doc/chapters/:chapterId', (request) => {
    const projectId = pid(request);
    const chapterId = request.params['chapterId']!;
    const accepted = store.accepted(projectId, chapterId);
    if (!accepted) throw new ApiError(404, 'chapter_not_found', 'No such chapter.');
    const disk = store.diskState(projectId, chapterId);
    return {
      status: 200,
      body: {
        chapterId,
        file: accepted.file,
        revision: accepted.revision,
        title: parseChapter(accepted.text).title,
        text: readableText(accepted.text),
        // frontMatter: the lines before text, as they are (LF), so the editor can give back the whole file that PUT
        // …/text takes: frontMatter + the edited text.
        frontMatter: (() => {
          const all = normalize(accepted.text);
          return all.slice(0, all.length - readableText(accepted.text).length);
        })(),
        disk: disk.state,
        // Changed outside: the difference from the accepted version to the disk. diskHash: what settle-conflict asks
        // for, also when the markers cannot be split and the conflict route has no sides to give (merge it yourself
        // from the file as it is).
        ...(disk.state === 'changed' ? { outsideDiff: diffLines(accepted.text, disk.text), diskHash: sha256(normalize(disk.text)) } : {}),
        conflict: diskConflict(projectId, chapterId),
        history: store.history(projectId, chapterId).map((r) => ({ revision: r.revision, source: r.source, keptOnly: r.keptOnly, authorKind: r.authorKind, authorId: r.authorId, at: r.at })),
        openQuestions: rounds.openQuestions(projectId, chapterId),
        // cards: the right column's question cards, with what each shows.
        cards: rounds.cards(projectId, chapterId),
        // builtDifferently: the open "built differently" items with the names the card shows (who said it, the member
        // 請〈隊員〉… asks).
        builtDifferently: links.openBuiltDifferently(projectId, chapterId).map((item) => ({ ...item, byName: rounds.memberName(item.by), memberName: rounds.memberName(item.memberId) })),
        // redraft: the redraft waiting for the user on this chapter, or null.
        redraft: redrafts.waitingFor(projectId, chapterId),
      },
    };
  });
  router.add('PUT', '/projects/:projectId/design-doc/chapters/:chapterId/text', async (request) => {
    windowOnly(request);
    const projectId = pid(request);
    const chapterId = request.params['chapterId']!;
    const body = await request.readJsonObject();
    const accepted = store.accepted(projectId, chapterId);
    if (!accepted) throw new ApiError(404, 'chapter_not_found', 'No such chapter.');
    if (typeof body['text'] !== 'string') throw unprocessable('invalid_text', 'text must be the whole chapter as a string.');
    // The chapter id line cannot change: checked in the store (keepsChapterId), for every path that writes a chapter.
    // A redraft named here must be one of this chapter's.
    if (typeof body['redraftId'] === 'string' && !redrafts.belongsTo(body['redraftId'], projectId, chapterId)) throw new ApiError(404, 'redraft_not_found', 'No such redraft.');
    // The editor gives the whole file (front matter included, as it was read); it is written only over the accepted
    // version, otherwise the answer says the chapter changed outside and nothing is written.
    const result = store.write(projectId, chapterId, accepted.file, body['text'], 'user', { kind: 'user', id: '' });
    if (typeof body['redraftId'] === 'string' && result.written) redrafts.markEditedThenAccepted(body['redraftId']);
    return { status: 200, body: result.written ? { written: true, revision: result.revision } : { written: false, disk: result.outside.state } };
  });
  router.add('POST', '/projects/:projectId/design-doc/chapters/:chapterId/rename', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 200, body: docs.rename(pid(request), request.params['chapterId']!, String(body['title'] ?? ''), line()) };
  });
  router.add('PATCH', '/projects/:projectId/design-doc/chapters/:chapterId/flags', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const flags: { ready?: boolean; numbers?: boolean; market?: boolean } = {};
    if (typeof body['market'] === 'boolean') flags.market = body['market'];
    if (typeof body['ready'] === 'boolean') flags.ready = body['ready'];
    if (typeof body['numbers'] === 'boolean') flags.numbers = body['numbers'];
    return { status: 200, body: docs.setFlags(pid(request), request.params['chapterId']!, flags) };
  });
  router.add('DELETE', '/projects/:projectId/design-doc/chapters/:chapterId', (request) => {
    windowOnly(request);
    docs.remove(pid(request), request.params['chapterId']!, line());
    return { status: 204 };
  });
  // "刪掉的章節" in the title bar's "⋯": the deleted chapters that can come back.
  router.add('GET', '/projects/:projectId/design-doc/deleted', (request) => ({ status: 200, body: { chapters: store.deletedChapters(pid(request)) } }));
  router.add('POST', '/projects/:projectId/design-doc/chapters/:chapterId/restore', (request) => {
    windowOnly(request);
    return { status: 200, body: docs.restore(pid(request), request.params['chapterId']!, line()) };
  });
  // The two sides of a git conflict on disk, for "用我這邊", "用合併進來的" and "我來合併". diskHash names the text
  // shown, so settling refuses a file changed again since.
  router.add('GET', '/projects/:projectId/design-doc/chapters/:chapterId/conflict', (request) => {
    const projectId = pid(request);
    const disk = store.diskState(projectId, request.params['chapterId']!);
    if (disk.state !== 'changed') throw conflict('no_conflict', 'This chapter has no whole git conflict on disk.');
    const sides = splitConflict(disk.text);
    if (!sides) throw conflict('no_conflict', 'This chapter has no whole git conflict on disk.');
    // cannotUse: per side, the existing code it would be refused with when written back as it is, or null. The same
    // judgement as settling (settleProblem).
    const chapterId = request.params['chapterId']!;
    const cannotUse = { ours: settleProblem(sides.ours, chapterId), theirs: settleProblem(sides.theirs, chapterId), both: settleProblem(sides.both, chapterId) };
    return { status: 200, body: { ...sides, cannotUse, diskHash: sha256(normalize(disk.text)) } };
  });
  router.add('POST', '/projects/:projectId/design-doc/chapters/:chapterId/settle-conflict', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const diskHash = str(body['diskHash']);
    const text = str(body['text']);
    if (!diskHash || text === undefined) throw unprocessable('invalid_settle', 'Send diskHash and text.');
    return { status: 200, body: { revision: store.settleConflict(pid(request), request.params['chapterId']!, diskHash, text) } };
  });
  // Where a chapter's change on disk came from (git, with the commit, or unknown).
  router.add('GET', '/projects/:projectId/design-doc/chapters/:chapterId/change-source', async (request) => ({ status: 200, body: { source: await watch.sourceOf(pid(request), request.params['chapterId']!) } }));
  router.add('POST', '/projects/:projectId/design-doc/chapters/:chapterId/adopt-outside', async (request) => {
    windowOnly(request);
    const projectId = pid(request);
    const chapterId = request.params['chapterId']!;
    // Recorded as git's only when the change is known to come from git; otherwise as an outside change.
    const source = await watch.sourceOf(projectId, chapterId);
    return { status: 200, body: { revision: store.adoptOutside(projectId, chapterId, source.kind === 'git' ? 'git' : 'outside') } };
  });
  router.add('POST', '/projects/:projectId/design-doc/chapters/:chapterId/revert-outside', (request) => {
    windowOnly(request);
    return { status: 200, body: { kept: store.revertOutside(pid(request), request.params['chapterId']!) } };
  });

  // ---- this chapter's history (page 10) ---------------------------------------------------------------------------
  // One version of the chapter: its readable text and how it differs from the version in use now (line by line).
  router.add('GET', '/projects/:projectId/design-doc/chapters/:chapterId/history/:revision', (request) => {
    const projectId = pid(request);
    const chapterId = request.params['chapterId']!;
    const accepted = store.accepted(projectId, chapterId);
    if (!accepted) throw new ApiError(404, 'chapter_not_found', 'No such chapter.');
    const wanted = Number(request.params['revision']);
    const version = store.history(projectId, chapterId).find((one) => one.revision === wanted);
    if (!version) throw new ApiError(404, 'revision_not_found', 'No such version of this chapter.');
    return { status: 200, body: { revision: version.revision, text: readableText(version.text), diff: diffLines(readableText(accepted.text), readableText(version.text)) } };
  });
  // 拿回來: that version's text becomes the chapter's version (the user's change, a new version); the one in use stays in
  // the history. The chapter's first lines stay as they are now (an older version's 可以做了 or code does not come back).
  // Written only while the disk holds the version in use, as every save.
  router.add('POST', '/projects/:projectId/design-doc/chapters/:chapterId/history/:revision/bring-back', (request) => {
    windowOnly(request);
    const projectId = pid(request);
    const chapterId = request.params['chapterId']!;
    const accepted = store.accepted(projectId, chapterId);
    if (!accepted) throw new ApiError(404, 'chapter_not_found', 'No such chapter.');
    const wanted = Number(request.params['revision']);
    const version = store.history(projectId, chapterId).find((one) => one.revision === wanted);
    if (!version) throw new ApiError(404, 'revision_not_found', 'No such version of this chapter.');
    const now = normalize(accepted.text);
    const head = now.slice(0, now.length - readableText(accepted.text).length);
    const result = store.write(projectId, chapterId, accepted.file, head + readableText(version.text), 'user', { kind: 'user', id: '' });
    return { status: 200, body: result.written ? { written: true, revision: result.revision } : { written: false, disk: result.outside.state } };
  });

  // ---- newer on the remote (page 10) ------------------------------------------------------------------------------
  // Compared only after the user pressed Fetch on the Git page in this run (fetched: false until then, nothing read).
  // Each chapter the upstream changed: the newest such commit, whether the file has uncommitted changes here, and
  // what the remote changed: the file as committed here against the upstream's, line by line, read only. Changes made
  // here and not committed are not shown as the remote's (they are what the commit-or-stash line is about).
  router.add('GET', '/projects/:projectId/design-doc/remote', async (request) => {
    const projectId = pid(request);
    if (!deps.fetched(projectId) || !store.doc(projectId)) return { status: 200, body: { fetched: deps.fetched(projectId), chapters: [] } };
    const newer = await watch.remoteNewer(projectId);
    const chapters = newer.map((one) => ({ chapterId: one.chapterId, commit: one.commit, author: one.author, at: one.at, localChanged: one.localChanged, diff: diffLines(readableText(one.base), readableText(one.text)) }));
    return { status: 200, body: { fetched: true, chapters } };
  });

  // ---- rounds, answers, redrafts ----------------------------------------------------------------------------------
  // What the "請隊員追問" dialog offers for a scope: ?chapters=a,b, or the whole doc without it.
  router.add('GET', '/projects/:projectId/design-rounds/dialog', (request) => {
    const listed = (request.query.get('chapters') ?? '').split(',').map((one) => one.trim()).filter((one) => one !== '');
    return { status: 200, body: rounds.dialog(pid(request), listed) };
  });
  router.add('POST', '/projects/:projectId/design-rounds', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const chapters = Array.isArray(body['chapters']) ? (body['chapters'] as unknown[]).filter((c): c is string => typeof c === 'string') : [];
    return { status: 201, body: rounds.start(pid(request), { memberId: String(body['memberId'] ?? ''), chapters, whole: body['whole'] === true }) };
  });
  router.add('GET', '/design-rounds/:roundId', (request) => {
    const round = rounds.roundView(request.params['roundId']!);
    if (!round) throw new ApiError(404, 'round_not_found', 'No such round.');
    return { status: 200, body: round };
  });
  router.add('POST', '/design-questions/:questionId/answer', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    let input: AnswerInput;
    if (typeof body['answer'] === 'string') input = { answer: body['answer'] };
    else if (body['leftOpen'] === true) input = { leftOpen: true };
    else if (body['open'] === true) input = { open: true };
    else if (body['skip'] === true) input = typeof body['reason'] === 'string' ? { skip: true, reason: body['reason'] } : { skip: true };
    else throw unprocessable('invalid_answer', 'Give answer, leftOpen: true, skip: true, or open: true.');
    rounds.answer(request.params['questionId']!, input);
    // offerTarget: the answer to offer as the book's target play time; the screen asks "要寫進企劃書的目標遊玩時長嗎？" and only the
    // user's button writes it (PATCH /design-doc). 204 when none.
    const offer = rounds.targetOffer(request.params['questionId']!);
    return offer === null ? { status: 204 } : { status: 200, body: { offerTarget: offer } };
  });
  // The user's own question on a passage ("這段有疑問").
  router.add('POST', '/projects/:projectId/design-doc/chapters/:chapterId/questions', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const quote = str(body['quote']);
    const questionId = rounds.addUserQuestion(pid(request), request.params['chapterId']!, { question: str(body['question']) ?? '', ...(quote !== undefined ? { quote } : {}) });
    return { status: 201, body: { questionId } };
  });
  router.add('POST', '/design-rounds/:roundId/send-answers', (request) => {
    windowOnly(request);
    return { status: 200, body: rounds.sendAnswers(request.params['roundId']!) };
  });

  // ---- starting chapters and the user's templates -----------------------------------------------------------------
  // The menu: the user's templates first (most recently changed first), then LUDYN's starting chapters (provisional).
  // Only the Chinese hint is in the answer until then.
  router.add('GET', '/design-templates', () => ({ status: 200, body: { mine: templates.list(), starting: startingForApi() } }));
  router.add('POST', '/projects/:projectId/design-templates', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 201, body: templates.save(pid(request), { name: str(body['name']) ?? '', withHints: body['withHints'] === true, replace: body['replace'] === true }) };
  });
  router.add('PATCH', '/design-templates/:templateId', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 200, body: templates.rename(request.params['templateId']!, str(body['name']) ?? '') };
  });
  router.add('DELETE', '/design-templates/:templateId', (request) => {
    windowOnly(request);
    templates.delete(request.params['templateId']!);
    return { status: 204 };
  });
  router.add('POST', '/design-templates/:templateId/restore', (request) => {
    windowOnly(request);
    return { status: 200, body: templates.restore(request.params['templateId']!) };
  });

  // ---- start links ------------------------------------------------------------------------------------------------
  // Where a link's passage stands now: unchanged, changed (with what is under its heading now), not found, or its
  // chapter deleted. The passage at the start is always in the answer.
  router.add('GET', '/design-links/:linkId', (request) => ({ status: 200, body: links.where(request.params['linkId']!) }));
  // The quest detail's 出處: the links a quest was started from.
  router.add('GET', '/quests/:questId/design-links', (request) => ({ status: 200, body: { links: links.ofQuest(request.params['questId']!) } }));
  // The stamps under a chapter's passages: its links with their work attached.
  router.add('GET', '/projects/:projectId/design-doc/chapters/:chapterId/links', (request) => {
    const projectId = pid(request);
    const chapterId = request.params['chapterId']!;
    if (!store.accepted(projectId, chapterId)) throw new ApiError(404, 'chapter_not_found', 'No such chapter.');
    return { status: 200, body: { links: links.ofChapter(projectId, chapterId) } };
  });
  // A scrap sent into a chapter.
  router.add('GET', '/projects/:projectId/design-doc/scraps/:scrapId/prefill', (request) => ({ status: 200, body: scraps.prefill(pid(request), request.params['scrapId']!) }));
  router.add('POST', '/projects/:projectId/design-doc/chapters/:chapterId/scraps', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    // under: null or absent for the end of the chapter, or a list of heading names; anything else is an argument error,
    // not quietly the end of the chapter.
    const rawUnder = body['under'];
    const isPath = Array.isArray(rawUnder) && rawUnder.length > 0 && rawUnder.every((part) => typeof part === 'string');
    if (rawUnder !== undefined && rawUnder !== null && !isPath) throw unprocessable('invalid_argument', 'under must be null or a list of heading names.');
    const under = isPath ? (rawUnder as string[]) : null;
    const result = scraps.send(pid(request), request.params['chapterId']!, { scrapId: str(body['scrapId']) ?? '', text: str(body['text']) ?? '', under, bringOpenQuestions: body['bringOpenQuestions'] === true });
    // As the save route answers: written false when the chapter changed outside (nothing written).
    return { status: 200, body: 'outside' in result ? { written: false } : { written: true, ...result } };
  });
  router.add('GET', '/projects/:projectId/design-doc/chapters/:chapterId/scrap-sources', (request) => ({ status: 200, body: { sources: scraps.sourcesOfChapter(pid(request), request.params['chapterId']!) } }));
  router.add('GET', '/projects/:projectId/design-doc/scrap-sources', (request) => ({ status: 200, body: { sources: scraps.sourcesOfProject(pid(request)) } }));
  router.add('GET', '/projects/:projectId/scraps/:scrapId/design-sources', (request) => ({ status: 200, body: { sources: scraps.sourcesOfScrap(pid(request), request.params['scrapId']!) } }));
  // The window makes the link from a passage first (so the quest's text can name it), starts the work as usual, then
  // attaches the quest or drawer note it made.
  router.add('POST', '/projects/:projectId/design-links', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const projectId = pid(request);
    const linkId = links.create(projectId, str(body['chapterId']) ?? '', str(body['passage']) ?? '', {});
    const view = links.where(linkId);
    // questNote: the line for the end of the quest's text, in the interface language, filled with the doc folder,
    // the chapter's file and the link id (the dialog prefills it; the user may change it).
    const file = store.accepted(projectId, view.chapterId)?.file ?? '';
    const questNote = fill(LINK_QUEST_NOTE[deps.interfaceLanguage()], { folder: store.doc(projectId)?.folder ?? '', file, link: linkId });
    return { status: 201, body: { ...view, questNote } };
  });
  router.add('POST', '/design-links/:linkId/attach', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const questId = str(body['questId']);
    const drawerNoteId = str(body['drawerNoteId']);
    links.attach(request.params['linkId']!, { ...(questId !== undefined ? { questId } : {}), ...(drawerNoteId !== undefined ? { drawerNoteId } : {}) });
    return { status: 204 };
  });
  // Links of quests not accepted yet whose passage changed since the start.
  router.add('GET', '/projects/:projectId/design-links/changed', (request) => ({ status: 200, body: { links: links.changedSinceStart(pid(request)) } }));
  // The user noticed on the hand-over slip that it was built differently.
  router.add('POST', '/design-links/:linkId/built-differently', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    return { status: 201, body: { questionId: links.builtDifferently(request.params['linkId']!, str(body['note']) ?? '', 'user') } };
  });
  // "告訴〈隊員〉企劃書改了": the line into the terminal of the member holding the quest.
  router.add('POST', '/design-links/:linkId/tell-member', (request) => {
    windowOnly(request);
    links.tellMember(request.params['linkId']!);
    return { status: 204 };
  });
  // Closing a "built differently" item: doc_fixed ("改好了") or doc_is_right ("企劃書是對的，不用改", with a reason).
  router.add('POST', '/design-questions/:questionId/close', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    const outcome = body['outcome'];
    if (outcome !== 'doc_fixed' && outcome !== 'doc_is_right') throw unprocessable('invalid_outcome', 'outcome must be "doc_fixed" or "doc_is_right".');
    links.closeBuiltDifferently(request.params['questionId']!, outcome, str(body['reason']));
    return { status: 204 };
  });
  // instructionLike: the added lines that read like an instruction to an AI, marked beside the diff, not blocking.
  // threeWay: when the chapter changed after the redraft was written, the base, the chapter now and the redraft, for
  // the three-way view; null otherwise. redoSentForCurrent and reopenBlocked: whether "照新版重寫" was already sent on the
  // chapter's current version, and why "重新打開" would be refused now (the code reopen answers), or null.
  router.add('GET', '/design-redrafts/:redraftId', (request) => {
    const id = request.params['redraftId']!;
    return { status: 200, body: { text: redrafts.text(id), instructionLike: redrafts.instructionLike(id), threeWay: redrafts.threeWay(id), redoSentForCurrent: redrafts.redoSentForCurrent(id), reopenBlocked: redrafts.reopenBlocked(id), ...redrafts.view(id) } };
  });
  // "請〈隊員〉照新版重寫" and "重新打開". The first puts the line in the member's terminal; the second brings a redraft
  // not taken back to waiting while the chapter has not changed since.
  router.add('POST', '/design-redrafts/:redraftId/redo-on-new', (request) => {
    windowOnly(request);
    redrafts.redoOnNew(request.params['redraftId']!);
    return { status: 204 };
  });
  router.add('POST', '/design-redrafts/:redraftId/reopen', (request) => {
    windowOnly(request);
    redrafts.reopen(request.params['redraftId']!);
    return { status: 204 };
  });
  router.add('POST', '/design-redrafts/:redraftId/accept', (request) => {
    windowOnly(request);
    // The author is the member the redraft record names, never an id the request brings.
    return { status: 200, body: redrafts.accept(request.params['redraftId']!) };
  });
  router.add('POST', '/design-redrafts/:redraftId/not-taken', async (request) => {
    windowOnly(request);
    const body = await request.readJsonObject();
    redrafts.notTaken(request.params['redraftId']!, str(body['reason']));
    return { status: 204 };
  });

  // ---- Claude Code's PreToolUse hook on file-writing tools (best effort) ------------------------------------------
  // Called by the member's own Claude Code with the session's token; answers a deny for a write into the design doc
  // folder, nothing otherwise. A session that is not running, or a project with no doc, gets nothing (writes go on).
  router.add(
    'POST',
    '/sessions/:sessionId/design-guard',
    async (request) => {
      const body = await request.readJsonObject().catch(() => ({}));
      const who = deps.sessionMember(request.params['sessionId']!);
      const doc = who ? store.doc(who.projectId) : undefined;
      // A folder that fails the checks (outside the project since it was recorded) is no design doc folder: nothing
      // to guard, the write goes on; every other route refuses to touch it.
      let folder: string | null = null;
      try {
        folder = who && doc ? store.folderPath(who.projectId) : null;
      } catch {
        folder = null;
      }
      return { status: 200, body: guardDecision(body, folder, who ? deps.memberLanguage(who.memberId) : 'en') };
    },
    { access: 'session-signal' },
  );

  // ---- export: the labels are the window's words in the user's language ----
  router.add('POST', '/projects/:projectId/design-doc/export', async (request) => {
    const body = await request.readJsonObject();
    const format = body['format'] === 'html' ? 'html' : body['format'] === 'markdown' ? 'markdown' : null;
    if (!format) throw unprocessable('invalid_format', 'format must be "markdown" or "html".');
    const labels = body['labels'] as ExportLabels | undefined;
    const ok = labels && typeof labels.targetPlayTime === 'string' && typeof labels.notSet === 'string' && typeof labels.openQuestions === 'string' && typeof labels.sources === 'string' && labels.states && ['not_written', 'draft', 'questions_open', 'ready'].every((s) => typeof (labels.states as Record<string, unknown>)[s] === 'string');
    if (!ok) throw unprocessable('invalid_labels', 'labels must give targetPlayTime, notSet, openQuestions, sources and the four states.');
    return { status: 200, body: exportDoc(store, rounds, pid(request), { format, showState: body['showState'] === true, includeOpenQuestions: body['includeOpenQuestions'] === true, labels: { ...labels, goals: typeof labels.goals === 'string' ? labels.goals : undefined }, goalsOf: (chapterId) => deps.goalLines?.(pid(request), chapterId) ?? [] }) };
  });
}

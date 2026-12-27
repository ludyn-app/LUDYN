import { ApiError } from '../errors.ts';
import type { Drawer } from './drawer.ts';
import type { Teamwork } from './teamwork.ts';
import type { People } from '../people/people.ts';
import type { Bench } from '../knowledge/bench.ts';
import type { Shelf } from '../knowledge/shelf.ts';
import type { Wiki } from '../knowledge/wiki.ts';
import type { SystemMaps } from '../knowledge/system-maps.ts';
import type { MemberRow } from '../members/member-store.ts';
import { HAND_OVER_SENTENCE } from '../design/tools.ts';
import { PER_TURN_IN, type EstimateInput, type LessonsFromWork } from '../knowledge/lessons-from-work.ts';
import { pictureInFiles, pictureRule } from './pictures.ts';
import { AnswerWithPicture } from './tool-answer.ts';
import { PER_TURN_IN as SIMULATIONS_PER_TURN_IN, SIMULATION_REMINDER, type Numbers, type TurnInSimulations } from '../simulation/numbers.ts';

// The tools a member's CLI can call (names, parameters and results are the design's). They are
// offered over MCP, the public protocol both CLIs speak; this file is the list of tools and the
// three protocol methods a tool server needs. Who is calling is not something the caller says:
// it follows from the token the call came with.

export const TOOL_SERVER_NAME = 'ludyn';
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(memberId: string, args: Record<string, unknown>): unknown;
}


const text = { type: 'string' };
const files = { type: 'array', items: { type: 'string' }, description: 'Paths of files that belong with it. LUDYN records the paths; it does not copy the files.' };

/** What a turn-in without `learned` gets back. */
export const LEARNED_REMINDER = 'Was there anything in this quest you will need next time? If so, write it down with put_on_shelf. / 這件有沒有下次用得到的事？有的話用 `put_on_shelf` 記下。';

/**
 * What a turn-in gets back when it said nothing about a lesson the member pulled in full or a rule it was given in this
 * quest. {refs} is the list of those lessons.
 */
export const lessonReportReminder = (refs: string[]) =>
  `You said nothing in lesson_report about ${refs.join(', ')}. Next time, say for each whether you followed it, did not (and why) or did not use it. / 這次交件沒有在 lesson_report 說到 ${refs.join('、')}。下次請逐則說照做、沒照（為什麼）或沒用上。`;

interface SimulationsRead extends TurnInSimulations {
  together: ReturnType<Numbers['estimatesTogether']>;
  missing: boolean;
}

/** Reads a turn-in's simulations; an error while reading leaves the turn-in as if none had come, and says so. */
function readSimulations(numbers: Numbers, projectId: string, memberId: string, questId: string, raw: unknown, own: EstimateInput[]): { estimates: EstimateInput[]; read: SimulationsRead } {
  try {
    const read = numbers.readTurnIn(projectId, raw);
    const together = numbers.estimatesTogether(projectId, read.estimates, own, PER_TURN_IN);
    return { estimates: together.estimates, read: { ...read, together, missing: read.runIds.length === 0 && numbers.expects(projectId, memberId, questId, own) } };
  } catch (error) {
    console.error('[core] a turn-in\'s simulations could not be read', error);
    const refused = raw === undefined || raw === null ? [] : [{ simulation: '', reason: 'LUDYN could not read the simulations this time. The turn-in went through without them.' }];
    return { estimates: own, read: { runIds: [], estimates: [], refused, together: { estimates: own, replaced: [], left: [] }, missing: false } };
  }
}

/** Keeps which simulations came with a turn-in, and what the member is told about them. */
function keepSimulations(numbers: Numbers, memberId: string, questId: string, { read }: { read: SimulationsRead }): Record<string, unknown> {
  let refused = read.refused;
  try {
    numbers.attach(questId, memberId, read.runIds, read.missing);
  } catch (error) {
    console.error('[core] a turn-in\'s simulations could not be kept', error);
    refused = [...refused, ...read.runIds.map((simulation) => ({ simulation, reason: 'LUDYN could not keep it with the turn-in this time.' }))];
  }
  return {
    ...(read.runIds.length > 0 ? { simulations: read.runIds } : {}),
    ...(refused.length > 0 ? { simulations_refused: refused } : {}),
    ...(read.together.replaced.length > 0 ? { estimates_from_simulation: read.together.replaced } : {}),
    ...(read.together.left.length > 0 ? { estimates_left_out: read.together.left } : {}),
    ...(read.missing ? { simulation_reminder: SIMULATION_REMINDER } : {}),
  };
}

export function teamTools(
  teamwork: Teamwork,
  drawer: Drawer,
  skills?: { report(memberId: string, code: string, outcome: 'followed' | 'deviated' | 'unused', note?: string): void },
  designReport?: (memberId: string, questId: string, reports: unknown) => void,
  /** What the member says about the lessons of this quest; returns the refs it said nothing about. */
  lessonReport?: (memberId: string, questId: string, reports: unknown) => string[],
  /** Findings, estimates and measured values of a turn-in. */
  fromWork?: LessonsFromWork,
  /** Goals and simulations. */
  numbers?: Numbers,
): Tool[] {
  return [
    {
      name: 'quest_open',
      description: 'Record the piece of work you are doing as a quest in your hands, when ⟦user⟧ gave it to you by typing and it has no quest yet.',
      inputSchema: { type: 'object', properties: { title: { ...text, description: 'One line.' }, about: { ...text, description: 'What it is about (optional).' } }, required: ['title'] },
      run: (memberId, args) => ({ quest_id: teamwork.open(memberId, args).id }),
    },
    {
      name: 'whats_in_my_hands',
      description: 'List the quests in your hands and the ones up next for you, each with the latest hand-over note. Call it first when you start.',
      inputSchema: { type: 'object', properties: {} },
      run: (memberId) => ({ quests: teamwork.mine(memberId) }),
    },
    {
      name: 'quest_read',
      description: 'Read the whole trail of a quest: who had it, what each hand-over note said, and the file paths that came with them.',
      inputSchema: { type: 'object', properties: { quest_id: text }, required: ['quest_id'] },
      run: (memberId, args) => {
        const quest = teamwork.read(memberId, args['quest_id']);
        return {
          quest_id: quest.id,
          title: quest.title,
          about: quest.about,
          // A member, a service member, or "boss" only when it is really with the user.
          holder: quest.holder.kind === 'boss' ? 'boss' : (quest.trail.findLast((stamp) => stamp.to === quest.holder.id)?.toName ?? quest.holder.name),
          finished: quest.acceptedAt !== null,
          ...(quest.droppedAt !== null ? { dropped: true } : {}),
          trail: quest.trail.map((stamp) => ({ at: stamp.at, what: stamp.kind, by: stamp.actorName, from: stamp.fromName, to: stamp.toName, note: stamp.note, files: stamp.files, reason: stamp.reason })),
          // The estimates turned in with it: a measured value in hand_over names one of these ids.
          ...(fromWork ? { estimates: fromWork.estimates(quest.id).map((one) => ({ id: one.id, what: one.what, value: one.value, unit: one.unit, actual: one.actual?.value ?? null })) } : {}),
          // What the boss wants these numbers to be: a member can read a goal, never set one.
          ...(numbers ? { goals: numbers.goalsOfQuest(quest.projectId, quest.id) } : {}),
        };
      },
    },
    {
      name: 'team_list',
      description: 'List your teammates in this project: name, role, whether ⟦user⟧ has opened a line from you to them (direct / via-me / none), and whether they have a quest in hand. Those marked service have no terminal and need no line: after you hand a quest to one, ⟦user⟧ starts it.',
      inputSchema: { type: 'object', properties: {} },
      run: (memberId) => ({ team: teamwork.team(memberId) }),
    },
    {
      name: 'hand_over',
      description:
        'Hand a quest to the next person. After this it is no longer yours. kind: "pass" to the next teammate, "return" to send it back, "ask" when you need ⟦user⟧ to answer before you can go on, "done" to turn it in. ' +
        'The note must let the receiver start without asking you anything (at most 2000 characters; put longer material in a file and list it in files). ' +
        'Result: "delivered" (they have it), "queued" (they are busy, it is next for them), "on_boss_desk" (⟦user⟧ decides), "refused" (nothing changed; the reason says why). ' +
        // The sentence added for design-doc links.
        HAND_OVER_SENTENCE,
      inputSchema: {
        type: 'object',
        properties: {
          quest_id: { ...text, description: 'The quest you hand over. Left out: the one in your hands; needed when you hold several. A new quest is made only when you hold none.' },
          to: { ...text, description: 'A teammate\'s name, or "user" for ⟦user⟧.' },
          kind: { type: 'string', enum: ['pass', 'return', 'ask', 'done'] },
          note: text,
          // A turn-in must carry a picture, and its first 8 readable pictures are copied. split_up keeps the shared
          // description: it copies nothing.
          files: {
            ...files,
            description:
              'Paths of files that belong with it. LUDYN only records their paths; when kind is "done", it also keeps a copy of the first 8 readable pictures as they were at that moment. ' +
              pictureInFiles(),
          },
          ...(pictureRule.exceptions ? { no_picture: { ...text, description: 'A picture is needed by default. Only when kind is "done" and there is really nothing to picture (a summary, a document, an analysis): the reason for leaving it out, in one sentence. ⟦User⟧ reads it. Work that changed anything but documents is refused even with a reason.' } } : {}),
          skill_cards: {
            type: 'array',
            description: 'When turning work in: for each skill card you opened, say whether you followed it, deviated (and why) or did not use it. Other lessons, and lessons you wrote yourself, are not counted.',
            items: { type: 'object', properties: { code: text, outcome: { type: 'string', enum: ['followed', 'deviated', 'unused'] }, note: text }, required: ['code', 'outcome'] },
          },
          // One entry per design-doc link of this quest; a link that is not this quest's is skipped.
          design_doc_report: {
            type: 'array',
            items: { type: 'object', properties: { link: text, outcome: { type: 'string', enum: ['as_written', 'differs', 'not_used'] }, note: text }, required: ['link', 'outcome'] },
          },
          // Like skill_cards, for the lessons pulled in full in this quest and the rules given in full.
          lesson_report: {
            type: 'array',
            description: 'When kind is "done": for each lesson you pulled in full in this quest and each rule you were given in full, say whether you followed it, deviated (and why) or did not use it.',
            items: { type: 'object', properties: { ref: { ...text, description: 'lesson:<id>' }, outcome: { type: 'string', enum: ['followed', 'deviated', 'unused'] }, note: text }, required: ['ref', 'outcome'] },
          },
          // Optional; a turn-in without it is still taken, with a reminder back.
          learned: { ...text, description: 'When kind is "done": the lessons you put on the Shelf in this quest (lesson ids), or one sentence saying there was nothing worth keeping.' },
          // What was learned and measured in the work.
          findings: {
            type: 'array',
            maxItems: PER_TURN_IN,
            description: `When kind is "done": each problem found, one per item, so ⟦user⟧ can keep it as a lesson. At most ${PER_TURN_IN}.`,
            items: { type: 'object', properties: { what: { ...text, description: 'One sentence, at most 200 characters.' }, steps: { ...text, description: 'How to make it happen again.' }, expected: text, actual: text }, required: ['what'] },
          },
          estimates: {
            type: 'array',
            maxItems: PER_TURN_IN,
            description: `When kind is "done": each number you estimated, one per item (what at most 40 characters, unit at most 10). At most ${PER_TURN_IN}.`,
            items: { type: 'object', properties: { what: text, value: { type: 'number' }, unit: text }, required: ['what', 'value', 'unit'] },
          },
          measured: {
            type: 'array',
            maxItems: PER_TURN_IN,
            description: `When kind is "done": what an earlier estimate really came to. estimate is its id (quest_read shows a quest's estimates); value is in the unit of the estimate. At most ${PER_TURN_IN}.`,
            items: { type: 'object', properties: { estimate: text, value: { type: 'number' }, how: { ...text, description: 'One sentence: how it was measured.' } }, required: ['estimate', 'value'] },
          },
          ...(numbers
            ? {
                simulations: {
                  type: 'array',
                  items: text,
                  description: `When kind is "done": ids of the run_simulation runs your numbers come from (run_...), at most ${SIMULATIONS_PER_TURN_IN}. Each output that answers a goal becomes an estimate by itself; do not repeat it in estimates.`,
                },
              }
            : {}),
        },
        required: ['kind', 'note'],
      },
      run: (memberId, args) => {
        // Findings and estimates are read first: a bad one refuses the call and nothing is handed over.
        const extras = fromWork && args['kind'] === 'done' ? fromWork.readTurnIn(args) : null;
        const result = teamwork.handOver(memberId, args);
        // What the member says about the skill cards it opened: kept with each card's open record.
        if (skills && Array.isArray(args['skill_cards'])) {
          for (const entry of args['skill_cards'] as Array<Record<string, unknown>>) {
            const outcome = entry['outcome'];
            if (typeof entry['code'] !== 'string' || (outcome !== 'followed' && outcome !== 'deviated' && outcome !== 'unused')) continue;
            try {
              skills.report(memberId, entry['code'], outcome, typeof entry['note'] === 'string' ? entry['note'] : undefined);
            } catch {
              // A card it did not open: nothing to keep.
            }
          }
        }
        // What the member says about the design-doc links it started from; never stops the turn-in.
        const questId = result.quest_id ?? (typeof args['quest_id'] === 'string' ? args['quest_id'] : undefined);
        if (designReport && args['kind'] === 'done' && result.result !== 'refused' && questId && args['design_doc_report'] !== undefined) designReport(memberId, questId, args['design_doc_report']);
        // What it says about the lessons of this quest: never stops the turn-in; one it left out is kept as not
        // reported, and it is reminded.
        const unreported = lessonReport && args['kind'] === 'done' && result.result !== 'refused' && questId ? lessonReport(memberId, questId, args['lesson_report']) : [];
        // Its simulations: whatever is wrong with them, the turn-in has already gone through.
        const simulated = extras && numbers && result.result !== 'refused' && questId ? readSimulations(numbers, teamwork.get(questId).projectId, memberId, questId, args['simulations'], extras.estimates) : null;
        const kept = extras && fromWork && result.result !== 'refused' && questId ? fromWork.keepTurnIn(memberId, questId, simulated ? { ...extras, estimates: simulated.estimates } : extras, args['measured']) : null;
        const simulatedSaid = simulated && numbers && questId ? keepSimulations(numbers, memberId, questId, simulated) : {};
        const withKept = kept ? { ...result, ...simulatedSaid, ...(kept.estimates.length > 0 ? { estimates: kept.estimates } : {}), ...(kept.measuredRefused.length > 0 ? { measured_refused: kept.measuredRefused } : {}) } : result;
        const reported = unreported.length > 0 ? { ...withKept, lesson_report_reminder: lessonReportReminder(unreported) } : withKept;
        // A turn-in that says nothing about what was learned is taken, with a reminder.
        if (args['kind'] === 'done' && result.result !== 'refused' && (typeof args['learned'] !== 'string' || args['learned'].trim() === '')) return { ...reported, reminder: LEARNED_REMINDER };
        return reported;
      },
    },
    {
      name: 'split_up',
      description:
        'Split a quest in your hands into parts for teammates who are already on the team. You keep the main quest. Each part comes back to you when its holder hands it over with kind "done". ' +
        'Parts share the main quest\'s stamina and cannot be split again. Each part gets its own result, like hand_over.',
      inputSchema: {
        type: 'object',
        properties: {
          quest_id: text,
          parts: { type: 'array', items: { type: 'object', properties: { to: text, title: text, note: text, files }, required: ['to', 'title', 'note'] } },
          keep_note: { ...text, description: 'What you keep doing yourself (optional).' },
        },
        required: ['quest_id', 'parts'],
      },
      run: (memberId, args) => teamwork.splitUp(memberId, args),
    },
    {
      name: 'drawer_drop',
      description: 'Drop a note into ⟦user⟧\'s drawer about something you noticed that is not part of your quest. It wakes nobody up; ⟦user⟧ decides later. Do not do the thing yourself.',
      inputSchema: { type: 'object', properties: { text: text }, required: ['text'] },
      run: (memberId, args) => ({ note_id: drawer.dropByMember(memberId, args['text']).id }),
    },
  ];
}

/**
 * The human team's tools: a member can put up or wrap up its own work notice, and propose a
 * common-ground entry, which only goes to the outbox. Reading is done from the team files,
 * whose folder the opening brief names.
 */
export function peopleTools(people: People, member: (memberId: string) => MemberRow | undefined): Tool[] {
  const of = (memberId: string) => {
    const row = member(memberId);
    if (!row) throw new ApiError(404, 'member_not_found', 'There is no such member.');
    return row;
  };
  return [
    {
      name: 'team_notice',
      description:
        'Tell your human teammates which folders you are about to work in (a work notice), or wrap up a notice of yours. Folder level only, at most 10 folders, an intent of at most 80 characters. Their notices are in notices.md among the team files your opening brief names.',
      inputSchema: {
        type: 'object',
        properties: {
          paths: { type: 'array', items: text, description: 'Folders, relative to the project folder. Use  for the whole project.' },
          intent: { ...text, description: 'One sentence: what you are going to do there.' },
          wrap_up: { ...text, description: 'The id of a notice of yours to wrap up instead.' },
        },
      },
      run: (memberId, args) => {
        const row = of(memberId);
        const outcome = people.noticeFromMember(row.project_id, row.name, args);
        if ('noTeam' in outcome) return { notice: 'not_needed', reason: 'This project has no team of people, so there is nobody to tell. Go on with your work.' };
        return 'wrappedUp' in outcome ? { wrapped_up: outcome.wrappedUp } : { notice: 'sent' };
      },
    },
    {
      name: 'team_propose',
      description:
        "Propose an entry for the team's common ground (a decision, rule, dead end or term). It goes to the outbox of the person you work for; nobody sees it until they send it. The current common ground is in common-ground.md among the team files your opening brief names.",
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['decision', 'rule', 'dead-end', 'term'] },
          title: text,
          text: { ...text, description: 'At most 1500 characters.' },
          paths: { type: 'array', items: text, description: 'Folders it applies to (optional).' },
        },
        required: ['kind', 'title', 'text'],
      },
      run: (memberId, args) => {
        const row = of(memberId);
        return { outbox_id: people.propose(row.project_id, row.name, args).outboxId, published: false };
      },
    },
    {
      name: 'team_commission_draft',
      description:
        'Draft a commission (a piece of work asked of one human teammate) for the person you work for. It goes to their outbox; nothing is sent until they send it. Teammates are listed in roster.md and open commissions in commissions.md, among the team files your opening brief names.',
      inputSchema: {
        type: 'object',
        properties: {
          to: { ...text, description: 'The teammate, by name, exactly as in roster.md.' },
          title: { ...text, description: 'At most 50 characters.' },
          text: { ...text, description: 'What is asked, at most 1500 characters.' },
          paths: { type: 'array', items: text, description: 'Related paths in the project (optional).' },
        },
        required: ['to', 'title', 'text'],
      },
      run: (memberId, args) => {
        const row = of(memberId);
        const outcome = people.commissionDraftFromMember(row.project_id, row.name, args);
        return { outbox_id: outcome.outboxId, sent: false };
      },
    },
    {
      name: 'team_shift_note_draft',
      description:
        "Hand back a draft of the shift note the person you work for is leaving: what is done, what is half done (at most 8 items, each with branch, newest commit and whether others may pick it up), where it is stuck. It waits in their form; they read and send it.",
      inputSchema: {
        type: 'object',
        properties: {
          done: text,
          stuck: text,
          back: { ...text, description: 'When they expect to be back (optional).' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                status: { ...text, description: 'One sentence, at most 160 characters.' },
                branch: text,
                commit: text,
                mark: { type: 'string', enum: ['up-for-grabs', 'ask-me', 'hands-off'] },
              },
              required: ['mark'],
            },
          },
        },
      },
      run: (memberId, args) => {
        const row = of(memberId);
        return people.noteDraftFromMember(row.project_id, row.name, args);
      },
    },
  ];
}

/**
 * The Bench's member tool (docs/api/knowledge.md): a member drops an idea it had while working
 * onto the Bench, in the pile "picked up by crew". It cannot move or change scraps.
 */
export function benchTools(bench: Bench): Tool[] {
  return [
    {
      name: 'jot_on_bench',
      description:
        "Drop a scrap onto the Bench when an idea comes up that is not part of your quest. It lands in the pile \"picked up by crew\"; the person you work for decides what happens to it. At most 10 a day.",
      inputSchema: {
        type: 'object',
        properties: {
          text: { ...text, description: 'The idea, as you would write it on a scrap of paper.' },
          related_refs: { type: 'array', items: text, description: 'Paths, quest ids or other references it relates to (optional).' },
        },
        required: ['text'],
      },
      run: (memberId, args) => ({ scrap_id: bench.jot(memberId, args).scrapId }),
    },
  ];
}

/**
 * The Shelf's member tools (docs/api/knowledge.md). There is no tool that deletes
 * anything: a member can only doubt.
 */
export function shelfTools(shelf: Shelf, member: (memberId: string) => MemberRow | undefined, wiki?: Wiki, maps?: SystemMaps): Tool[] {
  const projectOf = (memberId: string) => {
    const row = member(memberId);
    if (!row) throw new ApiError(404, 'member_not_found', 'There is no such member.');
    return row.project_id;
  };
  const strings = { type: 'array', items: text };
  const source = {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['file', 'commit', 'doc', 'consensus', 'user_said', 'test'] },
      ref: { ...text, description: 'file: a path relative to the project, optionally #L40-L72 and @commit. commit: its hash. consensus: a common-ground entry id. user_said / test: what was said or run.' },
    },
    required: ['kind', 'ref'],
  };
  // "By the way": any Shelf tool's answer may end with the lessons near new notice folders.
  const withNote = async (memberId: string, value: unknown) => {
    const note = shelf.byTheWay(memberId);
    return note ? { ...(value as object), by_the_way: `There are ${note.lessons} lesson(s) near where you are working: ${note.examples.join(' / ')}. Ask the Shelf for more.` } : value;
  };
  return [
    {
      name: 'ask_shelf',
      description: 'Ask the Shelf a question: lessons earlier members learned, wiki blocks and the common ground, together, at most 8 results with trust and sources. Add other wordings in also_phrased_as.',
      inputSchema: { type: 'object', properties: { question: text, also_phrased_as: strings, near_paths: { ...strings, description: 'Folders you are working in (optional).' } }, required: ['question'] },
      run: async (memberId, args) => {
        const answer = await shelf.ask(projectOf(memberId), args);
        // Seen in the results: not pulled, so not used.
        shelf.recordSeen(memberId, 'search', answer.results.map((result) => String(result.ref)).filter((ref) => ref.startsWith('lesson:')).map((ref) => ref.slice(7)));
        if (!wiki) return withNote(memberId, answer);
        const room = Math.max(0, 8 - answer.results.length);
        const phrases = Array.isArray(args['also_phrased_as']) ? (args['also_phrased_as'] as unknown[]).map(String) : [];
        const blocks = room > 0 ? await wiki.findBlocks(projectOf(memberId), String(args['question'] ?? ''), phrases, room) : [];
        const nodes = maps && room - blocks.length > 0 ? maps.findNodes(projectOf(memberId), [String(args['question'] ?? ''), ...phrases].flatMap((phrase) => phrase.split(/\s+/)).filter((word) => [...word].length >= 2), room - blocks.length) : [];
        return withNote(memberId, { ...answer, results: [...answer.results, ...blocks, ...nodes] });
      },
    },
    {
      name: 'pull_from_shelf',
      description: 'Pull one thing from the Shelf in full, with its version: a lesson (lesson:<id>), a wiki page (wiki-page:<id>) or block (wiki-block:<id>), a system map (system-map:<id>), or a common-ground entry (common-ground:<id>).',
      inputSchema: { type: 'object', properties: { ref: text }, required: ['ref'] },
      run: (memberId, args) => {
        const ref = String(args['ref'] ?? '');
        if (wiki && (ref.startsWith('wiki-page:') || ref.startsWith('wiki-block:'))) return withNote(memberId, wiki.pull(projectOf(memberId), ref));
        if (maps && ref.startsWith('system-map:')) return withNote(memberId, maps.pull(projectOf(memberId), ref));
        return withNote(memberId, shelf.pull(projectOf(memberId), ref));
      },
    },
    {
      name: 'put_on_shelf',
      description:
        'Put something you learned about this project on the Shelf, with its evidence (at least one source; files and commits must exist). The claim is one sentence, at most 200 characters. Also give: title (what it is about at a glance; 12 to 24 units, a CJK character 1, a word 2, a number 1), kind (rule: a way of working ⟦user⟧ set, always followed; pitfall: doing something goes wrong, and how; method: steps that work for a kind of task; result: how a design really played, an estimate against the actual, why ⟦user⟧ took or sent back work), situation (one sentence: in what kind of work this helps), trigger (one sentence: the moment to remember it), and optionally trigger_match (command words and path globs to check before acting) and reach (project, engine: projects with the same engine, all: every project; beyond this project ⟦user⟧ confirms). If a similar lesson exists you get its id back: send again with same_as (it is the same) or differs_because (how it differs). ' +
        // A rule the boss gave, and what comes back for it.
        'A rule ⟦user⟧ gave: kind rule, ⟦user⟧\'s words unchanged as the title (no lower bound) and a user_said source quoting them word for word. Result "rule_in_force": LUDYN found those words in what ⟦user⟧ said to you, and the rule is in force; "rule_waits_for_boss": it did not, and the rule waits until ⟦user⟧ confirms it.',
      inputSchema: {
        type: 'object',
        properties: {
          claim: text,
          title: text,
          kind: { type: 'string', enum: ['rule', 'pitfall', 'method', 'result'] },
          situation: text,
          trigger: text,
          trigger_match: { type: 'object', properties: { commands: strings, paths: strings } },
          reach: { type: 'string', enum: ['project', 'engine', 'all'] },
          detail: { ...text, description: 'Optional, at most 1500 characters.' },
          sources: { type: 'array', items: source },
          anchors: { type: 'array', items: { type: 'object', properties: { type: { type: 'string', enum: ['path', 'topic', 'role', 'engine'] }, value: text }, required: ['type', 'value'] } },
          relates_to: strings,
          supersedes: text,
          same_as: text,
          differs_because: text,
        },
        required: ['claim', 'sources', 'title', 'kind', 'situation', 'trigger'],
      },
      run: async (memberId, args) => {
        const outcome = await shelf.put(projectOf(memberId), args, { kind: 'member', id: memberId });
        if (outcome.result === 'duplicate') {
          return { result: 'similar lesson exists', existing: `lesson:${outcome.existing.id}`, claim: outcome.existing.claim, next: 'Send again with same_as or differs_because.' };
        }
        return withNote(memberId, { result: outcome.result, ref: `lesson:${outcome.lessonId}` });
      },
    },
    {
      name: 'raise_doubt',
      description: 'Say a lesson or a wiki block on the Shelf may be wrong, with your reason and sources. The person you work for decides; you cannot change or remove it this way.',
      inputSchema: { type: 'object', properties: { ref: text, reason: text, sources: { type: 'array', items: source } }, required: ['ref', 'reason'] },
      run: async (memberId, args) => {
        const ref = String(args['ref'] ?? '');
        if (wiki && ref.startsWith('wiki-block:')) return withNote(memberId, await wiki.doubt(memberId, ref, args));
        return withNote(memberId, shelf.doubt(memberId, args));
      },
    },
    {
      name: 'shape_lesson',
      description:
        'Fill in a lesson LUDYN made from the work and asked you to fill in: its title (12 to 24 units; a rule may be shorter), situation and trigger, and optionally reach_proposal. Only once, and only when you were asked. The claim cannot be changed. detail only for a lesson of an estimate against the actual.',
      inputSchema: {
        type: 'object',
        properties: { ref: { ...text, description: 'lesson:<id>' }, title: text, situation: text, trigger: text, reach_proposal: { type: 'string', enum: ['project', 'engine', 'all'] }, detail: text },
        required: ['ref', 'title', 'situation', 'trigger'],
      },
      run: (memberId, args) => withNote(memberId, shelf.shape(memberId, args)),
    },
    ...(wiki
      ? [
          {
            name: 'amend_on_shelf',
            description:
              'Change the project wiki or a system map on the Shelf. System map: ref "system-map:<id>" with change {ops: [...]} and base_version; ops are add_node {ref, label, tag, note, paths, near}, update_node {id, ...}, remove_node {id}, add_edge {from, to, label} (ids or refs of nodes added in the same change), update_edge, remove_edge, add_term {ref, word, meaning}, update_term {id, word, meaning}, remove_term {id} (terms of the map), set_scrap {id, scrap_id} (links a node to a scrap on the Bench of this project; scrap_id null takes the link away); a sticky you add (kind "sticky") is a suggestion until the person adopts it; never x, y, pinned, shape or icon (the person places and shows nodes); removing a node a person made, a term a person wrote, or a scrap link a person made becomes a proposal. To comment or vote on a node, use talk_about_map_node. Wiki: ref "wiki" with change {new_page: {title_zh, title_en}} adds a page; "wiki-page:<id>" with change {add_block: {kind, content, after}} adds a block; "wiki-block:<id>" with change {content, kind} or {remove: true} changes one, and base_version (the version you read) is required. Blocks need sources. The answer is in_force, proposed (the person decides: a person wrote it last, the version moved, they are editing it, or it is a removal) or an error.',
            inputSchema: {
              type: 'object',
              properties: { ref: text, base_version: { type: 'integer' }, change: { type: 'object' }, sources: { type: 'array', items: source }, why: text },
              required: ['ref', 'change', 'why'],
            },
            run: async (memberId: string, args: Record<string, unknown>) => {
              const ref = String(args['ref'] ?? '');
              if (maps && (ref === 'system-maps' || ref.startsWith('system-map:'))) return withNote(memberId, maps.amend(memberId, ref, args));
              return withNote(memberId, await wiki.amend(memberId, ref, args));
            },
          } satisfies Tool,
        ]
      : []),
  ];
}

/** Tools that differ per member and are relayed elsewhere: the user's own MCP servers. */
export interface PerMemberTools {
  list(memberId: string): Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
  /** Null when the name is not one of these tools. */
  call(memberId: string, name: string, args: Record<string, unknown>): Promise<{ content: unknown[]; isError: boolean } | null>;
}

export class ToolServer {
  #tools: Map<string, Tool>;
  /** Set once the own tools exist (core wires it after building them). */
  perMember: PerMemberTools | null = null;
  /** Whether a member may use a tool at all, asked when tools are listed and when one is called (set by core). */
  allows: (memberId: string, name: string) => boolean = () => true;
  #called: (memberId: string, name: string) => void;
  #succeeded: (memberId: string, name: string, args: Record<string, unknown>) => void;
  /** Puts the user's name where LUDYN's words have its mark, for this member (set by core). */
  named: (memberId: string, text: string) => string = (_memberId, text) => text;

  constructor(tools: Tool[], called: (memberId: string, name: string) => void = () => {}, succeeded: (memberId: string, name: string, args: Record<string, unknown>) => void = () => {}) {
    this.#tools = new Map(tools.map((tool) => [tool.name, tool]));
    this.#called = called;
    this.#succeeded = succeeded;
  }

  /** The tools every member of a project has. */
  names(): string[] {
    return [...this.#tools.keys()].filter((name) => this.allows('', name));
  }

  /** Tools of a part built after this server (the skill cabinet). */
  addTools(tools: Tool[]): void {
    for (const tool of tools) this.#tools.set(tool.name, tool);
  }

  #said<T>(memberId: string, value: T): T {
    if (value === undefined) return value;
    const text = JSON.stringify(value);
    const named = this.named(memberId, text);
    return named === text ? value : (JSON.parse(named) as T);
  }

  /** Runs one tool as a member. Problems with the call come back as text for the caller, not as failures of the server. */
  async call(memberId: string, name: string, args: unknown): Promise<{ ok: boolean; value: unknown; picture?: Uint8Array }> {
    const outcome = await this.#call(memberId, name, args);
    return { ...outcome, value: this.#said(memberId, outcome.value) };
  }

  async #call(memberId: string, name: string, args: unknown): Promise<{ ok: boolean; value: unknown; picture?: Uint8Array }> {
    if (!this.allows(memberId, name)) return { ok: false, value: { error: `There is no tool called "${name}".` } };
    const tool = this.#tools.get(name);
    if (!tool && this.perMember) {
      // The test entry reaches the own tools by the same path as MCP.
      const input = typeof args === 'object' && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
      const relayed = await this.perMember.call(memberId, name, input);
      if (relayed) return { ok: !relayed.isError, value: relayed.content };
    }
    if (!tool) return { ok: false, value: { error: `There is no tool called "${name}".` } };
    this.#called(memberId, name);
    try {
      // A tool may answer at once or after some work (the Shelf checks sources with git).
      const input = typeof args === 'object' && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
      const value = await tool.run(memberId, input);
      this.#succeeded(memberId, name, input);
      return value instanceof AnswerWithPicture ? { ok: true, value: value.value, picture: value.png } : { ok: true, value };
    } catch (error) {
      // The code goes with the message: added, nothing changed; every existing code is given.
      if (error instanceof ApiError) return { ok: false, value: { error: error.message, code: error.code } };
      throw error;
    }
  }

  /**
   * Answers one MCP message (JSON-RPC 2.0) from a member's CLI. Returns null for a notification,
   * which gets no answer. Only what a tool server needs is implemented.
   */
  async answer(memberId: string, message: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const id = message['id'];
    const method = typeof message['method'] === 'string' ? message['method'] : '';
    if (id === undefined || id === null) return null;
    const result = (value: unknown) => ({ jsonrpc: '2.0', id, result: value });
    const failure = (code: number, text: string) => ({ jsonrpc: '2.0', id, error: { code, message: text } });
    const params = (typeof message['params'] === 'object' && message['params'] !== null ? message['params'] : {}) as Record<string, unknown>;

    switch (method) {
      case 'initialize': {
        const asked = typeof params['protocolVersion'] === 'string' ? params['protocolVersion'] : '';
        return result({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: TOOL_SERVER_NAME, version: '1' },
        });
      }
      case 'ping':
        return result({});
      case 'tools/list':
        return result(this.#said(memberId, {
          tools: [...[...this.#tools.values()].filter((tool) => this.allows(memberId, tool.name)).map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })), ...(this.perMember?.list(memberId) ?? []).filter((tool) => this.allows(memberId, tool.name))],
        }));
      case 'tools/call': {
        const name = String(params['name'] ?? '');
        if (!this.#tools.has(name) && this.perMember && this.allows(memberId, name)) {
          const input = typeof params['arguments'] === 'object' && params['arguments'] !== null && !Array.isArray(params['arguments']) ? (params['arguments'] as Record<string, unknown>) : {};
          const relayed = await this.perMember.call(memberId, name, input);
          if (relayed) return result(this.#said(memberId, relayed));
        }
        const outcome = await this.call(memberId, String(params['name'] ?? ''), params['arguments']);
        const picture = outcome.picture ? [{ type: 'image', data: Buffer.from(outcome.picture).toString('base64'), mimeType: 'image/png' }] : [];
        return result({ content: [{ type: 'text', text: JSON.stringify(outcome.value, null, 2) }, ...picture], isError: !outcome.ok });
      }
      default:
        return failure(-32601, `Method not found: ${method}`);
    }
  }
}

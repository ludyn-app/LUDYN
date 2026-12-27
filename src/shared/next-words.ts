// Which sentences a step of "what to do next" is said with: keys of the locale files, by rule, and by rule and
// variant where a rule has several. The progress page and the producer's tool both read it, so the user and the
// member see the same words.

type Words = readonly [what: string, why: string, go: string];

export const STEP_WORDS = {
  'desk_item.accept': ['do.next.accept', 'say.next.accept', 'do.next.goHandover'],
  'desk_item.let_through': ['do.next.letThrough', 'say.next.letThrough', 'do.next.goDesk'],
  'desk_item.reply': ['do.next.reply', 'say.next.reply', 'do.next.goDesk'],
  member_asks: ['name.next.memberAsks', 'say.next.memberAsks', 'do.next.goDesk'],
  open_design_doc: ['do.next.openDoc', 'say.next.openDoc', 'do.next.goPlanning'],
  write_first_chapter: ['do.next.firstChapter', 'say.next.firstChapter', 'do.next.goWrite'],
  'set_art_style.open_board': ['do.next.artBoard', 'say.next.artBoard', 'do.next.goArt'],
  'set_art_style.choose': ['do.next.artChoose', 'say.next.artChoose', 'do.next.goArt'],
  'set_art_style.style_book': ['do.next.artBook', 'say.next.artBook', 'do.next.goArt'],
  'set_art_style.read_draft': ['do.next.artDraft', 'say.next.artDraft', 'do.next.goArt'],
  invite_member: ['do.next.invite', 'say.next.invite', 'do.next.goInvite'],
  doc_changed: ['do.next.docChanged', 'say.next.docChanged', 'do.next.goChanged'],
  unclaimed_quest: ['do.next.unclaimed', 'say.next.unclaimed', 'do.next.goQuests'],
  'unclaimed_quest.left': ['do.next.unclaimed', 'say.next.unclaimedLeft', 'do.next.goDesk'],
  work_freed: ['do.next.workFreed', 'say.next.workFreed', 'do.next.goWork'],
  chapter_without_quest: ['name.next.noQuest', 'say.next.noQuest', 'do.next.goStart'],
  chapter_questions: ['name.next.questions', 'say.next.questions', 'do.next.goAnswer'],
  'chapter_questions.redraft': ['name.next.redraft', 'say.next.redraft', 'do.next.goRedraft'],
  chapter_not_ready: ['do.next.notReady', 'say.next.notReady', 'do.next.goChapter'],
  try_the_game: ['do.next.tryGame', 'say.next.tryGame', 'do.next.goPlay'],
  build_game: ['do.next.build', 'say.next.build', 'do.next.goRunSheet'],
  'build_game.failed': ['do.next.build', 'say.next.buildFailed', 'do.next.goRunSheet'],
  'build_game.again': ['do.next.build', 'say.next.buildAgain', 'do.next.goRunSheet'],
  'build_game.no_command': ['do.next.buildCommand', 'say.next.buildCommand', 'do.next.goRunSheet'],
  commit_work: ['do.next.commit', 'say.next.commit', 'do.next.goGit'],
  store_items: ['do.next.store', 'say.next.store', 'do.next.goStore'],
  'store_items.milestone': ['do.next.store', 'say.next.storeMilestone', 'do.next.goStore'],
  keep_lessons: ['do.next.lessons', 'say.next.lessons', 'do.next.goShelf'],
} as const satisfies Record<string, Words>;

type StepKey = (typeof STEP_WORDS)[keyof typeof STEP_WORDS];

export function wordsOfStep(step: { rule: string; variant: string }): StepKey {
  const all: Record<string, StepKey> = STEP_WORDS;
  return all[`${step.rule}.${step.variant}`] ?? all[step.rule]!;
}

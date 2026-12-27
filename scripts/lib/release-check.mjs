// What stops a package from being made for release: every key and address the shipped LUDYN needs must be built in. A
// formal compile only proves the mechanism and may have them empty; packaging for release (`npm run release`) may not.
// Returns the problems, empty when there are none.

const NEEDED = [
  ['updatePublicKey', 'the public key for update manifests (LUDYN_BUILD_UPDATE_PUBLIC_KEY)'],
  ['feedbackUrl', 'the address fix notes are sent to (LUDYN_BUILD_FEEDBACK_URL)'],
];

/** The contacts for market lookups a built file fills in by itself: the defaults of market.contact, as compiled. */
export function contactDefaults(text) {
  return [...text.matchAll(/["'`]market\.contact["'`]\s*:\s*\{([^{}]*)\}/g)].map(([, body]) => /\bdefault\s*:\s*(["'`])(.*?)\1/.exec(body)?.[2] ?? 'unreadable');
}

export function releaseProblems(buildInfo) {
  if (!buildInfo || buildInfo.formal !== true) return ['this is not a formal build (run scripts/compile-formal.mjs)'];
  const problems = NEEDED.filter(([field]) => !buildInfo[field]).map(([, what]) => `${what} is empty`);
  // The other way round: who to contact is the user's own to fill in.
  if (buildInfo.marketContact !== '') problems.push('a contact for the sources of market data is built in, or it is not known whether one is (the default of market.contact in src/shared/settings.ts must be empty)');
  if (buildInfo.feedbackUrl && /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(buildInfo.feedbackUrl)) problems.push('feedbackUrl is an address on this computer');
  return problems;
}

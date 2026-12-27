declare const __LUDYN_DEV_SWITCHES__: boolean;

/**
 * Whether this window has anything of search by meaning (src/core/dev-build.ts MEANING_SEARCH is the same for core): a
 * development build only, for now. Where it is false no screen says a word of it, not even that it is missing.
 */
export const MEANING_SEARCH: boolean = __LUDYN_DEV_SWITCHES__;

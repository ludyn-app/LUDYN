declare const __LUDYN_DEV_SWITCHES__: boolean;
declare const __LUDYN_COMMIT__: string;
declare const __LUDYN_CHANGED__: boolean;

/** The commit this LUDYN was built from (a fix note says which); empty when run from source, as the tests are. */
export const BUILD_COMMIT: string = typeof __LUDYN_COMMIT__ === 'undefined' ? '' : __LUDYN_COMMIT__;
/** The same as 關於 shows it: with a "+" when something not in that commit was built in. */
export const BUILD_NAME: string = BUILD_COMMIT !== '' && __LUDYN_CHANGED__ ? `${BUILD_COMMIT}+` : BUILD_COMMIT;

/**
 * True in a development build and in the tests (run from source, nothing defined); false in a formal build, where the code
 * behind it is left out (electron.vite.config.ts; scripts/check-formal-build.mjs makes sure). For core, as
 * src/main/build-constants.ts DEV_SWITCHES is for the main process.
 */
export const DEV_BUILD: boolean = typeof __LUDYN_DEV_SWITCHES__ === 'undefined' || __LUDYN_DEV_SWITCHES__;

/**
 * Search by meaning (the embedding model) is not in the LUDYN that is given out yet: there it loads no model,
 * wherever one lies, and uses no vectors made before. The code stays, and a development build has it.
 * src/renderer/meaning.ts is the same for the window.
 */
export const MEANING_SEARCH: boolean = DEV_BUILD;

/** The smokes' test entries, and no network for what a smoke has no stand-in for. Not in a formal build. */
export const testToolsOn = (env: NodeJS.ProcessEnv): boolean => DEV_BUILD && env['LUDYN_TEST_TOOLS'] === '1';

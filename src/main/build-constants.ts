// Values fixed when LUDYN is built (electron.vite.config.ts `define`). The keys and the address are chosen at build
// time; a formal build (LUDYN_FORMAL_BUILD=1) sets DEV_KEYS to false, and the code behind it (reading test keys from
// the environment) is removed from the bundle. scripts/check-formal-build.mjs makes sure.

declare const __LUDYN_DEV_KEYS__: boolean;
declare const __LUDYN_UPDATE_PUBLIC_KEY__: string;
declare const __LUDYN_TEST_GITHUB__: string;
declare const __LUDYN_MAILBOX_URL__: string;
declare const __LUDYN_FEEDBACK_URL__: string;
declare const __LUDYN_TEST_PACKAGE__: boolean;
declare const __LUDYN_DEV_SWITCHES__: boolean;

/** Development builds only: test keys and addresses may come from the environment of an unpackaged run. */
export const DEV_KEYS = __LUDYN_DEV_KEYS__;
/** The key for update manifests (Base64, 32 bytes). Empty until the real one exists. */
export const UPDATE_PUBLIC_KEY = __LUDYN_UPDATE_PUBLIC_KEY__;
/** Where the new versions are: the Releases of LUDYN's public repo. */
export const RELEASES = 'https://github.com/ludyn-app/LUDYN/releases';
/** The update test package's stand-in for GitHub, on this computer. Empty in every other build. */
export const TEST_GITHUB = __LUDYN_TEST_GITHUB__;
/**
 * The product's one mailbox for the phone (docs/api/phone.md section 5): all users share it. Empty until the
 * mailbox is deployed: Settings › Phone then says so and pairing is off.
 */
export const MAILBOX_URL = __LUDYN_MAILBOX_URL__;
/** Where fix notes 回報 are sent (docs/api/feedback.md). Empty: this build has no 送出 and says nothing about it. */
export const FEEDBACK_URL = __LUDYN_FEEDBACK_URL__;
/** The update test package: its own name and id, never released. */
export const TEST_PACKAGE = __LUDYN_TEST_PACKAGE__;
/** Development builds only: switches a smoke sets in the environment of an unpackaged run (the browser entrance's port). */
export const DEV_SWITCHES = __LUDYN_DEV_SWITCHES__;

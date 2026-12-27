import { spawnSync } from 'node:child_process';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

const root = import.meta.dirname;

// Compiled JavaScript goes to dist/. The packaged Windows app goes to out/ (scripts/package-app.mjs). main,
// preload and core are emitted as CommonJS (.cjs) with every npm dependency bundled in, so the packaged app
// carries no node_modules folder except node-pty (a native module). Values fixed at build time
// (src/main/build-constants.ts). A formal build sets LUDYN_FORMAL_BUILD=1: no development path to test keys, and
// the real keys and address (none exist yet: empty).
const formal = process.env.LUDYN_FORMAL_BUILD === '1';
// The phone's mailbox address is https or not set: a build with another stops here, rather than come out with no
// phone (src/main/index.ts phoneMailbox turns any other off). The local fake mailbox is not built in.
const mailboxUrl = process.env.LUDYN_BUILD_MAILBOX_URL ?? '';
if (mailboxUrl !== '' && !(URL.canParse(mailboxUrl) && new URL(mailboxUrl).protocol === 'https:')) {
  throw new Error(`LUDYN_BUILD_MAILBOX_URL must be an https address, not "${mailboxUrl}".`);
}
// Where fix notes are sent (docs/api/feedback.md): https or not set, like the mailbox. Not set: the build has no 送出.
const feedbackUrl = process.env.LUDYN_BUILD_FEEDBACK_URL ?? '';
if (feedbackUrl !== '' && !(URL.canParse(feedbackUrl) && new URL(feedbackUrl).protocol === 'https:' && new URL(feedbackUrl).origin === feedbackUrl)) {
  throw new Error(`LUDYN_BUILD_FEEDBACK_URL must be an https address with nothing after the host, not "${feedbackUrl}".`);
}
// Which commit this is, for a fix note and for 關於. Without git it stays empty.
const commit = spawnSync('git', ['rev-parse', '--short=8', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).stdout?.trim() ?? '';
// What is built in is not all in that commit: 關於 says so with a "+".
const changed = commit !== '' && spawnSync('git', ['status', '--porcelain', '--untracked-files=no', '--', 'src', 'assets', 'resources', 'package.json', 'package-lock.json', 'electron.vite.config.ts'], { cwd: root, encoding: 'utf8', windowsHide: true }).stdout?.trim() !== '';
const buildConstants = {
  __LUDYN_CHANGED__: JSON.stringify(changed),
  __LUDYN_COMMIT__: JSON.stringify(commit),
  __LUDYN_UPDATE_PUBLIC_KEY__: JSON.stringify(process.env.LUDYN_BUILD_UPDATE_PUBLIC_KEY ?? ''),
  // The update test package's stand-in for GitHub (scripts/smoke-update-swap.mjs); never in a formal build.
  __LUDYN_TEST_GITHUB__: JSON.stringify(formal ? '' : (process.env.LUDYN_BUILD_TEST_GITHUB ?? '')),
  // The product's one mailbox for the phone: empty until the mailbox is deployed.
  __LUDYN_MAILBOX_URL__: JSON.stringify(mailboxUrl),
  __LUDYN_FEEDBACK_URL__: JSON.stringify(feedbackUrl),
  __LUDYN_DEV_KEYS__: JSON.stringify(!formal),
  // The main process's development switches (the browser entrance's test port, src/main/index.ts): off in a formal build,
  // where the code behind them is left out, as the window's (renderer `define` below).
  __LUDYN_DEV_SWITCHES__: JSON.stringify(!formal),
  // The update test package: its own name, never released. Never set together with LUDYN_FORMAL_BUILD.
  __LUDYN_TEST_PACKAGE__: JSON.stringify(!formal && process.env.LUDYN_UPDATE_TEST_PACKAGE === '1'),
};

/**
 * The napkin's drawing component brings its own UI font in its stylesheet. LUDYN ships only the fonts whose licence
 * texts it holds (none until they are in), so its @font-face rules are taken out before the stylesheet is built: the
 * font files are never copied into the build, and the component uses LUDYN's own font. The fonts its script would load
 * for what is drawn are left out the same way: src/renderer/drawing-fonts.ts has LUDYN's own under those names. Its
 * script also tries a CDN for any font it cannot find (esm.sh); that address is replaced with LUDYN's own folder, so
 * the window never even asks for it (the page's CSP would block it anyway). If a newer version words it differently,
 * the build stops instead of quietly asking the CDN again.
 */
const EXCALIDRAW_FILE = /[\\/]@excalidraw[\\/]excalidraw[\\/]dist[\\/](prod|dev)[\\/]/;
let fontsLeftOut = 0;
const napkinFonts = {
  name: 'ludyn-napkin-fonts',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    const file = id.split('?')[0]!;
    if (!EXCALIDRAW_FILE.test(file)) return null;
    if (file.endsWith('index.css')) return { code: code.replace(/@font-face\s*\{[^}]*\}/g, ''), map: null };
    if (!code.includes('esm.sh') && !code.includes('document.fonts.add(')) return null;
    const fonts = code.replaceAll('window.document.fonts.add(', 'void (');
    if (fonts.includes('document.fonts.add(')) throw new Error(`The napkin's drawing component adds fonts of its own in ${file}: look at how it does.`);
    if (fonts !== code) fontsLeftOut += 1;
    const local = fonts.replace(/`https:\/\/esm\.sh\/\$\{[^`]*`[^`]*`[^}]*\}\/dist\/prod\/`/g, '`${window.location.origin}/napkin-kit/`');
    if (local.includes('esm.sh')) throw new Error(`The napkin's drawing component still names esm.sh in ${file}: look at how it finds its fonts.`);
    return { code: local, map: null };
  },
  closeBundle() {
    if (fontsLeftOut === 0) throw new Error('The napkin\'s drawing component was built without its own fonts being left out: look at how it adds them.');
  },
};

export default defineConfig({
  main: {
    define: buildConstants,
    build: {
      outDir: 'dist/main',
      externalizeDeps: false,
      rolldownOptions: {
        input: {
          index: path.join(root, 'src/main/index.ts'),
          // core runs in its own process; main forks this file.
          'core-process': path.join(root, 'src/core/process-entry.ts'),
          // The embedding worker: core starts it as a worker thread.
          'embed-worker': path.join(root, 'src/core/knowledge/embed-worker.ts'),
        },
        // bufferutil, utf-8-validate: optional native accelerators of "ws". Not installed; ws falls
        // back to its own code. node-pty: a native module, loaded from node_modules at run time.
        // onnxruntime-node and sqlite-vec: native too, loaded from node_modules.
        external: ['bufferutil', 'utf-8-validate', 'node-pty', 'onnxruntime-node', 'sqlite-vec'],
        output: { format: 'cjs', entryFileNames: '[name].cjs', chunkFileNames: '[name]-[hash].cjs' },
      },
    },
  },
  preload: {
    build: {
      outDir: 'dist/preload',
      externalizeDeps: false,
      rolldownOptions: {
        input: { index: path.join(root, 'src/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: path.join(root, 'src/renderer'),
    // The window's development switches (the expression switch, src/renderer/head-test.ts): off in a formal build, where
    // the code behind them is left out.
    define: { __LUDYN_DEV_SWITCHES__: JSON.stringify(!formal) },
    plugins: [napkinFonts, react()],
    resolve: {
      alias: { '@assets': path.join(root, 'assets') },
    },
    // The office's character models (src/renderer/office/office-scene.ts) are imported inline.
    assetsInclude: ['**/*.glb'],
    server: { host: '127.0.0.1' },
    build: {
      outDir: path.join(root, 'dist/renderer'),
      rolldownOptions: {
        input: {
          index: path.join(root, 'src/renderer/index.html'),
          // The screenshot overlay is a page of its own (src/main/screen-capture.ts).
          capture: path.join(root, 'src/renderer/capture.html'),
          // The one-line drawer note box (src/main/quick-note.ts).
          note: path.join(root, 'src/renderer/note.html'),
          // "Leaving a shift note…" while LUDYN closes (src/main/closing-notice.ts).
          closing: path.join(root, 'src/renderer/closing.html'),
          // The desk pet's window (src/main/desk-pet.ts; #48).
          pet: path.join(root, 'src/renderer/pet.html'),
        },
      },
    },
  },
});

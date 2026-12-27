import type { CaptureApi, ShellApi } from '../shared/shell-api.ts';

declare global {
  interface Window {
    /** Provided by the preload script. */
    ludynShell: ShellApi;
    /** Only meaningful in the screenshot overlay window. */
    ludynCapture: CaptureApi;
  }
}

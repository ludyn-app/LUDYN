import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { net, protocol } from 'electron';
import { OWN_PAGE_SCHEME } from '../shared/play-places.ts';

// In a packaged build the renderer's files are served from a private scheme instead of file://.
// That gives the page a real origin ("ludyn-ui://app"), which core can check; a file:// page
// would send "Origin: null", which says nothing about who is asking.
const SCHEME = 'ludyn-ui';
const HOST = 'app';

// The page may load only its own files and talk only to the local service. The one frame it may show is Sketchfab's own
// embed viewer (art references, second version, batch 3).
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  'frame-src https://sketchfab.com',
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  'connect-src http://127.0.0.1:* ws://127.0.0.1:*',
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export interface RendererSource {
  /** What the window loads. */
  url: string;
  /** The origin core must allow. */
  origin: string;
}

/**
 * Must run before the app is ready, and only once: Electron takes the list as a whole. The play window's scheme for a
 * project's own pages is in it too (play-window.ts answers it, in the projects' sessions only): an origin per folder, with
 * modules, fetch and media, and no way in from pages of another origin (no corsEnabled).
 */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: OWN_PAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  ]);
}

/** Must run after the app is ready. `devServerUrl` is set by `npm run dev`. */
export function resolveRendererSource(devServerUrl: string | undefined): RendererSource {
  if (devServerUrl) {
    return { url: devServerUrl, origin: new URL(devServerUrl).origin };
  }

  const rendererDir = path.join(__dirname, '..', 'renderer');
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== HOST) return new Response(null, { status: 404 });

    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(rendererDir, relative);
    if (file !== rendererDir && !file.startsWith(rendererDir + path.sep)) {
      return new Response(null, { status: 403 });
    }
    const response = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    return new Response(response.body, { status: response.status, headers });
  });

  return { url: `${SCHEME}://${HOST}/index.html`, origin: `${SCHEME}://${HOST}` };
}

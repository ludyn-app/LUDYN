import { net } from 'electron';
import { ENOUGH, type PlainGet } from './people/public-repo.ts';

/**
 * One GET through Electron's network, which knows the proxy Windows uses, with nothing that says who asks: no cookies, no
 * Windows sign-in, and no redirect followed (public-repo.ts decides about those). Only where core runs inside LUDYN.
 */
export const getPlainly: PlainGet = (url, signal) =>
  new Promise((resolve, reject) => {
    const request = net.request({ url, redirect: 'manual', credentials: 'omit', useSessionCookies: false, cache: 'no-store' });
    const stop = () => {
      request.abort();
      reject(new Error('no answer in time'));
    };
    const done = (answer: Awaited<ReturnType<PlainGet>>) => {
      signal.removeEventListener('abort', stop);
      resolve(answer);
      request.abort();
    };
    signal.addEventListener('abort', stop, { once: true });
    // Asked for a name and password, by the host or a proxy: none is given.
    request.on('login', (_info, answer) => answer());
    request.on('redirect', (status, _method, location) => done({ status, location, contentType: '', start: '' }));
    request.on('error', (error) => {
      signal.removeEventListener('abort', stop);
      reject(error);
    });
    request.on('response', (response) => {
      const header = response.headers['content-type'];
      const contentType = Array.isArray(header) ? (header[0] ?? '') : (header ?? '');
      let start = '';
      response.on('data', (chunk) => {
        start += chunk.toString('latin1');
        if (start.length >= ENOUGH) done({ status: response.statusCode, location: null, contentType, start });
      });
      response.on('end', () => done({ status: response.statusCode, location: null, contentType, start }));
      response.on('error', reject);
    });
    request.end();
  });

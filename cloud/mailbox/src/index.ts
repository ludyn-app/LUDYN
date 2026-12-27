// The Worker (cloud/mailbox/wrangler.toml points here): the fetch handler with its places on Durable Objects.
import { certFingerprints } from './app-links.ts';
import { durablePlaces, MailboxBox, MailboxGate, type MailboxEnv } from './cloudflare.ts';
import { LIMITS } from './limits.ts';
import { IsolateGuard } from './isolate.ts';
import { handle } from './mailbox.ts';

export { MailboxBox, MailboxGate };

/** One per Worker instance: kept across the requests the instance serves (src/isolate.ts). */
const guard = new IsolateGuard(Date.now, LIMITS);
let certs: { from: string | undefined; fingerprints: string[] } | null = null;

export default {
  fetch(request: Request, env: MailboxEnv): Promise<Response> {
    if (certs === null || certs.from !== env.PHONE_CERT_SHA256) certs = { from: env.PHONE_CERT_SHA256, fingerprints: certFingerprints(env.PHONE_CERT_SHA256) };
    return handle(request, { places: durablePlaces(env), limits: LIMITS, guard, phoneCerts: certs.fingerprints, ...(env.PROXY_KEY ? { proxyKey: env.PROXY_KEY } : {}) });
  },
};

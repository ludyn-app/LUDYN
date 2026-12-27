// What a phone needs from the mailbox's own domain besides the mailbox: Android's App Links statement
// (/.well-known/assetlinks.json), so the link in the computer's QR code (https://<mailbox>/pair#<ticket>) opens the
// LUDYN app; and the page at /pair, which that link opens when the app did not take it (the domain not verified yet, or
// opened in a browser), and which hands the link to the app. The ticket is after "#": a browser never sends it, so the
// mailbox never sees it; the page reads it in the browser. Nothing here is a secret, and nothing is kept.

/** The phone app's Android package (mobile/app.json). */
export const PHONE_PACKAGE = 'com.ludyn.phone';

/** A signing certificate's SHA-256 as Android writes it: 32 pairs of upper-case hex, colons between. */
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/**
 * The certificates the app is signed with, from the Worker's variable PHONE_CERT_SHA256 (set at deploy, not written in
 * the repository): one or more SHA-256, comma-separated, with or without colons. Unset or not one valid: none, and the
 * statement is not served (a phone then opens the page instead of the app).
 */
export function certFingerprints(value: string | undefined): string[] {
  const found = (value ?? '')
    .split(',')
    .map((one) => one.trim().toUpperCase().replace(/:/g, ''))
    .filter((one) => /^[0-9A-F]{64}$/.test(one))
    .map((one) => one.match(/../g)!.join(':'));
  return found.length > 0 && found.every((one) => FINGERPRINT.test(one)) ? [...new Set(found)] : [];
}

const page = `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>LUDYN</title>
<link rel="stylesheet" href="/pair.css">
<script src="/pair.js" defer></script>
</head>
<body>
<main>
<h1>LUDYN</h1>
<div id="ok" hidden>
<p>用 LUDYN 打開，完成跟電腦的配對。<br><span lang="en">Open this in LUDYN to finish pairing with your computer.</span></p>
<p><a id="open" class="button" href="#">用 LUDYN 打開 <span lang="en">Open in LUDYN</span></a></p>
<p class="small">還沒裝 LUDYN 的話，先安裝，再在 LUDYN 首頁按「跟電腦配對」，掃一次電腦上的 QR code。QR code 過期的話，在電腦上按「拿新的一組」。<br><span lang="en">No LUDYN on this phone yet? Install it, then tap Pair with your computer on its home screen and scan the QR code on your computer again. If the code has expired, click Get a new code on the computer.</span></p>
</div>
<div id="bad" hidden>
<p>這個連結不完整。請在 LUDYN 首頁按「跟電腦配對」，掃電腦上的 QR code。<br><span lang="en">This link is incomplete. Tap Pair with your computer on LUDYN's home screen and scan the QR code on your computer.</span></p>
</div>
<noscript><p>請在 LUDYN 首頁按「跟電腦配對」，掃電腦上的 QR code。<br><span lang="en">Tap Pair with your computer on LUDYN's home screen and scan the QR code on your computer.</span></p></noscript>
</main>
</body>
</html>
`;

// The ticket (base64url) after "#", to the app: on Android an intent: link naming the app, elsewhere ludyn://.
const script = `(function () {
  var ticket = location.hash.slice(1);
  var ok = /^[A-Za-z0-9_-]{20,4000}$/.test(ticket);
  document.getElementById(ok ? 'ok' : 'bad').hidden = false;
  if (!ok) return;
  var android = /Android/i.test(navigator.userAgent);
  var link = android
    ? 'intent://pair?t=' + ticket + '#Intent;scheme=ludyn;package=${PHONE_PACKAGE};end'
    : 'ludyn://pair?t=' + ticket;
  document.getElementById('open').setAttribute('href', link);
  if (android) location.replace(link);
})();
`;

const style = `body{margin:0;background:#fbf6ec;color:#0d0c0b;font:16px/1.6 system-ui,sans-serif}
main{max-width:30rem;margin:0 auto;padding:2rem 1.25rem}
h1{font-size:1.5rem;margin:0 0 1rem}
.button{display:inline-block;padding:.75rem 1.25rem;border:2.5px solid #0d0c0b;background:#ee5638;color:#0d0c0b;font-weight:700;text-decoration:none}
.small{font-size:.875rem}
[lang=en]{color:#5c564d}
`;

const fixed = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };

/** The response for one of these places, or null when the request is for another. Only GET (and HEAD). */
export function appLinksPlace(method: string, path: string, fingerprints: string[]): Response | null {
  if (method !== 'GET' && method !== 'HEAD') return null;
  const body = (text: string) => (method === 'HEAD' ? null : text);
  if (path === '/.well-known/assetlinks.json') {
    if (fingerprints.length === 0) return null;
    const statement = [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: PHONE_PACKAGE, sha256_cert_fingerprints: fingerprints } }];
    return new Response(body(JSON.stringify(statement)), { status: 200, headers: { ...fixed, 'Content-Type': 'application/json' } });
  }
  if (path === '/pair') {
    const csp = "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    return new Response(body(page), { status: 200, headers: { ...fixed, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp } });
  }
  if (path === '/pair.js') return new Response(body(script), { status: 200, headers: { ...fixed, 'Content-Type': 'text/javascript; charset=utf-8' } });
  if (path === '/pair.css') return new Response(body(style), { status: 200, headers: { ...fixed, 'Content-Type': 'text/css; charset=utf-8' } });
  return null;
}

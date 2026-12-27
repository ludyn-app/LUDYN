// What the background and the extension's own pages share. Plain script (no modules), loaded by both.
/* exported GATE, PICTURE_MAX, languageNow, browserName, pageSaysNoAi, proveLudyn, sendToLudyn */

// LUDYN's one entrance on this computer (src/shared/browser-ext.ts BROWSER_GATE_PORT). Nothing else is ever reached.
const GATE = 'http://127.0.0.1:47852';
/** A picture over this is not sent (20 MB, the same as pasting). */
const PICTURE_MAX = 20 * 1024 * 1024;

/** The language to show: what LUDYN said last, else the browser's own (Chinese, else English). */
async function languageNow() {
  const { lang } = await chrome.storage.local.get('lang');
  if (lang === 'zh-TW' || lang === 'en') return lang;
  return chrome.i18n.getUILanguage().toLowerCase().startsWith('zh') ? 'zh-TW' : 'en';
}

/** Which browser this is, as LUDYN's settings list it: Edge says so in its brands; anything else is listed as Chrome. */
function browserName() {
  const brands = (navigator.userAgentData && navigator.userAgentData.brands) || [];
  return brands.some((one) => /Edge/i.test(one.brand)) ? 'Edge' : 'Chrome';
}

/**
 * The same rule LUDYN uses (src/shared/art-pin.ts): robots noai / noimageai, a TDMRep reservation, or one of the sites
 * that do not agree by default. Only for the line in the window; LUDYN decides again from what is sent.
 */
function pageSaysNoAi(item) {
  if (item.tdmReserved) return true;
  if ((item.robots || []).some((value) => /(^|[\s,])(noai|noimageai)([\s,]|$)/.test(value))) return true;
  try {
    const host = new URL(item.page).hostname.toLowerCase();
    return ['artstation.com', 'deviantart.com'].some((site) => host === site || host.endsWith(`.${site}`));
  } catch {
    return false;
  }
}

// ---- Is it my LUDYN? ----------------------------------------------------------------------------------------------
// While LUDYN is closed another program could sit on the port. So before anything goes, the extension sends a
// challenge with no key in it: its pairing's public ID and a random value. Only a LUDYN that knows the key can answer
// HMAC-SHA256(SHA-256(key), value); LUDYN keeps exactly that hash. No proof, nothing is sent.

/** A random value: 32 bytes, base64url. */
function challengeValue() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** HMAC-SHA256 of the value, keyed with the SHA-256 of the key; lower-case hex. */
async function proofFor(key, value) {
  const text = new TextEncoder();
  const secret = await crypto.subtle.digest('SHA-256', text.encode(key));
  const hmacKey = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signed = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, text.encode(value)));
  return [...signed].map((one) => one.toString(16).padStart(2, '0')).join('');
}

/**
 * Asks whoever is on the port to prove it is the LUDYN this browser paired with. Never sends the key. Returns 'ludyn',
 * 'not_ludyn' (no proof, or a wrong one), 'not_open', 'pair_first' or 'pair_cancelled'.
 */
async function proveLudyn(key, pairing, gate = GATE) {
  const value = challengeValue();
  let response;
  try {
    response = await fetch(`${gate}/v1/challenge`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pairing, challenge: value }) });
  } catch {
    return 'not_open';
  }
  let answer = {};
  try {
    answer = (await response.json()) || {};
  } catch {
    answer = {};
  }
  if (answer.code === 'pair_first' || answer.code === 'pair_cancelled') return answer.code;
  if (!response.ok || typeof answer.proof !== 'string' || !/^[0-9a-f]{64}$/.test(answer.proof)) return 'not_ludyn';
  const wanted = await proofFor(key, value);
  let differ = 0;
  for (let i = 0; i < wanted.length; i++) differ |= wanted.charCodeAt(i) ^ answer.proof.charCodeAt(i);
  return differ === 0 ? 'ludyn' : 'not_ludyn';
}

/**
 * Sends one thing to LUDYN with the key, only after LUDYN proved itself. Returns { who } (proveLudyn's answer, or
 * 'not_open') and, when it was sent, the response.
 */
async function sendToLudyn(path, key, pairing, body, gate = GATE) {
  const who = await proveLudyn(key, pairing, gate);
  if (who !== 'ludyn') return { who };
  try {
    const response = await fetch(`${gate}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
    return { who, response };
  } catch {
    return { who: 'not_open' };
  }
}

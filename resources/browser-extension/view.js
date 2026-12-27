// Building the small window's views. Every piece of text (page titles, addresses, board names, LUDYN's answers) is set
// as text, never as HTML: a title with tags in it shows the tags as they are.
/* exported el, show, codeForm, pair */

function el(tag, attributes, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'class') node.className = value;
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children) if (child !== null && child !== undefined && child !== false) node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  return node;
}

/** Replaces the window's content. A piece left out (null, undefined, false) is skipped, not written as text. */
function show(...nodes) {
  const view = document.getElementById('view');
  view.replaceChildren(el('div', { class: 'head' }, el('img', { src: 'icons/32.png', alt: '' }), 'LUDYN'), ...nodes.filter((one) => one !== null && one !== undefined && one !== false));
}

/**
 * Pairs with a code typed here: LUDYN answers with the key, the pairing's public ID (for the challenge) and its
 * language, kept in storage.local only (not the synced storage). Returns 'paired', 'bad_code' or 'not_open'.
 */
async function pair(code) {
  let response;
  try {
    response = await fetch(`${GATE}/v1/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, browser: browserName() }) });
  } catch {
    return 'not_open';
  }
  if (!response.ok) return 'bad_code';
  const answer = await response.json();
  if (typeof answer.key !== 'string' || typeof answer.pairing !== 'string') return 'bad_code';
  await chrome.storage.local.set({ key: answer.key, pairing: answer.pairing, ...(answer.lang === 'zh-TW' || answer.lang === 'en' ? { lang: answer.lang } : {}) });
  return 'paired';
}

/** The code box with Close and Pair (Pair is the one main button). `then` runs after a good pairing. */
function codeForm(words, lead, then) {
  const input = el('input', { 'aria-label': words.code, placeholder: words.code, maxlength: 20, autocomplete: 'off', spellcheck: 'false' });
  const said = el('p', { class: 'say warn', hidden: true });
  const button = el('button', { class: 'main', onclick: async () => {
    button.disabled = true;
    const result = await pair(input.value);
    button.disabled = false;
    if (result === 'paired') return then();
    said.hidden = false;
    said.textContent = result === 'not_open' ? words.notOpen : words.badCode;
  } }, words.pair);
  return [el('p', { class: 'say' }, lead), el('label', {}, words.code, input), said, el('div', { class: 'row' }, el('button', { onclick: () => window.close() }, words.close), button)];
}

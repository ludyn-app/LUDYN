// The small window after a right-click: shows what will go, takes "what to take from it", and sends it to LUDYN only
// when the user presses Add it. LUDYN not open: said so; what was typed stays only in this window while it is open (Try
// again sends it); closing the window keeps nothing and nothing is sent later.

(async () => {
  const id = new URLSearchParams(location.search).get('item') || '';
  const item = await chrome.runtime.sendMessage({ want: 'item', id });
  let words = wordsFor(await languageNow());
  if (!item) return window.close();
  let take = '';

  const sizeMb = (bytes) => (Math.round((bytes / 1024 / 1024) * 10) / 10).toFixed(1);
  const fileName = () => {
    try {
      return decodeURIComponent(new URL(item.picture).pathname.split('/').pop() || '');
    } catch {
      return '';
    }
  };
  const done = (...lines) => show(...lines, el('div', { class: 'row' }, el('button', { class: 'main', onclick: () => window.close() }, words.close)));

  async function send(button) {
    button.disabled = true;
    const { key, pairing } = await chrome.storage.local.get(['key', 'pairing']);
    if (!key) return notPaired(words.notPaired);
    // Paired before the challenge existed: no public ID to name, so it pairs once more.
    if (!pairing) {
      await chrome.storage.local.remove('key');
      return notPaired(words.pairAgain);
    }
    const picture = item.kind === 'picture' && item.imageState === 'got' ? item.image : null;
    const body = { kind: item.kind, page: item.page, picture: item.picture, title: item.title, take, robots: item.robots, tdmReserved: item.tdmReserved, image: picture ? { type: picture.type, data: picture.data } : null };
    // Only after LUDYN proved it is the one paired; the key and the picture go nowhere else.
    const { who, response } = await sendToLudyn('/v1/add', key, pairing, body);
    if (who === 'not_open') return notOpen();
    if (who === 'not_ludyn') return done(el('p', { class: 'say warn' }, words.notLudyn));
    if (who === 'pair_first' || who === 'pair_cancelled') {
      await chrome.storage.local.remove(['key', 'pairing']);
      return notPaired(who === 'pair_first' ? words.notPaired : words.cancelled);
    }
    let answer = {};
    try {
      answer = await response.json();
    } catch {
      answer = {};
    }
    if (response.ok && typeof answer.board === 'string') {
      if (answer.lang === 'zh-TW' || answer.lang === 'en') {
        await chrome.storage.local.set({ lang: answer.lang });
        words = wordsFor(answer.lang);
      }
      if (item.kind === 'picture' && !picture) return done(el('p', { class: 'say' }, words.noPicture), el('p', { class: 'say done' }, fill(words.linkSaved, { board: answer.board })));
      return done(el('p', { class: 'say done' }, fill(item.kind === 'picture' ? words.added : words.linkSaved, { board: answer.board })));
    }
    if (answer.code === 'pair_first') {
      await chrome.storage.local.remove(['key', 'pairing']);
      return notPaired(words.notPaired);
    }
    if (answer.code === 'pair_cancelled') {
      await chrome.storage.local.remove(['key', 'pairing']);
      return notPaired(words.cancelled);
    }
    // Only pair_first and pair_cancelled end the pairing; any other refusal keeps the key and says what it was.
    const code = typeof answer.code === 'string' && /^[a-z_]{1,20}$/.test(answer.code) ? answer.code : `HTTP ${response.status}`;
    const refusal = { too_big: picture ? fill(words.tooBig, { mb: sizeMb(picture.size) }) : null, unreadable: words.unreadable, too_fast: words.tooFast, no_project: words.noProject, refused: words.refused, invalid: words.invalid }[code] || fill(words.other, { code });
    return done(el('p', { class: 'say warn' }, refusal));
  }

  function notPaired(lead) {
    // After a good pairing LUDYN's language is known: the window goes on in it, with the same picture.
    show(...codeForm(words, lead, async () => {
      words = wordsFor(await languageNow());
      addView(words.pairedNow);
    }));
  }

  function notOpen() {
    show(
      el('p', { class: 'say warn' }, words.notOpen),
      el('div', { class: 'row' }, el('button', { onclick: () => window.close() }, words.close), el('button', { class: 'main', onclick: (event) => void send(event.currentTarget) }, words.tryAgain)),
    );
  }

  function addView(lead) {
    if (item.imageState === 'too_big') return done(el('p', { class: 'say warn' }, fill(words.tooBig, { mb: sizeMb(item.image.size) })));
    let thumb = null;
    if (item.kind === 'picture' && item.imageState === 'got') {
      const bytes = Uint8Array.from(atob(item.image.data), (one) => one.charCodeAt(0));
      thumb = el('img', { class: 'thumb', alt: '', src: URL.createObjectURL(new Blob([bytes], { type: item.image.type || 'application/octet-stream' })) });
    }
    const box = el('textarea', { maxlength: 500, oninput: (event) => (take = event.target.value) });
    box.value = take;
    show(
      lead ? el('p', { class: 'say done' }, lead) : null,
      thumb,
      el('div', { class: 'facts' }, el('strong', {}, item.title || (item.kind === 'link' ? words.thisPage : '')), el('span', { class: 'quiet' }, item.page), item.kind === 'picture' && item.picture ? el('span', { class: 'quiet' }, fileName()) : null),
      pageSaysNoAi(item) ? el('p', { class: 'say warn' }, words.noAi) : null,
      el('p', { class: 'say quiet' }, words.landsIn),
      el('label', {}, words.take, box),
      el('div', { class: 'row' }, el('button', { onclick: () => window.close() }, words.cancel), el('button', { class: 'main', onclick: (event) => void send(event.currentTarget) }, words.addIt)),
    );
    box.focus();
  }

  const { key } = await chrome.storage.local.get('key');
  if (!key) notPaired(words.notPaired);
  else addView('');
})();

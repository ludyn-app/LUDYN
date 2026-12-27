// The toolbar button: only says how things stand and how to use it. To find out whether LUDYN is open and still paired
// it sends the challenge: a proof means LUDYN is open and this pairing is on. The key itself is never sent from here.

(async () => {
  const words = wordsFor(await languageNow());
  const usage = el('p', { class: 'say quiet' }, words.howTo);
  const pairAnew = (lead) => show(...codeForm(words, lead, () => show(el('p', { class: 'say done' }, words.pairedNow), usage)));
  const { key, pairing } = await chrome.storage.local.get(['key', 'pairing']);
  if (!key) return pairAnew(words.notPaired);
  // Paired before the challenge existed: no public ID to name, so it pairs once more.
  if (!pairing) {
    await chrome.storage.local.remove('key');
    return pairAnew(words.pairAgain);
  }
  const who = await proveLudyn(key, pairing);
  if (who === 'ludyn') return show(el('p', { class: 'say done' }, words.pairedWith), usage);
  if (who === 'not_open') return show(el('p', { class: 'say warn' }, words.notOpenShort), usage);
  if (who === 'not_ludyn') return show(el('p', { class: 'say warn' }, words.notLudyn), usage);
  // Only pair_first and pair_cancelled end the pairing.
  await chrome.storage.local.remove(['key', 'pairing']);
  return pairAnew(words.notPaired);
})();

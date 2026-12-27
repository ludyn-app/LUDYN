// The extension's background: two right-click items and nothing else. It does nothing on its own: no fetching in the
// background, no queue. A click reads that one page once (activeTab + scripting, the fixed function below), then opens
// the extension's own small window, which is where anything is sent, and only when the user presses Add it.
importScripts('shared.js', 'words.js');

/** What the click found, kept only in memory until the small window takes it (a picture can be larger than session storage). */
const waiting = new Map();

async function makeMenus() {
  const words = wordsFor(await languageNow());
  await chrome.contextMenus.removeAll();
  // Only on web pages (http and https); never on links, selected text or input boxes ('page' and 'image' only).
  const pages = ['http://*/*', 'https://*/*'];
  chrome.contextMenus.create({ id: 'ludyn-picture', title: words.menuPicture, contexts: ['image'], documentUrlPatterns: pages });
  chrome.contextMenus.create({ id: 'ludyn-page', title: words.menuPage, contexts: ['page'], documentUrlPatterns: pages });
}

chrome.runtime.onInstalled.addListener(() => void makeMenus());
chrome.runtime.onStartup.addListener(() => void makeMenus());
// LUDYN changed language (it says so in every reply): the menu follows.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'lang' in changes) void makeMenus();
});

/**
 * Runs in the page the user right-clicked, once, at that moment (it is the only thing ever injected: a fixed function,
 * never a string). It reads the page's no-AI marks and, for a picture, tries to read that one picture the way the page
 * itself may: the same site, a data: picture, or a site that allows it (CORS). Anything else cannot be read and is
 * saved as a link only: LUDYN is never asked to fetch it.
 */
async function readThePage(source, max) {
  const robots = [...document.querySelectorAll('meta[name]')]
    .filter((meta) => /^(robots|googlebot)$/i.test(meta.getAttribute('name') || ''))
    .map((meta) => (meta.getAttribute('content') || '').toLowerCase());
  const tdmReserved = [...document.querySelectorAll('meta[name="tdm-reservation"]')].some((meta) => (meta.getAttribute('content') || '').trim() === '1');
  let image = null;
  let imageState = 'none';
  if (source) {
    try {
      const response = await fetch(source, { credentials: 'same-origin' });
      if (!response.ok) throw new Error(String(response.status));
      const blob = await response.blob();
      if (blob.size > max) {
        imageState = 'too_big';
        image = { size: blob.size };
      } else {
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        image = { type: blob.type, data, size: blob.size };
        imageState = 'got';
      }
    } catch {
      imageState = 'unreachable';
    }
  }
  return { robots: robots.slice(0, 20), tdmReserved, title: document.title, image, imageState };
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || tab.id === undefined) return;
  const kind = info.menuItemId === 'ludyn-picture' ? 'picture' : 'link';
  const source = kind === 'picture' ? info.srcUrl || null : null;
  let found = { robots: [], tdmReserved: false, title: tab.title || '', image: null, imageState: source ? 'unreachable' : 'none' };
  try {
    const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [info.frameId || 0] }, func: readThePage, args: [source, PICTURE_MAX] });
    if (result && result.result) found = result.result;
  } catch {
    // A page the extension may not read: the link and what the menu gave are kept, nothing else.
  }
  const page = info.pageUrl || tab.url || '';
  // Only web addresses go to LUDYN as addresses; a data: picture has none (its bytes still go when they were read).
  const pictureAddress = source && /^https?:\/\//i.test(source) ? source : null;
  const id = crypto.randomUUID();
  waiting.set(id, { kind, page, picture: pictureAddress, title: tab.title || found.title || '', robots: found.robots, tdmReserved: found.tdmReserved, image: found.image, imageState: found.imageState });
  await chrome.windows.create({ url: `add.html?item=${encodeURIComponent(id)}`, type: 'popup', width: 400, height: 620, focused: true });
});

// The small window asks once for what the click found; it is handed over and forgotten here.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !message || message.want !== 'item') return false;
  const item = waiting.get(message.id) || null;
  waiting.delete(message.id);
  reply(item);
  return false;
});

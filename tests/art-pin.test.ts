import assert from 'node:assert/strict';
import { test } from 'node:test';
import { licenseOf, noAiReason, pageSaysNoAi, siteSaysNoAi, type PageFacts } from '../src/shared/art-pin.ts';

// What a page says about itself when the user pins from the play window (what the page says, else "not known").

const facts = (more: Partial<PageFacts>): PageFacts => ({ url: 'https://artshelf.example/a', title: '', siteName: '', author: '', licenseText: '', licenseUrl: '', robots: [], tdmReserved: false, ...more });

test('the licence: only Creative Commons addresses or their exact names; anything else is not known', () => {
  assert.equal(licenseOf({ licenseText: '', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/' }), 'ccby');
  assert.equal(licenseOf({ licenseText: '', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/deed.zh' }), 'ccbysa');
  assert.equal(licenseOf({ licenseText: '', licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/' }), 'ccbync');
  assert.equal(licenseOf({ licenseText: '', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/' }), 'cc0');
  assert.equal(licenseOf({ licenseText: 'CC BY 4.0', licenseUrl: '' }), 'ccby');
  assert.equal(licenseOf({ licenseText: 'CC0', licenseUrl: '' }), 'cc0');
  assert.equal(licenseOf({ licenseText: '', licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/4.0/' }), 'unknown', 'not one of LUDYN kinds: not known');
  assert.equal(licenseOf({ licenseText: 'All rights reserved', licenseUrl: '' }), 'unknown');
  assert.equal(licenseOf({ licenseText: '', licenseUrl: '' }), 'unknown');
});

test('noai and noimageai in robots or X-Robots-Tag, a TDMRep reservation; nothing else counts', () => {
  assert.equal(pageSaysNoAi(facts({ robots: ['noindex, noai'] })), true);
  assert.equal(pageSaysNoAi(facts({ robots: ['noimageai'] })), true);
  assert.equal(pageSaysNoAi(facts({ tdmReserved: true })), true);
  assert.equal(pageSaysNoAi(facts({ robots: ['noindex, nofollow'] })), false);
  assert.equal(pageSaysNoAi(facts({ robots: ['notai'] })), false, 'a whole word only');
});

test('ArtStation and DeviantArt by default; the page own mark comes first', () => {
  assert.equal(siteSaysNoAi('https://www.artstation.com/artwork/x'), true);
  assert.equal(siteSaysNoAi('https://someone.deviantart.com/art/y'), true);
  assert.equal(siteSaysNoAi('https://notartstation.com/'), false);
  assert.equal(noAiReason(facts({ url: 'https://www.artstation.com/artwork/x' })), 'site');
  assert.equal(noAiReason(facts({ url: 'https://www.artstation.com/artwork/x', robots: ['noai'] })), 'page');
  assert.equal(noAiReason(facts({})), null);
});

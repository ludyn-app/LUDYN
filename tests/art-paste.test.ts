import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { addressOfText, checkDecodedSize, checkPicture, cleanFileName, clipName, CLIP_HTML_MAX, factsOfClipboardHtml, pictureFacts, scanClipboardHtml, sourceOfClipboardHtml, typeNameOf, webAddress, PASTE_MAX_BYTES, PASTE_MAX_PIXELS } from '../src/shared/art-paste.ts';
import { bigEnough, checkMarks, markLines, whereOf, type ArtMark } from '../src/shared/art-marks.ts';
import { pngBytes } from './fixtures/picture.mjs';

// Art references, fourth version, part one: the shared checks for pasting and the marks' shapes and members' words.
// Pure.

const u32be = (value: number) => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const u32le = (value: number) => [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255];
const ascii = (text: string) => [...text].map((one) => one.charCodeAt(0));
const png = (w: number, h: number) => Uint8Array.from([0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...ascii('IHDR'), ...u32be(w), ...u32be(h), 8, 6, 0, 0, 0]);
const gif = (w: number, h: number) => Uint8Array.from([...ascii('GIF89a'), w & 255, w >> 8, h & 255, h >> 8, 0, 0, 0]);
const bmp = (w: number, h: number) => Uint8Array.from([...ascii('BM'), ...u32le(0), 0, 0, 0, 0, ...u32le(54), ...u32le(40), ...u32le(w), ...u32le(-h >>> 0), 1, 0, 24, 0]);
const webpX = (w: number, h: number) => Uint8Array.from([...ascii('RIFF'), ...u32le(30), ...ascii('WEBP'), ...ascii('VP8X'), ...u32le(10), 0, 0, 0, 0, (w - 1) & 255, ((w - 1) >> 8) & 255, ((w - 1) >> 16) & 255, (h - 1) & 255, ((h - 1) >> 8) & 255, ((h - 1) >> 16) & 255]);
const jpeg = (w: number, h: number) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3]);
const avif = (w: number, h: number) => Uint8Array.from([0, 0, 0, 24, ...ascii('ftyp'), ...ascii('avif'), 0, 0, 0, 0, ...ascii('mif1'), ...ascii('avif'), 0, 0, 0, 20, ...ascii('ispe'), 0, 0, 0, 0, ...u32be(w), ...u32be(h)]);

describe('pasting: what a picture is, read from its first bytes', () => {
  test('the six types and their sizes; a real PNG made by the fixture', () => {
    assert.deepEqual(pictureFacts(png(1920, 1080)), { type: 'png', width: 1920, height: 1080 });
    assert.deepEqual(pictureFacts(gif(320, 200)), { type: 'gif', width: 320, height: 200 });
    assert.deepEqual(pictureFacts(bmp(640, 480)), { type: 'bmp', width: 640, height: 480 }, 'a top-down BMP (negative height) is still 480 high');
    assert.deepEqual(pictureFacts(webpX(4000, 3000)), { type: 'webp', width: 4000, height: 3000 });
    assert.deepEqual(pictureFacts(jpeg(800, 600)), { type: 'jpeg', width: 800, height: 600 });
    assert.deepEqual(pictureFacts(avif(1024, 768)), { type: 'avif', width: 1024, height: 768 });
    assert.deepEqual(pictureFacts(pngBytes(64, 64)), { type: 'png', width: 64, height: 64 });
  });

  test('SVG and other types are refused by their bytes, whatever their name says; a broken picture cannot be opened', () => {
    const svg = new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>');
    assert.deepEqual(checkPicture(svg, 'image/png'), { ok: false, why: 'format', type: 'SVG' }, 'an SVG named PNG is still an SVG');
    assert.deepEqual(checkPicture(Uint8Array.from([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0]), 'TIFF'), { ok: false, why: 'format', type: 'TIFF' });
    assert.deepEqual(checkPicture(Uint8Array.from([1, 2, 3, 4]), 'PNG'), { ok: false, why: 'unreadable' }, 'named PNG but not one: cannot be opened');
    assert.equal(typeNameOf('scan.tiff', 'image/tiff'), 'TIFF');
    assert.equal(typeNameOf('', 'image/heic'), 'image/heic');
  });

  test('the limits: 20 MB, 16384 px a side, 100 million pixels; the sides are read before any decoding', () => {
    const big = new Uint8Array(PASTE_MAX_BYTES + 1);
    big.set(png(10, 10));
    assert.deepEqual(checkPicture(big, 'PNG'), { ok: false, why: 'too_big', size: PASTE_MAX_BYTES + 1 });
    assert.deepEqual(checkPicture(png(16385, 100), 'PNG'), { ok: false, why: 'too_wide', width: 16385, height: 100 });
    assert.deepEqual(checkPicture(png(16384, 16384), 'PNG'), { ok: false, why: 'too_many_pixels', width: 16384, height: 16384 });
    assert.ok(16384 * 6000 < PASTE_MAX_PIXELS);
    assert.deepEqual(checkPicture(png(16384, 6000), 'PNG'), { ok: true, type: 'png', width: 16384, height: 6000 });
  });
});

describe('the size a picture really decodes to is checked again', () => {
  test('an AVIF or GIF whose header says small but decodes big is refused by its decoded size', () => {
    assert.equal(checkDecodedSize(640, 480), null);
    assert.deepEqual(checkDecodedSize(16385, 10), { why: 'too_wide', width: 16385, height: 10 });
    assert.deepEqual(checkDecodedSize(16384, 16384), { why: 'too_many_pixels', width: 16384, height: 16384 });
    assert.deepEqual(checkDecodedSize(0, 10), { why: 'unreadable' });
  });
});

describe('pasting: the source is only what the clipboard carried', () => {
  test("the page address in CF_HTML's header; only http and https; nothing from the HTML body", () => {
    const fragment = '<html><body><!--StartFragment--><img src="https://cdn.example.org/a.png"><!--EndFragment--></body></html>';
    const header = (url: string) => `Version:0.9\r\nStartHTML:0000000200\r\nEndHTML:0000000350\r\nStartFragment:0000000180\r\nEndFragment:0000000280\r\nSourceURL:${url}\r\n`;
    const cf = (url: string) => header(url).padEnd(200, ' ') + fragment;
    assert.equal(sourceOfClipboardHtml(cf('https://www.example.org/gallery/7?x=1')), 'https://www.example.org/gallery/7?x=1');
    assert.equal(sourceOfClipboardHtml(cf('javascript:alert(1)')), null, 'only http and https');
    assert.equal(sourceOfClipboardHtml(cf('file:///C:/secret.png')), null);
    const late = `Version:0.9\r\nStartHTML:0000000060\r\n`.padEnd(60, ' ') + '<p>SourceURL:https://evil.example/</p>';
    assert.equal(sourceOfClipboardHtml(late), null, 'a SourceURL line inside the HTML is not the header');
    assert.equal(sourceOfClipboardHtml(fragment), null, 'no header, no address');
  });

  test("the HTML fragment gives the picture's address and a title, as data; text gives an address only when it is one", () => {
    assert.deepEqual(factsOfClipboardHtml('<meta charset="utf-8"><img alt="x" src="https://cdn.example.org/p.png?a=1&amp;b=2"><img src="https://cdn.example.org/second.png">'), { picture: 'https://cdn.example.org/p.png?a=1&b=2', title: null }, 'the first picture only; the second is not fetched');
    assert.deepEqual(factsOfClipboardHtml("<title> Village   at night </title><img src='data:image/png;base64,AAAA'>"), { picture: null, title: 'Village at night' }, 'a data: address is no address');
    assert.equal(addressOfText('  https://example.org/page  '), 'https://example.org/page');
    assert.equal(addressOfText('look at https://example.org/page'), null);
    assert.equal(webAddress(`https://example.org/${'a'.repeat(2100)}`), null, 'the length limit');
  });

  test('speed: only the first 64 KB is looked at; a crafted 1 MB HTML is scanned within 200 ms, read the same way as before', () => {
    assert.equal(CLIP_HTML_MAX, 64 * 1024);
    const MB = 1024 * 1024;
    const fill = (piece: string) => piece.repeat(Math.ceil(MB / piece.length)).slice(0, MB);
    // Each of these took the old regular expressions time growing with the square of the length.
    const crafted = [fill('<img src '), fill('<title'), fill('<IMG SRC = '), fill('<img srcx=1 src'), fill('<title x<title>'), fill('<img src="'), fill("<img src='a")];
    for (const html of crafted) {
      const started = performance.now();
      scanClipboardHtml(html);
      factsOfClipboardHtml(html);
      sourceOfClipboardHtml(html);
      const took = performance.now() - started;
      assert.ok(took < 200, `${html.slice(0, 12)}… took ${Math.round(took)} ms`);
    }
    // Read the same way: the first picture with a src, bare or quoted, case ignored; a > inside quotes; srcset is not src.
    assert.equal(scanClipboardHtml('<img srcset="https://a.example/x.png 2x" SRC = "https://a.example/y.png">').picture, 'https://a.example/y.png');
    assert.equal(scanClipboardHtml('<imgx src="https://a.example/no.png"><img alt=1><img src=https://a.example/z.png>').picture, 'https://a.example/z.png');
    assert.equal(scanClipboardHtml('<img src="https://a.example/p.png?q=>">').picture, 'https://a.example/p.png?q=%3E');
    assert.equal(scanClipboardHtml('<TITLE lang="en">Moon &amp; roofs</TITLE>').title, 'Moon & roofs');
    assert.equal(scanClipboardHtml('<title>a<b>c</b></title><title>second</title>').title, 'second');
    // Past the first 64 KB nothing is read.
    assert.deepEqual(factsOfClipboardHtml(`${' '.repeat(CLIP_HTML_MAX)}<title>late</title><img src="https://a.example/late.png">`), { picture: null, title: null });
  });

  test('saved names: clip-date-time and -2, -3 in one paste; names cleaned of what Windows does not take', () => {
    const when = new Date(2026, 11, 13, 14, 32, 5);
    assert.equal(clipName(when, 1, 'png'), 'clip-20261213-143205.png');
    assert.equal(clipName(when, 3, 'webp'), 'clip-20261213-143205-3.webp');
    assert.equal(cleanFileName('..\\..\\a<b>:c|d?.png', 'x'), 'a_b__c_d_.png');
    assert.equal(cleanFileName('CON.png', 'x'), 'x');
  });
});

describe('marks: shapes, numbers, and what members read', () => {
  const marks: ArtMark[] = [
    { n: 1, kind: 'box', colour: 'red', x: 0.06, y: 0.12, w: 0.3, h: 0.3, note: '取這裡的光（月光打在屋頂上的冷色）' },
    { n: 2, kind: 'arrow', colour: 'gold', points: [[0.5, 0.5], [0.8, 0.85]], note: '不要這個造型，屋頂太尖' },
    { n: 3, kind: 'pin', colour: 'white', points: [[0.72, 0.42]], note: '' },
  ];

  test('kind, the square of the centre, the numbers; no note says so', () => {
    assert.deepEqual(markLines(marks, 'zh-TW'), [
      '標記的位置照圖的寬和高算，左上角是 0%，右下角是 100%。',
      '  標記 1（框，左上，x 6%–36%，y 12%–42%）：取這裡的光（月光打在屋頂上的冷色）',
      '  標記 2（箭頭，從中間指向右下，(50%, 50%) → (80%, 85%)）：不要這個造型，屋頂太尖',
      '  標記 3（釘點，右邊中間，(72%, 42%)）：（沒寫筆記）',
    ]);
    assert.equal(whereOf(marks[0]!, 'en'), 'top left, x 6%–36%, y 12%–42%');
    assert.deepEqual(markLines([], 'en'), []);
  });

  test('checks: numbers unique and from 1, shares kept in the picture to four decimals, at most 50 marks and 500 characters', () => {
    const cleaned = checkMarks([{ n: 4, kind: 'box', colour: 'blue', x: 0.912345, y: -0.2, w: 0.5, h: 0.5, note: 'x'.repeat(600) }]);
    assert.deepEqual(cleaned[0], { n: 4, kind: 'box', colour: 'red', x: 0.9123, y: 0, w: 0.0877, h: 0.5, note: 'x'.repeat(500) });
    assert.throws(() => checkMarks([{ n: 1, kind: 'pin', points: [[0, 0]] }, { n: 1, kind: 'pin', points: [[1, 1]] }]), /new whole number/);
    assert.throws(() => checkMarks([{ n: 1, kind: 'star', points: [[0, 0]] }]), /kind is one of/);
    assert.throws(() => checkMarks([{ n: 1, kind: 'brush', points: Array.from({ length: 201 }, () => [0.1, 0.1]) }]), /2 to 200 points/);
    assert.throws(() => checkMarks(Array.from({ length: 51 }, (_, index) => ({ n: index + 1, kind: 'pin', points: [[0.5, 0.5]] }))), /at most 50/);
  });

  test('a slip is not a mark: a box under 2% of the picture, an arrow under 3% long', () => {
    assert.equal(bigEnough({ kind: 'box', w: 0.019, h: 0.5 }), false);
    assert.equal(bigEnough({ kind: 'circle', w: 0.02, h: 0.02 }), true);
    assert.equal(bigEnough({ kind: 'arrow', points: [[0.1, 0.1], [0.12, 0.11]] }), false);
    assert.equal(bigEnough({ kind: 'pin', points: [[0.1, 0.1]] }), true);
  });
});

// Works out every colour the interface uses from the five colours of LUDYN's own palette
// (assets/branding/kit/palette.json) and writes them to src/renderer/tokens.css. No colour
// in the interface is picked by eye; each is one of the five, or a mix of two of them at a
// stated strength, or the weakest mix that reaches a stated contrast.
//
//   node scripts/derive-colors.mjs          write tokens.css and print the table
//   node scripts/derive-colors.mjs --check  fail if tokens.css is not what this script produces

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const palette = JSON.parse(readFileSync(path.join(root, 'assets/branding/kit/palette.json'), 'utf8'));
const target = path.join(root, 'src/renderer/tokens.css');

const parse = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const format = (rgb) => `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
/** `strength` of `b` blended into `a`, channel by channel in sRGB: 0 gives a, 1 gives b. */
const mix = (a, b, strength) => format(parse(a).map((value, index) => value * (1 - strength) + parse(b)[index] * strength));

/** WCAG 2 relative luminance and contrast ratio. */
const luminance = (hex) => {
  const [r, g, b] = parse(hex).map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};
/** The weakest mix of `b` into `a` (in steps of 1%) whose contrast against `against` reaches `ratio`. */
const weakestMix = (a, b, against, ratio) => {
  for (let percent = 0; percent <= 100; percent++) {
    const colour = mix(a, b, percent / 100);
    if (contrast(colour, against) >= ratio) return { colour, percent };
  }
  throw new Error(`No mix of ${a} and ${b} reaches ${ratio}:1 against ${against}.`);
};

const { petrol, vermilion, ivory, gold, ink } = palette;

// name, value, how it was obtained
const tokens = [];
const add = (name, value, how) => {
  tokens.push({ name, value: value.toLowerCase(), how });
  return value;
};

add('petrol', petrol, 'palette');
add('vermilion', vermilion, 'palette');
add('ivory', ivory, 'palette');
add('gold', gold, 'palette');
add('ink', ink, 'palette');

// Surfaces: cards are the palette's lightest colour; the page behind them is a step darker.
const surface = add('surface', ivory, 'ivory: the lightest palette colour, for cards and fields');
add('page', mix(ivory, petrol, 0.05), 'ivory with 5% petrol: one step darker than the cards on it');
add('page-deep', mix(ivory, petrol, 0.1), 'ivory with 10% petrol: side panels and bars');

// Lines. A separator only has to be visible; the edge of a control has to be findable
// (WCAG 1.4.11 asks 3:1 against what is next to it).
add('line', mix(ivory, petrol, 0.16), 'ivory with 16% petrol: separators between things');
const edge = weakestMix(ivory, petrol, surface, 3);
add('edge', edge.colour, `ivory with ${edge.percent}% petrol: the weakest mix reaching 3:1 on the card colour, for the borders of fields and buttons`);

// Text.
add('text', ink, 'ink');
const soft = weakestMix(ivory, petrol, mix(ivory, petrol, 0.1), 4.5);
add('muted', soft.colour, `ivory with ${soft.percent}% petrol: the weakest mix reaching 4.5:1 even on the darkest page colour, for secondary text`);

// The colours that mean something. Each is a palette colour; "soft" is its background tint and
// "text" the weakest darkening that can be read on a card. A member's clock goes from the
// secondary text colour to "warm" after two minutes of standing still and to "alert" after ten.
add('alert', vermilion, 'vermilion: the palette accent, for a long wait, a crash and things that went wrong');
add('alert-soft', mix(ivory, vermilion, 0.14), 'ivory with 14% vermilion');
// Measured against the darkest page colour, not only the card: danger text also sits on the page
// itself (found by scripts/smoke-look.mjs).
const alertText = weakestMix(vermilion, ink, mix(ivory, petrol, 0.1), 4.5);
add('alert-text', alertText.colour, `vermilion with ${alertText.percent}% ink: the weakest mix reaching 4.5:1 even on the darkest page colour, for vermilion-coloured text`);
add('warm', gold, 'gold: a member who has been standing still for a few minutes');
const warmSoft = mix(ivory, gold, 0.4);
add('warm-soft', warmSoft, 'ivory with 40% gold');
// Measured against its own soft background, the darkest thing it is drawn on (a member's clock after two
// minutes sits on warm-soft); against the card alone it read 3.91:1 there.
const warmText = weakestMix(gold, ink, warmSoft, 4.5);
add('warm-text', warmText.colour, `gold with ${warmText.percent}% ink: the weakest mix reaching 4.5:1 on warm-soft (and so on the card), for gold-coloured text`);
add('working', petrol, 'petrol: the calm brand colour, for a turn in progress');
add('working-soft', mix(ivory, petrol, 0.1), 'ivory with 10% petrol');

// The terminal area.
add('terminal', ink, 'ink');
add('terminal-text', mix(ivory, ink, 0.06), 'ivory with 6% ink: slightly less glaring than pure ivory on ink');
add('gap', mix(ink, ivory, 0.14), 'ink with 14% ivory: the gaps between terminals');
add('terminal-selection', mix(petrol, ivory, 0.25), 'petrol with 25% ivory: selected text in a terminal, clearly lighter than ink');

// Two colours besides the five: mint for done, coral for a lesser warning. Given, not mixed.
add('mint', '#6FB7AB', 'done');
add('coral', '#F4886C', 'a lesser warning');

// The knowledge graph: a deep petrol-to-ink sky with gold stars, and one colour per kind of
// node.
add('graph-sky', petrol, 'petrol: the top of the knowledge graph sky');
add('graph-sky-deep', ink, 'ink: the bottom of the knowledge graph sky');
add('graph-star', gold, 'gold: stars and nebula');
add('graph-lesson', gold, 'gold: lessons');
add('graph-wiki', mix(petrol, ivory, 0.55), 'petrol with 55% ivory: wiki pages');
add('graph-mapnode', mix(vermilion, gold, 0.5), 'vermilion with 50% gold: system-map nodes');
add('graph-topic', ivory, 'ivory: topics');
add('graph-scrap', mix(vermilion, ivory, 0.15), 'vermilion with 15% ivory: scraps');
add('graph-code', '#B7C2EB', 'program files, the one blue on the graph');
add('sheet-report', '#D9C2E6', 'a round that was reported, on the worksheet');

// The sticker look: taken as written there, not mixed.
add('sky', '#9CC9F0', 'the fourth pile');
add('lilac', '#C3B1E6', 'the third pile');
add('amber', '#E39322', 'a gauge from 80%');
add('blush', '#E9B7A6', 'the sixth pile');
add('burst', '#C63A1D', 'the ground of the one urgent sticker');
add('board-wood', '#8A5A34', 'the board the books stand on');
add('tint', '#DFECE7', 'the settings page, its index and the heads of its frames');
add('done-text', '#1F6A5D', 'words about what is done');
add('logo-ground', '#FFFFFF', "under a maker's logo, in both looks: the marks are drawn for white");
add('logo-track', '#DFDFDB', 'the empty part of the quota ring round it');
// The office's gear shows samples of what the scene is painted with (office/office-scene.ts draws with the same values).
add('office-plum', '#5B4F6E', 'a sample of the office: plum');
add('office-plum-dark', '#51465F', 'a sample of the office: plum, dark');
add('office-wood', '#8A5B3C', 'a sample of the office: wood');
add('office-wood-dark', '#6F4630', 'a sample of the office: wood, dark');
add('office-sand-dark', '#B8A98F', 'a sample of the office: sand, dark');
add('office-sand', '#C9BBA4', 'a sample of the office: sand');
add('office-green', '#2F5A3A', 'a sample of the office: green');
add('office-navy', '#2A3550', 'a sample of the office: navy');
add('office-white', '#E4DDD0', 'a sample of the office: white');
add('office-plum-light', '#6F6187', 'a sample of the office: plum, light');
add('office-teal', '#2F6F74', 'a sample of the office: teal');
add('office-teal-dark', '#1B4D63', 'a sample of the office: teal, dark');
add('office-sofa-plum', '#8C5C99', 'a sample of the office: sofa, plum');
add('office-sofa-teal', '#33808C', 'a sample of the office: sofa, teal');
add('office-sofa-red', '#A83347', 'a sample of the office: sofa, red');
add('office-sofa-sand', '#BDA380', 'a sample of the office: sofa, sand');
add('office-ends', '#0B0816', 'what the office scene ends in');

// The dark look: what each colour is there. The names that only differ in the dark look (paper, print, rule ...) are
// paired with a light one in night.css.
const darkTokens = [];
const addDark = (name, value, how) => darkTokens.push({ name, value: value.toLowerCase(), how });
addDark('ground', '#0c1b1c', 'the window behind everything');
addDark('tint', '#20302f', 'the settings page, its index and the heads of its frames');
addDark('done-text', '#8ccabc', 'words about what is done');
addDark('raise', '#2d3d3a', 'a button on paper');
addDark('lift', '#2d3d3a', 'a switch on paper');
addDark('chosen', '#dcb266', 'what is chosen: a switch\'s side, a filled radio');
addDark('chosen-text', '#0d0c0b', 'ink: words on it');
addDark('tag', '#40574f', 'a small tag');
addDark('pick', '#27494a', 'the row picked or pointed at');
addDark('petrol', '#1f4b4f', 'petrol, deeper');
addDark('paper', '#1c2625', 'what lies under text');
addDark('surface', '#1c2625', 'the same as paper');
addDark('page', '#151d1d', 'a step darker than paper');
addDark('page-deep', '#121919', 'the darkest page');
addDark('line', '#34423f', 'separators');
addDark('edge', '#7f918c', 'the borders of fields and buttons');
addDark('rule', '#566a66', 'outlines');
addDark('ivory', '#e6e0d4', 'ivory, less glaring');
addDark('print', '#e6e0d4', 'words on paper');
addDark('text', '#e6e0d4', 'the same as print');
addDark('print-petrol', '#93c6c0', 'petrol-coloured words on paper');
addDark('muted', '#a5b5b0', 'secondary text');
addDark('gold', '#dcb266', 'gold, less glaring');
addDark('warm', '#dcb266', 'the same as gold');
addDark('vermilion', '#e4603f', 'vermilion, less glaring');
addDark('alert', '#e4603f', 'the same as vermilion');
addDark('mint', '#62a599', 'mint, less glaring');
addDark('coral', '#dc7d64', 'coral, less glaring');
addDark('sky', '#86aecf', 'sky, less glaring');
addDark('lilac', '#aa9acb', 'lilac, less glaring');
addDark('alert-soft', '#45271e', 'the ground of an alert');
addDark('alert-text', '#f6a08a', 'vermilion-coloured words');
addDark('warm-soft', '#33352b', 'the ground of a wait');
addDark('warm-text', '#e4c283', 'gold-coloured words');
addDark('working', '#93c6c0', 'a turn in progress');
addDark('working-soft', '#20302f', 'its ground');
addDark('sheet-report', '#b7a2c4', 'a round that was reported, on the worksheet');
addDark('terminal-text', '#ded8cc', 'words in a terminal');
// Paper lying on a bright sticker, where print, rule and the rest are the light look's again (night.css).
addDark('on-paper-print', '#e6e0d4', 'print');
addDark('on-paper-rule', '#566a66', 'rule');
addDark('on-paper-muted', '#a5b5b0', 'muted');
addDark('on-paper-line', '#34423f', 'line');
addDark('on-paper-deep', '#121919', 'page-deep');
addDark('on-sticker-muted', '#33352f', 'secondary text on a bright sticker');
addDark('on-sticker-line', '#c9cac2', 'separators on a bright sticker');
addDark('on-sticker-deep', '#d9d4c8', 'the darkest page colour on a bright sticker');
addDark('check-edge', '#9fb0aa', 'the edge of an empty check box');
addDark('check-edge-on', '#8ccabc', 'the edge of a checked one');
addDark('check-fill', '#1c5a53', 'the ground of a checked one');
addDark('check-tick', '#f3cd80', 'its tick');
addDark('card-edge', '#cfc7b6', 'the edge of a paper on the desk');
addDark('desk-sheet', '#26322f', 'a paper on the desk');

const css = [
  '/* Generated by scripts/derive-colors.mjs from assets/branding/kit/palette.json. Do not edit by hand. */',
  ':root {',
  ...tokens.map((token) => `  --${token.name}: ${token.value}; /* ${token.how} */`),
  '}',
  '/* the dark look (night.css) */',
  ":root[data-theme='dark'] {",
  ...darkTokens.map((token) => `  --${token.name}: ${token.value}; /* ${token.how} */`),
  '}',
  '',
].join('\n');

if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8').replaceAll('\r\n', '\n') !== css) {
    console.error('src/renderer/tokens.css is out of date. Run: node scripts/derive-colors.mjs');
    process.exit(1);
  }
  console.log(`tokens.css matches the palette (${tokens.length} colours, ${darkTokens.length} in the dark look).`);
} else {
  writeFileSync(target, css, 'utf8');
  for (const token of [...tokens, ...darkTokens]) console.log(`--${token.name.padEnd(16)} ${token.value}  ${token.how}`);
}

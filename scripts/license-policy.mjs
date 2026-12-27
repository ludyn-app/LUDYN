// Which licenses may ship inside LUDYN. Anything else must be asked about first,
// so the build fails instead of guessing.
import { createHash } from 'node:crypto';

export const ALLOWED_LICENSES = [
  'MIT',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  'ISC',
  'OFL-1.1',
  'Unlicense',
  'Zlib',
  // 0BSD as a class (tslib, through Excalidraw's tree).
  '0BSD',
];

/** Allowed only for the named package (used unmodified). CC0-1.0 for fractional-indexing, as EPL-2.0 for elkjs. */
export const PACKAGE_EXCEPTIONS = { elkjs: ['EPL-2.0'], 'fractional-indexing': ['CC0-1.0'] };

function allowedFor(packageName) {
  return new Set([...ALLOWED_LICENSES, ...(PACKAGE_EXCEPTIONS[packageName] ?? [])]);
}

/**
 * Evaluates an SPDX expression such as "MIT", "(MIT OR GPL-3.0)" or "MIT AND Zlib".
 * OR: one acceptable choice is enough. AND: every part must be acceptable.
 * Returns { ok, reason }.
 */
export function judgeLicense(packageName, license) {
  if (Array.isArray(license)) {
    // Several license fields on one package: treat as "all apply".
    const verdicts = license.map((entry) => judgeLicense(packageName, entry));
    const bad = verdicts.find((verdict) => !verdict.ok);
    return bad ?? { ok: true, reason: '' };
  }
  if (typeof license !== 'string' || license.trim() === '') {
    return { ok: false, reason: 'no license declared' };
  }
  if (license.includes('*')) {
    // The checker marks a license it had to guess from a file with "*".
    return { ok: false, reason: `license "${license}" was guessed, not declared` };
  }

  const allowed = allowedFor(packageName);
  const tokens = license.match(/\(|\)|[^\s()]+/g) ?? [];
  let position = 0;

  const parseOr = () => {
    let value = parseAnd();
    while (tokens[position]?.toUpperCase() === 'OR') {
      position += 1;
      const right = parseAnd();
      value = value || right;
    }
    return value;
  };
  const parseAnd = () => {
    let value = parseAtom();
    while (tokens[position]?.toUpperCase() === 'AND') {
      position += 1;
      const right = parseAtom();
      value = value && right;
    }
    return value;
  };
  const parseAtom = () => {
    const token = tokens[position];
    if (token === undefined) throw new Error('unexpected end');
    position += 1;
    if (token === '(') {
      const value = parseOr();
      if (tokens[position] !== ')') throw new Error('missing ")"');
      position += 1;
      return value;
    }
    if (token === ')' || /^(OR|AND|WITH)$/i.test(token)) throw new Error(`unexpected "${token}"`);
    return allowed.has(token);
  };

  try {
    const ok = parseOr();
    if (position !== tokens.length) throw new Error(`unexpected "${tokens[position]}"`);
    return ok
      ? { ok: true, reason: '' }
      : { ok: false, reason: `license "${license}" is not on the allowed list` };
  } catch (error) {
    return { ok: false, reason: `cannot read license expression "${license}" (${error.message})` };
  }
}

/**
 * The one folder that is under no licence at all: the logos of the CLIs' companies, which belong to them. Its NOTICE
 * takes the place of a licence: it says so, and names each logo with where it is from, when, and its sha256.
 */
export const LOGOS_FOLDER = 'assets/vendor-logos';
/** A logo's sha256 as it was obtained: a drawing is text, and Git on Windows may have written its line ends as CRLF. */
export const logoHash = (bytes) => createHash('sha256').update(Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1')).digest('hex');

/**
 * What is wrong with that folder: a logo NOTICE does not name, one with something left out, one that is gone or is not
 * the file that was obtained. `sha256` maps each file name in the folder, without NOTICE, to its hash.
 */
export function judgeLogos(notice, sha256) {
  const problems = [];
  const named = new Set();
  for (const block of notice.replaceAll('\r\n', '\n').split(/\n\n+/).filter((one) => one.startsWith('File: '))) {
    const said = Object.fromEntries(block.split('\n').filter((line) => line.includes(': ')).map((line) => [line.slice(0, line.indexOf(': ')), line.slice(line.indexOf(': ') + 2).trim()]));
    named.add(said.File);
    for (const field of ['Belongs to', 'Obtained from', 'Obtained on', 'sha256']) if (!said[field]) problems.push(`${LOGOS_FOLDER}/${said.File}: NOTICE does not say "${field}"`);
    if (!sha256[said.File]) problems.push(`${LOGOS_FOLDER}/${said.File}: named in NOTICE, but not there`);
    else if (said.sha256 && sha256[said.File] !== said.sha256) problems.push(`${LOGOS_FOLDER}/${said.File}: not the file that was obtained (its sha256 is another one than in NOTICE)`);
  }
  // A package.json there is where a logo's package says its licence.
  for (const file of Object.keys(sha256)) if (!named.has(file) && !file.endsWith('.package.json')) problems.push(`${LOGOS_FOLDER}/${file}: not in NOTICE`);
  return problems;
}

/** What of LUDYN's own is not under its licence: its logos (and its name). assets/branding/NOTICE says so. */
export const RESERVED_FOLDERS = ['assets/branding/', 'resources/browser-extension/icons/'];

/** What is wrong with what LUDYN says of its own licence: LICENSE, package.json's field and the logos' NOTICE. */
/** The pictures and models of its characters are not either. assets/heads/NOTICE says so. */
export const CHARACTER_FOLDERS = ['assets/heads/', 'assets/office/', 'assets/roles/'];

export function judgeOwn({ license, declared, notice, characters }) {
  const problems = [];
  if (!/All rights reserved/.test(characters)) problems.push('assets/heads/NOTICE: does not keep the rights to the characters');
  for (const folder of CHARACTER_FOLDERS) if (!characters.includes(`- ${folder}\n`)) problems.push(`assets/heads/NOTICE: does not name ${folder}`);
  if (!license.startsWith('MIT License\n') || !license.includes('The LUDYN authors')) problems.push('LICENSE: not the MIT License of The LUDYN authors');
  for (const kept of ['assets/branding/NOTICE', 'assets/heads/NOTICE', 'assets/vendor-logos/', 'assets/fonts/', 'licenses/']) if (!license.includes(kept)) problems.push(`LICENSE: does not point to ${kept}`);
  if (declared !== 'MIT') problems.push(`package.json: "license" is "${declared}", LICENSE is MIT`);
  if (!/All rights reserved/.test(notice)) problems.push('assets/branding/NOTICE: does not keep the rights to the name and the logos');
  for (const folder of RESERVED_FOLDERS) if (!notice.includes(`- ${folder}\n`)) problems.push(`assets/branding/NOTICE: does not name ${folder}`);
  return problems;
}

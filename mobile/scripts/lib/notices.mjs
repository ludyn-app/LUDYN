// What goes on the app's open source licences screen, worked out from what a release build really packs: the npm
// packages the release bundle's source map names, and the Maven artifacts of the release runtime classpath (Gradle's
// dependency report). File access comes in from outside, so the tests can hand in their own. make-notices.mjs writes
// the result; check-release.mjs checks it against the build.

/** The npm packages a source map's sources come from: the part after the last node_modules/, with its scope. */
export function packagesFromSources(sources) {
  const found = new Map();
  for (const source of sources) {
    const path = source.replace(/\\/g, '/');
    const at = path.lastIndexOf('node_modules/');
    if (at < 0) continue;
    const parts = path.slice(at + 'node_modules/'.length).split('/');
    const name = parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
    if (!name || name.startsWith('.')) continue;
    // The package's own folder, nested or not: its package.json says which version was bundled.
    found.set(`${path.slice(0, at)}node_modules/${name}`, name);
  }
  return [...found].map(([dir, name]) => ({ name, dir }));
}

/**
 * The artifacts in Gradle's dependency report of one configuration (`gradlew :app:dependencies --configuration
 * releaseRuntimeClasspath`): group:artifact:version as resolved ("1.0 -> 2.0" is 2.0), and the projects. Constraints
 * "(c)" are not dependencies; "(*)" repeats one already listed.
 */
export function readDependencyReport(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const start = lines.findIndex((line) => /^releaseRuntimeClasspath\b/.test(line));
  if (start < 0) throw new Error('no releaseRuntimeClasspath in the dependency report');
  const artifacts = new Map();
  const projects = new Set();
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') break;
    const item = /^[| \\+-]*(.+)$/.exec(line)?.[1]?.trim();
    if (!item || item.endsWith('(c)') || item.endsWith('(n)')) continue;
    const project = /^project :([\w.-]+)/.exec(item);
    if (project) {
      projects.add(project[1]);
      continue;
    }
    const match = /^([\w.-]+):([\w.-]+)(?::([^\s]+))?(?: -> ([^\s]+))?/.exec(item);
    if (!match) continue;
    // "g:a:1.0 -> 2.0" resolves the version; "g:a -> g2:a2:2.0" puts another artifact in its place.
    const other = match[4]?.split(':');
    const [group, artifact, version] = other?.length === 3 ? other : [match[1], match[2], match[4] ?? match[3]];
    if (!version || version.startsWith('{')) continue;
    artifacts.set(`${group}:${artifact}`, { group, artifact, version });
  }
  return { artifacts: [...artifacts.values()].sort((a, b) => key(a).localeCompare(key(b))), projects: [...projects].sort() };
}

export const key = ({ group, artifact }) => `${group}:${artifact}`;

/** @typedef {{ word: 'upstream' | 'nearTag' | 'npm' | 'inside' | 'maybe' | 'apache', pkg?: string }} Note */

/** A text from a file read as UTF-16 when it starts with that byte order mark (PowerShell's redirection), else UTF-8. */
export function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  return bytes.toString('utf8').replace(/^\uFEFF/, '');
}

/** The licence names a POM declares; null when it declares none (then its parent's count). */
export function pomLicenses(xml) {
  const block = /<licenses>([\s\S]*?)<\/licenses>/.exec(xml)?.[1];
  if (!block) return null;
  const names = [...block.matchAll(/<name>\s*([^<]+?)\s*<\/name>/g)].map((m) => m[1]);
  return names.length ? names : null;
}

/** A POM's parent, or null. */
export function pomParent(xml) {
  const block = /<parent>([\s\S]*?)<\/parent>/.exec(xml)?.[1];
  if (!block) return null;
  const tag = (name) => new RegExp(`<${name}>\\s*([^<]+?)\\s*</${name}>`).exec(block)?.[1];
  const group = tag('groupId');
  const artifact = tag('artifactId');
  const version = tag('version');
  return group && artifact && version ? { group, artifact, version } : null;
}

/** Whether a POM is only a list of versions (a BOM or a parent), with nothing to pack. */
export const pomIsOnlyPom = (xml) => /<packaging>\s*pom\s*<\/packaging>/.test(xml);

/** The usual names of one licence, as an SPDX id; the name itself when it is not one of these. */
export function spdx(name) {
  const n = name.toLowerCase().replace(/[\s,]+/g, ' ').trim();
  if (/apache/.test(n) && /2/.test(n)) return 'Apache-2.0';
  if (/^(the )?mit( license)?$/.test(n)) return 'MIT';
  if (/^bsd( license)?$/.test(n)) return 'BSD';
  if (/bsd.*3|3.*bsd|new bsd|revised bsd/.test(n)) return 'BSD-3-Clause';
  if (/bsd.*2|2.*bsd|simplified bsd/.test(n)) return 'BSD-2-Clause';
  if (/^isc( license)?$/.test(n)) return 'ISC';
  return name;
}

/** A licence or notice file's name: LICENSE, LICENCE, NOTICE, COPYING, with or without an extension or a folder. */
export const LICENSE_FILE = /(^|\/)[^/]*(LICEN[CS]E|NOTICE|COPYING)[^/]*$/i;

/** The full Apache License 2.0, as one of the packed artifacts carries it: the text for those that carry none. */
export const isApacheText = (text) => /Apache License\s+Version 2\.0, January 2004/.test(text) && /END OF TERMS AND CONDITIONS/.test(text);

/**
 * licenses/extra.json applied to what the build packs. Each `addTo` gives its texts (and note) to the components it
 * names: one name exactly, or, ending in ":" or "/", every one starting so that has no text of its own (one with its
 * own text keeps it alone). Each of `components` is added: code compiled into a packed artifact, the fonts. `read`
 * reads one entry of `files`. Throws when an addTo names nothing packed, so a stale entry cannot hide.
 * @param {Array<{ name: string, version: string, kind: string, license: string, texts: string[], notes?: Note[] }>} components
 * @param {{ addTo?: Array<{ to: string, files: unknown[], note?: Note }>, components?: Array<{ name: string, version: string, kind: string, license: string, files: unknown[], note?: Note }> }} extra
 * @param {(file: unknown) => string} read
 * @returns {Array<{ name: string, version: string, kind: string, license: string, texts: string[], notes?: Note[] }>}
 */
export function applyExtras(components, extra, read) {
  const all = components.map((one) => ({ ...one, notes: [...(one.notes ?? [])] }));
  for (const one of extra.addTo ?? []) {
    const many = one.to.endsWith(':') || one.to.endsWith('/');
    const hits = all.filter((c) => (many ? c.name.startsWith(one.to) && c.texts.every((t) => t.trim() === '') : c.name === one.to));
    if (hits.length === 0) throw new Error(`licenses/extra.json: addTo ${one.to} names nothing packed${many ? ' without a text' : ''}`);
    const texts = one.files.map(read);
    for (const c of hits) {
      c.texts = [...c.texts, ...texts];
      if (one.note) c.notes.push(one.note);
    }
  }
  for (const one of extra.components ?? []) all.push({ name: one.name, version: one.version, kind: one.kind, license: one.license, texts: one.files.map(read), notes: one.note ? [one.note] : [] });
  return all.map(({ notes, ...one }) => (notes.length ? { ...one, notes } : one));
}

/**
 * Where each text in licenses/ was read, as extra.json's `files` says: every file there (`names`, extra.json left out)
 * has at least one source with the date it was read, every entry of `files` is a file there, and every licenses/ file
 * an addTo or a component uses has an entry.
 * @param {{ files?: Record<string, Array<{ source?: string, read?: string }>>, addTo?: Array<{ files: unknown[] }>, components?: Array<{ files: unknown[] }> }} extra
 * @param {string[]} names
 */
export function checkExtraFiles(extra, names) {
  const problems = [];
  const files = extra.files ?? {};
  for (const name of names) {
    const from = files[`licenses/${name}`];
    if (!Array.isArray(from) || from.length === 0) problems.push(`licenses/${name} has no source in extra.json files`);
    else for (const one of from) if (typeof one.source !== 'string' || !one.source || !/^\d{4}-\d{2}-\d{2}$/.test(one.read ?? '')) problems.push(`licenses/${name}: each source needs a source and a read date (YYYY-MM-DD)`);
  }
  for (const file of Object.keys(files)) if (!names.includes(file.replace(/^licenses\//, ''))) problems.push(`extra.json files names ${file}, which is not in licenses/`);
  const used = [...(extra.addTo ?? []), ...(extra.components ?? [])].flatMap((one) => one.files).map((file) => (typeof file === 'string' ? file : /** @type {{ file: string }} */ (file).file));
  for (const file of used) if (file.startsWith('licenses/') && !files[file]) problems.push(`${file} is used but has no source in extra.json files`);
  return problems;
}

/**
 * The native libraries of an APK (`libs`, file names) against extra.json's `natives`: each library says which packed
 * component ships it (`packed`: npm names, group:artifact, and "app" for our own), so a new library, whose compiled-in
 * code may need its own notices, cannot slip in unlisted.
 * @param {string[]} libs
 * @param {Record<string, string>} natives
 * @param {Set<string>} packed
 */
export function checkNatives(libs, natives, packed) {
  const problems = [];
  for (const lib of libs) if (!natives[lib]) problems.push(`native library ${lib} is in the APK but not in extra.json natives (what does it compile in?)`);
  for (const [lib, from] of Object.entries(natives)) {
    if (!libs.includes(lib)) problems.push(`extra.json natives lists ${lib}, which the APK does not have`);
    if (from !== 'app' && !packed.has(from)) problems.push(`extra.json natives says ${lib} comes from ${from}, which is not packed`);
  }
  return problems;
}

/**
 * The notices: each component with its licence and the texts that go with it, every text kept once. `components` are
 * { name, version, kind, license, texts: string[], notes? }; an Apache-2.0 component with no text gets the full Apache
 * License (the licence itself, no holder's text). Those still without one are listed in `missing`. A note is a word
 * of the screen's (ph.lic.*) with the package it names, so the screen says it in the phone's language: where a text
 * came from, when not from the component itself.
 * @param {Array<{ name: string, version: string, kind: string, license: string, texts: string[], notes?: Note[] }>} components
 * @param {{ apache?: string | null }} [options]
 */
export function buildNotices(components, { apache = null } = {}) {
  const texts = [];
  const index = new Map();
  const missing = [];
  const textId = (text) => {
    const clean = text.replace(/\r\n/g, '\n').trim();
    if (!index.has(clean)) {
      index.set(clean, texts.length);
      texts.push(clean);
    }
    return index.get(clean);
  };
  const out = components
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
    .map((one) => {
      let own = one.texts.filter((text) => text.trim() !== '');
      const notes = [...(one.notes ?? [])];
      if (own.length === 0 && one.license === 'Apache-2.0' && apache) {
        own = [apache];
        notes.push({ word: 'apache' });
      }
      if (own.length === 0) missing.push(`${one.name} ${one.version} (${one.license})`);
      return { name: one.name, version: one.version, kind: one.kind, license: one.license, texts: own.map(textId), ...(notes.length ? { notes } : {}) };
    });
  return { notices: { components: out, texts }, missing };
}

/**
 * What a build packs that the notices leave out: each npm package (by name and version) and each Maven artifact (by
 * group:artifact and version) must be listed, with at least one text.
 */
export function checkNotices(notices, { npm, maven }) {
  const listed = new Map(notices.components.map((c) => [`${c.kind}:${c.name}@${c.version}`, c]));
  const problems = [];
  for (const { name, version } of npm) {
    const one = listed.get(`npm:${name}@${version}`);
    if (!one) problems.push(`npm ${name} ${version} is bundled but not on the licences screen`);
    else if (one.texts.length === 0) problems.push(`npm ${name} ${version} has no licence text`);
  }
  for (const artifact of maven) {
    const one = listed.get(`maven:${key(artifact)}@${artifact.version}`);
    if (!one) problems.push(`maven ${key(artifact)} ${artifact.version} is packed but not on the licences screen`);
    else if (one.texts.length === 0) problems.push(`maven ${key(artifact)} ${artifact.version} has no licence text`);
  }
  return problems;
}

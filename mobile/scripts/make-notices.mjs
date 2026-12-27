// Writes assets/notices.json, the app's open source licences screen, from what the release build packs: the npm
// packages in the release bundle's source map, the Gradle projects and Maven artifacts of the release runtime
// classpath, and licenses/extra.json for what no metadata names (code compiled into a packed artifact's native
// libraries, SQLite, the fonts, and the texts an artifact does not carry). Every text is read from a file: the
// package's own LICENSE or NOTICE, the artifact's, or one in licenses/, which extra.json says where each was read
// (the upstream repository's page at the version's tag, and the date). Reads files only; downloads nothing.
//
// First, in android/ (offline):
//   gradlew --offline -q :app:dependencies --configuration releaseRuntimeClasspath > build/ludyn-release-deps.txt
//   gradlew --offline :app:createBundleReleaseJsAndAssets
// then:
//   node scripts/make-notices.mjs
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyExtras, buildNotices, decodeText, isApacheText, key, LICENSE_FILE, packagesFromSources, pomIsOnlyPom, pomLicenses, pomParent, readDependencyReport, spdx } from './lib/notices.mjs';
import { zipEntries, zipRead } from './lib/zip.mjs';

export const mobile = fileURLToPath(new URL('../', import.meta.url));
export const paths = {
  map: join(mobile, 'android/app/build/generated/sourcemaps/react/release/index.android.bundle.map'),
  deps: join(mobile, 'android/build/ludyn-release-deps.txt'),
  extra: join(mobile, 'licenses/extra.json'),
  out: join(mobile, 'assets/notices.json'),
};
const gradleCache = join(homedir(), '.gradle/caches/modules-2/files-2.1');
const nodeModules = join(mobile, 'node_modules');

/** A package folder's version, its declared licence, and its licence and notice files (top level only). */
function npmPackage(dir) {
  const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const declared = typeof json.license === 'string' ? json.license : (json.license?.type ?? (Array.isArray(json.licenses) ? json.licenses.map((l) => l.type).join(' OR ') : 'UNKNOWN'));
  const texts = readdirSync(dir)
    .filter((file) => LICENSE_FILE.test(file) && statSync(join(dir, file)).isFile())
    .sort()
    .map((file) => readFileSync(join(dir, file), 'utf8'));
  return { name: json.name, version: json.version, license: declared, texts };
}

/**
 * Where the npm package of a Gradle project is: right under node_modules, or under the package that brought it. Expo
 * names the projects of its scoped packages without the scope: :expo-log-box is @expo/log-box.
 */
function findPackage(project) {
  const names = [project, ...(project.startsWith('expo-') ? [`@expo/${project.slice('expo-'.length)}`] : [])];
  const roots = [nodeModules, ...readdirSync(nodeModules).map((owner) => join(nodeModules, owner, 'node_modules')).filter((dir) => existsSync(dir))];
  for (const root of roots) for (const name of names) if (existsSync(join(root, name, 'package.json'))) return join(root, name);
  return null;
}

/** An artifact's files: in Gradle's cache, or in a package's local-maven-repo (with that package's folder). */
function artifactFiles({ group, artifact, version }) {
  const cached = join(gradleCache, group, artifact, version);
  if (existsSync(cached)) return { files: readdirSync(cached).flatMap((hash) => readdirSync(join(cached, hash)).map((file) => join(cached, hash, file))), owner: null };
  const tail = join(...group.split('.'), artifact, version);
  const look = (dir, depth) => {
    for (const entry of readdirSync(dir)) {
      const at = join(dir, entry);
      if (entry === 'local-maven-repo') {
        const here = join(at, tail);
        if (existsSync(here)) return { files: readdirSync(here).map((file) => join(here, file)), owner: dir };
      } else if (depth > 0 && !entry.startsWith('.') && statSync(at).isDirectory()) {
        const found = look(at, entry === 'node_modules' ? depth : depth - 1);
        if (found) return found;
      }
    }
    return null;
  };
  return look(nodeModules, 3);
}

/** The licence and notice files inside a jar or an aar (and the aar's classes.jar). */
function textsInside(file) {
  const zip = readFileSync(file);
  const texts = [];
  for (const entry of zipEntries(zip)) {
    if (entry.name.endsWith('/')) continue;
    if (LICENSE_FILE.test(entry.name)) texts.push(zipRead(zip, entry).toString('utf8'));
    else if (entry.name === 'classes.jar') texts.push(...textsInside.fromBytes(zipRead(zip, entry)));
  }
  return texts;
}
textsInside.fromBytes = (zip) =>
  zipEntries(zip)
    .filter((entry) => !entry.name.endsWith('/') && LICENSE_FILE.test(entry.name))
    .map((entry) => zipRead(zip, entry).toString('utf8'));

/** A POM's licences, following its parents through Gradle's cache. */
function licensesOf(pomFile) {
  let xml = readFileSync(pomFile, 'utf8');
  for (let depth = 0; depth < 6; depth++) {
    const names = pomLicenses(xml);
    if (names) return names;
    const parent = pomParent(xml);
    if (!parent) return null;
    const found = artifactFiles(parent)?.files.find((file) => file.endsWith('.pom'));
    if (!found) return null;
    xml = readFileSync(found, 'utf8');
  }
  return null;
}

/** What the build packs: npm packages (bundle and Gradle projects) and Maven artifacts, each with its licence and texts. */
export function collect({ map = paths.map, deps = paths.deps } = {}) {
  for (const file of [map, deps]) if (!existsSync(file)) throw new Error(`missing ${file}: see the top of scripts/make-notices.mjs`);
  const sources = JSON.parse(readFileSync(map, 'utf8')).sources;
  const npm = new Map();
  const addNpm = (dir) => {
    const one = npmPackage(dir);
    npm.set(`${one.name}@${one.version}`, { name: one.name, version: one.version, kind: 'npm', license: spdx(one.license), texts: one.texts });
  };
  // Metro writes the sources from the project's folder (mobile/), starting with "/".
  for (const { dir } of packagesFromSources(sources)) addNpm(/^[A-Za-z]:/.test(dir) ? dir : join(mobile, dir));
  const report = readDependencyReport(decodeText(readFileSync(deps)));
  for (const project of report.projects) {
    if (project === 'app' || project === 'ludyn-android') continue;
    const dir = findPackage(project);
    if (!dir) throw new Error(`Gradle project :${project} has no npm package`);
    addNpm(dir);
  }
  const maven = [];
  const components = [...npm.values()];
  for (const artifact of report.artifacts) {
    const found = artifactFiles(artifact);
    if (!found) throw new Error(`${key(artifact)}:${artifact.version} is in neither Gradle's cache nor a local-maven-repo`);
    const pom = found.files.find((file) => file.endsWith('.pom'));
    // The release build's files: not sources, docs or another build type's variant.
    const packed = found.files.filter((file) => /\.(jar|aar)$/.test(file) && !/-(sources|javadoc|debug|debugOptimized)\.(jar|aar)$/.test(file));
    // A list of versions (a BOM) packs nothing; React Native's POMs say "pom" too, with their aars as Gradle variants.
    if (packed.length === 0 && pom && pomIsOnlyPom(readFileSync(pom, 'utf8'))) continue;
    maven.push(artifact);
    const inside = packed.flatMap(textsInside);
    if (found.owner) {
      // Built from an npm package's own code and shipped in it: that package's licence.
      const owner = npmPackage(found.owner);
      components.push({ name: key(artifact), version: artifact.version, kind: 'maven', license: spdx(owner.license), texts: [...inside, ...owner.texts], notes: [{ word: 'npm', pkg: owner.name }] });
      continue;
    }
    const names = pom ? licensesOf(pom) : null;
    components.push({ name: key(artifact), version: artifact.version, kind: 'maven', license: names ? names.map(spdx).join(' OR ') : 'UNKNOWN', texts: [...new Set(inside)] });
  }
  return { npm: [...npm.values()], maven, components };
}

/** licenses/extra.json, and how to read one entry of its files: a path from mobile/, or { file, lines: [first, last] }. */
export function readExtra(file = paths.extra) {
  const extra = JSON.parse(readFileSync(file, 'utf8'));
  /** @param {unknown} named */
  const read = (named) => {
    const spec = typeof named === 'string' ? { file: named } : /** @type {{ file: string, lines?: [number, number] }} */ (named);
    const text = readFileSync(join(mobile, spec.file), 'utf8');
    return spec.lines ? text.split(/\r?\n/).slice(spec.lines[0] - 1, spec.lines[1]).join('\n') : text;
  };
  return { extra, read };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const built = collect();
  const { extra, read } = readExtra();
  const all = applyExtras(built.components, extra, read);
  const apache = all.flatMap((one) => one.texts).find(isApacheText) ?? null;
  const { notices, missing } = buildNotices(all, { apache });
  writeFileSync(paths.out, `${JSON.stringify(notices, null, 1)}\n`);
  console.log(`make-notices: ${notices.components.length} components (${built.npm.length} npm, ${built.maven.length} Maven, ${extra.components.length} more), ${notices.texts.length} texts -> assets/notices.json`);
  if (!apache) console.log('make-notices: no full Apache License 2.0 text was found in what is packed');
  if (missing.length) {
    console.log(`make-notices: ${missing.length} without a licence text:\n  ${missing.join('\n  ')}`);
    process.exit(1);
  }
}

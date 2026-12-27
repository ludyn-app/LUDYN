// The licences screen's list (scripts/lib/notices.mjs): which npm packages a source map names, which artifacts
// Gradle's dependency report packs, how POM licences read, how licenses/extra.json adds what no metadata names, and
// that the checks find whatever the list leaves out: a packed component, a text's source, a native library.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { applyExtras, buildNotices, checkExtraFiles, checkNatives, checkNotices, decodeText, isApacheText, packagesFromSources, pomIsOnlyPom, pomLicenses, pomParent, readDependencyReport, spdx } from '../scripts/lib/notices.mjs';

test('the npm packages of a source map: scoped, nested, each once; our own files are not packages', () => {
  const found = packagesFromSources([
    '/node_modules/react-native/Libraries/Core/InitializeCore.js',
    '/node_modules/react-native/index.js',
    '/node_modules/@react-native/js-polyfills/console.js',
    '/node_modules/expo/node_modules/@expo/cli/build/metro-require/require.js',
    'C:\\app\\node_modules\\react\\index.js',
    '/src/App.tsx',
    '/../src/shared/phone.ts',
    '\u0000polyfill:external-require',
  ]);
  assert.deepEqual(found, [
    { name: 'react-native', dir: '/node_modules/react-native' },
    { name: '@react-native/js-polyfills', dir: '/node_modules/@react-native/js-polyfills' },
    { name: '@expo/cli', dir: '/node_modules/expo/node_modules/@expo/cli' },
    { name: 'react', dir: 'C:/app/node_modules/react' },
  ]);
});

const REPORT = `> Task :app:dependencies

releaseRuntimeClasspath - Runtime classpath of '/release'.
+--- project :expo
|    +--- com.facebook.react:react-android -> 0.88.2
|    |    +--- androidx.core:core:1.13.0 -> 1.17.0
|    |    \\--- com.facebook.fbjni:fbjni:0.7.0
|    +--- org.jetbrains.kotlin:kotlin-stdlib-jdk7:1.8.0 -> 2.2.10 (c)
|    \\--- com.facebook.react:react-android:0.88.1 -> 0.88.2 (*)
+--- com.facebook.react:hermes-android -> com.facebook.hermes:hermes-android:260318099.0.5
+--- org.jetbrains.kotlinx:kotlinx-coroutines-bom:1.10.2
|    \\--- org.jetbrains.kotlinx:kotlinx-coroutines-core:{strictly 1.10.2} -> 1.10.2 (c)
\\--- project :ludyn-android

debugRuntimeClasspath - nothing of this
+--- com.example:debug-only:1.0
`;

test("Gradle's report: resolved versions, artifacts put in another's place, projects; constraints and other configurations are not packed", () => {
  const { artifacts, projects } = readDependencyReport(REPORT);
  assert.deepEqual(
    artifacts.map((a: { group: string; artifact: string; version: string }) => `${a.group}:${a.artifact}:${a.version}`),
    ['androidx.core:core:1.17.0', 'com.facebook.fbjni:fbjni:0.7.0', 'com.facebook.hermes:hermes-android:260318099.0.5', 'com.facebook.react:react-android:0.88.2', 'org.jetbrains.kotlinx:kotlinx-coroutines-bom:1.10.2'],
  );
  assert.deepEqual(projects, ['expo', 'ludyn-android']);
  assert.throws(() => readDependencyReport('nothing here'), /releaseRuntimeClasspath/);
  // PowerShell's redirection writes UTF-16 with a byte order mark.
  assert.equal(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('releaseRuntimeClasspath', 'utf16le')])), 'releaseRuntimeClasspath');
});

test('POM licences, parents and packaging; licence names as SPDX ids', () => {
  assert.deepEqual(pomLicenses('<project><licenses><license><name>The Apache Software License, Version 2.0</name><url>x</url></license></licenses></project>'), ['The Apache Software License, Version 2.0']);
  assert.equal(pomLicenses('<project><name>no licences</name></project>'), null);
  assert.deepEqual(pomParent('<project><parent><groupId>com.google.zxing</groupId><artifactId>zxing-parent</artifactId><version>3.6.0</version></parent></project>'), { group: 'com.google.zxing', artifact: 'zxing-parent', version: '3.6.0' });
  assert.equal(pomParent('<project></project>'), null);
  assert.equal(pomIsOnlyPom('<packaging>pom</packaging>'), true);
  assert.equal(pomIsOnlyPom('<packaging>aar</packaging>'), false);
  for (const [name, id] of [
    ['The Apache Software License, Version 2.0', 'Apache-2.0'],
    ['APACHE-2', 'Apache-2.0'],
    ['Apache-2.0', 'Apache-2.0'],
    ['The MIT License', 'MIT'],
    ['MIT license', 'MIT'],
    ['BSD License', 'BSD'],
    ['OFL-1.1', 'OFL-1.1'],
  ])
    assert.equal(spdx(name), id, name);
});

const APACHE = 'Apache License\n Version 2.0, January 2004\n ... END OF TERMS AND CONDITIONS\n';

test('each text is kept once; one without its own text takes the full Apache License only for Apache-2.0, never another holder\'s; the rest are listed as missing', () => {
  assert.equal(isApacheText(APACHE), true);
  assert.equal(isApacheText('Licensed under the Apache License, Version 2.0'), false, 'a header is not the licence');
  const { notices, missing } = buildNotices(
    [
      { name: 'react-native', version: '0.88.2', kind: 'npm', license: 'MIT', texts: ['MIT License\r\n\r\nCopyright (c) Meta Platforms\r\n'] },
      { name: 'react', version: '19.3.0', kind: 'npm', license: 'MIT', texts: ['MIT License\n\nCopyright (c) Meta Platforms\n'] },
      { name: 'com.facebook.fresco:fresco', version: '3.7.0', kind: 'maven', license: 'MIT', texts: [] },
      { name: 'androidx.core:core', version: '1.17.0', kind: 'maven', license: 'Apache-2.0', texts: [] },
    ],
    { apache: APACHE },
  );
  assert.equal(notices.texts.length, 2, 'CRLF and LF are the same text');
  type Listed = { name: string; texts: number[]; notes?: { word: string; pkg?: string }[] };
  const all = new Map((notices.components as Listed[]).map((c) => [c.name, c]));
  const by = (name: string): Listed => all.get(name)!;
  assert.deepEqual(by('react').texts, by('react-native').texts);
  assert.deepEqual(by('androidx.core:core').notes, [{ word: 'apache' }]);
  assert.equal(by('react').notes, undefined, 'its own text needs no note');
  assert.equal(notices.texts[by('androidx.core:core').texts[0]!], APACHE.trim());
  assert.deepEqual(by('com.facebook.fresco:fresco').texts, [], 'an MIT text of the same holder is not borrowed');
  assert.deepEqual(missing, ['com.facebook.fresco:fresco 3.7.0 (MIT)']);
});

test('extra.json: addTo one name, or a prefix for those without a text; components added; a stale addTo throws', () => {
  const packed = [
    { name: 'com.facebook.fresco:fresco', version: '3.7.0', kind: 'maven', license: 'MIT', texts: [] },
    { name: 'com.facebook.fresco:soloader', version: '3.7.0', kind: 'maven', license: 'MIT', texts: ['own text'] },
    { name: 'com.google.zxing:core', version: '3.6.0', kind: 'maven', license: 'Apache-2.0', texts: ['zxing licence'] },
  ];
  const read = (file: unknown) => `text of ${String(file)}`;
  const all = applyExtras(
    packed,
    {
      addTo: [
        { to: 'com.facebook.fresco:', files: ['licenses/fresco.txt'], note: { word: 'upstream', pkg: 'facebook/fresco v3.7.0' } },
        { to: 'com.google.zxing:core', files: ['licenses/zxing-NOTICE.txt'], note: { word: 'upstream', pkg: 'zxing/zxing' } },
      ],
      components: [{ name: 'libpng', version: '1.6.37', kind: 'native', license: 'libpng-2.0', files: ['licenses/libpng.txt'], note: { word: 'inside', pkg: 'com.facebook.fresco:webpsupport' } }],
    },
    read,
  );
  const by = (name: string) => all.find((c: { name: string }) => c.name === name)!;
  assert.deepEqual(by('com.facebook.fresco:fresco').texts, ['text of licenses/fresco.txt']);
  assert.deepEqual(by('com.facebook.fresco:fresco').notes, [{ word: 'upstream', pkg: 'facebook/fresco v3.7.0' }]);
  assert.deepEqual(by('com.facebook.fresco:soloader').texts, ['own text'], 'a prefix leaves one with its own text alone');
  assert.equal(by('com.facebook.fresco:soloader').notes, undefined);
  assert.deepEqual(by('com.google.zxing:core').texts, ['zxing licence', 'text of licenses/zxing-NOTICE.txt'], 'one name always gets it');
  assert.deepEqual(by('libpng').notes, [{ word: 'inside', pkg: 'com.facebook.fresco:webpsupport' }]);
  assert.equal(packed[0]!.texts.length, 0, 'what was handed in is not changed');
  assert.throws(() => applyExtras(packed, { addTo: [{ to: 'org.gone:', files: [] }] }, read), /addTo org\.gone: names nothing packed/);
});

test('extra.json files: every text in licenses/ says where it was read and when', () => {
  const extra = {
    files: {
      'licenses/a.txt': [{ source: 'https://raw.githubusercontent.com/o/a/v1/LICENSE', read: '2026-12-27' }],
      'licenses/b.txt': [{ source: 'https://example.org/b' }],
      'licenses/gone.txt': [{ source: 'x', read: '2026-12-27' }],
    },
    addTo: [{ files: ['licenses/a.txt', 'licenses/c.txt'] }],
    components: [{ files: [{ file: 'node_modules/x/x.h', lines: [1, 2] }, '../assets/fonts/LICENSE.txt'] }],
  };
  assert.deepEqual(checkExtraFiles(extra, ['a.txt', 'b.txt', 'c.txt']), [
    'licenses/b.txt: each source needs a source and a read date (YYYY-MM-DD)',
    'licenses/c.txt has no source in extra.json files',
    'extra.json files names licenses/gone.txt, which is not in licenses/',
    'licenses/c.txt is used but has no source in extra.json files',
  ]);
});

test('extra.json natives: a native library new to the APK, gone from it, or from something not packed is found', () => {
  const packed = new Set(['com.facebook.react:react-android', 'expo-sqlite']);
  const natives = { 'libreactnative.so': 'com.facebook.react:react-android', 'libexpo-sqlite.so': 'expo-sqlite', 'libappmodules.so': 'app' };
  assert.deepEqual(checkNatives(['libappmodules.so', 'libexpo-sqlite.so', 'libreactnative.so'], natives, packed), []);
  assert.deepEqual(checkNatives(['libappmodules.so', 'libreactnative.so', 'libnew.so'], { ...natives, 'libold.so': 'com.example:gone' }, packed), [
    'native library libnew.so is in the APK but not in extra.json natives (what does it compile in?)',
    'extra.json natives lists libexpo-sqlite.so, which the APK does not have',
    'extra.json natives lists libold.so, which the APK does not have',
    'extra.json natives says libold.so comes from com.example:gone, which is not packed',
  ]);
});

test('the real licenses/extra.json: every text there has its source and date, and every file it names is there', () => {
  const dir = new URL('../licenses/', import.meta.url);
  const extra = JSON.parse(readFileSync(new URL('extra.json', dir), 'utf8'));
  assert.deepEqual(checkExtraFiles(extra, readdirSync(dir).filter((name) => name !== 'extra.json')), []);
  for (const from of Object.values(extra.files) as { source: string }[][]) for (const one of from) assert.ok(/^https:\/\/|^Android NDK /.test(one.source), one.source);
});

test('the check finds what is packed but not listed, listed in another version, or without a text', () => {
  const notices = {
    components: [
      { name: 'react', version: '19.3.0', kind: 'npm', license: 'MIT', texts: [0] },
      { name: 'androidx.core:core', version: '1.17.0', kind: 'maven', license: 'Apache-2.0', texts: [1] },
      { name: 'com.parse.bolts:bolts-tasks', version: '1.4.0', kind: 'maven', license: 'BSD', texts: [] },
    ],
    texts: ['MIT', 'Apache'],
  };
  assert.deepEqual(checkNotices(notices, { npm: [{ name: 'react', version: '19.3.0' }], maven: [{ group: 'androidx.core', artifact: 'core', version: '1.17.0' }] }), []);
  assert.deepEqual(
    checkNotices(notices, {
      npm: [
        { name: 'react', version: '19.4.0' },
        { name: 'expo', version: '58.1.3' },
      ],
      maven: [{ group: 'com.parse.bolts', artifact: 'bolts-tasks', version: '1.4.0' }],
    }),
    ['npm react 19.4.0 is bundled but not on the licences screen', 'npm expo 58.1.3 is bundled but not on the licences screen', 'maven com.parse.bolts:bolts-tasks 1.4.0 has no licence text'],
  );
});

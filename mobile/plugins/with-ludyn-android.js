// The phone app's Android settings that app.json cannot say.
// - minSdk 33: X25519 ("XDH") is in the platform from Android 13, and every crypto primitive comes from the platform.
// - INTERNET follows the mailbox: a build made without a mailbox URL (LUDYN_MAILBOX_URL when `expo prebuild` runs) has no
//   pairing, so its release build asks for no INTERNET permission and the notes stay on this phone.
//   Debug builds keep INTERNET, because Metro serves the JavaScript over the network. Every Gradle build prints the pair
//   and stops if they disagree, so a build with a mailbox cannot leave INTERNET out by mistake.
// - Downloads come only from Google Maven and Maven Central, plus the Gradle plugin portal for Gradle plugins: no
//   JitPack and no React Native Maven mirror.
// - Light only, without expo-system-ui: AppTheme's parent is a light theme.
// - Share in: the main activity takes ACTION_SEND with text/plain only, no images.
// - The mailbox: LUDYN_MAILBOX_URL is either https (debug and release pair through it) or
//   http://10.0.2.2:port, the computer this emulator runs on, for a test mailbox: debug builds only, and the release
//   build then has no mailbox at all. Anything else stops prebuild. The address goes into a string resource
//   (ludyn_mailbox_url) the native module reads.
// - No clear text: the release network security config allows none; debug's allows 10.0.2.2 only (the test
//   mailbox, and Metro on the emulator). Every release build checks its merged manifest and its config (CHECK below).
const fs = require('node:fs');
const path = require('node:path');
const { AndroidConfig, withAndroidManifest, withAndroidStyles, withAppBuildGradle, withDangerousMod, withGradleProperties, withProjectBuildGradle } = require('expo/config-plugins');

const MIN_SDK = '33';
const GIVEN_MAILBOX = (process.env.LUDYN_MAILBOX_URL ?? '').trim();

/** Which builds may use the mailbox address: 'all' for https, 'debug' for the emulator's host, '' for none. */
function mailboxUse(url) {
  if (url === '') return '';
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`with-ludyn-android: LUDYN_MAILBOX_URL is not an address: ${url}`);
  }
  if (parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '') return 'all';
  if (parsed.protocol === 'http:' && parsed.hostname === '10.0.2.2' && parsed.username === '' && parsed.password === '') return 'debug';
  throw new Error('with-ludyn-android: LUDYN_MAILBOX_URL must be https, or http://10.0.2.2:port for a debug build');
}
const MAILBOX_USE = mailboxUse(GIVEN_MAILBOX);
/** The release build's mailbox: https only, else none (and no INTERNET). */
const MAILBOX_URL = MAILBOX_USE === 'all' ? GIVEN_MAILBOX : '';

const xmlText = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, "\\'");
const mailboxResource = (url) => `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by plugins/with-ludyn-android.js from LUDYN_MAILBOX_URL. -->
<resources>
  <string name="ludyn_mailbox_url" translatable="false">${xmlText(url)}</string>
</resources>
`;

const NETWORK_RELEASE = `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by plugins/with-ludyn-android.js: no clear text, ever. -->
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
</network-security-config>
`;

const NETWORK_DEBUG = `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by plugins/with-ludyn-android.js: debug builds only. Clear text to the computer this emulator runs on
     (10.0.2.2: the test mailbox, and Metro), nowhere else. -->
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">10.0.2.2</domain>
  </domain-config>
</network-security-config>
`;
const LIGHT_THEME = 'Theme.AppCompat.Light.NoActionBar';

const RELEASE_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by plugins/with-ludyn-android.js: built without a mailbox URL, the release build has no network access
    . -->
<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">
  <uses-permission android:name="android.permission.INTERNET" tools:node="remove" />
</manifest>
`;

const CHECK_MARK = '// LUDYN: mailbox URL and INTERNET';
const CHECK = `
${CHECK_MARK} (plugins/with-ludyn-android.js). Printed on every build; they must agree.
def ludynMailbox = (findProperty('ludyn.mailboxUrl') ?: '').toString().trim()
def ludynReleaseOffline = file('src/release/AndroidManifest.xml').exists()
println("LUDYN: mailbox URL ${'$'}{ludynMailbox ? 'set' : 'none'} -> release INTERNET ${'$'}{ludynReleaseOffline ? 'removed' : 'kept'}")
if ((ludynMailbox != '') == ludynReleaseOffline) {
  throw new GradleException('LUDYN: the mailbox URL and the INTERNET permission disagree; run expo prebuild --clean again')
}
// No clear text in a release build. Its network config (main's; release may not override it) allows none, the
// release mailbox is https or nothing, and the merged release manifest names that config and never allows clear text.
def ludynReleaseConfig = file('src/main/res/xml/network_security_config.xml')
if (!ludynReleaseConfig.exists() || ludynReleaseConfig.text.contains('cleartextTrafficPermitted="true"') || !ludynReleaseConfig.text.contains('cleartextTrafficPermitted="false"')) {
  throw new GradleException('LUDYN: the release network security config must allow no clear text')
}
if (file('src/release/res/xml').exists()) {
  throw new GradleException('LUDYN: a release-only network security config is not expected')
}
if (ludynMailbox != '' && !ludynMailbox.startsWith('https://')) {
  throw new GradleException('LUDYN: the release mailbox must be https')
}
def ludynMainMailbox = file('src/main/res/values/ludyn_mailbox.xml')
if (ludynMainMailbox.exists() && ludynMainMailbox.text.contains('http://')) {
  throw new GradleException('LUDYN: a clear-text mailbox address is in the main resources')
}
println("LUDYN: release clear text -> none (network config checked)")
// compileReleaseKotlin does not need the merged manifest by itself; it waits for it here so that every release build,
// the checks' own included, runs the check below.
tasks.matching { it.name == 'compileReleaseKotlin' }.configureEach { dependsOn 'processReleaseMainManifest' }
tasks.matching { it.name == 'processReleaseMainManifest' }.configureEach { task ->
  task.doLast {
    def merged = task.outputs.files.asFileTree.matching { include '**/AndroidManifest.xml' }.files
    if (merged.isEmpty()) throw new GradleException('LUDYN: no merged release manifest to check')
    merged.each { manifest ->
      def text = manifest.text
      if (text.contains('android:usesCleartextTraffic="true"')) throw new GradleException("LUDYN: the merged release manifest allows clear text: ${'$'}{manifest}")
      if (!text.contains('android:networkSecurityConfig="@xml/network_security_config"')) throw new GradleException("LUDYN: the merged release manifest has no network security config: ${'$'}{manifest}")
    }
    println("LUDYN: merged release manifest -> no clear text (${'$'}{merged.size()} checked)")
  }
}
`;

function setProperty(list, key, value) {
  const kept = list.filter((item) => !(item.type === 'property' && item.key === key));
  kept.push({ type: 'property', key, value });
  return kept;
}

function withProperties(config) {
  return withGradleProperties(config, (cfg) => {
    let list = cfg.modResults;
    list = setProperty(list, 'android.minSdkVersion', MIN_SDK);
    // Gradle may not fetch a JDK by itself (the foojay toolchain resolver React Native's Gradle plugin applies): the
    // build uses the JDK in JAVA_HOME, and anything downloaded is checked against mobile/gradle/verification-metadata.xml.
    list = setProperty(list, 'org.gradle.java.installations.auto-download', 'false');
    list = setProperty(list, 'react.includeJitpackRepository', 'false');
    list = setProperty(list, 'react.internal.reactNativeMavenMirrorEnabled', 'false');
    list = setProperty(list, 'ludyn.mailboxUrl', MAILBOX_URL);
    cfg.modResults = list;
    return cfg;
  });
}

function withoutJitpack(config) {
  return withProjectBuildGradle(config, (cfg) => {
    const before = cfg.modResults.contents;
    const after = before.replace(/^\s*maven\s*\{\s*url\s+['"]https:\/\/www\.jitpack\.io['"]\s*\}\s*\r?\n/m, '');
    if (/jitpack/i.test(after)) throw new Error('with-ludyn-android: JitPack is still in android/build.gradle');
    cfg.modResults.contents = after;
    return cfg;
  });
}

function withLightTheme(config) {
  return withAndroidStyles(config, (cfg) => {
    const styles = cfg.modResults.resources.style ?? [];
    const app = styles.find((style) => style.$.name === 'AppTheme');
    if (!app) throw new Error('with-ludyn-android: no AppTheme in styles.xml');
    app.$.parent = LIGHT_THEME;
    return cfg;
  });
}

/**
 * Pairing links (pairing in three steps): the computer's QR code is `https://<mailbox>/pair#<ticket>`. With an https
 * mailbox, the main activity takes that link with autoVerify, so the system camera opens LUDYN directly once the
 * mailbox serves /.well-known/assetlinks.json with this app's signing certificate. Until it is verified, the link opens
 * the mailbox's page in the browser, which hands it on as ludyn://pair?t=<ticket>, also taken here. Without a mailbox
 * there is no pairing, so neither filter is there, nor the CAMERA permission the scanner needs.
 */
function withPairLinks(config) {
  return withAndroidManifest(config, (cfg) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    const filters = (activity['intent-filter'] ??= []);
    const isPair = (filter) => (filter.data ?? []).some((data) => data.$['android:pathPrefix'] === '/pair' || data.$['android:scheme'] === 'ludyn');
    activity['intent-filter'] = filters.filter((filter) => !isPair(filter));
    // The scanner needs the camera; asked for only when 「開始掃描」 is pressed, and not required to install.
    const manifest = cfg.modResults.manifest;
    manifest['uses-permission'] = (manifest['uses-permission'] ?? []).filter((one) => one.$['android:name'] !== 'android.permission.CAMERA');
    manifest['uses-feature'] = (manifest['uses-feature'] ?? []).filter((one) => one.$['android:name'] !== 'android.hardware.camera.any');
    if (MAILBOX_USE !== 'all') return cfg;
    manifest['uses-permission'].push({ $: { 'android:name': 'android.permission.CAMERA' } });
    manifest['uses-feature'].push({ $: { 'android:name': 'android.hardware.camera.any', 'android:required': 'false' } });
    const view = {
      action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
      category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }, { $: { 'android:name': 'android.intent.category.BROWSABLE' } }],
    };
    activity['intent-filter'].push({
      $: { 'android:autoVerify': 'true' },
      ...view,
      data: [{ $: { 'android:scheme': 'https', 'android:host': new URL(GIVEN_MAILBOX).hostname, 'android:pathPrefix': '/pair' } }],
    });
    activity['intent-filter'].push({ ...view, data: [{ $: { 'android:scheme': 'ludyn', 'android:host': 'pair' } }] });
    return cfg;
  });
}

function withShareIn(config) {
  return withAndroidManifest(config, (cfg) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    const filters = (activity['intent-filter'] ??= []);
    const isShare = (filter) => (filter.action ?? []).some((action) => action.$['android:name'] === 'android.intent.action.SEND');
    activity['intent-filter'] = filters.filter((filter) => !isShare(filter));
    activity['intent-filter'].push({
      action: [{ $: { 'android:name': 'android.intent.action.SEND' } }],
      category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
      data: [{ $: { 'android:mimeType': 'text/plain' } }],
    });
    return cfg;
  });
}

/** Every build names the network security config; each build type's file is written by withMailboxFiles. */
function withNetworkConfig(config) {
  return withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    app.$['android:networkSecurityConfig'] = '@xml/network_security_config';
    delete app.$['android:usesCleartextTraffic'];
    return cfg;
  });
}

/** The mailbox address as a string resource, and the network security configs. */
function withMailboxFiles(config) {
  return withDangerousMod(config, [
    'android',
    (cfg) => {
      const src = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src');
      const write = (file, text) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      };
      write(path.join(src, 'main', 'res', 'xml', 'network_security_config.xml'), NETWORK_RELEASE);
      write(path.join(src, 'debug', 'res', 'xml', 'network_security_config.xml'), NETWORK_DEBUG);
      const main = path.join(src, 'main', 'res', 'values', 'ludyn_mailbox.xml');
      const debug = path.join(src, 'debug', 'res', 'values', 'ludyn_mailbox.xml');
      fs.rmSync(main, { force: true });
      fs.rmSync(debug, { force: true });
      if (MAILBOX_USE === 'all') write(main, mailboxResource(GIVEN_MAILBOX));
      if (MAILBOX_USE === 'debug') write(debug, mailboxResource(GIVEN_MAILBOX));
      console.log(`LUDYN: mailbox for ${MAILBOX_USE === 'all' ? 'debug and release' : MAILBOX_USE === 'debug' ? 'debug only (10.0.2.2)' : 'no build'}`);
      return cfg;
    },
  ]);
}

function withMailboxCheck(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (!cfg.modResults.contents.includes(CHECK_MARK)) cfg.modResults.contents += CHECK;
    return cfg;
  });
}

function withReleaseNetwork(config) {
  return withDangerousMod(config, [
    'android',
    (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'release');
      const file = path.join(dir, 'AndroidManifest.xml');
      if (MAILBOX_URL) {
        fs.rmSync(file, { force: true });
      } else {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, RELEASE_MANIFEST);
      }
      console.log(`LUDYN: mailbox URL ${MAILBOX_URL ? 'set' : 'none'} -> release INTERNET ${MAILBOX_URL ? 'kept' : 'removed'}`);
      // Gradle checks every download against the SHA-256 kept in mobile/gradle.
      const metadata = path.join(cfg.modRequest.projectRoot, 'gradle', 'verification-metadata.xml');
      if (fs.existsSync(metadata)) {
        fs.copyFileSync(metadata, path.join(cfg.modRequest.platformProjectRoot, 'gradle', 'verification-metadata.xml'));
      }
      return cfg;
    },
  ]);
}

// Signing: the release key only, kept outside the repo in the folder LUDYN_SIGNING_DIR names, made by
// scripts/make-signing-key.ps1. Gradle reads its password from signing.properties there and never prints it. Without
// LUDYN_SIGNING_DIR, or without the key there, the APKs come out unsigned (and scripts/check-release.mjs fails). The
// template's debug.keystore is deleted, and the build stops if any build type is signed with anything else. The debug
// build is the self-check build: its JS is bundled into the APK in dev mode, so the crypto check (__DEV__ only) is in it and it needs no Metro; it installs
// beside the real app as com.ludyn.phone.selfcheck, named 「LUDYN 自檢」.
const SIGN_MARK = '// LUDYN: signing with the release key';
const SIGNING_CONFIGS = `signingConfigs {
        ${SIGN_MARK} (mobile/scripts/make-signing-key.ps1); no key, no signature.
        def ludynKeyDir = System.getenv('LUDYN_SIGNING_DIR') ? new File(System.getenv('LUDYN_SIGNING_DIR')) : null
        def ludynKey = ludynKeyDir ? new File(ludynKeyDir, 'ludyn-release.p12') : null
        def ludynProps = ludynKeyDir ? new File(ludynKeyDir, 'signing.properties') : null
        if (ludynKey?.isFile() && ludynProps?.isFile()) {
            def ludynSecret = new Properties()
            ludynProps.withReader('UTF-8') { ludynSecret.load(it) }
            ludyn {
                storeFile ludynKey
                storeType 'pkcs12'
                storePassword ludynSecret.getProperty('storePassword')
                keyAlias 'ludyn'
                keyPassword ludynSecret.getProperty('storePassword')
            }
        }
    }`;
const SIGN_CHECK = `
${SIGN_MARK}: every build type is signed with the release key or not at all; the self-check build bundles its JS in dev mode.
afterEvaluate {
    android.buildTypes.each { type ->
        if (type.signingConfig != null && type.signingConfig.name != 'ludyn') {
            throw new GradleException("LUDYN: build type ${'$'}{type.name} is signed with ${'$'}{type.signingConfig.name}, not the release key")
        }
    }
    println "LUDYN: signing -> ${'$'}{android.signingConfigs.findByName('ludyn') != null ? 'the release key (LUDYN_SIGNING_DIR)' : 'no release key (LUDYN_SIGNING_DIR not set, or no key there): APKs unsigned'}"
}
// The self-check build's JS in dev mode, so __DEV__ code (the crypto check) is in it. React Native registers this task
// late (in AGP's onVariants) and sets devEnabled to false itself, so this goes in afterEvaluate, after its own setting
// (a configureEach here ran first and was overwritten). Both bundles are checked as they run.
afterEvaluate {
    tasks.named('createBundleDebugJsAndAssets').configure {
        devEnabled.set(true)
        doFirst { if (!devEnabled.get()) throw new GradleException('LUDYN: the self-check bundle is not in dev mode') }
    }
    tasks.named('createBundleReleaseJsAndAssets').configure {
        doFirst { if (devEnabled.get()) throw new GradleException('LUDYN: the release bundle is in dev mode') }
    }
}
// LUDYN: nothing about how it was built goes into the APKs: no git commit (META-INF/version-control-info.textproto,
// checked by scripts/check-release.mjs) and no dependency list for Google in the signing block.
android {
    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }
    buildTypes.configureEach { vcsInfo { include = false } }
}
`;

function withSigning(config) {
  config = withAppBuildGradle(config, (cfg) => {
    let text = cfg.modResults.contents;
    if (text.includes(SIGN_MARK)) return cfg;
    const template = /signingConfigs \{\s*debug \{\s*storeFile file\('debug\.keystore'\)\s*storePassword 'android'\s*keyAlias 'androiddebugkey'\s*keyPassword 'android'\s*\}\s*\}/;
    if (!template.test(text)) throw new Error('LUDYN: the template signingConfigs block was not found; check app/build.gradle');
    text = text.replace(template, SIGNING_CONFIGS);
    const uses = text.split('signingConfig signingConfigs.debug').length - 1;
    if (uses !== 2) throw new Error(`LUDYN: expected 2 uses of signingConfigs.debug, found ${uses}`);
    text = text.split('signingConfig signingConfigs.debug').join("signingConfig signingConfigs.findByName('ludyn')");
    const debugType = /buildTypes \{\s*debug \{/;
    if (!debugType.test(text)) throw new Error('LUDYN: the debug build type was not found');
    text = text.replace(debugType, (m) => `${m}\n            applicationIdSuffix '.selfcheck'\n            versionNameSuffix '-selfcheck'`);
    const variants = '// debuggableVariants = ["liteDebug", "prodDebug"]';
    if (text.split(variants).length !== 2) throw new Error('LUDYN: the debuggableVariants line was not found');
    text = text.replace(variants, 'debuggableVariants = [] // LUDYN: the debug build bundles its JS too (self-check build)');
    cfg.modResults.contents = text + SIGN_CHECK;
    return cfg;
  });
  return withDangerousMod(config, [
    'android',
    (cfg) => {
      const app = path.join(cfg.modRequest.platformProjectRoot, 'app');
      fs.rmSync(path.join(app, 'debug.keystore'), { force: true });
      const values = path.join(app, 'src', 'debug', 'res', 'values');
      fs.mkdirSync(values, { recursive: true });
      fs.writeFileSync(path.join(values, 'strings.xml'), '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <string name="app_name">LUDYN 自檢</string>\n</resources>\n');
      console.log('LUDYN: debug.keystore removed; debug build = self-check (com.ludyn.phone.selfcheck)');
      return cfg;
    },
  ]);
}

module.exports = (config) =>
  withSigning(withNetworkConfig(withMailboxFiles(withPairLinks(withShareIn(withReleaseNetwork(withMailboxCheck(withLightTheme(withoutJitpack(withProperties(config))))))))));

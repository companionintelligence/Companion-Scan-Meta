// What quest/patch-project.mjs changes in Bubblewrap's generated project, and what quest/check-apk.mjs asks of the
// built APK. The patches are tried on the pinned Bubblewrap's own templates, whose lines they replace, so a new
// version that no longer has them fails here too. Run after `npm ci --prefix quest`: `npm test --prefix quest`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { apkProblems } from './check-apk.mjs';
import { patchProject, SUPPORTED_DEVICES } from './patch-project.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const template = (path) => read(`node_modules/@meta-quest/bubblewrap-core/template_project/${path}`);
const twa = JSON.parse(read('twa-manifest.json'));

const project = () => ({
  'app/build.gradle': template('app/build.gradle'),
  'build.gradle': template('build.gradle'),
  'app/src/main/AndroidManifest.xml': template('app/src/main/AndroidManifest.xml'),
});

test("the patches apply to the pinned Bubblewrap's Quest template", () => {
  const patched = patchProject(project());
  const gradle = patched['app/build.gradle'];
  assert.match(gradle, /compileSdkVersion 34\n/);
  assert.match(gradle, /targetSdkVersion 34\n/);
  assert.doesNotMatch(gradle, /SdkVersion 32\b/);
  assert.doesNotMatch(patched['build.gradle'], /jcenter/);
  assert.equal(patched['build.gradle'].match(/mavenCentral\(\)/g).length, 2);
  const manifest = patched['app/src/main/AndroidManifest.xml'];
  assert.match(manifest, /<manifest xmlns:android="[^"]+"\n {4}android:installLocation="auto"/);
  assert.match(manifest, /android\.hardware\.vr\.headtracking"\n\s+android:required="true"/);
  assert.match(manifest, /<activity android:name="LauncherActivity"\n {12}android:excludeFromRecents="true"/);
  assert.match(manifest, new RegExp(`com\\.oculus\\.supportedDevices"\\n\\s+android:value="${SUPPORTED_DEVICES.replace('|', '\\|')}" />\\n\\s*</application>`));
});

test('a template without the expected text stops the build', () => {
  const changed = project();
  changed['app/build.gradle'] = changed['app/build.gradle'].replace('targetSdkVersion 32', 'targetSdk 32');
  assert.throws(() => patchProject(changed), /app\/build\.gradle: expected 1 match/);
  const named = project();
  named['app/src/main/AndroidManifest.xml'] += '<!-- com.oculus.supportedDevices -->';
  assert.throws(() => patchProject(named), /already names com\.oculus\.supportedDevices/);
});

test('the app asks for a minimum Android version Meta accepts', () => {
  assert.ok(twa.minSdkVersion >= 29 && twa.minSdkVersion <= 34, `minSdkVersion ${twa.minSdkVersion}`);
});

// Lines in the shape `aapt2 dump badging --include-meta-data` and `aapt2 dump xmltree` print them.
const badging = [
  `package: name='${twa.packageId}' versionCode='2' versionName='1.0.0'`,
  "install-location:'auto'",
  "minSdkVersion:'32'",
  "targetSdkVersion:'34'",
  "application: label='Companion Scan Quest' icon='res/mipmap.png'",
  "meta-data: name='com.oculus.supportedDevices' value='quest3|quest3s'",
  "  uses-feature: name='android.hardware.vr.headtracking' version='1'",
].join('\n');
const xmltree = (excludeFromRecents) => [
  '  E: manifest (line=2)',
  '      E: application (line=30)',
  '          E: activity (line=60)',
  '            A: http://schemas.android.com/apk/res/android:name(0x01010003)="computer.ci.meta.twa.LauncherActivity"',
  ...(excludeFromRecents ? ['            A: http://schemas.android.com/apk/res/android:excludeFromRecents(0x01010017)=true'] : []),
  '              E: intent-filter (line=70)',
  '                  E: action (line=71)',
  '                    A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.intent.action.MAIN"',
].join('\n');

test('the APK check passes what Meta asks for and names what is missing', () => {
  const apk = { badging, xmltree: xmltree(true), size: 5 * 1024 * 1024, packageId: twa.packageId };
  assert.deepEqual(apkProblems(apk), []);
  const old = badging
    .replace("targetSdkVersion:'34'", "targetSdkVersion:'32'")
    .replace("minSdkVersion:'32'", "sdkVersion:'23'")
    .replace("install-location:'auto'\n", '')
    .replace('uses-feature:', 'uses-feature-not-required:')
    .replace(/meta-data: [^\n]*\n/, '');
  const problems = apkProblems({ ...apk, badging: old, xmltree: xmltree(false) });
  for (const expected of [/targetSdkVersion is 32/, /minSdkVersion is 23/, /installLocation/, /headtracking/, /supportedDevices/, /excludeFromRecents/]) {
    assert.ok(problems.some((problem) => expected.test(problem)), `${expected}: ${problems.join('; ')}`);
  }
});

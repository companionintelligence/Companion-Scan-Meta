#!/usr/bin/env node
// Brings the Android project Bubblewrap 1.24.1 generates up to what the Meta Horizon Store asks of a release
// (Meta's "Package a PWA" and "Application Manifests for Release Builds" pages; docs/quest-app.md):
//
//   node quest/patch-project.mjs <project-dir>
//
// - app/build.gradle: compileSdkVersion and targetSdkVersion 34. Bubblewrap's Quest template builds API 32.
// - Use a permission-only service. Bubblewrap disables its default delegation service
//   when notifications are off, so the browser could not reach the permission handler.
// - build.gradle: mavenCentral() for jcenter(), which Meta's page says is gone.
// - AndroidManifest.xml: android:installLocation="auto", head tracking required (the app is immersive), the launch
//   activity left out of Recents, and the headsets the app runs on (com.oculus.supportedDevices).
//
// Each change must find its text exactly as often as it expects, so that another Bubblewrap version stops the build
// here instead of shipping an app that lacks a change.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// The headsets with the passthrough camera access the scanner captures with (docs/headset-testing.md).
export const SUPPORTED_DEVICES = 'quest3|quest3s';

const GRADLE = 'app/build.gradle';
const ROOT_GRADLE = 'build.gradle';
const MANIFEST = 'app/src/main/AndroidManifest.xml';

export const PATCHES = [
  { file: GRADLE, find: /(\bcompileSdkVersion[ \t]+)32\b/g, count: 1, replace: '$134' },
  { file: GRADLE, find: /(\btargetSdkVersion[ \t]+)32\b/g, count: 1, replace: '$134' },
  // The Quest template references PermissionRequestActivity for enableXRScene, but normally
  // adds its library and callback only as part of the much larger HorizonPlatformSDK feature.
  {
    file: GRADLE,
    find: /^dependencies \{$/gm,
    count: 1,
    replace: `dependencies {
    implementation 'com.meta.androidbrowserhelper:horizonpermissions:1.0.0'
    testImplementation 'junit:junit:4.13.2'
    testImplementation 'org.robolectric:robolectric:4.18.1'`,
  },
  {
    file: MANIFEST,
    find: /android:name="\.DelegationService"\s+android:enabled="@bool\/enableNotification"\s+android:exported="@bool\/enableNotification"/g,
    count: 1,
    replace: `android:name=".ScenePermissionService"
            android:enabled="true"
            android:exported="true"`,
  },
  { file: ROOT_GRADLE, find: /\bjcenter\(\)/g, count: 2, replace: 'mavenCentral()' },
  {
    file: MANIFEST,
    find: /<manifest(\s+xmlns:android="http:\/\/schemas\.android\.com\/apk\/res\/android")/g,
    count: 1,
    replace: '<manifest$1\n    android:installLocation="auto"',
  },
  {
    file: MANIFEST,
    find: /(<uses-feature\s+android:name="android\.hardware\.vr\.headtracking"\s+android:required=")false(")/g,
    count: 1,
    replace: '$1true$2',
  },
  {
    file: MANIFEST,
    find: /<activity android:name="LauncherActivity"/g,
    count: 1,
    replace: '<activity android:name="LauncherActivity"\n            android:excludeFromRecents="true"',
  },
  {
    file: MANIFEST,
    find: /([ \t]*)<\/application>/g,
    count: 1,
    replace: `        <meta-data\n            android:name="com.oculus.supportedDevices"\n            android:value="${SUPPORTED_DEVICES}" />\n$1</application>`,
  },
];

/**
 * The project's files with every patch applied.
 * @param {Record<string, string>} files contents by path within the generated project
 * @returns {Record<string, string>}
 */
export function patchProject(files) {
  if (files[MANIFEST]?.includes('com.oculus.supportedDevices')) {
    throw new Error(`${MANIFEST} already names com.oculus.supportedDevices: drop that patch from quest/patch-project.mjs`);
  }
  if (/horizonplatformsdk|horizonbilling|horizonpermissions/i.test(files[GRADLE])) {
    throw new Error('Unexpected Horizon dependencies in the generated project. Check the SDK and permission handlers.');
  }
  const patched = { ...files };
  for (const { file, find, count, replace } of PATCHES) {
    if (patched[file] === undefined) throw new Error(`the generated project has no ${file}`);
    const found = patched[file].match(find)?.length ?? 0;
    if (found !== count) {
      throw new Error(`${file}: expected ${count} match(es) of ${find.source}, found ${found}. Check the Bubblewrap template.`);
    }
    patched[file] = patched[file].replace(find, replace);
  }
  return patched;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dir = process.argv[2];
  if (!dir) throw new Error('usage: quest/patch-project.mjs <project-dir>');
  const paths = [...new Set(PATCHES.map((patch) => patch.file))];
  const patched = patchProject(Object.fromEntries(paths.map((path) => [path, readFileSync(join(dir, path), 'utf8')])));
  for (const path of paths) writeFileSync(join(dir, path), patched[path]);
  console.log(`quest/patch-project.mjs: ${paths.join(', ')}: API 34, supported devices ${SUPPORTED_DEVICES}`);
}

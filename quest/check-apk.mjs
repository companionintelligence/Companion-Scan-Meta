#!/usr/bin/env node
// Checks the built APK against what the Meta Horizon Store asks of a release's manifest and size (Meta's
// "Application Manifests for Release Builds", VRC.Quest.Packaging.5):
//
//   node quest/check-apk.mjs <app.apk> [app.aab]
//
// It reads the APK with aapt2 ($AAPT2, or the newest build-tools of $ANDROID_HOME): the package in
// quest/twa-manifest.json with a whole versionCode, targetSdkVersion 34, minSdkVersion 29 to 34, not debuggable,
// android:installLocation="auto", head tracking required, com.oculus.supportedDevices, the launch activity left out
// of Recents, and under 1 GB. Mapper needs scene and hand access and no native libraries.
// With a bundle, check both archives with the JDK's jar tool. quest/sign.sh checks the signature.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MAX_APK_BYTES = 1024 * 1024 * 1024;
const META_DEVICES = ['quest2', 'questpro', 'quest3', 'quest3s', 'vrglasses'];

/**
 * `aapt2 dump xmltree` output as a tree of elements, each with its attributes by local name (a true boolean is
 * "true", a string comes without its quotes).
 */
export function parseXmltree(text) {
  const root = { name: '', attributes: {}, children: [] };
  const stack = [{ indent: -1, node: root }];
  for (const line of text.split('\n')) {
    const element = line.match(/^( *)E: ([\w.:-]+)/);
    if (element) {
      const indent = element[1].length;
      while (stack.at(-1).indent >= indent) stack.pop();
      const node = { name: element[2], attributes: {}, children: [] };
      stack.at(-1).node.children.push(node);
      stack.push({ indent, node });
      continue;
    }
    const attribute = line.match(/^ *A: (?:\S*:)?(\w+)(?:\(0x[0-9a-f]+\))?=(?:"((?:[^"\\]|\\.)*)"|(\S+))/);
    if (attribute) stack.at(-1).node.attributes[attribute[1]] = attribute[2] ?? attribute[3];
  }
  return root;
}

const elements = (node, name) => [...(node.name === name ? [node] : []), ...node.children.flatMap((child) => elements(child, name))];

/** The activities that answer android.intent.action.MAIN. */
export function launchActivities(xmltree) {
  return elements(parseXmltree(xmltree), 'activity').filter((activity) =>
    elements(activity, 'action').some((action) => action.attributes.name === 'android.intent.action.MAIN'));
}

/**
 * What is wrong with the APK, from `aapt2 dump badging --include-meta-data`, its manifest's xmltree and its size.
 * @param {{ badging: string, xmltree: string, size: number, packageId: string }} apk
 * @returns {string[]}
 */
export function apkProblems({ badging, xmltree, size, packageId }) {
  const problems = [];
  const value = (pattern) => badging.match(pattern)?.[1];
  const name = value(/^package: name='([^']*)'/m);
  if (name !== packageId) problems.push(`the package is ${name ?? '(none)'}, not ${packageId}`);
  const code = Number(value(/^package: .*\bversionCode='([^']*)'/m));
  if (!Number.isInteger(code) || code < 1) problems.push('the versionCode is not a positive whole number');
  const target = Number(value(/^targetSdkVersion:'(\d+)'/m));
  if (target !== 34) problems.push(`targetSdkVersion is ${target || '(none)'}: an immersive app targets API 34`);
  const min = Number(value(/^(?:minSdkVersion|sdkVersion):'(\d+)'/m));
  if (!(min >= 29 && min <= 34)) problems.push(`minSdkVersion is ${min || '(none)'}: Meta accepts 29 to 34`);
  if (/^application-debuggable\b/m.test(badging)) problems.push('the APK is debuggable');
  if (value(/^install-location:'([^']*)'/m) !== 'auto') problems.push('android:installLocation is not "auto"');
  if (!/^ *uses-feature: name='android\.hardware\.vr\.headtracking'/m.test(badging)) {
    problems.push('android.hardware.vr.headtracking is not a required feature');
  }
  const devices = value(/^meta-data: name='com\.oculus\.supportedDevices' value='([^']*)'/m);
  if (!devices) problems.push('the com.oculus.supportedDevices meta-data is missing');
  else if (!devices.split('|').every((device) => META_DEVICES.includes(device))) {
    problems.push(`com.oculus.supportedDevices names an unknown device: ${devices}`);
  }
  if (/^native-code:/m.test(badging)) problems.push('unexpected native code in the web shell');
  const tree = parseXmltree(xmltree);
  if (elements(tree, 'meta-data').some(({ attributes }) =>
    attributes.name === 'com.meta.horizon.platform.ovr.OCULUS_APP_ID')) {
    problems.push('unexpected Horizon Platform SDK application ID in the non-billing shell');
  }
  const expected = new Set(['com.oculus.permission.USE_SCENE', 'com.oculus.permission.HAND_TRACKING']);
  const permissions = [...elements(tree, 'uses-permission'), ...elements(tree, 'uses-permission-sdk-23'),
    ...elements(tree, 'uses-permission-sdk-m')];
  for (const { attributes } of permissions) {
    if (!expected.delete(attributes.name)) problems.push(`unexpected permission ${attributes.name}`);
  }
  for (const missing of expected) problems.push(`missing permission ${missing}`);
  const requests = elements(tree, 'activity').filter(({ attributes }) =>
    attributes.name === 'com.meta.androidbrowserhelper.horizonpermissions.PermissionRequestActivity');
  if (requests.length !== 1 || requests[0].attributes.exported !== 'false') {
    problems.push('expected one private Horizon permission activity');
  }
  const services = elements(tree, 'service');
  const [service] = services;
  if (services.length !== 1 || service.attributes.name !== `${packageId}.ScenePermissionService`
      || service.attributes.enabled !== 'true' || service.attributes.exported !== 'true'
      || !elements(service, 'action').some(({ attributes }) =>
        attributes.name === 'android.support.customtabs.trusted.TRUSTED_WEB_ACTIVITY_SERVICE')) {
    problems.push('expected only the enabled TWA scene permission service');
  }
  const launchers = launchActivities(xmltree);
  if (!launchers.length) problems.push('no activity answers android.intent.action.MAIN');
  for (const activity of launchers) {
    if (activity.attributes.excludeFromRecents !== 'true') {
      problems.push(`the launch activity ${activity.attributes.name ?? ''} does not set android:excludeFromRecents="true"`);
    }
  }
  if (size >= MAX_APK_BYTES) problems.push(`the APK is ${size} bytes: a Quest APK must be under 1 GB`);
  return problems;
}

// An aligned ZIP can still carry incompatible ELF segments. Keep this shell free of .so
// files in both outputs. Revisit the 16 KiB checks if Mapper gains a native feature.
export function checkArchives(files) {
  const jar = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'jar') : 'jar';
  for (const file of files) {
    const list = spawnSync(jar, ['tf', file], { encoding: 'utf8' });
    if (list.status !== 0) throw new Error(`cannot inspect ${file}: ${list.error?.message ?? list.stderr}`);
    if (/\.so\r?$/im.test(list.stdout)) throw new Error(`unexpected native library in ${file}`);
  }
}

function findAapt2(env = process.env) {
  if (env.AAPT2) return env.AAPT2;
  const tools = env.ANDROID_HOME ? join(env.ANDROID_HOME, 'build-tools') : null;
  const versions = tools && existsSync(tools)
    ? readdirSync(tools).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).reverse()
    : [];
  const found = versions.map((version) => join(tools, version, 'aapt2')).find((path) => existsSync(path));
  if (!found) throw new Error('aapt2 not found: set ANDROID_HOME, or AAPT2');
  return found;
}

function aapt2(tool, args) {
  const run = spawnSync(tool, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`aapt2 ${args.join(' ')} failed: ${run.error?.message ?? run.stderr}`);
  return run.stdout;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , apk, aab] = process.argv;
  if (!apk || process.argv.length > 4) throw new Error('usage: quest/check-apk.mjs <app.apk> [app.aab]');
  const { packageId } = JSON.parse(readFileSync(new URL('./twa-manifest.json', import.meta.url), 'utf8'));
  const tool = findAapt2();
  const badging = aapt2(tool, ['dump', 'badging', '--include-meta-data', apk]);
  const xmltree = aapt2(tool, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', apk]);
  const problems = apkProblems({ badging, xmltree, size: statSync(apk).size, packageId });
  if (problems.length) {
    for (const problem of problems) console.error(`quest/check-apk.mjs: ${problem}`);
    process.exit(1);
  }
  if (aab) checkArchives([apk, aab]);
  console.log(`quest/check-apk.mjs: ${badging.split('\n')[0]}`);
  console.log("quest/check-apk.mjs: meets Meta's release manifest requirements checked here");
}

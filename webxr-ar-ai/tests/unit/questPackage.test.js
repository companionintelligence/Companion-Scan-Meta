/**
 * The Quest app's packaging stays consistent: the web app manifest Bubblewrap reads,
 * the Bubblewrap project (quest/twa-manifest.json), the Worker settings that serve
 * /.well-known/assetlinks.json, and the launch marker the page looks for. A mismatch in
 * any of these builds an app that Horizon OS will not start, so it fails here instead.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import canon from '@companionintelligence/tokens/tokens.json';
import { QUEST_APP_SOURCE } from '../../src/app/questApp.js';
import { assetLinks, DEFAULT_QUEST_APP_PACKAGE } from '../../src/worker/rules.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const manifest = JSON.parse(read('../../public/manifest.webmanifest'));
const twa = JSON.parse(read('../../../quest/twa-manifest.json'));
const wrangler = read('../../wrangler.toml');
const syncBrand = read('../../scripts/sync-brand.mjs');
const SITE = 'https://meta.ci.computer';

describe('web app manifest', () => {
  it('describes the whole site as one standalone app', () => {
    expect(manifest).toMatchObject({
      id: '/',
      name: 'Scan Mapper',
      start_url: '/',
      scope: '/',
      display: 'standalone',
    });
    expect(manifest.short_name.length).toBeLessThanOrEqual(12);
  });

  it('is linked from the app page', () => {
    expect(read('../../index.html')).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
  });

  it('uses the canon dark background, the scheme the headset surfaces use', () => {
    expect(manifest.background_color).toBe(canon.dark.background.hex);
    expect(manifest.theme_color).toBe(canon.dark.background.hex);
  });

  it('points at the app\'s own icons, committed in public/ at the sizes they claim', () => {
    const sizes = manifest.icons.map((icon) => icon.sizes);
    expect(sizes).toContain('512x512');
    expect(manifest.icons.some((icon) => icon.purpose === 'maskable')).toBe(true);
    for (const icon of manifest.icons) {
      expect(icon.type).toBe('image/png');
      // sync-brand.mjs writes the company mark's files; the app's icons are not among them.
      expect(syncBrand).not.toContain(`'${icon.src.replace(/^\//, '')}']`);
      const png = readFileSync(new URL(`../../public${icon.src}`, import.meta.url));
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
    }
  });
});

describe('Bubblewrap project (quest/twa-manifest.json)', () => {
  it('is an immersive Meta Quest app for this site', () => {
    expect(twa).toMatchObject({
      host: 'meta.ci.computer',
      isMetaQuest: true,
      horizonOSAppMode: 'immersive',
      display: 'standalone',
      fullScopeUrl: `${SITE}/`,
      webManifestUrl: `${SITE}/manifest.webmanifest`,
    });
  });

  it('asks for the scene permission that plane and mesh detection need', () => {
    expect(twa.enableXRScene).toBe(true);
  });

  it('opens the page with the marker that starts AR in the app', () => {
    const start = new URL(twa.startUrl, SITE);
    expect(start.pathname).toBe('/');
    expect(start.searchParams.get('source')).toBe(QUEST_APP_SOURCE);
  });

  it('carries the names and icon of the web app manifest', () => {
    expect(twa.name).toBe(manifest.name);
    expect(twa.launcherName).toBe(manifest.short_name);
    expect(twa.iconUrl).toBe(`${SITE}/app-icon-512.png`);
    expect(twa.maskableIconUrl).toBe(`${SITE}/app-icon-maskable-512.png`);
    expect(twa.backgroundColor).toBe(manifest.background_color);
  });

  it('has a whole-number version code', () => {
    expect(Number.isInteger(twa.appVersionCode)).toBe(true);
    expect(twa.appVersionCode).toBeGreaterThan(0);
  });
});

describe('Digital Asset Links settings', () => {
  it('serve the package the app is built with', () => {
    expect(DEFAULT_QUEST_APP_PACKAGE).toBe(twa.packageId);
    expect(wrangler).toMatch(new RegExp(`^QUEST_APP_PACKAGE = "${twa.packageId.replace(/\./g, '\\.')}"$`, 'm'));
    const certificates = wrangler.match(/^QUEST_APP_CERT_SHA256 = "([^"]+)"$/m)?.[1];
    const target = assetLinks({ QUEST_APP_CERT_SHA256: certificates })?.[0]?.target;
    expect(target?.package_name).toBe(twa.packageId);
    expect(target?.sha256_cert_fingerprints.length).toBeGreaterThan(0);
  });

  it('let the Worker answer /.well-known/assetlinks.json before the static files', () => {
    expect(wrangler).toMatch(/^run_worker_first = \[.*"\/\.well-known\/assetlinks\.json".*\]$/m);
  });
});

describe('Quest release signing', () => {
  const workflow = read('../../../.github/workflows/quest-app.yml');
  const signJob = workflow.split(/^  sign:$/m)[1];

  it('runs only on request from main in the release environment', () => {
    expect(signJob).toContain("if: inputs.sign && github.ref == 'refs/heads/main'");
    expect(signJob).toContain('environment: quest-release');
    expect(workflow).toMatch(/^      sign:\n(?: {8}.*\n)*?        default: false$/m);
  });

  it('fails a requested signing job if either secret is missing', () => {
    // Test just the presence guard. No secrets, signing tools or requests.
    const guard = signJob.split('        run: |\n')[1].split('\n\n')[0];
    for (const key of ['true', 'false']) {
      for (const password of ['true', 'false']) {
        const result = spawnSync('bash', ['-ec', guard], {
          env: { HAS_QUEST_KEYSTORE_BASE64: key, HAS_QUEST_KEYSTORE_PASSWORD: password },
        });
        expect(result.status).toBe(key === 'true' && password === 'true' ? 0 : 1);
      }
    }
  });
});

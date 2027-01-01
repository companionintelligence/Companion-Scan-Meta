/** Maintainer-only parity test. The public build never loads the private packages. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { themeCss } from './theme-css.mjs';

const modules = resolve(process.argv[2] || 'node_modules', '@companionintelligence');
const file = (pkg, path) => resolve(modules, pkg, path);
const json = path => JSON.parse(readFileSync(path, 'utf8'));
for (const [name, version] of Object.entries({ tokens: '1.9.0', assets: '1.5.2', fonts: '1.0.0', config: '1.9.0' })) {
  assert.equal(json(file(name, 'package.json')).version, version, name);
}
const assets = json(file('assets', 'brand.config.json'));
const available = [...Object.values(assets.logo), ...Object.values(assets.icons)];
for (const entry of json(new URL('./brand-files.json', import.meta.url))) {
  const upstream = available.find(item => item?.status === 'available' && item.path === entry.source);
  assert.equal(upstream?.sha256, entry.sha256, entry.target);
}
assert.ok(readFileSync(file('fonts', 'files/manrope-latin-var.woff2'))
  .equals(readFileSync(new URL('../src/ui/fonts/manrope-latin-var.woff2', import.meta.url))));

const palette = json(new URL('../src/ui/quest-theme.json', import.meta.url));
const keys = [...new Set(Object.values(palette).flatMap(Object.keys))];
const browser = await chromium.launch();
try {
  const app = await browser.newPage();
  const common = await browser.newPage();
  await app.addStyleTag({ content: themeCss() });
  await common.addStyleTag({ path: file('tokens', 'src/tokens.css') });
  for (const width of [320, 390, 1440]) {
    for (const dark of [false, true]) {
      const read = async page => {
        await page.setViewportSize({ width, height: 844 });
        return page.evaluate(({ keys, dark }) => {
          document.documentElement.classList.toggle('dark', dark);
          const style = getComputedStyle(document.documentElement);
          return Object.fromEntries(keys.map(key => [
            key, style.getPropertyValue('--' + key).trim().replace(/\b0\./g, '.'),
          ]));
        }, { keys, dark });
      };
      assert.deepEqual(await read(app), await read(common), `width ${width}, dark ${dark}`);
    }
  }
  console.log(`CI-Common matches ${keys.length} roles, public marks and Manrope`);
} finally {
  await browser.close();
}

/**
 * Canon guard. The app takes every colour and face from the company canon
 * through the local public palette and self-hosted Manrope. These tests
 * read the source and the HTML pages, so a literal colour, a retired or
 * off-canon face, a Google-hosted font, or an entry point that skips the canon
 * CSS fails the suite the moment it is written.
 */
import { describe, it, expect } from 'vitest';
import palette from '../../src/ui/quest-theme.json';
import { themeCss } from '../../scripts/theme-css.mjs';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The HTML pages the canon applies to. */
const PAGES = ['index.html', 'viewer.html', '404.html'];

/** The one module that resolves canon values. Vendored code is not ours to restyle. */
const EXEMPT_FILES = new Set(['src/ui/theme.js']);
const EXEMPT_PREFIXES = ['src/shims/'];

/** Entry points that must load the canon stylesheet and the self-hosted Manrope. */
const ENTRY_POINTS = ['src/main.js', 'src/viewer/main.js', 'src/notfound.js'];

/** Literal colour notations: hex (3, 4, 6 or 8 digits), rgb()/hsl() and three.js 0xrrggbb. */
const LITERAL_COLOUR = [
  /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![\w-])/,
  /\b(?:rgba?|hsla?)\(\s*[\d.]/,
  /\b0x[0-9a-fA-F]{6}\b/,
];

/** Faces the canon has retired, or that are not in the canon stack. */
const OFF_CANON_FACE = [/montserrat/i, /\bsystem-ui\b/, /\bsans-serif\b/, /-apple-system/];

/** Google-hosted fonts break the strict CSP and the offline build. */
const GOOGLE_FONTS = /fonts\.(googleapis|gstatic)\.com/;

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    if (name.isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

function rel(path) {
  return relative(ROOT, path).split(sep).join('/');
}

/** The app's JS and HTML that the canon applies to, as { file, lines }. */
function governedSources() {
  const js = walk(join(ROOT, 'src'))
    .filter(p => p.endsWith('.js'))
    .map(rel)
    .filter(f => !EXEMPT_FILES.has(f) && !EXEMPT_PREFIXES.some(p => f.startsWith(p)));
  const html = PAGES.filter(p => existsSync(join(ROOT, p)));
  return [...js, ...html].map(file => ({
    file,
    lines: readFileSync(join(ROOT, file), 'utf8').split('\n'),
  }));
}

/** Every line that matches any pattern, as "file:line: text". */
function offenders(patterns) {
  const found = [];
  for (const { file, lines } of governedSources()) {
    lines.forEach((text, i) => {
      if (patterns.some(re => re.test(text))) found.push(`${file}:${i + 1}: ${text.trim()}`);
    });
  }
  return found;
}

describe('canon guard: colours', () => {
  it('finds at least the app sources it is meant to govern', () => {
    const files = governedSources().map(s => s.file);
    expect(files).toContain('src/main.js');
    expect(files).toContain('src/ui/DesktopOverlay.js');
    expect(files).toContain('index.html');
    expect(files).not.toContain('src/ui/theme.js');
  });

  it('has no literal colour outside the theme module', () => {
    expect(offenders(LITERAL_COLOUR)).toEqual([]);
  });
});

describe('canon guard: faces', () => {
  it('uses no retired or off-canon face', () => {
    expect(offenders(OFF_CANON_FACE)).toEqual([]);
  });

  it('loads no Google-hosted font', () => {
    expect(offenders([GOOGLE_FONTS])).toEqual([]);
  });
});

describe('canon guard: wiring', () => {
  for (const entry of ENTRY_POINTS) {
    it(`${entry} loads the canon tokens and the self-hosted Manrope`, () => {
      const source = readFileSync(join(ROOT, entry), 'utf8');
      expect(source).toContain("'virtual:quest-theme.css'");
      expect(source).toContain("/ui/typography.css'");
    });
  }

  it('builds the not-found page as dist/404.html', () => {
    const config = readFileSync(join(ROOT, 'vite.config.js'), 'utf8');
    expect(config).toMatch(/notFound:\s*resolve\(__dirname,\s*'404\.html'\)/);
    expect(existsSync(join(ROOT, 'public/404.html'))).toBe(false);
  });

  it('installs only integrity-pinned public npm packages without project credentials', () => {
    const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
    expect(existsSync(join(ROOT, '.npmrc'))).toBe(false);
    for (const [location, pkg] of Object.entries(lock.packages)) {
      if (!location) continue;
      expect(location).not.toContain('@companionintelligence/');
      expect(new URL(pkg.resolved).origin).toBe('https://registry.npmjs.org');
      expect(pkg.integrity).toMatch(/^sha512-/);
    }
  });

  it('defines all shared colour roles in both schemes and generates the stylesheet from them', () => {
    const css = themeCss();
    expect(Object.keys(palette.dark).sort()).toEqual(Object.keys(palette.light).sort());
    expect(palette.common['font-sans']).toContain('Manrope');
    expect(palette.light.primary).toBe('#0a6358');
    expect(palette.dark.primary).toBe('#3ae7ba');
    for (const role of Object.keys(palette.light)) {
      expect(css).toContain(`--${role}: ${palette.light[role]};`);
      expect(css).toContain(`--${role}: ${palette.dark[role]};`);
    }
    const roles = { ...palette.common, ...palette.light };
    const sources = governedSources().flatMap(item => item.lines).concat(css);
    for (const line of sources) {
      for (const [, role] of line.matchAll(/var\(--([a-z0-9-]+)\)/g)) {
        expect(roles, role).toHaveProperty(role);
      }
    }
  });
});

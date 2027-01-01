// The same public theme feeds Vite's stylesheet, three.js materials and canvas labels.
import canon from './quest-theme.json';

export const SCHEMES = Object.freeze(['light', 'dark']);

/** The canon sans stack, for canvas text (which cannot read `var(--font-sans)`). */
export const FONT_STACK = canon.common['font-sans'];

/**
 * The headset shows the room through passthrough, so XR surfaces use the dark
 * ramp (bright text and marks on a dark plate) whatever the browser's scheme.
 */
export const XR_SCHEME = 'dark';

/** @returns {'light' | 'dark'} the scheme the page is currently showing */
export function currentScheme() {
  const root = globalThis.document?.documentElement;
  return root?.classList.contains('dark') ? 'dark' : 'light';
}

/**
 * @param {string} role
 * @param {'light' | 'dark'} [scheme]  defaults to the page's scheme
 * @returns {string} the canon colour as #rrggbb
 */
export function canonColor(role, scheme = currentScheme()) {
  const palette = SCHEMES.includes(scheme) ? canon[scheme] : canon.light;
  const hex = palette[role] ?? canon.common[role];
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`Unknown canon colour role: ${role}`);
  return hex;
}

/**
 * The same colour as a three.js colour value (0xrrggbb).
 * @returns {number}
 */
export function threeColor(role, scheme = currentScheme()) {
  return Number.parseInt(canonColor(role, scheme).slice(1), 16);
}

/**
 * A canon colour with alpha, as a canvas-ready rgba() string.
 * @param {string} hex  #rrggbb
 * @param {number} alpha  0–1
 */
export function withAlpha(hex, alpha) {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) throw new TypeError(`Expected #rrggbb, got ${hex}`);
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/**
 * A canon custom property for inline styles, e.g. cssVar('muted-foreground').
 * @param {string} name  a canon custom-property name without the leading `--`
 */
export function cssVar(name) {
  return `var(--${name})`;
}

/**
 * Follow the device's colour scheme by toggling the `dark` class on <html>,
 * which is how tokens.css selects the dark set. Keeps following while the page
 * is open.
 * @param {Window} [win]
 * @returns {() => void} stops following
 */
export function initColorScheme(win = globalThis.window) {
  const doc = win?.document;
  const root = doc?.documentElement;
  if (!root) return () => {};
  const query = win.matchMedia?.('(prefers-color-scheme: dark)');
  const apply = () => {
    const dark = Boolean(query?.matches);
    root.classList.toggle('dark', dark);
    // The browser chrome colour (mobile) follows the canon background too.
    themeColorMeta(doc).content = canonColor('background', dark ? 'dark' : 'light');
  };
  apply();
  query?.addEventListener?.('change', apply);
  return () => query?.removeEventListener?.('change', apply);
}

/** The <meta name="theme-color"> element, created if the page does not have one. */
function themeColorMeta(doc) {
  let meta = doc.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = doc.createElement('meta');
    meta.name = 'theme-color';
    doc.head.appendChild(meta);
  }
  return meta;
}

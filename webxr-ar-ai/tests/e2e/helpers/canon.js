/** The same application palette used to generate the browser stylesheet. */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const canon = JSON.parse(
  readFileSync(resolve(here, '../../../src/ui/quest-theme.json'), 'utf8'),
);

/** '#0a6358' → 'rgb(10, 99, 88)', the form getComputedStyle reports. */
export function hexToRgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

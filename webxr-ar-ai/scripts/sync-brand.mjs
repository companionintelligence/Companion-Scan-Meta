/** Check the public Quest artwork and OFL font before dev or build, without fetching anything. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const assets = JSON.parse(readFileSync(new URL('./brand-files.json', import.meta.url)));
function verify(path, digest) {
  const data = readFileSync(new URL('../' + path, import.meta.url));
  const actual = createHash('sha256').update(data).digest('hex');
  if (actual !== digest) throw new Error(`Unexpected brand file: ${path}`);
}

for (const asset of assets) verify(`public/${asset.target}`, asset.sha256);
verify('src/ui/fonts/manrope-latin-var.woff2', 'a30ddcd349703aff7464c34bef3fffdff405ee50c113440d7c8693c02d210972');
console.log(`Verified ${assets.length} public marks and the self-hosted Manrope font`);

// Publish only the roles used by Quest. Canvas and three.js import the same JSON directly.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../src/ui/quest-theme.json', import.meta.url));
const id = 'virtual:quest-theme.css';

function declarations(values) {
  return Object.entries(values).map(([key, value]) => `--${key}: ${value};`).join('\n');
}

export function themeCss() {
  const { common, light, dark, narrow } = JSON.parse(readFileSync(source, 'utf8'));
  return `:root { ${declarations({ ...common, ...light })} }
.dark { ${declarations(dark)} }
@media (max-width: 900px) { :root { ${declarations(narrow)} } }`;
}

export const questTheme = {
  name: 'quest-theme',
  resolveId(name) {
    if (name === id) return '\0' + id;
  },
  load(name) {
    if (name !== '\0' + id) return;
    this.addWatchFile(source);
    return themeCss();
  },
};

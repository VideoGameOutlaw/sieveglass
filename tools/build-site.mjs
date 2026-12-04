// Assembles the static site in web/dist: the page, its style sheet and the compiled modules it imports.
// Run `npm run build:lib` first; works from any directory.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const at = (...p) => join(root, ...p);
const entry = at('lib', 'web', 'src', 'app.js');
if (!existsSync(entry)) {
  console.error('lib/web/src/app.js is missing: run `npm run build:lib` first');
  process.exit(1);
}
const out = at('web', 'dist');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// Follow relative imports from the entry so that only modules the page uses are copied.
const used = new Set();
const visit = file => {
  if (used.has(file)) return;
  used.add(file);
  for (const m of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*'(\.[^']+)'/g)) visit(join(file, '..', m[1]));
};
visit(entry);
for (const f of used) {
  const to = join(out, 'js', relative(at('lib'), f));
  mkdirSync(join(to, '..'), { recursive: true });
  cpSync(f, to);
}
const preload = [...used].sort().map(f => `<link rel="modulepreload" href="js/${relative(at('lib'), f).replaceAll('\\', '/')}">`).join('\n');
writeFileSync(join(out, 'index.html'), readFileSync(at('web', 'index.html'), 'utf8').replace('<!--modulepreload-->', preload));
cpSync(at('web', 'style.css'), join(out, 'style.css'));
writeFileSync(join(out, '.nojekyll'), '');
console.log(`web/dist: ${used.size} modules`);

// Removes build output: `node tools/clean.mjs` (everything) or `node tools/clean.mjs lib`.
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const which = process.argv.slice(2);
for (const d of which.length ? which : ['lib', 'web/dist', 'e2e/output', 'test-results']) rmSync(join(root, d), { recursive: true, force: true });

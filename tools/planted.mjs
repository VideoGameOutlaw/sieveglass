// Planted bugs: each mutation breaks one rule in a copy of the compiled library, then the unit
// tests run against the copy. Every mutation must make at least one test fail.
//
//   npm run planted           (builds lib/ first; works from any directory)
//   npm run planted -- kll    (only the mutants whose name contains "kll")
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const MUTANTS = [
  ['HLL register update uses the wrong leading-zero count (no +1)', 'hll.js',
    'return Math.min(clz64(wh, wl) + 1, 65 - p);', 'return Math.min(clz64(wh, wl), 65 - p);'],
  ['HLL sparse-to-dense conversion drops the extra index bits from the rank', 'hll.js',
    ': r25 + extra;', ': r25;'],
  ['Bloom double hashing reuses h1 as h2', 'bloom.js', 'const h1 = lo, h2 = hi;', 'const h1 = lo, h2 = lo;'],
  ['cuckoo alternate bucket is not an involution (always adds instead of flipping by parity)', 'cuckoo.js',
    'return i % 2 === 0 ? (i + d) % n : (i - d + n) % n;', 'return (i + d) % n;'],
  ['xor filter assignment ignores the third slot', 'xor.js',
    'fp ^ table[sl3[0]] ^ table[sl3[1]] ^ table[sl3[2]];', 'fp ^ table[sl3[0]] ^ table[sl3[1]];'],
  ['KLL compaction always keeps the same parity', 'kll.js', 'const offset = this.rng.bit();', 'const offset = 0;'],
  ['KLL drops the odd item out instead of keeping it', 'kll.js', "const keep = items.length % 2 === 1 ? [items.pop()] : [];", "const keep = items.length % 2 === 1 ? (items.pop(), []) : [];"],
  ['Count-Min conservative update raises all counters', 'countmin.js',
    'if (t[idx[r]] < target)\n                    t[idx[r]] = target;', 't[idx[r]] += count;'],
  ['Count Sketch forgets the sign hash', 'countmin.js', 'this.table[this.idx[r]] += sign(H.hi, H.lo, r) * count;', 'this.table[this.idx[r]] += count;'],
  ['Space-Saving newcomer does not inherit the minimum as error', 'spacesaving.js', 'this.errors[0] = min;', 'this.errors[0] = 0;'],
  ['t-digest merges centroids without updating the mean', 'tdigest.js', 'curW += w[i];', 'curW += w[i]; continue;'],
  ['MinHash keeps the maximum instead of the minimum', 'minhash.js', 'if (h < v[i])', 'if (h > v[i] || v[i] === 0xffffffff)'],
  ['Algorithm L skips one item too few', 'reservoir.js', 'this.next += (Number.isFinite(g) ? g : 2 ** 52) + 1;', 'this.next += (Number.isFinite(g) ? g : 2 ** 52) + (this.seen % 2);'],
];

const work = mkdtempSync(join(tmpdir(), 'sieveglass-planted-'));
const run = () => spawnSync(process.execPath, ['--test', '--test-concurrency=4', '--test-reporter=dot', join(work, 'lib', 'test', '*.test.js')], { encoding: 'utf8', cwd: work });
let caught = 0;
try {
  cpSync(join(root, 'lib'), join(work, 'lib'), { recursive: true });
  writeFileSync(join(work, 'package.json'), '{"type":"module"}');
  if (run().status !== 0) throw new Error('the unmodified tests fail; fix them before planting bugs');
  const only = process.argv[2];
  for (const [name, file, from, to] of MUTANTS.filter(m => !only || m[0].toLowerCase().includes(only.toLowerCase()))) {
    rmSync(join(work, 'lib'), { recursive: true, force: true });
    cpSync(join(root, 'lib'), join(work, 'lib'), { recursive: true });
    const path = join(work, 'lib', 'src', file), src = readFileSync(path, 'utf8');
    const out = src.replace(from, to);
    if (out === src) { console.log(`MISSING  ${name}: pattern not found in ${file}`); process.exitCode = 1; continue; }
    writeFileSync(path, out);
    const failed = run().status !== 0;
    if (failed) caught++; else process.exitCode = 1;
    console.log(`${failed ? 'caught  ' : 'MISSED  '} ${name}`);
  }
} finally { rmSync(work, { recursive: true, force: true }); }
console.log(`${caught} planted bugs caught${process.exitCode ? ', some MISSED' : ''}`);

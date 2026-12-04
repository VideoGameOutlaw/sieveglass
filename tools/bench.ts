// Throughput and size of every sketch on this machine: `npm run bench`. Keys are the integers
// 0..N-1 as numbers (8-byte hash input) unless stated; times include hashing.
import { BloomFilter, CountingBloomFilter } from '../src/bloom.js';
import { CountMinSketch, CountSketch } from '../src/countmin.js';
import { CuckooFilter } from '../src/cuckoo.js';
import { hash64, hashKey } from '../src/hash.js';
import { HyperLogLog } from '../src/hll.js';
import { KLLSketch } from '../src/kll.js';
import { MinHash } from '../src/minhash.js';
import { ReservoirSample } from '../src/reservoir.js';
import { SpaceSaving } from '../src/spacesaving.js';
import { TDigest } from '../src/tdigest.js';
import { XorFilter } from '../src/xor.js';
import { stream } from '../test/streams.js';

const N = 1_000_000;
function time(n: number, body: () => void): number {
  const t0 = performance.now();
  body();
  return n / ((performance.now() - t0) / 1000);
}

const rows: string[] = [];
const row = (name: string, opsPerSec: number, bytes: number, note = ''): void => {
  const line = `| ${name} | ${(opsPerSec / 1e6).toFixed(2)} M/s | ${bytes.toLocaleString('en-US')} | ${note} |`;
  rows.push(line);
  console.log(line);
};

console.log(`Node ${process.version}, ${N.toLocaleString('en-US')} updates per sketch\n`);
console.log('| Operation | Updates per second | Serialised bytes | Note |');
console.log('|---|---|---|---|');

// Warm up the hash so the first row is not penalised.
for (let i = 0; i < 200000; i++) hashKey(i, 0, 0);
row('xxHash64 of a number', time(N, () => { for (let i = 0; i < N; i++) hashKey(i, 0, 0); }), 0, 'limb arithmetic');
const words = Array.from({ length: N }, (_, i) => `user-${i}@example`);
row('xxHash64 of a 20-byte string', time(N, () => { for (const w of words) hashKey(w, 0, 0); }), 0, 'includes UTF-8 encoding');
row('xxHash64 via BigInt API', time(N / 10, () => { for (let i = 0; i < N / 10; i++) hash64(i); }), 0, 'convenience form');

{ const h = new HyperLogLog({ precision: 14 }); const s = time(N, () => { for (let i = 0; i < N; i++) h.add(i); }); row('HyperLogLog p=14 add', s, h.serialize().length, `exact Set of 1M numbers: ~${(8 * N).toLocaleString('en-US')} bytes of keys alone`); }
{ const h = new HyperLogLog({ precision: 14 }); for (let i = 0; i < 2000; i++) h.add(i); row('HyperLogLog p=14, 2,000 items (sparse)', time(2000, () => { const c = new HyperLogLog({ precision: 14 }); for (let i = 0; i < 2000; i++) c.add(i); }), h.serialize().length); }
{ const b = BloomFilter.forCapacity(N, 0.01); const s = time(N, () => { for (let i = 0; i < N; i++) b.add(i); }); row('Bloom 1 % for 1M keys, add', s, b.serialize().length, `${b.hashes} hashes`); row('Bloom has', time(N, () => { for (let i = 0; i < N; i++) b.has(i + N); }), 0); }
{ const b = CountingBloomFilter.forCapacity(N, 0.01); row('Counting Bloom 1 %, add', time(N, () => { for (let i = 0; i < N; i++) b.add(i); }), b.serialize().length, '4-bit counters'); }
{ const c = new CuckooFilter({ capacity: N, fingerprintBits: 12 }); row('Cuckoo f=12 for 1M keys, add', time(N, () => { for (let i = 0; i < N; i++) c.add(i); }), c.serialize().length, `load ${c.load.toFixed(2)}`); row('Cuckoo has', time(N, () => { for (let i = 0; i < N; i++) c.has(i + N); }), 0); }
{ const keys = Array.from({ length: N }, (_, i) => i); let x!: XorFilter; row('Xor8 build from 1M keys (per key)', time(N, () => { x = XorFilter.build(keys); }), x.serialize().length, `${x.bitsPerKey.toFixed(2)} bits/key`); row('Xor8 has', time(N, () => { for (let i = 0; i < N; i++) x.has(i + N); }), 0); }
const zipf = stream('zipf1.1', N, 100000, 1);
{ const c = CountMinSketch.forError(0.001, 0.01); row('Count-Min eps=0.001 delta=0.01, add', time(N, () => { for (const z of zipf) c.add(z); }), c.serialize().length, `${c.width} x ${c.depth}`); }
{ const c = CountMinSketch.forError(0.001, 0.01, { conservative: true }); row('Count-Min conservative, add', time(N, () => { for (const z of zipf) c.add(z); }), c.serialize().length); }
{ const c = new CountSketch({ width: 2719, depth: 5 }); row('Count Sketch 2719 x 5, add', time(N, () => { for (const z of zipf) c.add(z); }), c.serialize().length); }
{ const s = new SpaceSaving<number>(1000); row('Space-Saving k=1000, Zipf 1.1', time(N, () => { for (const z of zipf) s.add(z); }), s.serialize().length); }
const uni = stream('uniform', N, 1e9, 2);
{ const t = new TDigest(100); row('t-digest delta=100, add', time(N, () => { for (const u of uni) t.add(u); }), t.serialize().length, `${t.centroids().length} centroids`); }
{ const k = new KLLSketch(200); row('KLL k=200, add', time(N, () => { for (const u of uni) k.add(u); }), k.serialize().length, `${k.retained} items retained`); }
{ const m = new MinHash(128); row('MinHash k=128, add', time(N / 10, () => { for (let i = 0; i < N / 10; i++) m.add(i); }), m.serialize().length, 'k mixes per item'); }
{ const r = new ReservoirSample<number>(1000); row('Reservoir k=1000 (Algorithm L), add', time(N, () => { for (let i = 0; i < N; i++) r.add(i); }), r.serialize().length); }

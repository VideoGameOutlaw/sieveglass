import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BloomFilter, CountingBloomFilter, optimalBloom, probes } from '../src/bloom.js';
import { CuckooFilter } from '../src/cuckoo.js';
import { Rng } from '../src/rng.js';
import { XorFilter } from '../src/xor.js';
import { bloomFprExperiment, cuckooExperiment, xorExperiment } from './experiments.js';

test('optimal Bloom parameters follow m = -n ln p / ln^2 2 and k = (m/n) ln 2', () => {
  assert.deepEqual(optimalBloom(1000, 0.01), { bits: 9586, hashes: 7 });
  assert.deepEqual(optimalBloom(1e6, 0.001), { bits: 14377588, hashes: 10 });
});

test('probes use both hash halves: g_i = (h1 + i h2) mod m (Kirsch-Mitzenmacher)', () => {
  const a = new Uint32Array(5), b = new Uint32Array(5);
  probes(3, 1000, 1 << 20, 5, a);
  assert.deepEqual([...a], [1000, 1003, 1006, 1009, 1012]);
  probes(0xffffffff, 7, 1000003, 5, b);
  for (let i = 0; i < 5; i++) assert.equal(b[i], (7 + i * 0xffffffff) % 1000003);
  // Keys that share h1 but differ in h2 must not probe the same bits.
  probes(17, 5, 4096, 4, a); probes(18, 5, 4096, 4, b);
  assert.notDeepEqual([...a.subarray(0, 4)], [...b.subarray(0, 4)]);
});

test('Bloom: no false negatives and the false-positive rate matches theory', () => {
  for (const fpr of [0.01, 0.05]) {
    const r = bloomFprExperiment(4000, fpr, 6);
    assert.ok(r.ok, `${r.name}: ${r.measured} vs ${r.bound}`);
  }
  // A power-of-two size makes a weak second hash visible in the rate.
  const f = new BloomFilter({ bits: 1 << 15, hashes: 5 });
  for (let i = 0; i < 4000; i++) f.add(i);
  let fp = 0;
  for (let i = 0; i < 40000; i++) if (f.has(-1 - i)) fp++;
  assert.ok(Math.abs(fp / 40000 - f.expectedFpr()) < 0.25 * f.expectedFpr(), `${fp / 40000} vs ${f.expectedFpr()}`);
});

test('Bloom merge equals the filter of the union, bit for bit', () => {
  const a = BloomFilter.forCapacity(1000, 0.01), b = BloomFilter.forCapacity(1000, 0.01), u = BloomFilter.forCapacity(1000, 0.01);
  for (let i = 0; i < 500; i++) { a.add(`a${i}`); u.add(`a${i}`); b.add(`b${i}`); u.add(`b${i}`); }
  assert.deepEqual(a.merge(b).serialize(), u.serialize());
  assert.ok(Math.abs(u.estimateCount() - 1000) < 50);
});

test('counting Bloom: removing keys restores the empty filter and leaves the rest present', () => {
  const f = CountingBloomFilter.forCapacity(2000, 0.01);
  for (let i = 0; i < 2000; i++) f.add(i);
  for (let i = 0; i < 2000; i += 2) assert.ok(f.remove(i));
  for (let i = 1; i < 2000; i += 2) assert.ok(f.has(i));
  for (let i = 1; i < 2000; i += 2) f.remove(i);
  for (let i = 0; i < f.bits; i++) assert.equal(f.counter(i), 0);
  assert.equal(f.remove('never added and certainly absent'), false);
  assert.ok(bloomFprExperiment(3000, 0.02, 3, true).ok);
});

test('cuckoo: the alternate bucket is an involution', () => {
  const c = new CuckooFilter({ capacity: 5000, seed: 3 }), rng = new Rng(1);
  for (let t = 0; t < 20000; t++) {
    const i = rng.below(c.buckets), fp = 1 + rng.below(4095);
    assert.equal(c.altBucket(c.altBucket(i, fp), fp), i);
  }
});

test('cuckoo: any even bucket count works, so a filter is sized close to its capacity', () => {
  // With power-of-two rounding a filter for 100,000 keys got 32,768 buckets and sat at 76 % load.
  for (const [cap, b] of [[100000, 4], [12345, 4], [5000, 2], [3000, 8]] as const) {
    const c = new CuckooFilter({ capacity: cap, bucketSize: b, seed: 9 });
    assert.equal(c.buckets % 2, 0);
    assert.ok(c.capacity >= cap && c.capacity < cap + 2 * b, `capacity ${c.capacity} for ${cap}`);
    for (let i = 0; i < c.capacity; i++) assert.ok(c.add(`key-${i}`), `insert ${i} of ${c.capacity}`);
    assert.equal(c.isFull, false);
    assert.ok(c.load >= (b === 2 ? 0.79 : 0.92), `load ${c.load}`);
    for (let i = 0; i < c.capacity; i++) assert.ok(c.has(`key-${i}`));
  }
  assert.notEqual(new CuckooFilter({ capacity: 100000 }).buckets & (new CuckooFilter({ capacity: 100000 }).buckets - 1), 0);
});

test('cuckoo: 95 % load without false negatives, exact deletes, rate under the bound', () => {
  for (const f of [8, 12]) {
    const r = cuckooExperiment(f, 3);
    assert.ok(r.ok, `${r.name}: ${r.measured} vs ${r.bound}`);
  }
});

test('cuckoo: overfilling sets the victim, keeps every key, and deletes reopen it', () => {
  const c = new CuckooFilter({ capacity: 400, bucketSize: 4, seed: 2 });
  let added = 0;
  for (let i = 0; i < 2000 && !c.isFull; i++) if (c.add(`k${i}`)) added++;
  assert.ok(c.isFull);
  assert.equal(c.add('one more'), false);
  for (let i = 0; i < added; i++) assert.ok(c.has(`k${i}`), `k${i}`);
  for (let i = 0; i < added; i += 2) assert.ok(c.remove(`k${i}`), `remove k${i}`);
  for (let i = 1; i < added; i += 2) assert.ok(c.has(`k${i}`), `k${i} after removals`);
  for (let i = 1; i < added; i += 2) assert.ok(c.remove(`k${i}`));
  assert.equal(c.isFull, false);
  assert.equal(c.count, 0);
  for (let j = 0; j < c.buckets * c.bucketSize; j++) assert.equal(c.slot(j), 0);
});

test('xor filter: no false negatives, rate 2^-f, about 1.23 f bits per key', () => {
  const r8 = xorExperiment(8, 10000, 2), r16 = xorExperiment(16, 5000, 1);
  assert.ok(r8.ok, `${r8.measured} vs ${r8.bound}`);
  assert.ok(r16.ok, `${r16.measured} vs ${r16.bound}`);
  assert.ok(r8.bitsPerKey < 1.23 * 8 + 0.1);
  const dup = XorFilter.build(['a', 'b', 'a', 'c', 'b']);
  assert.equal(dup.size, 3);
  for (const k of ['a', 'b', 'c']) assert.ok(dup.has(k));
  const empty = XorFilter.build([]);
  assert.equal(empty.size, 0);
});

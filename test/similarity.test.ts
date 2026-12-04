import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MinHash } from '../src/minhash.js';
import { ReservoirSample } from '../src/reservoir.js';
import { minhashExperiment, reservoirExperiment } from './experiments.js';

test('MinHash estimates Jaccard similarity within sqrt(J (1 - J) / k)', () => {
  for (const j of [0.2, 0.5, 0.8]) {
    const r = minhashExperiment(128, j, 60);
    assert.ok(r.ok, `${r.name}: ${r.measured} vs ${r.bound}`);
  }
  const b = minhashExperiment(128, 0.5, 60, 4);
  assert.ok(b.ok, `${b.name}: ${b.measured}`);
});

test('MinHash merge is exactly the signature of the union', () => {
  const a = new MinHash(64), b = new MinHash(64), u = new MinHash(64);
  for (let i = 0; i < 300; i++) { a.add(i); u.add(i); }
  for (let i = 200; i < 700; i++) { b.add(i); u.add(i); }
  assert.deepEqual(a.merge(b).values, u.values);
  const same = new MinHash(64);
  for (let i = 699; i >= 0; i--) same.add(i);
  assert.equal(same.jaccard(u), 1);
});

test('reservoir samples (Algorithm L) are uniform, also after merging', () => {
  const r = reservoirExperiment(3000), m = reservoirExperiment(3000, true);
  assert.ok(r.ok, `chi-square ${r.measured}`);
  assert.ok(m.ok, `merged chi-square ${m.measured}`);
});

test('reservoir: the sample holds the first k items, then keeps size k; Algorithm L skips draws', () => {
  const r = new ReservoirSample<number>(5, 1);
  for (let i = 0; i < 5; i++) r.add(i);
  assert.deepEqual(r.sample(), [0, 1, 2, 3, 4]);
  for (let i = 5; i < 1e6; i++) r.add(i);
  assert.equal(r.sample().length, 5);
  assert.equal(r.count, 1e6);
  // Late items enter: P(all five from the first half) = 2^-5 under uniformity; seed 1 is not that case.
  assert.ok(r.sample().some(x => x >= 5e5));
});

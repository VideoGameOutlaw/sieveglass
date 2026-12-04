import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KLLSketch, kllRankError } from '../src/kll.js';
import { TDigest } from '../src/tdigest.js';
import { kllExperiment, tdigestExperiment } from './experiments.js';

test('KLL rank error stays within 2.296 / k^0.9723 on uniform, Zipf and adversarial orders', () => {
  for (const kind of ['uniform', 'zipf1.1', 'sorted', 'reversed', 'repeated'] as const) {
    const r = kllExperiment(kind, 100, 30000, 6);
    assert.ok(r.ok, `${r.name}: ${r.measured}, max ${r.maxErr}`);
    assert.ok(r.maxErr <= 1.5 * kllRankError(100), `${r.name}: max error ${r.maxErr}`);
  }
});

test('KLL compaction is unbiased: the signed rank error averages to about zero', () => {
  // Sorted input is the worst case for a compactor that always keeps the same parity.
  for (const kind of ['sorted', 'uniform'] as const) {
    const r = kllExperiment(kind, 50, 40000, 12);
    assert.ok(Math.abs(r.meanSigned) < 0.15 * kllRankError(50), `${kind}: mean signed error ${r.meanSigned}`);
  }
});

test('KLL merge keeps the guarantee and the exact count, min and max', () => {
  const r = kllExperiment('uniform', 100, 30000, 6, true);
  assert.ok(r.ok && r.maxErr <= 1.5 * kllRankError(100), `${r.measured} ${r.maxErr}`);
  const a = new KLLSketch(64, 1), b = new KLLSketch(64, 2);
  for (let i = 0; i < 5000; i++) a.add(i);
  for (let i = 5000; i < 12000; i++) b.add(-i);
  a.merge(b);
  assert.equal(a.count, 12000); assert.equal(a.min, -11999); assert.equal(a.max, 4999);
  assert.equal(a.quantile(0), -11999); assert.equal(a.quantile(1), 4999);
});

test('KLL and t-digest can be merged into themselves (the stream counted twice)', () => {
  // KLL used to append to the level it was iterating and never finished.
  const k = new KLLSketch(8, 1), t = new TDigest(50);
  for (let i = 0; i < 1000; i++) { k.add(i); t.add(i); }
  k.merge(k); t.merge(t);
  assert.equal(k.count, 2000);
  assert.ok(Math.abs(k.quantile(0.5) - 500) < 100, `KLL median ${k.quantile(0.5)}`);
  assert.equal(t.count, 2000);
  assert.ok(Math.abs(t.quantile(0.5) - 500) < 20, `t-digest median ${t.quantile(0.5)}`);
});

test('KLL capacities shrink by 2/3 per level below the top, never under 8', () => {
  const s = new KLLSketch(200);
  for (let i = 0; i < 100000; i++) s.add(i);
  const L = s.numLevels;
  assert.equal(s.capacity(L - 1), 200);
  assert.equal(s.capacity(L - 2), 134);
  assert.equal(s.capacity(L - 3), 89);
  assert.equal(s.capacity(0), Math.max(8, Math.ceil(200 * (2 / 3) ** (L - 1) - 1e-9)));
  // Total weight is preserved exactly by compaction.
  const w = s.levelItems().reduce((acc, l, h) => acc + l.length * 2 ** h, 0);
  assert.equal(w, 100000);
  assert.ok(s.retained < 3 * 200 + 8 * L);
});

test('t-digest: accurate tails, adversarial orders, merges', () => {
  for (const kind of ['uniform', 'sorted', 'reversed'] as const) {
    const mid = tdigestExperiment(kind, 100, 20000, 2, [0.25, 0.5, 0.75], 0.01);
    const tail = tdigestExperiment(kind, 100, 20000, 2, [0.001, 0.01, 0.99, 0.999], 0.002);
    assert.ok(mid.ok && tail.ok, `${kind}: ${mid.measured} ${tail.measured}`);
  }
  const merged = tdigestExperiment('uniform', 100, 20000, 2, [0.01, 0.5, 0.99], 0.01, true);
  assert.ok(merged.ok, `merged: ${merged.measured}`);
});

test('t-digest: centroid sizes respect the k1 scale function, min and max are exact', () => {
  const d = new TDigest(50);
  for (let i = 0; i < 50000; i++) d.add((i * 7919) % 50000);
  const c = d.centroids();
  assert.ok(c.length <= 50 && c.length >= 15, `${c.length} centroids`);
  assert.equal(c.reduce((a, x) => a + x.weight, 0), 50000);
  // Each centroid covers at most one unit of k(q) = delta/(2 pi) asin(2q - 1).
  const k = (q: number): number => (50 / (2 * Math.PI)) * Math.asin(2 * Math.min(1, q) - 1);
  let before = 0;
  for (const x of c) { if (x.weight > 1) assert.ok(k((before + x.weight) / 50000) - k(before / 50000) <= 1 + 1e-9); before += x.weight; }
  assert.equal(d.quantile(0), 0); assert.equal(d.quantile(1), 49999);
  assert.ok(Math.abs(d.cdf(25000) - 0.5) < 0.01);
  const small = new TDigest();
  for (const x of [5, 1, 3]) small.add(x);
  assert.deepEqual([small.quantile(0), small.quantile(0.5), small.quantile(1)], [1, 3, 5]);
});

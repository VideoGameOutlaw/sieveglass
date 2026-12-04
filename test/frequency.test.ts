import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CountMinSketch, CountSketch } from '../src/countmin.js';
import { SpaceSaving } from '../src/spacesaving.js';
import { countMinExperiment, countSketchExperiment, spaceSavingExperiment } from './experiments.js';
import { counts, stream } from './streams.js';

test('Count-Min never undercounts and exceeds eps N with probability at most delta', () => {
  for (const kind of ['uniform', 'zipf0.8', 'zipf1.5'] as const) {
    const r = countMinExperiment(kind, 0.002, 0.05, 2);
    assert.ok(r.ok, `${r.name}: ${r.measured} vs ${r.bound}`);
  }
  // A deliberately small sketch, where the bound is tight enough to matter.
  const r = countMinExperiment('uniform', 0.01, 0.1, 2);
  assert.ok(r.ok, `${r.name}: ${r.measured}`);
});

test('row hashes behave independently on adversarial keys', () => {
  // Sequential integers, powers of two (one exponent bit apart) and strings one byte apart: the
  // rate at which a pair collides in row 0 and in row r together must be about 1 / w^2.
  const one: string[] = [];
  for (let p = 0; p < 12; p++) for (let c = 33; c < 127; c++) if (c !== 48) one.push(`user-${'0'.repeat(p)}${String.fromCharCode(c)}${'0'.repeat(11 - p)}`);
  const sets: [string, (string | number)[]][] = [
    ['sequential', Array.from({ length: 6000 }, (_, i) => i)],
    ['powers of two', Array.from({ length: 2046 }, (_, i) => 2 ** (i - 1023))],
    ['one byte apart', one],
  ];
  const w = 32, d = 4;
  for (const [name, keys] of sets) {
    const cm = new CountMinSketch({ width: w, depth: d, seed: 3 }), cols = keys.map(k => cm.columns(k));
    const pairs = (keys.length * (keys.length - 1)) / 2;
    for (let r = 1; r < d; r++) {
      const cells = new Map<number, number>();
      for (const c of cols) cells.set(c[0]! * w + c[r]!, (cells.get(c[0]! * w + c[r]!) ?? 0) + 1);
      let joint = 0;
      for (const v of cells.values()) joint += (v * (v - 1)) / 2;
      const expected = pairs / (w * w), sd = Math.sqrt(expected);
      assert.ok(Math.abs(joint - expected) < 6 * sd + 0.05 * expected, `${name}, rows 0 and ${r}: ${joint} joint collisions, expected ${expected.toFixed(0)}`);
    }
  }
});

test('conservative update never exceeds plain update and is strictly better on skewed streams', () => {
  for (const kind of ['zipf0.8', 'zipf1.1'] as const) {
    const xs = stream(kind, 30000, 20000, 4);
    const plain = new CountMinSketch({ width: 300, depth: 4 }), cu = new CountMinSketch({ width: 300, depth: 4, conservative: true });
    for (const x of xs) { plain.add(x); cu.add(x); }
    let ep = 0, ec = 0;
    for (const [k, v] of counts(xs)) {
      const a = plain.estimate(k), b = cu.estimate(k);
      assert.ok(b >= v && b <= a, `key ${k}: true ${v}, conservative ${b}, plain ${a}`);
      ep += a - v; ec += b - v;
    }
    assert.ok(ec < 0.8 * ep, `${kind}: conservative error ${ec} vs plain ${ep}`);
  }
});

test('conservative update raises only the counters below the new estimate', () => {
  const s = new CountMinSketch({ width: 2, depth: 3, conservative: true });
  for (let i = 0; i < 40; i++) s.add(`k${i}`);
  const cols = s.columns('probe'), before = cols.map((c, r) => s.cell(r, c)), est = Math.min(...before);
  s.add('probe', 5);
  cols.forEach((c, r) => assert.equal(s.cell(r, c), Math.max(before[r]!, est + 5)));
});

test('Count-Min merge equals the sketch of the concatenated stream', () => {
  const a = new CountMinSketch({ width: 200, depth: 4 }), b = new CountMinSketch({ width: 200, depth: 4 }), u = new CountMinSketch({ width: 200, depth: 4 });
  const xs = stream('zipf1.1', 5000, 1000, 1);
  xs.forEach((x, i) => { (i % 3 ? a : b).add(x); u.add(x); });
  assert.deepEqual(a.merge(b).serialize(), u.serialize());
});

test('Count Sketch: per-row Chebyshev bound, median over rows, unbiased, exact merge', () => {
  const one = countSketchExperiment('zipf1.1', 500, 1, 2), five = countSketchExperiment('zipf1.1', 500, 5, 2);
  assert.ok(one.ok && five.ok, `${one.measured} ${five.measured}`);
  assert.ok(five.measured <= one.measured);
  // Unbiased: the signed error averages out over keys and trials.
  assert.ok(Math.abs(countSketchExperiment('uniform', 200, 5, 4).meanSigned) < 0.5);
  const a = new CountSketch({ width: 64, depth: 3 }), b = new CountSketch({ width: 64, depth: 3 }), u = new CountSketch({ width: 64, depth: 3 });
  for (let i = 0; i < 1000; i++) { (i % 2 ? a : b).add(i % 37, i % 5 - 2); u.add(i % 37, i % 5 - 2); }
  assert.deepEqual(a.merge(b).serialize(), u.serialize());
  const f2 = new CountSketch({ width: 4096, depth: 5 });
  for (let i = 0; i < 100; i++) f2.add(i, 10);
  assert.ok(Math.abs(f2.estimateF2() - 10000) < 1500);
});

test('Space-Saving: count - error <= f <= count, error <= N/k, every item above N/k monitored', () => {
  for (const kind of ['zipf0.8', 'zipf1.1', 'uniform'] as const) {
    const r = spaceSavingExperiment(kind, 50, 2);
    assert.ok(r.ok, `${r.name}: ${r.measured}`);
  }
  const m = spaceSavingExperiment('zipf1.1', 50, 2, true);
  assert.ok(m.ok, `merged: ${m.measured}`);
});

test('Space-Saving: a newcomer inherits the evicted minimum as its error', () => {
  const s = new SpaceSaving<string>(2);
  s.add('a', 5).add('b', 3).add('c');
  assert.deepEqual(s.top(), [{ key: 'a', count: 5, error: 0 }, { key: 'c', count: 4, error: 3 }]);
  assert.equal(s.estimate('b'), 4);
  assert.deepEqual(s.heavyHitters(0.4, true).map(h => h.key), ['a']);
});

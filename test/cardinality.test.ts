import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HyperLogLog, rank } from '../src/hll.js';
import { hllError } from './experiments.js';

test('rank is the leading-zero count of the bits after the index, plus one, capped', () => {
  const p = 14;
  assert.equal(rank(0xffffffff, 0xffffffff, p), 1);
  assert.equal(rank(1 << (31 - p), 0, p), 1);       // first bit after the index is set
  assert.equal(rank(1 << (30 - p), 0, p), 2);
  assert.equal(rank(0, 0x80000000, p), 32 - p + 1);  // first set bit is the top bit of lo
  assert.equal(rank(0, 1, p), 64 - p);
  assert.equal(rank(0, 0, p), 65 - p);
  assert.equal(rank(0xfffc0000, 0, 14), 65 - 14);    // only index bits set
});

test('error stays within 1.04 / sqrt(m) across cardinalities (Ertl estimator)', () => {
  for (const n of [5000, 40000]) {
    const r = hllError(10, n, 60);
    assert.ok(r.ok, `${r.name}: ${r.measured} vs ${r.bound}`);
    assert.ok(r.within2 >= 0.85, `${r.name}: only ${r.within2} within 2 sigma`);
  }
});

test('HLL++ bias correction beats the raw estimate in the small range', () => {
  let raw = 0, pp = 0;
  for (let t = 0; t < 40; t++) {
    const h = new HyperLogLog({ precision: 10, seed: t, sparse: false });
    for (let i = 0; i < 2000; i++) h.add(`${t}/${i}`);
    raw += ((h.estimateRaw() - 2000) / 2000) ** 2;
    pp += ((h.estimateHllpp() - 2000) / 2000) ** 2;
  }
  const sigma = 1.04 / 32;
  assert.ok(Math.sqrt(pp / 40) <= 1.2 * sigma, `HLL++ rmse ${Math.sqrt(pp / 40)}`);
  assert.ok(raw > 2 * pp, 'bias correction should reduce the squared error substantially');
});

test('the sparse representation is nearly exact for small cardinalities', () => {
  const h = new HyperLogLog({ precision: 14 });
  for (let n = 1; n <= 3000; n++) {
    h.add(`item-${n}`);
    if (n % 500 === 0) assert.ok(Math.abs(h.estimate() - n) <= Math.max(1, n * 0.001), `n=${n}: ${h.estimate()}`);
  }
  assert.ok(h.isSparse);
});

test('sparse-to-dense conversion gives the registers of an always-dense sketch', () => {
  for (const p of [4, 9, 14]) {
    const a = new HyperLogLog({ precision: p }), b = new HyperLogLog({ precision: p, sparse: false });
    for (let i = 0; i < 3000; i++) { a.add(i * 7); b.add(i * 7); }
    assert.deepEqual(a.registers(), b.registers(), `p=${p}`);
  }
});

test('merge(A, B) has exactly the registers of sketch(A u B)', () => {
  for (const [na, nb] of [[100, 200], [100, 50000], [40000, 60000]]) {
    const a = new HyperLogLog({ precision: 12 }), b = new HyperLogLog({ precision: 12 }), u = new HyperLogLog({ precision: 12 });
    for (let i = 0; i < na; i++) { a.add(`a${i}`); u.add(`a${i}`); }
    for (let i = 0; i < nb; i++) { b.add(`b${i}`); u.add(`b${i}`); }
    a.merge(b);
    assert.deepEqual(a.registers(), u.registers());
    assert.equal(a.estimate(), u.estimate());
  }
  assert.throws(() => new HyperLogLog({ precision: 12 }).merge(new HyperLogLog({ precision: 12, seed: 1 })), RangeError);
});

test('duplicates do not change the estimate; seeds change the registers', () => {
  const a = new HyperLogLog({ precision: 8, sparse: false }), b = new HyperLogLog({ precision: 8, sparse: false, seed: 9 });
  for (let r = 0; r < 3; r++) for (let i = 0; i < 1000; i++) { a.add(i); b.add(i); }
  const once = new HyperLogLog({ precision: 8, sparse: false });
  for (let i = 0; i < 1000; i++) once.add(i);
  assert.equal(a.estimate(), once.estimate());
  assert.notDeepEqual(a.registers(), b.registers());
});

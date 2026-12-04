import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exp, expm1, ln, log1p } from '../src/detmath.js';
import { ReservoirSample } from '../src/reservoir.js';
import { Rng } from '../src/rng.js';

const close = (a: number, b: number, rel: number, what: string): void => {
  assert.ok(Math.abs(a - b) <= rel * Math.abs(b) || a === b, `${what}: ${a} vs ${b}`);
};

test('the IEEE-only ln, log1p, exp and expm1 agree with Math to about 1e-15', () => {
  const rng = new Rng(11);
  for (let t = 0; t < 20000; t++) {
    const x = rng.float() * 2 ** (rng.below(200) - 100) + 2 ** -1074;
    close(ln(x), Math.log(x), 1e-15, `ln(${x})`);
    const y = (rng.float() - 0.5) * 2 ** (rng.below(14) - 4);
    close(exp(y), Math.exp(y), 1e-15, `exp(${y})`);
    close(expm1(y), Math.expm1(y), 1e-15, `expm1(${y})`);
    const z = -rng.float() * 2 ** -rng.below(60);
    close(log1p(z), Math.log1p(z), 1e-15, `log1p(${z})`);
  }
  assert.equal(ln(1), 0);
  assert.equal(ln(0), -Infinity);
  assert.ok(Number.isNaN(ln(-1)));
  close(ln(5e-324), Math.log(5e-324), 1e-15, 'ln of the smallest subnormal');
  assert.equal(exp(0), 1);
  assert.equal(exp(-800), 0);
  assert.equal(exp(710), Infinity);
  close(exp(-740), Math.exp(-740), 1e-9, 'subnormal exp');
  close(exp(709.7), Math.exp(709.7), 1e-15, 'exp near overflow');
});

test('reservoir samples are a function of the seed alone (no platform libm)', () => {
  // Computed once and checked to be identical on V8 and JavaScriptCore.
  const r = new ReservoirSample<number>(8, 42);
  for (let i = 0; i < 1e6; i++) r.add(i);
  assert.deepEqual(r.sample(), [236761, 558073, 996911, 782784, 75931, 196337, 635287, 219012]);
  const a = new ReservoirSample<number>(8, 7), b = new ReservoirSample<number>(8, 9);
  for (let i = 0; i < 5000; i++) (i % 3 ? a : b).add(i);
  a.merge(b);
  for (let i = 5000; i < 20000; i++) a.add(i);
  assert.deepEqual(a.sample(), [7362, 6873, 3668, 19140, 10412, 2186, 863, 8931]);
});

test('reservoir: items added after a merge enter at the rate of the combined count', () => {
  // Merge two samples of 1,000 items each, then add 1,000 more: a uniform sample of the 3,000
  // holds one third new items. Restarting Algorithm L's threshold at merge would admit new items
  // as if only k had been seen (about 99 % new).
  let fresh = 0, total = 0;
  for (let t = 0; t < 600; t++) {
    const a = new ReservoirSample<number>(10, t), b = new ReservoirSample<number>(10, t + 1e6);
    for (let i = 0; i < 1000; i++) { a.add(i); b.add(1000 + i); }
    a.merge(b);
    for (let i = 2000; i < 3000; i++) a.add(i);
    for (const x of a.sample()) { total++; if (x >= 2000) fresh++; }
  }
  assert.ok(Math.abs(fresh / total - 1 / 3) < 0.03, `share of new items ${fresh / total}`);
});

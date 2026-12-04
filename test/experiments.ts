// Empirical error experiments shared by the tests (few trials, asserted) and tools/verify.ts
// (more trials, printed as the README table). Every experiment is deterministic: trial t uses
// seed t for both the stream and the sketch.

import { BloomFilter, CountingBloomFilter, bloomFpr } from '../src/bloom.js';
import { CountMinSketch, CountSketch } from '../src/countmin.js';
import { CuckooFilter } from '../src/cuckoo.js';
import { HyperLogLog } from '../src/hll.js';
import { KLLSketch, kllRankError } from '../src/kll.js';
import { MinHash } from '../src/minhash.js';
import { ReservoirSample } from '../src/reservoir.js';
import { SpaceSaving } from '../src/spacesaving.js';
import { TDigest } from '../src/tdigest.js';
import { XorFilter } from '../src/xor.js';
import { counts, exactRank, stream, type StreamKind } from './streams.js';

export interface Result {
  name: string;
  /** What was measured, in words. */
  metric: string;
  measured: number;
  /** The theoretical value or bound it is compared with. */
  bound: number;
  /** True when the measurement satisfies the stated guarantee. */
  ok: boolean;
}

const fmt = (x: number): number => Number(x.toPrecision(4));

/** HLL: RMS relative error over trials against 1.04 / sqrt(m), and the share of trials within 2 sigma (normal: 95 %). */
export function hllError(p: number, n: number, trials: number, estimator: 'ertl' | 'hllpp' = 'ertl'): Result & { within2: number } {
  const sigma = 1.04 / Math.sqrt(2 ** p);
  let sq = 0, within = 0;
  for (let t = 0; t < trials; t++) {
    const h = new HyperLogLog({ precision: p, seed: t });
    // Distinct keys: the trial number keeps streams of different trials apart.
    for (let i = 0; i < n; i++) h.add(t * 1e9 + i);
    const e = estimator === 'ertl' ? h.estimate() : h.estimateHllpp();
    const rel = (e - n) / n;
    sq += rel * rel;
    if (Math.abs(rel) <= 2 * sigma) within++;
  }
  const rmse = Math.sqrt(sq / trials);
  return { name: `HyperLogLog p=${p} (${estimator}), n=${n}`, metric: 'RMS relative error', measured: fmt(rmse), bound: fmt(sigma), ok: rmse <= 1.15 * sigma, within2: within / trials };
}

/** Bloom: measured false-positive rate on fresh keys against (1 - e^(-kn/m))^k. */
export function bloomFprExperiment(n: number, fpr: number, trials: number, counting = false): Result {
  let fp = 0, probes = 0, fn = 0, theory = 0;
  for (let t = 0; t < trials; t++) {
    const f = counting ? CountingBloomFilter.forCapacity(n, fpr, t) : BloomFilter.forCapacity(n, fpr, t);
    for (let i = 0; i < n; i++) f.add(`key-${t}-${i}`);
    for (let i = 0; i < n; i++) if (!f.has(`key-${t}-${i}`)) fn++;
    for (let i = 0; i < 4 * n; i++) { probes++; if (f.has(`absent-${t}-${i}`)) fp++; }
    theory = bloomFpr(f.bits, f.hashes, n);
  }
  const rate = fp / probes;
  // Allow 4 binomial standard deviations around the theoretical rate.
  const sd = Math.sqrt((theory * (1 - theory)) / probes);
  return { name: `${counting ? 'Counting Bloom' : 'Bloom'} n=${n}, target ${fpr}`, metric: 'false-positive rate', measured: fmt(rate), bound: fmt(theory), ok: fn === 0 && Math.abs(rate - theory) <= 4 * sd + 0.02 * theory };
}

/** Cuckoo: false-positive rate at 95 % load against the bound 1 - (1 - 1/(2^f - 1))^(2b); no false negatives, deletes exact. */
export function cuckooExperiment(f: number, trials: number): Result & { load: number } {
  let fp = 0, probes = 0, ok = true, bound = 0, load = 0;
  for (let t = 0; t < trials; t++) {
    const c = new CuckooFilter({ capacity: 8000, fingerprintBits: f, seed: t });
    const n = Math.floor(0.95 * c.buckets * c.bucketSize);
    for (let i = 0; i < n; i++) if (!c.add(`key-${t}-${i}`)) ok = false;
    for (let i = 0; i < n; i++) if (!c.has(`key-${t}-${i}`)) ok = false;
    for (let i = 0; i < 4 * n; i++) { probes++; if (c.has(`absent-${t}-${i}`)) fp++; }
    load += c.load / trials;
    for (let i = 0; i < n; i += 2) if (!c.remove(`key-${t}-${i}`)) ok = false;
    for (let i = 1; i < n; i += 2) if (!c.has(`key-${t}-${i}`)) ok = false;
    bound = c.fprBound;
  }
  const rate = fp / probes;
  return { name: `Cuckoo f=${f}, b=4, 95 % load`, metric: 'false-positive rate', measured: fmt(rate), bound: fmt(bound), ok: ok && rate <= bound, load };
}

/** Xor filter: false-positive rate against 2^-f, and bits per key against 1.23 f. */
export function xorExperiment(f: 8 | 16, n: number, trials: number): Result & { bitsPerKey: number } {
  let fp = 0, probes = 0, ok = true, bits = 0;
  for (let t = 0; t < trials; t++) {
    const keys = Array.from({ length: n }, (_, i) => `key-${t}-${i}`);
    const x = XorFilter.build(keys, { fingerprintBits: f, seed: t });
    for (const k of keys) if (!x.has(k)) ok = false;
    for (let i = 0; i < 20 * n; i++) { probes++; if (x.has(`absent-${t}-${i}`)) fp++; }
    bits = x.bitsPerKey;
  }
  const rate = fp / probes, theory = 2 ** -f, sd = Math.sqrt((theory * (1 - theory)) / probes);
  return { name: `Xor filter f=${f}, n=${n}`, metric: 'false-positive rate', measured: fmt(rate), bound: fmt(theory), ok: ok && Math.abs(rate - theory) <= 4 * sd, bitsPerKey: bits };
}

/** Count-Min: share of keys whose overestimate exceeds epsilon N, against delta; also checks no underestimate. */
export function countMinExperiment(kind: StreamKind, epsilon: number, delta: number, trials: number, conservative = false): Result & { meanOver: number } {
  let bad = 0, queries = 0, under = 0, over = 0;
  for (let t = 0; t < trials; t++) {
    const xs = stream(kind, 50000, 20000, t), cm = CountMinSketch.forError(epsilon, delta, { conservative, seed: t });
    for (const x of xs) cm.add(x);
    for (const [k, v] of counts(xs)) {
      const e = cm.estimate(k);
      queries++;
      if (e < v) under++;
      if (e - v > epsilon * xs.length) bad++;
      over += e - v;
    }
  }
  return { name: `Count-Min${conservative ? ' (conservative)' : ''} eps=${epsilon}, delta=${delta}, ${kind}`, metric: 'P(overestimate > eps N)', measured: fmt(bad / queries), bound: delta, ok: under === 0 && bad / queries <= delta, meanOver: over / queries };
}

/** Count Sketch: share of keys with |error| > sqrt(3/w) ||f||_2; one row's Chebyshev bound is 1/3. */
export function countSketchExperiment(kind: StreamKind, width: number, depth: number, trials: number): Result & { meanSigned: number } {
  let bad = 0, queries = 0, signed = 0;
  for (let t = 0; t < trials; t++) {
    const xs = stream(kind, 50000, 20000, t), cs = new CountSketch({ width, depth, seed: t }), c = counts(xs);
    for (const x of xs) cs.add(x);
    let f2 = 0;
    for (const v of c.values()) f2 += v * v;
    const tol = Math.sqrt(3 / width) * Math.sqrt(f2);
    for (const [k, v] of c) { const e = cs.estimate(k) - v; queries++; signed += e; if (Math.abs(e) > tol) bad++; }
  }
  const bound = depth === 1 ? 1 / 3 : Math.exp(-depth / 18);
  return { name: `Count Sketch w=${width}, d=${depth}, ${kind}`, metric: 'P(|error| > sqrt(3/w) ||f||2)', measured: fmt(bad / queries), bound: fmt(bound), ok: bad / queries <= bound, meanSigned: signed / queries };
}

/** Space-Saving: largest error relative to N / k, and recall of the items above N / k. */
export function spaceSavingExperiment(kind: StreamKind, k: number, trials: number, merged = false): Result & { recall: number } {
  let worst = 0, found = 0, heavy = 0, ok = true;
  for (let t = 0; t < trials; t++) {
    const xs = stream(kind, 50000, 20000, t), c = counts(xs);
    let s = new SpaceSaving<number>(k);
    if (merged) {
      const b = new SpaceSaving<number>(k);
      xs.forEach((x, i) => (i % 2 ? s : b).add(x));
      s = s.merge(b);
    } else for (const x of xs) s.add(x);
    for (const h of s.top()) {
      const v = c.get(h.key) ?? 0;
      if (v > h.count || h.count - h.error > v) ok = false;
      worst = Math.max(worst, (h.count - v) / (xs.length / k));
    }
    for (const [key, v] of c) if (v > xs.length / k) { heavy++; if (s.estimate(key) >= v && s.top().some(h => h.key === key)) found++; }
  }
  return { name: `Space-Saving k=${k}, ${kind}${merged ? ', merged halves' : ''}`, metric: 'max overestimate / (N/k)', measured: fmt(worst), bound: 1, ok: ok && worst <= 1 && found === heavy, recall: heavy ? found / heavy : 1 };
}

/** KLL: share of single rank queries whose error exceeds 2.296 / k^0.9723 (DataSketches' 99 % fit), and the mean signed error. */
export function kllExperiment(kind: StreamKind, k: number, n: number, trials: number, merged = false): Result & { maxErr: number; meanSigned: number } {
  const eps = kllRankError(k);
  let bad = 0, queries = 0, maxErr = 0, signed = 0;
  for (let t = 0; t < trials; t++) {
    const xs = stream(kind, n, 1e6, t);
    let s = new KLLSketch(k, t);
    if (merged) {
      const parts = Array.from({ length: 4 }, (_, j) => new KLLSketch(k, 1000 * t + j));
      xs.forEach((x, i) => parts[Math.floor((4 * i) / n)]!.add(x));
      s = parts.reduce((a, b) => a.merge(b));
    } else for (const x of xs) s.add(x);
    const sorted = Float64Array.from(xs).sort();
    for (let q = 1; q < 20; q++) {
      const x = sorted[Math.floor((q * n) / 20)]!;
      const err = (s.rank(x) - exactRank(sorted, x)) / n;
      queries++; signed += err;
      maxErr = Math.max(maxErr, Math.abs(err));
      if (Math.abs(err) > eps) bad++;
    }
  }
  return { name: `KLL k=${k}, n=${n}, ${kind}${merged ? ', 4 merged' : ''}`, metric: 'P(rank error > 2.296/k^0.9723)', measured: fmt(bad / queries), bound: 0.01, ok: bad / queries <= 0.02, maxErr, meanSigned: signed / queries };
}

/** t-digest: largest rank error |F(quantile(q)) - q| at the given quantiles (there is no proven bound; `limit` is ours). */
export function tdigestExperiment(kind: StreamKind, compression: number, n: number, trials: number, qs: number[], limit: number, merged = false): Result {
  let worst = 0;
  for (let t = 0; t < trials; t++) {
    // Continuous values: integer stream plus a seeded fraction so ranks are unambiguous.
    const base = stream(kind, n, 1e6, t), xs = base.map((x, i) => x + ((i * 0.618034) % 1) * 1e-3);
    let d = new TDigest(compression);
    if (merged) {
      const parts = Array.from({ length: 8 }, () => new TDigest(compression));
      xs.forEach((x, i) => parts[i % 8]!.add(x));
      d = parts.reduce((a, b) => a.merge(b));
    } else for (const x of xs) d.add(x);
    const sorted = Float64Array.from(xs).sort();
    for (const q of qs) {
      const r = exactRank(sorted, d.quantile(q)) / n;
      worst = Math.max(worst, Math.abs(r - q));
    }
  }
  return { name: `t-digest delta=${compression}, ${kind}, q in {${qs.join(', ')}}${merged ? ', 8 merged' : ''}`, metric: 'max rank error', measured: fmt(worst), bound: limit, ok: worst <= limit };
}

/** MinHash: RMS error of the Jaccard estimate against sqrt(J (1 - J) / k). */
export function minhashExperiment(k: number, jaccard: number, trials: number, bbit = 0): Result {
  // |A| = |B| = 2000 with overlap chosen so that |A n B| / |A u B| = jaccard.
  const size = 2000, inter = Math.round((2 * size * jaccard) / (1 + jaccard)), J = inter / (2 * size - inter);
  let sq = 0;
  for (let t = 0; t < trials; t++) {
    const a = new MinHash(k, t), b = new MinHash(k, t);
    for (let i = 0; i < size; i++) { a.add(`${t}:${i}`); b.add(`${t}:${i + size - inter}`); }
    const e = bbit ? a.toBBit(bbit).jaccard(b.toBBit(bbit)) : a.jaccard(b);
    sq += (e - J) ** 2;
  }
  const rmse = Math.sqrt(sq / trials), sigma = Math.sqrt((J * (1 - J)) / k);
  // b bits lose information: the variance grows by about 1 / (1 - 2^-b)^2 (plus collisions).
  const allowed = bbit ? (1.25 * sigma) / (1 - 2 ** -bbit) : 1.15 * sigma;
  return { name: `${bbit ? `${bbit}-bit ` : ''}MinHash k=${k}, J=${fmt(J)}`, metric: 'RMS error', measured: fmt(rmse), bound: fmt(sigma), ok: rmse <= allowed };
}

/** Reservoir: chi-square statistic of the inclusion counts of 100 items (k = 10) over trials, 99 degrees of freedom. */
export function reservoirExperiment(trials: number, merged = false): Result {
  const n = 100, k = 10, hits = new Float64Array(n);
  for (let t = 0; t < trials; t++) {
    let r = new ReservoirSample<number>(k, t);
    if (merged) {
      const b = new ReservoirSample<number>(k, t + 1e6);
      for (let i = 0; i < n; i++) (i < 30 ? r : b).add(i);
      r = r.merge(b);
    } else for (let i = 0; i < n; i++) r.add(i);
    for (const x of r.sample()) hits[x]!++;
  }
  const expect = (trials * k) / n;
  let chi = 0;
  for (const h of hits) chi += (h - expect) ** 2 / expect;
  // The 99.9 % point of chi-square with 99 degrees of freedom is about 148.2.
  return { name: `Reservoir (Algorithm L) k=${k} of ${n}${merged ? ', merged 30 + 70' : ''}`, metric: 'chi-square, 99 dof', measured: fmt(chi), bound: 148.2, ok: chi <= 148.2 };
}

// Seeded synthetic streams for the tests and the verification tool.
import { Rng } from '../src/rng.js';

export type StreamKind = 'uniform' | 'zipf0.8' | 'zipf1.1' | 'zipf1.5' | 'sorted' | 'reversed' | 'repeated';

const zipfCdfs = new Map<string, Float64Array>();

/** CDF of Zipf(s) over 1..u, cached. */
function zipfCdf(u: number, s: number): Float64Array {
  const key = `${u}:${s}`;
  let c = zipfCdfs.get(key);
  if (!c) {
    c = new Float64Array(u);
    let acc = 0;
    for (let i = 0; i < u; i++) { acc += 1 / (i + 1) ** s; c[i] = acc; }
    for (let i = 0; i < u; i++) c[i]! /= acc;
    zipfCdfs.set(key, c);
  }
  return c;
}

/** A Zipf(s) draw from 1..u by binary search on the CDF. */
export function zipf(rng: Rng, u: number, s: number): number {
  const c = zipfCdf(u, s), x = rng.float();
  let a = 0, b = u - 1;
  while (a < b) { const m = (a + b) >> 1; if (c[m]! >= x) b = m; else a = m + 1; }
  return a + 1;
}

/** n integers from a universe of size u in the given order or distribution. */
export function stream(kind: StreamKind, n: number, u: number, seed: number): Float64Array {
  const rng = new Rng(seed), out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    switch (kind) {
      case 'uniform': out[i] = rng.below(u); break;
      case 'zipf0.8': out[i] = zipf(rng, u, 0.8); break;
      case 'zipf1.1': out[i] = zipf(rng, u, 1.1); break;
      case 'zipf1.5': out[i] = zipf(rng, u, 1.5); break;
      case 'sorted': out[i] = Math.floor((i * u) / n); break;
      case 'reversed': out[i] = Math.floor(((n - 1 - i) * u) / n); break;
      case 'repeated': out[i] = rng.below(8) * 1000; break;
    }
  }
  return out;
}

/** Exact counts of a stream. */
export function counts(xs: ArrayLike<number>): Map<number, number> {
  const m = new Map<number, number>();
  for (let i = 0; i < xs.length; i++) m.set(xs[i]!, (m.get(xs[i]!) ?? 0) + 1);
  return m;
}

/** Number of items <= x in a sorted array. */
export function exactRank(sorted: Float64Array, x: number): number {
  let a = 0, b = sorted.length;
  while (a < b) { const m = (a + b) >> 1; if (sorted[m]! <= x) a = m + 1; else b = m; }
  return a;
}

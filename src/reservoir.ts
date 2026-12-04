// Reservoir sampling with Li's Algorithm L (1994): a uniform sample of k items from a stream of
// unknown length, drawing O(k (1 + log(N / k))) random numbers instead of one per item.

import { exp, expm1, ln, log1p } from './detmath.js';
import { check, Kind, Reader, Writer } from './format.js';
import { Rng } from './rng.js';

/** A uniform random sample without replacement of up to k stream items. */
export class ReservoirSample<T extends string | number = string | number> {
  readonly k: number;
  private items: T[] = [];
  private readonly rng: Rng;
  private seen = 0;
  /** Index (0-based) of the next stream item that enters the reservoir. */
  private next = 0;
  private w = 0;

  constructor(k: number, seed = 0) {
    if (!Number.isInteger(k) || k < 1 || k > 2 ** 24) throw new RangeError('k must be from 1 to 2^24');
    this.k = k;
    this.rng = new Rng(seed);
  }

  /** Items seen so far. */
  get count(): number { return this.seen; }

  /** The current sample (a copy). */
  sample(): T[] { return this.items.slice(); }

  private u(): number { return 1 - this.rng.float(); } // in (0, 1]

  /** U^(1/k): the largest of k uniforms, the factor by which W shrinks at each replacement. */
  private maxOfK(): number { return exp(ln(this.u()) / this.k); }

  /**
   * W for a sample of k out of n items: the k-th smallest of n uniform keys, drawn as k successive
   * order statistics (the minimum of m uniforms on [x, 1] is x + (1 - x)(1 - V^(1/m))).
   */
  private kthOfN(n: number): number {
    let x = 0;
    for (let j = 0; j < this.k; j++) x += (1 - x) * -expm1(ln(this.u()) / (n - j));
    return x;
  }

  /** Skips a Geometric(W) number of items: floor(ln u / ln(1 - W)). */
  private skip(): void {
    const g = Math.floor(ln(this.u()) / log1p(-this.w));
    this.next += (Number.isFinite(g) ? g : 2 ** 52) + 1;
  }

  add(item: T): this {
    const i = this.seen++;
    if (i < this.k) {
      this.items.push(item);
      if (i === this.k - 1) { this.w = this.maxOfK(); this.next = i; this.skip(); }
      return this;
    }
    if (i === this.next) {
      this.items[this.rng.below(this.k)] = item;
      this.w *= this.maxOfK();
      this.skip();
    }
    return this;
  }

  /**
   * Merges another sample into this one, giving a uniform sample of the combined stream: the
   * number taken from each side follows the hypergeometric law of min(k, N) draws without
   * replacement from (count A, count B), drawn one item at a time. Algorithm L's threshold W is
   * then redrawn for the combined count, so later items enter at the right rate.
   */
  merge(o: ReservoirSample<T>): this {
    if (o.k !== this.k) throw new RangeError('can only merge samples with equal k');
    const a = this.items.slice(), b = o.items.slice(), out: T[] = [];
    let na = this.seen, nb = o.seen;
    const take = Math.min(this.k, na + nb);
    for (let t = 0; t < take; t++) {
      const fromA = this.rng.below(na + nb) < na;
      const src = fromA ? a : b;
      const j = this.rng.below(src.length);
      out.push(src[j]!);
      src[j] = src[src.length - 1]!; src.pop();
      if (fromA) na--; else nb--;
    }
    this.items = out;
    this.seen += o.seen;
    if (out.length === this.k) { this.w = this.kthOfN(this.seen); this.next = this.seen - 1; this.skip(); }
    return this;
  }

  /**
   * Body: u32 k, f64 seen, f64 next, f64 w, 4 x u32 generator state, varint size, then per item
   * u8 type (0 string, 1 number) and the value (varint-length UTF-8, or f64).
   */
  serialize(): Uint8Array {
    const w = new Writer(Kind.Reservoir).u32(this.k).f64(this.seen).f64(this.next).f64(this.w);
    for (const s of this.rng.state()) w.u32(s);
    w.varint(this.items.length);
    for (const it of this.items) { if (typeof it === 'string') w.u8(0).str(it); else w.u8(1).f64(it); }
    return w.done();
  }

  static deserialize(bytes: Uint8Array): ReservoirSample {
    const r = new Reader(bytes, Kind.Reservoir, 'reservoir sample');
    const k = r.u32(), seen = r.f64(), next = r.f64(), w = r.f64();
    check(k >= 1 && k <= 2 ** 24, 'k out of range');
    check(Number.isSafeInteger(seen) && seen >= 0 && Number.isSafeInteger(next) && next >= 0, 'bad counters');
    check(seen < k ? next === 0 && w === 0 : next >= seen && w > 0 && w <= 1, 'bad sampling state');
    const st = [r.u32(), r.u32(), r.u32(), r.u32()];
    const n = r.count(2, 'item');
    check(n === Math.min(k, seen), 'sample size does not match the count');
    const s = new ReservoirSample(k);
    for (let i = 0; i < n; i++) {
      const t = r.u8();
      check(t <= 1, 'unknown item type');
      s.items.push(t === 0 ? r.str() : r.f64());
    }
    s.seen = seen; s.next = next; s.w = w;
    s.rng.setState(st);
    r.end();
    return s;
  }
}

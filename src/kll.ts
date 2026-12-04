// KLL quantile sketch (Karnin, Lang and Liberty 2016) with lazy compaction: a stack of
// compactors whose capacities shrink geometrically (factor 2/3) below the top one.

import { check, Kind, Reader, Writer } from './format.js';
import { Rng } from './rng.js';

/**
 * Normalised rank error that a single rank query stays within with about 99 % probability:
 * 2.296 / k^0.9723, the fit DataSketches publishes for this design. test/kll.test.ts and
 * tools/verify.ts check it empirically for this implementation.
 */
export function kllRankError(k: number): number { return 2.296 / k ** 0.9723; }

const MIN_WIDTH = 8;

/**
 * Quantiles of a stream of numbers with additive rank error: rank(x) is estimated within
 * epsilon N, epsilon about 1.33 % for k = 200, using O(k) items. Mergeable: merging sketches
 * of two streams gives the same guarantee for the combined stream.
 */
export class KLLSketch {
  readonly k: number;
  /** levels[h] holds items of weight 2^h. */
  private levels: number[][] = [[]];
  private readonly rng: Rng;
  private n = 0;
  private lo = Infinity;
  private hi = -Infinity;
  /** Items retained, and the total capacity for the current number of levels. */
  private size = 0;
  private capTotal = 0;

  constructor(k = 200, seed = 0) {
    if (!Number.isInteger(k) || k < MIN_WIDTH || k > 65535) throw new RangeError('k must be from 8 to 65535');
    this.k = k;
    this.rng = new Rng(seed);
    this.capTotal = this.totalCapacity();
  }

  get count(): number { return this.n; }
  get min(): number { return this.lo; }
  get max(): number { return this.hi; }
  get numLevels(): number { return this.levels.length; }

  /** Capacity of level h: max(8, ceil(k (2/3)^depth)), depth counted down from the top level. */
  capacity(h: number): number {
    let c = this.k;
    for (let d = this.levels.length - 1 - h; d > 0; d--) c = (c * 2) / 3;
    return Math.max(MIN_WIDTH, Math.ceil(c));
  }

  /** The items held at each level (copies). */
  levelItems(): number[][] { return this.levels.map(l => l.slice()); }

  /** Number of items retained. */
  get retained(): number { return this.size; }

  add(x: number): this {
    if (Number.isNaN(x)) throw new RangeError('NaN cannot be ranked');
    this.levels[0]!.push(x);
    this.n++; this.size++;
    if (x < this.lo) this.lo = x;
    if (x > this.hi) this.hi = x;
    this.compress();
    return this;
  }

  private totalCapacity(): number {
    let t = 0;
    for (let h = 0; h < this.levels.length; h++) t += this.capacity(h);
    return t;
  }

  /** Compacts the lowest full level until the sketch fits its total capacity. */
  private compress(): void {
    while (this.size > this.capTotal) {
      let h = 0;
      while (this.levels[h]!.length < this.capacity(h)) h++;
      this.compact(h);
    }
  }

  /**
   * Sorts level h and promotes every other item (starting at a random parity) to level h + 1. An
   * odd item out stays behind, so the total weight is preserved exactly.
   */
  private compact(h: number): void {
    if (h + 1 === this.levels.length) { this.levels.push([]); this.capTotal = this.totalCapacity(); }
    const items = this.levels[h]!.sort((a, b) => a - b);
    const keep = items.length % 2 === 1 ? [items.pop()!] : [];
    const offset = this.rng.bit();
    const up = this.levels[h + 1]!;
    for (let i = offset; i < items.length; i += 2) up.push(items[i]!);
    this.size -= items.length / 2;
    this.levels[h] = keep;
  }

  /** Estimated number of items <= x. */
  rank(x: number): number {
    let r = 0;
    this.levels.forEach((l, h) => { let c = 0; for (const v of l) if (v <= x) c++; r += c * 2 ** h; });
    return r;
  }

  /** Estimated fraction of items <= x. */
  cdf(x: number): number { return this.n === 0 ? NaN : this.rank(x) / this.n; }

  /** Sorted retained items with their cumulative weights. */
  private sorted(): { v: Float64Array; c: Float64Array } {
    const items: [number, number][] = [];
    this.levels.forEach((l, h) => { for (const v of l) items.push([v, 2 ** h]); });
    items.sort((a, b) => a[0] - b[0]);
    const v = new Float64Array(items.length), c = new Float64Array(items.length);
    let acc = 0;
    items.forEach(([x, w], i) => { acc += w; v[i] = x; c[i] = acc; });
    return { v, c };
  }

  /** The smallest retained item whose estimated rank reaches q N (q in [0, 1]). */
  quantile(q: number): number {
    if (!(q >= 0 && q <= 1)) throw new RangeError('q must be in [0, 1]');
    if (this.n === 0) return NaN;
    if (q === 0) return this.lo;
    if (q === 1) return this.hi;
    const { v, c } = this.sorted(), t = q * this.n;
    let a = 0, b = v.length - 1;
    while (a < b) { const mid = (a + b) >> 1; if (c[mid]! >= t) b = mid; else a = mid + 1; }
    return v[a]!;
  }

  /** Merges another sketch with the same k; the rank guarantee holds for the combined stream. */
  merge(o: KLLSketch): this {
    if (o.k !== this.k) throw new RangeError('can only merge KLL sketches with equal k');
    // Copy first: merging a sketch into itself must not iterate a level while appending to it.
    const incoming = o.levels.map(l => l.slice());
    while (this.levels.length < incoming.length) this.levels.push([]);
    this.capTotal = this.totalCapacity();
    incoming.forEach((l, h) => { for (const v of l) this.levels[h]!.push(v); });
    this.size += o.size;
    this.n += o.n;
    this.lo = Math.min(this.lo, o.lo); this.hi = Math.max(this.hi, o.hi);
    this.compress();
    return this;
  }

  get memoryBytes(): number { return 8 * this.retained; }

  /**
   * Body: u16 k, f64 n, f64 min, f64 max, 4 x u32 coin-generator state, u8 levels, then per
   * level a varint item count followed by the items as f64.
   */
  serialize(): Uint8Array {
    const w = new Writer(Kind.KLL).u16(this.k).f64(this.n).f64(this.lo).f64(this.hi);
    for (const s of this.rng.state()) w.u32(s);
    w.u8(this.levels.length);
    for (const l of this.levels) { w.varint(l.length); for (const v of l) w.f64(v); }
    return w.done();
  }

  static deserialize(bytes: Uint8Array): KLLSketch {
    const r = new Reader(bytes, Kind.KLL, 'KLL sketch');
    const k = r.u16(), n = r.f64(), lo = r.f64(), hi = r.f64();
    check(k >= MIN_WIDTH, 'k out of range');
    check(Number.isSafeInteger(n) && n >= 0, 'bad count');
    const st = [r.u32(), r.u32(), r.u32(), r.u32()];
    const L = r.u8();
    check(L >= 1 && L <= 60, 'bad level count');
    const s = new KLLSketch(k);
    s.levels = [];
    let weight = 0;
    for (let h = 0; h < L; h++) {
      const c = r.count(8, 'item');
      const l: number[] = [];
      for (let i = 0; i < c; i++) { const v = r.f64(); check(!Number.isNaN(v) && v >= lo && v <= hi, 'item outside [min, max]'); l.push(v); }
      s.levels.push(l);
      weight += c * 2 ** h;
    }
    check(weight === n, 'level weights do not add up to the count');
    check(n === 0 ? lo === Infinity && hi === -Infinity : lo <= hi, 'bad min or max');
    s.n = n; s.lo = lo; s.hi = hi;
    s.size = s.levels.reduce((a, l) => a + l.length, 0);
    s.capTotal = s.totalCapacity();
    s.rng.setState(st);
    r.end();
    return s;
  }
}

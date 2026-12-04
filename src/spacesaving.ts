// Space-Saving (Metwally, Agrawal and El Abbadi 2005): the k most frequent items of a stream with
// k counters, kept in a binary min-heap keyed by count.

import { check, Kind, Reader, Writer } from './format.js';

/** An item that Space-Saving monitors. */
export interface HeavyHitter<K> {
  key: K;
  /** Upper bound on the true count. */
  count: number;
  /** count - error is a lower bound on the true count. */
  error: number;
}

/**
 * Space-Saving with k counters. For every monitored item, true count <= count <= true count +
 * error, and error <= N / k (N = total weight). Every item whose true count exceeds N / k is
 * monitored. Keys are strings or numbers, compared with SameValueZero.
 */
export class SpaceSaving<K extends string | number = string | number> {
  readonly k: number;
  private keys: K[] = [];
  private counts: number[] = [];
  private errors: number[] = [];
  private readonly where = new Map<K, number>();
  /** Total weight offered. */
  total = 0;

  constructor(k: number) {
    if (!Number.isInteger(k) || k < 1 || k > 2 ** 24) throw new RangeError('k must be from 1 to 2^24');
    this.k = k;
  }

  get size(): number { return this.keys.length; }

  private swap(i: number, j: number): void {
    const k = this.keys, c = this.counts, e = this.errors;
    [k[i], k[j]] = [k[j]!, k[i]!]; [c[i], c[j]] = [c[j]!, c[i]!]; [e[i], e[j]] = [e[j]!, e[i]!];
    this.where.set(k[i]!, i); this.where.set(k[j]!, j);
  }

  private down(i: number): void {
    const c = this.counts, n = c.length;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < n && c[l]! < c[m]!) m = l;
      if (r < n && c[r]! < c[m]!) m = r;
      if (m === i) return;
      this.swap(i, m); i = m;
    }
  }

  private up(i: number): void {
    const c = this.counts;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (c[p]! <= c[i]!) return;
      this.swap(i, p); i = p;
    }
  }

  /** Offers an item with a positive weight (default 1). */
  add(key: K, weight = 1): this {
    if (!(weight > 0) || !Number.isFinite(weight)) throw new RangeError('weights must be finite and positive');
    this.total += weight;
    const at = this.where.get(key);
    if (at !== undefined) { this.counts[at]! += weight; this.down(at); return this; }
    if (this.keys.length < this.k) {
      this.keys.push(key); this.counts.push(weight); this.errors.push(0);
      this.where.set(key, this.keys.length - 1);
      this.up(this.keys.length - 1);
      return this;
    }
    // Replace the minimum: the newcomer inherits its count as error.
    const min = this.counts[0]!;
    this.where.delete(this.keys[0]!);
    this.keys[0] = key; this.counts[0] = min + weight; this.errors[0] = min;
    this.where.set(key, 0);
    this.down(0);
    return this;
  }

  /** The smallest monitored count once all k counters are used (0 before): an upper bound for unmonitored items. */
  get minCount(): number { return this.keys.length < this.k ? 0 : this.counts[0]!; }

  /** Upper bound on the count of a key. */
  estimate(key: K): number {
    const at = this.where.get(key);
    return at === undefined ? this.minCount : this.counts[at]!;
  }

  /** The monitored items, by decreasing count. */
  top(n = this.k): HeavyHitter<K>[] {
    return this.keys.map((key, i) => ({ key, count: this.counts[i]!, error: this.errors[i]! }))
      .sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).slice(0, n);
  }

  /**
   * Items that may exceed phi N: a superset of the true phi-heavy hitters when phi >= 1/k.
   * With `guaranteed`, only items whose lower bound count - error exceeds phi N.
   */
  heavyHitters(phi: number, guaranteed = false): HeavyHitter<K>[] {
    const t = phi * this.total;
    return this.top().filter(h => (guaranteed ? h.count - h.error : h.count) > t);
  }

  /**
   * Merges another summary (Agarwal et al. 2012 / Cafaro et al. 2016): an item absent from a full
   * summary is charged that summary's minimum count, then the k largest are kept. The bounds still
   * hold with N the combined weight.
   */
  merge(o: SpaceSaving<K>): this {
    if (o.k !== this.k) throw new RangeError('can only merge summaries with equal k');
    const ma = this.minCount, mb = o.minCount;
    const all = new Map<K, [number, number]>();
    this.keys.forEach((key, i) => all.set(key, [this.counts[i]! + mb, this.errors[i]! + mb]));
    o.keys.forEach((key, i) => {
      const a = all.get(key);
      if (a) all.set(key, [a[0] - mb + o.counts[i]!, a[1] - mb + o.errors[i]!]);
      else all.set(key, [ma + o.counts[i]!, ma + o.errors[i]!]);
    });
    const kept = [...all].sort((x, y) => y[1][0] - x[1][0]).slice(0, this.k);
    this.keys = []; this.counts = []; this.errors = []; this.where.clear();
    for (const [key, [c, e]] of kept) {
      this.keys.push(key); this.counts.push(c); this.errors.push(e);
      this.where.set(key, this.keys.length - 1); this.up(this.keys.length - 1);
    }
    this.total += o.total;
    return this;
  }

  /**
   * Body: u32 k, f64 total, varint size, then per item: u8 type (0 string, 1 number), the key
   * (varint-length UTF-8, or f64), f64 count, f64 error.
   */
  serialize(): Uint8Array {
    const w = new Writer(Kind.SpaceSaving).u32(this.k).f64(this.total).varint(this.keys.length);
    this.keys.forEach((key, i) => {
      if (typeof key === 'string') w.u8(0).str(key); else w.u8(1).f64(key);
      w.f64(this.counts[i]!).f64(this.errors[i]!);
    });
    return w.done();
  }

  static deserialize(bytes: Uint8Array): SpaceSaving {
    const r = new Reader(bytes, Kind.SpaceSaving, 'Space-Saving summary');
    const k = r.u32(), total = r.finite('total');
    check(k >= 1 && k <= 2 ** 24, 'k out of range');
    const n = r.count(18, 'item');
    check(n <= k, 'more items than counters');
    const s = new SpaceSaving(k);
    for (let i = 0; i < n; i++) {
      const t = r.u8();
      check(t <= 1, 'unknown key type');
      const key = t === 0 ? r.str() : r.f64();
      const c = r.finite('count'), e = r.finite('error');
      check(c > 0 && e >= 0 && e <= c, 'inconsistent count');
      check(!s.where.has(key), 'duplicate key');
      s.keys.push(key); s.counts.push(c); s.errors.push(e);
      s.where.set(key, i); s.up(i);
    }
    s.total = total;
    r.end();
    return s;
  }
}

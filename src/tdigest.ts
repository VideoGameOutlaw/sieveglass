// t-digest, merging variant (Dunning and Ertl 2019) with the k1 scale function
// k(q) = delta / (2 pi) asin(2q - 1): small centroids near the tails, large ones in the middle.

import { check, Kind, Reader, Writer } from './format.js';

/**
 * Quantile estimation with accuracy relative to q (1 - q): very precise tails. There is no hard
 * worst-case bound. Every centroid spans at most one unit of k, and k covers delta / 2 units in
 * all, so the digest keeps on the order of delta / 2 to delta centroids; the error tests report
 * measured rank errors.
 */
export class TDigest {
  readonly compression: number;
  private means: number[] = [];
  private weights: number[] = [];
  private buf: number[] = [];
  private bufW: number[] = [];
  private total = 0;
  private lo = Infinity;
  private hi = -Infinity;

  constructor(compression = 100) {
    if (!(compression >= 10 && compression <= 10000)) throw new RangeError('compression must be from 10 to 10000');
    this.compression = compression;
  }

  /** Total weight added. */
  get count(): number { return this.total + this.bufW.reduce((a, b) => a + b, 0); }
  get min(): number { this.flush(); return this.lo; }
  get max(): number { this.flush(); return this.hi; }

  /** Adds a finite value with a positive weight (default 1). */
  add(x: number, w = 1): this {
    if (!Number.isFinite(x)) throw new RangeError('values must be finite');
    if (!(w > 0) || !Number.isFinite(w)) throw new RangeError('weights must be finite and positive');
    this.buf.push(x); this.bufW.push(w);
    if (this.buf.length >= 5 * this.compression) this.flush();
    return this;
  }

  private k(q: number): number { return (this.compression / (2 * Math.PI)) * Math.asin(2 * q - 1); }
  private kInv(k: number): number { return (Math.sin(Math.min(Math.PI / 2, (2 * Math.PI * k) / this.compression)) + 1) / 2; }

  /** Sorts the buffer into the centroids and re-merges them under the scale function. */
  flush(): void {
    if (this.buf.length === 0) return;
    const n = this.means.length + this.buf.length;
    const order = new Array<number>(n), m = new Float64Array(n), w = new Float64Array(n);
    for (let i = 0; i < this.means.length; i++) { m[i] = this.means[i]!; w[i] = this.weights[i]!; }
    for (let i = 0; i < this.buf.length; i++) {
      const j = this.means.length + i;
      m[j] = this.buf[i]!; w[j] = this.bufW[i]!;
      if (m[j]! < this.lo) this.lo = m[j]!;
      if (m[j]! > this.hi) this.hi = m[j]!;
    }
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => m[a]! - m[b]! || a - b);
    let total = 0;
    for (let i = 0; i < n; i++) total += w[i]!;
    const outM: number[] = [], outW: number[] = [];
    let curM = m[order[0]!]!, curW = w[order[0]!]!, before = 0;
    let limit = total * this.kInv(this.k(0) + 1);
    for (let t = 1; t < n; t++) {
      const i = order[t]!;
      if (before + curW + w[i]! <= limit) {
        curW += w[i]!;
        curM += ((m[i]! - curM) * w[i]!) / curW;
      } else {
        outM.push(curM); outW.push(curW);
        before += curW;
        limit = total * this.kInv(this.k(before / total) + 1);
        curM = m[i]!; curW = w[i]!;
      }
    }
    outM.push(curM); outW.push(curW);
    this.means = outM; this.weights = outW; this.total = total;
    this.buf = []; this.bufW = [];
  }

  /** The centroids as (mean, weight) pairs in increasing order of mean. */
  centroids(): { mean: number; weight: number }[] {
    this.flush();
    return this.means.map((mean, i) => ({ mean, weight: this.weights[i]! }));
  }

  /** The value at quantile q in [0, 1], interpolating between centroid centres. */
  quantile(q: number): number {
    if (!(q >= 0 && q <= 1)) throw new RangeError('q must be in [0, 1]');
    this.flush();
    const n = this.means.length, m = this.means, w = this.weights, N = this.total;
    if (n === 0) return NaN;
    if (n === 1) return m[0]!;
    const t = q * N;
    if (t <= w[0]! / 2) return w[0]! === 1 ? this.lo : this.lo + ((m[0]! - this.lo) * t) / (w[0]! / 2);
    if (t >= N - w[n - 1]! / 2) {
      const r = N - t;
      return w[n - 1]! === 1 ? this.hi : this.hi - ((this.hi - m[n - 1]!) * r) / (w[n - 1]! / 2);
    }
    let left = w[0]! / 2;
    for (let i = 0; i < n - 1; i++) {
      const right = left + (w[i]! + w[i + 1]!) / 2;
      if (t <= right) {
        // A singleton is an exact point: do not smear it.
        if (w[i]! === 1 && t - left < 0.5) return m[i]!;
        if (w[i + 1]! === 1 && right - t <= 0.5) return m[i + 1]!;
        return m[i]! + ((m[i + 1]! - m[i]!) * (t - left)) / (right - left);
      }
      left = right;
    }
    return m[n - 1]!;
  }

  /** Estimated fraction of the weight at or below x. */
  cdf(x: number): number {
    this.flush();
    const n = this.means.length, m = this.means, w = this.weights, N = this.total;
    if (n === 0) return NaN;
    if (x < this.lo) return 0;
    if (x >= this.hi) return 1;
    if (n === 1) return (x - this.lo) / (this.hi - this.lo);
    if (x < m[0]!) return ((x - this.lo) / (m[0]! - this.lo)) * (w[0]! / 2) / N;
    if (x >= m[n - 1]!) return 1 - ((this.hi - x) / (this.hi - m[n - 1]!)) * (w[n - 1]! / 2) / N;
    let left = w[0]! / 2;
    for (let i = 0; i < n - 1; i++) {
      const right = left + (w[i]! + w[i + 1]!) / 2;
      if (x < m[i + 1]!) {
        const span = m[i + 1]! - m[i]!;
        return (span === 0 ? right : left + ((x - m[i]!) / span) * (right - left)) / N;
      }
      left = right;
    }
    return 1;
  }

  /** Adds the other digest's centroids as weighted points and re-merges. */
  merge(o: TDigest): this {
    o.flush();
    for (let i = 0; i < o.means.length; i++) { this.buf.push(o.means[i]!); this.bufW.push(o.weights[i]!); }
    if (o.means.length) { this.lo = Math.min(this.lo, o.lo); this.hi = Math.max(this.hi, o.hi); }
    this.flush();
    return this;
  }

  get memoryBytes(): number { this.flush(); return 16 * this.means.length; }

  /** Body: f64 compression, f64 min, f64 max, varint centroids, then per centroid f64 mean, f64 weight (increasing means). */
  serialize(): Uint8Array {
    this.flush();
    const w = new Writer(Kind.TDigest).f64(this.compression).f64(this.lo).f64(this.hi).varint(this.means.length);
    for (let i = 0; i < this.means.length; i++) w.f64(this.means[i]!).f64(this.weights[i]!);
    return w.done();
  }

  static deserialize(bytes: Uint8Array): TDigest {
    const r = new Reader(bytes, Kind.TDigest, 't-digest');
    const c = r.finite('compression');
    check(c >= 10 && c <= 10000, 'compression out of range');
    const lo = r.f64(), hi = r.f64(), n = r.count(16, 'centroid');
    const t = new TDigest(c);
    let total = 0, prev = -Infinity;
    for (let i = 0; i < n; i++) {
      const m = r.finite('mean'), w = r.finite('weight');
      check(w > 0 && m >= prev, 'centroids must have positive weight and increasing means');
      t.means.push(m); t.weights.push(w); total += w; prev = m;
    }
    check(n === 0 ? lo === Infinity && hi === -Infinity : lo <= t.means[0]! && hi >= prev && Number.isFinite(lo) && Number.isFinite(hi), 'bad min or max');
    t.total = total; t.lo = lo; t.hi = hi;
    r.end();
    return t;
  }
}

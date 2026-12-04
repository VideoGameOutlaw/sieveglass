// HyperLogLog with the HLL++ improvements (Heule, Nunkesser and Hall 2013): a 64-bit hash, a
// sparse representation at precision 25 for small cardinalities, and empirical bias correction.
// The default estimator is Ertl's improved estimator (2017), which needs no bias table.

import { check, Kind, Reader, Writer } from './format.js';
import { clz64, H, hashKey, type Key, seedLimbs } from './hash.js';
import { BIAS_TABLE } from './hll-bias.js';

/** Precision of the sparse representation. */
export const SPARSE_P = 25;
const SPARSE_Q = 64 - SPARSE_P;

/** Options for a HyperLogLog sketch. */
export interface HyperLogLogOptions {
  /** log2 of the number of registers, 4 to 18 (default 14: 16384 registers, 0.81 % error). */
  precision?: number;
  /** Hash seed (default 0). Only sketches with equal seeds can be merged. */
  seed?: number | bigint;
  /** Start in the sparse representation (default true). */
  sparse?: boolean;
}

/** HLL++ linear-counting thresholds from Heule et al. (2013), Table 1 / their appendix, for p = 4..18. */
const THRESHOLD = [10, 20, 40, 80, 220, 400, 900, 1800, 3100, 6500, 11500, 20000, 50000, 120000, 350000];

/** Leading-zero rank of the 64-bit hash after its top `p` bits are removed, capped at 65 - p. */
export function rank(hi: number, lo: number, p: number): number {
  const wh = ((hi << p) | (lo >>> (32 - p))) >>> 0, wl = (lo << p) >>> 0;
  return Math.min(clz64(wh, wl) + 1, 65 - p);
}

/**
 * Cardinality estimation in 2^p registers of six bits. The relative standard error is about
 * 1.04 / sqrt(2^p) at every cardinality; below about 2^p / 4 distinct items the sparse
 * representation is nearly exact (linear counting over 2^25 buckets).
 */
export class HyperLogLog {
  readonly precision: number;
  readonly m: number;
  private readonly seedHi: number;
  private readonly seedLo: number;
  /** Dense registers, or null while sparse. */
  private dense: Uint8Array | null = null;
  /** Sparse entries `(index25 << 6) | rank25`, sorted and unique by index, plus an unsorted buffer. */
  private sparseList: Uint32Array = new Uint32Array(0);
  private buffer: number[] = [];

  constructor(options: HyperLogLogOptions = {}) {
    const p = options.precision ?? 14;
    if (!Number.isInteger(p) || p < 4 || p > 18) throw new RangeError('precision must be an integer from 4 to 18');
    this.precision = p;
    this.m = 1 << p;
    [this.seedHi, this.seedLo] = seedLimbs(options.seed ?? 0);
    if (options.sparse === false) this.dense = new Uint8Array(this.m);
  }

  /** The seed as a bigint. */
  get seed(): bigint { return (BigInt(this.seedHi) << 32n) | BigInt(this.seedLo); }

  /** True while the sketch uses the sparse representation. */
  get isSparse(): boolean { return this.dense === null; }

  /** Adds a key. */
  add(key: Key): this {
    hashKey(key, this.seedHi, this.seedLo);
    return this.addHash(H.hi, H.lo);
  }

  /** Adds a precomputed 64-bit hash `hi:lo`. */
  addHash(hi: number, lo: number): this {
    const d = this.dense;
    if (d !== null) {
      const i = hi >>> (32 - this.precision), r = rank(hi, lo, this.precision);
      if (r > d[i]!) d[i] = r;
      return this;
    }
    this.buffer.push(((hi >>> (32 - SPARSE_P)) * 64 + rank(hi, lo, SPARSE_P)) >>> 0);
    if (this.buffer.length >= 1024) this.flush();
    return this;
  }

  /** Merges the unsorted buffer into the sorted sparse list; converts to dense when it grows too big. */
  private flush(): void {
    if (this.dense !== null || this.buffer.length === 0) return;
    this.sparseList = mergeSparse(this.sparseList, Uint32Array.from(this.buffer).sort());
    this.buffer = [];
    if (this.sparseList.length > this.m / 4) this.toDense();
  }

  /** Converts to the dense representation; the registers equal those of a sketch that was always dense. */
  toDense(): void {
    if (this.dense !== null) return;
    const list = this.buffer.length ? mergeSparse(this.sparseList, Uint32Array.from(this.buffer).sort()) : this.sparseList;
    const d = new Uint8Array(this.m), p = this.precision, extra = SPARSE_P - p;
    for (const e of list) {
      const idx25 = e >>> 6, r25 = e & 63;
      const i = idx25 >>> extra, low = extra === 0 ? 0 : idx25 & ((1 << extra) - 1);
      const r = low !== 0 ? Math.clz32(low) - (32 - extra) + 1 : r25 + extra;
      if (r > d[i]!) d[i] = r;
    }
    this.dense = d;
    this.sparseList = new Uint32Array(0);
    this.buffer = [];
  }

  /** A copy of the 2^p registers (computed from the sparse entries while sparse). */
  registers(): Uint8Array {
    if (this.dense !== null) return this.dense.slice();
    const copy = this.clone();
    copy.toDense();
    return copy.dense!;
  }

  /** Number of sparse entries (0 once dense). */
  get sparseSize(): number { this.flush(); return this.dense === null ? this.sparseList.length : 0; }

  /** Ertl's improved estimator (default); in sparse mode, linear counting over 2^25 buckets. */
  estimate(): number {
    this.flush();
    if (this.dense === null) return linearCounting(2 ** SPARSE_P, 2 ** SPARSE_P - this.sparseList.length);
    const q = 64 - this.precision, m = this.m;
    const c = new Float64Array(q + 2);
    for (const r of this.dense) c[r]!++;
    let z = m * tau(1 - c[q + 1]! / m);
    for (let k = q; k >= 1; k--) z = 0.5 * (z + c[k]!);
    z += m * sigma(c[0]! / m);
    return (m * m) / (2 * Math.LN2 * z);
  }

  /** The original HyperLogLog estimate without any correction (for comparison). */
  estimateRaw(): number {
    const d = this.registers();
    let sum = 0;
    for (const r of d) sum += 2 ** -r;
    return (alpha(this.m) * this.m * this.m) / sum;
  }

  /** The HLL++ estimate: bias-corrected raw estimate below 5m, linear counting below the threshold. */
  estimateHllpp(): number {
    this.flush();
    if (this.dense === null) return linearCounting(2 ** SPARSE_P, 2 ** SPARSE_P - this.sparseList.length);
    const m = this.m, raw = this.estimateRaw();
    const corrected = raw <= 5 * m ? raw - bias(this.precision, raw) : raw;
    let zeros = 0;
    for (const r of this.dense) if (r === 0) zeros++;
    if (zeros > 0) {
      const lc = linearCounting(m, zeros);
      if (lc <= THRESHOLD[this.precision - 4]!) return lc;
    }
    return corrected;
  }

  /** Merges another sketch with the same precision and seed into this one (register-wise maximum). */
  merge(other: HyperLogLog): this {
    if (other.precision !== this.precision || other.seedHi !== this.seedHi || other.seedLo !== this.seedLo)
      throw new RangeError('can only merge HyperLogLog sketches with equal precision and seed');
    other.flush();
    if (this.dense === null && other.dense === null) {
      for (const e of other.sparseList) this.buffer.push(e);
      this.flush();
      return this;
    }
    this.toDense();
    const d = this.dense!, o = other.registers();
    for (let i = 0; i < d.length; i++) if (o[i]! > d[i]!) d[i] = o[i]!;
    return this;
  }

  /** An independent copy. */
  clone(): HyperLogLog {
    this.flush();
    const c = new HyperLogLog({ precision: this.precision, seed: this.seed });
    c.dense = this.dense?.slice() ?? null;
    c.sparseList = this.sparseList.slice();
    return c;
  }

  /** Bytes of the sketch's arrays in memory. */
  get memoryBytes(): number { this.flush(); return this.dense !== null ? this.m : 4 * this.sparseList.length; }

  /**
   * Binary form, after the header: u8 precision, u32 seed high, u32 seed low, u8 mode.
   * Mode 0 (sparse): varint count, then count varints, each the difference between consecutive
   * entries `(index25 << 6) | rank25` in increasing order (the first relative to 0).
   * Mode 1 (dense): 2^p registers of 6 bits, packed least significant bit first.
   */
  serialize(): Uint8Array {
    this.flush();
    const w = new Writer(Kind.HyperLogLog).u8(this.precision).u32(this.seedHi).u32(this.seedLo);
    if (this.dense === null) {
      w.u8(0).varint(this.sparseList.length);
      let prev = 0;
      for (const e of this.sparseList) { w.varint(e - prev); prev = e; }
    } else {
      w.u8(1);
      const out = new Uint8Array(Math.ceil((6 * this.m) / 8));
      for (let i = 0; i < this.m; i++) {
        const bit = 6 * i, v = this.dense[i]! << (bit & 7), j = bit >>> 3;
        out[j]! |= v & 0xff;
        if (v > 0xff) out[j + 1]! |= v >>> 8;
      }
      w.bytes(out);
    }
    return w.done();
  }

  /** Reads `serialize()` output; throws SieveglassFormatError on any malformed input. */
  static deserialize(bytes: Uint8Array): HyperLogLog {
    const r = new Reader(bytes, Kind.HyperLogLog, 'HyperLogLog');
    const p = r.u8();
    check(p >= 4 && p <= 18, 'precision out of range');
    const sh = r.u32(), sl = r.u32(), mode = r.u8();
    const h = new HyperLogLog({ precision: p, seed: (BigInt(sh) << 32n) | BigInt(sl) });
    if (mode === 0) {
      const n = r.count(1, 'sparse entry');
      check(n <= h.m / 4, 'too many sparse entries');
      const list = new Uint32Array(n);
      let prev = -1, value = 0;
      for (let i = 0; i < n; i++) {
        value += r.varint();
        const idx = Math.floor(value / 64), rk = value % 64;
        check(value < 2 ** 31 && rk >= 1 && rk <= SPARSE_Q + 1, 'sparse entry out of range');
        check(idx > prev, 'sparse entries not strictly increasing');
        list[i] = value; prev = idx;
      }
      h.sparseList = list;
    } else {
      check(mode === 1, 'unknown mode');
      const packed = r.bytes(Math.ceil((6 * h.m) / 8));
      const d = new Uint8Array(h.m);
      for (let i = 0; i < h.m; i++) {
        const bit = 6 * i, j = bit >>> 3;
        const v = ((packed[j]! | ((packed[j + 1] ?? 0) << 8)) >>> (bit & 7)) & 63;
        check(v <= 65 - p, 'register out of range');
        d[i] = v;
      }
      h.dense = d;
    }
    r.end();
    return h;
  }
}

/** Union of two sorted sparse lists, keeping the larger rank for an index present in both. */
function mergeSparse(a: Uint32Array, b: Uint32Array): Uint32Array {
  const out = new Uint32Array(a.length + b.length);
  let i = 0, j = 0, n = 0;
  const push = (e: number): void => {
    if (n > 0 && out[n - 1]! >>> 6 === e >>> 6) { if (e > out[n - 1]!) out[n - 1] = e; } else out[n++] = e;
  };
  while (i < a.length || j < b.length) {
    if (j >= b.length || (i < a.length && a[i]! <= b[j]!)) push(a[i++]!);
    else push(b[j++]!);
  }
  return out.slice(0, n);
}

const linearCounting = (m: number, zeros: number): number => m * Math.log(m / zeros);

function alpha(m: number): number {
  if (m === 16) return 0.673;
  if (m === 32) return 0.697;
  if (m === 64) return 0.709;
  return 0.7213 / (1 + 1.079 / m);
}

/** Ertl's sigma(x) = x + sum_{k>=1} x^(2^k) 2^(k-1). */
function sigma(x: number): number {
  if (x === 1) return Infinity;
  let y = 1, z = x, prev: number;
  do { x *= x; prev = z; z += x * y; y += y; } while (z !== prev);
  return z;
}

/** Ertl's tau(x) = (1 - x - sum_{k>=1} (1 - x^(2^-k))^2 2^-k) / 3. */
function tau(x: number): number {
  if (x === 0 || x === 1) return 0;
  let y = 1, z = 1 - x, prev: number;
  do { x = Math.sqrt(x); prev = z; y *= 0.5; z -= (1 - x) * (1 - x) * y; } while (z !== prev);
  return z / 3;
}

/** Interpolated bias of the raw estimate from this library's own empirical table (see tools/bias-table.ts). */
export function bias(p: number, raw: number): number {
  const t = BIAS_TABLE[p - 4];
  if (t === undefined || t.length === 0) return 0;
  const m = 2 ** p, e = raw / m;
  // t holds pairs (mean raw estimate / m, mean bias / m) in increasing order of the estimate.
  if (e <= t[0]!) return t[1]! * m;
  for (let i = 2; i < t.length; i += 2) {
    if (e <= t[i]!) {
      const f = (e - t[i - 2]!) / (t[i]! - t[i - 2]!);
      return (t[i - 1]! + f * (t[i + 1]! - t[i - 1]!)) * m;
    }
  }
  return t[t.length - 1]! * m;
}

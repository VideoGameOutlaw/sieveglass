// Count-Min sketch (Cormode and Muthukrishnan 2005), optionally with conservative update
// (Estan and Varghese 2002), and the Count Sketch (Charikar, Chen and Farach-Colton 2002).

import { ln } from './detmath.js';
import { check, Kind, Reader, Writer } from './format.js';
import { fmix32, H, hashKey, type Key, seedLimbs } from './hash.js';

export interface FrequencyOptions {
  width: number;
  depth: number;
  seed?: number | bigint;
}

/** Per-row salts; row r hashes (hi, lo) with salt r so that rows behave as independent hashes. */
const salt = (r: number): number => Math.imul(r + 1, 0x9e3779b9) >>> 0;

/** Bucket of the 64-bit hash hi:lo in row r of a sketch of the given width. */
function bucket(hi: number, lo: number, r: number, width: number): number {
  const s = salt(r), h = fmix32((fmix32(lo ^ s) + Math.imul(hi, 0x85ebca6b) + s) >>> 0);
  return Math.floor((h * width) / 4294967296);
}

/** +1 or -1 for the hash in row r (an independent bit from the bucket's). */
function sign(hi: number, lo: number, r: number): number {
  return fmix32((hi ^ salt(r + 1000)) + fmix32(lo ^ 0x27d4eb2f)) >>> 31 ? 1 : -1;
}

abstract class FrequencySketch {
  readonly width: number;
  readonly depth: number;
  protected readonly seedHi: number;
  protected readonly seedLo: number;
  protected readonly table: Float64Array;
  protected readonly idx: Uint32Array;
  /** Sum of all counts added (N for Count-Min). */
  total = 0;

  constructor(o: FrequencyOptions) {
    if (!Number.isInteger(o.width) || o.width < 1 || o.width > 2 ** 26) throw new RangeError('width must be from 1 to 2^26');
    if (!Number.isInteger(o.depth) || o.depth < 1 || o.depth > 64) throw new RangeError('depth must be from 1 to 64');
    if (o.width * o.depth > 2 ** 26) throw new RangeError('width x depth must be at most 2^26');
    this.width = o.width; this.depth = o.depth;
    [this.seedHi, this.seedLo] = seedLimbs(o.seed ?? 0);
    this.table = new Float64Array(o.width * o.depth);
    this.idx = new Uint32Array(o.depth);
  }

  /** Hashes a key and fills `idx` with its table position in every row. */
  protected locate(key: Key): void {
    hashKey(key, this.seedHi, this.seedLo);
    for (let r = 0; r < this.depth; r++) this.idx[r] = r * this.width + bucket(H.hi, H.lo, r, this.width);
  }

  /** The counter in row r, column c. */
  cell(r: number, c: number): number { return this.table[r * this.width + c]!; }

  /** The columns a key maps to, one per row. */
  columns(key: Key): number[] {
    this.locate(key);
    return Array.from(this.idx, (v, r) => v - r * this.width);
  }

  protected sameShape(o: FrequencySketch): void {
    if (o.constructor !== this.constructor || o.width !== this.width || o.depth !== this.depth || o.seedHi !== this.seedHi || o.seedLo !== this.seedLo)
      throw new RangeError('can only merge sketches of the same type with equal width, depth and seed');
  }

  /** Counters are doubles: 8 bytes each. */
  get memoryBytes(): number { return this.table.byteLength; }

  protected write(kind: Kind, flags: number): Uint8Array {
    const w = new Writer(kind).u32(this.width).u8(this.depth).u8(flags).u32(this.seedHi).u32(this.seedLo).f64(this.total);
    for (const c of this.table) w.f64(c);
    return w.done();
  }

  protected static read(bytes: Uint8Array, kind: Kind, what: string): { o: FrequencyOptions; flags: number; total: number; cells: Float64Array } {
    const r = new Reader(bytes, kind, what);
    const width = r.u32(), depth = r.u8(), flags = r.u8(), sh = r.u32(), sl = r.u32(), total = r.finite('total');
    check(width >= 1 && depth >= 1 && depth <= 64 && width * depth <= 2 ** 26, 'bad shape');
    check(width * depth * 8 === r.remaining, 'table size does not match the input');
    const cells = new Float64Array(width * depth);
    for (let i = 0; i < cells.length; i++) cells[i] = r.finite('counter');
    return { o: { width, depth, seed: (BigInt(sh) << 32n) | BigInt(sl) }, flags, total, cells };
  }
}

/**
 * Count-Min: estimates never undercount, and with width ceil(e/epsilon) and depth
 * ceil(ln(1/delta)) an estimate exceeds the true count by more than epsilon N with probability at
 * most delta (N = total count). Conservative update only raises the counters that are below the
 * new estimate; estimates stay upper bounds and are never worse than plain updates.
 */
export class CountMinSketch extends FrequencySketch {
  readonly conservative: boolean;

  constructor(o: FrequencyOptions & { conservative?: boolean }) {
    super(o);
    this.conservative = o.conservative ?? false;
  }

  /** Dimensions for an additive error epsilon N with probability 1 - delta. */
  static forError(epsilon: number, delta: number, options: { conservative?: boolean; seed?: number | bigint } = {}): CountMinSketch {
    if (!(epsilon > 0 && epsilon < 1 && delta > 0 && delta < 1)) throw new RangeError('need 0 < epsilon, delta < 1');
    return new CountMinSketch({ width: Math.ceil(Math.E / epsilon), depth: Math.ceil(ln(1 / delta)), ...options });
  }

  /** Adds a non-negative count (default 1) for a key. */
  add(key: Key, count = 1): this {
    if (!(count >= 0) || !Number.isFinite(count)) throw new RangeError('Count-Min counts must be finite and non-negative');
    this.locate(key);
    const t = this.table, idx = this.idx;
    if (this.conservative) {
      let est = Infinity;
      for (let r = 0; r < this.depth; r++) est = Math.min(est, t[idx[r]!]!);
      const target = est + count;
      for (let r = 0; r < this.depth; r++) if (t[idx[r]!]! < target) t[idx[r]!] = target;
    } else {
      for (let r = 0; r < this.depth; r++) t[idx[r]!]! += count;
    }
    this.total += count;
    return this;
  }

  /** The minimum over rows: an upper bound on the key's true count. */
  estimate(key: Key): number {
    this.locate(key);
    let est = Infinity;
    for (let r = 0; r < this.depth; r++) est = Math.min(est, this.table[this.idx[r]!]!);
    return est;
  }

  /** epsilon = e / width: the additive error bound per unit of N. */
  get epsilon(): number { return Math.E / this.width; }

  /** delta = e^-depth: the probability that the bound fails for one query. */
  get delta(): number { return Math.exp(-this.depth); }

  /**
   * Counter-wise sum. For plain sketches the result equals the sketch of the combined stream
   * exactly; for conservative sketches it is still an upper bound but not equal to the
   * conservative sketch of the combined stream.
   */
  merge(o: CountMinSketch): this {
    this.sameShape(o);
    for (let i = 0; i < this.table.length; i++) this.table[i]! += o.table[i]!;
    this.total += o.total;
    return this;
  }

  /** Body: u32 width, u8 depth, u8 flags (bit 0: conservative), u32 seed high, u32 seed low, f64 total, then width x depth f64 counters row by row. */
  serialize(): Uint8Array { return this.write(Kind.CountMin, this.conservative ? 1 : 0); }

  static deserialize(bytes: Uint8Array): CountMinSketch {
    const { o, flags, total, cells } = FrequencySketch.read(bytes, Kind.CountMin, 'Count-Min sketch');
    check(flags <= 1, 'unknown flags');
    for (const c of cells) check(c >= 0, 'negative counter');
    const s = new CountMinSketch({ ...o, conservative: flags === 1 });
    s.table.set(cells); s.total = total;
    return s;
  }
}

/**
 * Count Sketch: each row adds sign(x) * count to one counter; the estimate is the median over
 * rows of sign(x) * counter. Unbiased, and in each row the error exceeds sqrt(3 / width) times
 * the L2 norm of the frequency vector with probability at most 1/3 (Chebyshev); the median over
 * depth rows fails with probability at most exp(-depth / 18) (Hoeffding), far less in practice.
 * Counts may be negative (turnstile streams).
 */
export class CountSketch extends FrequencySketch {
  private readonly vals: Float64Array;

  constructor(o: FrequencyOptions) {
    super(o);
    this.vals = new Float64Array(o.depth);
  }

  add(key: Key, count = 1): this {
    if (!Number.isFinite(count)) throw new RangeError('counts must be finite');
    this.locate(key);
    for (let r = 0; r < this.depth; r++) this.table[this.idx[r]!]! += sign(H.hi, H.lo, r) * count;
    this.total += count;
    return this;
  }

  estimate(key: Key): number {
    this.locate(key);
    const v = this.vals;
    for (let r = 0; r < this.depth; r++) v[r] = sign(H.hi, H.lo, r) * this.table[this.idx[r]!]!;
    v.sort();
    const d = this.depth;
    return d % 2 ? v[(d - 1) / 2]! : (v[d / 2 - 1]! + v[d / 2]!) / 2;
  }

  /** Estimate of the squared L2 norm of the frequency vector (median over rows of the row sums of squares). */
  estimateF2(): number {
    const v = this.vals;
    for (let r = 0; r < this.depth; r++) {
      let s = 0;
      for (let c = 0; c < this.width; c++) s += this.table[r * this.width + c]! ** 2;
      v[r] = s;
    }
    v.sort();
    const d = this.depth;
    return d % 2 ? v[(d - 1) / 2]! : (v[d / 2 - 1]! + v[d / 2]!) / 2;
  }

  /** Counter-wise sum: equals the sketch of the combined stream exactly. */
  merge(o: CountSketch): this {
    this.sameShape(o);
    for (let i = 0; i < this.table.length; i++) this.table[i]! += o.table[i]!;
    this.total += o.total;
    return this;
  }

  /** Same layout as Count-Min, flags 0. */
  serialize(): Uint8Array { return this.write(Kind.CountSketch, 0); }

  static deserialize(bytes: Uint8Array): CountSketch {
    const { o, flags, total, cells } = FrequencySketch.read(bytes, Kind.CountSketch, 'Count Sketch');
    check(flags === 0, 'unknown flags');
    const s = new CountSketch(o);
    s.table.set(cells); s.total = total;
    return s;
  }
}

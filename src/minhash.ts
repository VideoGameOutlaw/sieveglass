// MinHash (Broder 1997) and b-bit MinHash (Li and König 2010) for Jaccard similarity.

import { check, Kind, packBits, Reader, unpackBits, Writer } from './format.js';
import { fmix32, H, hashKey, type Key, seedLimbs } from './hash.js';
import { Rng } from './rng.js';

/**
 * k-permutation MinHash: slot i keeps the minimum of h_i over the set, h_i(x) a 32-bit mix of
 * the key's 64-bit hash with salts drawn from the seed. The fraction of equal slots of two
 * signatures estimates the Jaccard similarity J with standard error sqrt(J (1 - J) / k).
 */
export class MinHash {
  readonly k: number;
  private readonly seedHi: number;
  private readonly seedLo: number;
  private readonly a: Uint32Array;
  private readonly b: Uint32Array;
  readonly values: Uint32Array;

  constructor(k = 128, seed: number | bigint = 0) {
    if (!Number.isInteger(k) || k < 1 || k > 65535) throw new RangeError('k must be from 1 to 65535');
    this.k = k;
    [this.seedHi, this.seedLo] = seedLimbs(seed);
    const rng = new Rng(this.seedLo ^ Math.imul(this.seedHi, 0x9e3779b9));
    this.a = new Uint32Array(k); this.b = new Uint32Array(k);
    for (let i = 0; i < k; i++) { this.a[i] = rng.u32(); this.b[i] = rng.u32() | 1; }
    this.values = new Uint32Array(k).fill(0xffffffff);
  }

  add(key: Key): this {
    hashKey(key, this.seedHi, this.seedLo);
    const hi = H.hi, lo = H.lo, v = this.values;
    for (let i = 0; i < this.k; i++) {
      const h = fmix32((fmix32(lo ^ this.a[i]!) + Math.imul(hi, this.b[i]!)) >>> 0);
      if (h < v[i]!) v[i] = h;
    }
    return this;
  }

  private same(o: MinHash): void {
    if (o.k !== this.k || o.seedHi !== this.seedHi || o.seedLo !== this.seedLo) throw new RangeError('signatures need equal k and seed');
  }

  /** Estimated Jaccard similarity |A n B| / |A u B|. */
  jaccard(o: MinHash): number {
    this.same(o);
    let eq = 0;
    for (let i = 0; i < this.k; i++) if (this.values[i] === o.values[i]) eq++;
    return eq / this.k;
  }

  /** Slot-wise minimum: exactly the signature of the union. */
  merge(o: MinHash): this {
    this.same(o);
    for (let i = 0; i < this.k; i++) if (o.values[i]! < this.values[i]!) this.values[i] = o.values[i]!;
    return this;
  }

  /** Keeps the lowest b bits of every slot. */
  toBBit(b: number): BBitMinHash { return new BBitMinHash(b, this.values.map(v => v & (2 ** b - 1)), this.seedHi, this.seedLo); }

  get memoryBytes(): number { return 4 * this.k; }

  /** Body: u16 k, u32 seed high, u32 seed low, then k u32 slot values. */
  serialize(): Uint8Array {
    const w = new Writer(Kind.MinHash).u16(this.k).u32(this.seedHi).u32(this.seedLo);
    for (const v of this.values) w.u32(v);
    return w.done();
  }

  static deserialize(bytes: Uint8Array): MinHash {
    const r = new Reader(bytes, Kind.MinHash, 'MinHash');
    const k = r.u16(), sh = r.u32(), sl = r.u32();
    check(k >= 1 && 4 * k === r.remaining, 'slot count does not match the input');
    const m = new MinHash(k, (BigInt(sh) << 32n) | BigInt(sl));
    for (let i = 0; i < k; i++) m.values[i] = r.u32();
    return m;
  }
}

/**
 * b-bit MinHash: b bits per slot instead of 32. Two different minima agree on b bits with
 * probability about 2^-b, so the estimate corrects for it: J = (P - C) / (1 - C), C = 2^-b, the
 * simplified form of Li and König's estimator for sets that are small relative to the universe.
 */
export class BBitMinHash {
  constructor(readonly b: number, readonly values: Uint32Array, private readonly seedHi: number, private readonly seedLo: number) {
    if (!Number.isInteger(b) || b < 1 || b > 16) throw new RangeError('b must be from 1 to 16');
  }

  jaccard(o: BBitMinHash): number {
    if (o.b !== this.b || o.values.length !== this.values.length || o.seedHi !== this.seedHi || o.seedLo !== this.seedLo)
      throw new RangeError('signatures need equal b, k and seed');
    let eq = 0;
    for (let i = 0; i < this.values.length; i++) if (this.values[i] === o.values[i]) eq++;
    const c = 2 ** -this.b;
    return Math.max(0, (eq / this.values.length - c) / (1 - c));
  }

  get memoryBytes(): number { return Math.ceil((this.b * this.values.length) / 8); }

  /** Kind 13 (not MinHash's 11). Body: u8 b, u16 k, u32 seed high, u32 seed low, then k values packed b bits each. */
  serialize(): Uint8Array {
    return new Writer(Kind.BBitMinHash).u8(this.b).u16(this.values.length).u32(this.seedHi).u32(this.seedLo)
      .bytes(packBits(this.values, this.b)).done();
  }

  static deserialize(bytes: Uint8Array): BBitMinHash {
    const r = new Reader(bytes, Kind.BBitMinHash, 'b-bit MinHash');
    const b = r.u8(), k = r.u16(), sh = r.u32(), sl = r.u32();
    check(b >= 1 && b <= 16 && k >= 1 && Math.ceil((b * k) / 8) === r.remaining, 'size does not match the input');
    return new BBitMinHash(b, Uint32Array.from(unpackBits(r.bytes(r.remaining), k, b)), sh, sl);
  }
}

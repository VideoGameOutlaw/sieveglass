// Bloom filters (Bloom 1970) with Kirsch–Mitzenmacher double hashing (2006), and a counting
// variant with 4-bit saturating counters (Fan et al. 2000) that supports deletion.

import { ln } from './detmath.js';
import { check, Kind, packBits, Reader, unpackBits, Writer } from './format.js';
import { H, hashKey, type Key, seedLimbs } from './hash.js';

/**
 * Bit count and hash count for `n` keys at false-positive rate `fpr`: m = -n ln p / ln^2 2,
 * k = (m/n) ln 2. Uses the engine-independent `ln`, so every platform picks the same size.
 */
export function optimalBloom(n: number, fpr: number): { bits: number; hashes: number } {
  if (!(n >= 1) || !(fpr > 0 && fpr < 1)) throw new RangeError('need n >= 1 and 0 < fpr < 1');
  const bits = Math.max(8, Math.ceil((-n * ln(fpr)) / (Math.LN2 * Math.LN2)));
  const hashes = Math.min(32, Math.max(1, Math.round((bits / n) * Math.LN2)));
  return { bits, hashes };
}

/** Theoretical false-positive rate (1 - e^(-kn/m))^k of a filter with m bits and k hashes after n keys. */
export function bloomFpr(bits: number, hashes: number, n: number): number {
  return (1 - Math.exp((-hashes * n) / bits)) ** hashes;
}

/**
 * Writes the k probe positions g_i = (h1 + i h2) mod m, i = 0..k-1, for the 64-bit hash hi:lo with
 * h1 = lo and h2 = hi (Kirsch and Mitzenmacher 2006). Shared by both filters.
 */
export function probes(hi: number, lo: number, bits: number, hashes: number, out: Uint32Array): void {
  const h1 = lo, h2 = hi;
  for (let i = 0; i < hashes; i++) out[i] = (h1 + i * h2) % bits;
}

interface FilterOptions { bits: number; hashes: number; seed?: number | bigint }

abstract class BloomBase {
  readonly bits: number;
  readonly hashes: number;
  protected readonly seedHi: number;
  protected readonly seedLo: number;
  protected readonly pos: Uint32Array;
  /** Number of keys added (removals subtract). */
  count = 0;

  constructor(o: FilterOptions) {
    if (!Number.isInteger(o.bits) || o.bits < 1 || o.bits > 2 ** 32 - 1) throw new RangeError('bits must be an integer in [1, 2^32)');
    if (!Number.isInteger(o.hashes) || o.hashes < 1 || o.hashes > 32) throw new RangeError('hashes must be an integer from 1 to 32');
    this.bits = o.bits; this.hashes = o.hashes;
    [this.seedHi, this.seedLo] = seedLimbs(o.seed ?? 0);
    this.pos = new Uint32Array(o.hashes);
  }

  /** The probe positions of a key (a fresh array). */
  positions(key: Key): Uint32Array {
    hashKey(key, this.seedHi, this.seedLo);
    probes(H.hi, H.lo, this.bits, this.hashes, this.pos);
    return this.pos.slice();
  }

  protected probe(key: Key): Uint32Array {
    hashKey(key, this.seedHi, this.seedLo);
    probes(H.hi, H.lo, this.bits, this.hashes, this.pos);
    return this.pos;
  }

  protected sameShape(o: BloomBase): void {
    if (o.constructor !== this.constructor || o.bits !== this.bits || o.hashes !== this.hashes || o.seedHi !== this.seedHi || o.seedLo !== this.seedLo)
      throw new RangeError('can only merge filters of the same type with equal bits, hashes and seed');
  }

  /** The theoretical false-positive rate at the current count. */
  expectedFpr(): number { return bloomFpr(this.bits, this.hashes, this.count); }
}

/**
 * A Bloom filter: no false negatives; false positives with probability about
 * (1 - e^(-kn/m))^k after n distinct keys. `BloomFilter.forCapacity(n, p)` picks optimal m and k.
 */
export class BloomFilter extends BloomBase {
  private readonly words: Uint32Array;

  constructor(o: FilterOptions) {
    super(o);
    this.words = new Uint32Array(Math.ceil(o.bits / 32));
  }

  /** A filter sized for `n` keys at false-positive rate `fpr`. */
  static forCapacity(n: number, fpr: number, seed: number | bigint = 0): BloomFilter {
    return new BloomFilter({ ...optimalBloom(n, fpr), seed });
  }

  add(key: Key): this {
    const p = this.probe(key);
    for (let i = 0; i < this.hashes; i++) this.words[p[i]! >>> 5]! |= 1 << (p[i]! & 31);
    this.count++;
    return this;
  }

  has(key: Key): boolean {
    const p = this.probe(key);
    for (let i = 0; i < this.hashes; i++) if ((this.words[p[i]! >>> 5]! & (1 << (p[i]! & 31))) === 0) return false;
    return true;
  }

  /** Bit i of the array. */
  bit(i: number): boolean { return (this.words[i >>> 5]! & (1 << (i & 31))) !== 0; }

  /** Number of set bits. */
  popcount(): number {
    let c = 0;
    for (let w of this.words) { w -= (w >>> 1) & 0x55555555; w = (w & 0x33333333) + ((w >>> 2) & 0x33333333); c += (Math.imul((w + (w >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24); }
    return c;
  }

  /** The false-positive rate implied by the fill: (set bits / m)^k. */
  fillFpr(): number { return (this.popcount() / this.bits) ** this.hashes; }

  /** Distinct keys estimated from the fill (Swamidass and Baldi 2007): -(m/k) ln(1 - X/m). */
  estimateCount(): number {
    const x = this.popcount();
    return x >= this.bits ? Infinity : (-this.bits / this.hashes) * Math.log(1 - x / this.bits);
  }

  /** Bitwise OR: the result equals the filter built from both key sets. */
  merge(o: BloomFilter): this {
    this.sameShape(o);
    for (let i = 0; i < this.words.length; i++) this.words[i]! |= o.words[i]!;
    this.count += o.count;
    return this;
  }

  get memoryBytes(): number { return this.words.byteLength; }

  /** Body: u32 bits, u8 hashes, u32 seed high, u32 seed low, varint count, then ceil(bits/8) bytes, bit i in byte i>>3 at bit i&7. */
  serialize(): Uint8Array {
    const w = new Writer(Kind.Bloom).u32(this.bits).u8(this.hashes).u32(this.seedHi).u32(this.seedLo).varint(this.count);
    return w.bytes(new Uint8Array(this.words.buffer, 0, Math.ceil(this.bits / 8)).slice()).done();
  }

  static deserialize(bytes: Uint8Array): BloomFilter {
    const r = new Reader(bytes, Kind.Bloom, 'Bloom filter');
    const bits = r.u32(), hashes = r.u8();
    check(bits >= 1 && hashes >= 1 && hashes <= 32, 'bad shape');
    const sh = r.u32(), sl = r.u32(), count = r.varint();
    check(Math.ceil(bits / 8) <= r.remaining, 'truncated bit array');
    const f = new BloomFilter({ bits, hashes, seed: (BigInt(sh) << 32n) | BigInt(sl) });
    const body = r.bytes(Math.ceil(bits / 8));
    new Uint8Array(f.words.buffer).set(body);
    check(bits % 8 === 0 || body[body.length - 1]! >>> (bits % 8) === 0, 'bits set past the end');
    f.count = count;
    r.end();
    return f;
  }
}

/** A counting Bloom filter with 4-bit counters; a counter that reaches 15 sticks there. */
export class CountingBloomFilter extends BloomBase {
  /** One counter per position (stored unpacked in memory, packed to 4 bits when serialised). */
  private readonly counters: Uint8Array;

  constructor(o: FilterOptions) {
    super(o);
    this.counters = new Uint8Array(o.bits);
  }

  static forCapacity(n: number, fpr: number, seed: number | bigint = 0): CountingBloomFilter {
    return new CountingBloomFilter({ ...optimalBloom(n, fpr), seed });
  }

  add(key: Key): this {
    const p = this.probe(key);
    for (let i = 0; i < this.hashes; i++) if (this.counters[p[i]!]! < 15) this.counters[p[i]!]!++;
    this.count++;
    return this;
  }

  has(key: Key): boolean {
    const p = this.probe(key);
    for (let i = 0; i < this.hashes; i++) if (this.counters[p[i]!] === 0) return false;
    return true;
  }

  /**
   * Removes one occurrence of a key that was added. Returns false, changing nothing, when the key
   * is certainly absent. Removing a key that was never added can create false negatives.
   */
  remove(key: Key): boolean {
    if (!this.has(key)) return false;
    const p = this.pos;
    for (let i = 0; i < this.hashes; i++) if (this.counters[p[i]!]! < 15) this.counters[p[i]!]!--;
    this.count--;
    return true;
  }

  /** The counter at position i. */
  counter(i: number): number { return this.counters[i]!; }

  /** Counter-wise saturating sum: equals the filter built from both multisets (up to saturation). */
  merge(o: CountingBloomFilter): this {
    this.sameShape(o);
    for (let i = 0; i < this.counters.length; i++) this.counters[i] = Math.min(15, this.counters[i]! + o.counters[i]!);
    this.count += o.count;
    return this;
  }

  /** Packed size: four bits per counter. */
  get memoryBytes(): number { return Math.ceil(this.bits / 2); }

  /** Body: u32 bits, u8 hashes, u32 seed high, u32 seed low, varint count, then the counters packed 4 bits each. */
  serialize(): Uint8Array {
    const w = new Writer(Kind.CountingBloom).u32(this.bits).u8(this.hashes).u32(this.seedHi).u32(this.seedLo).varint(this.count);
    return w.bytes(packBits(this.counters, 4)).done();
  }

  static deserialize(bytes: Uint8Array): CountingBloomFilter {
    const r = new Reader(bytes, Kind.CountingBloom, 'counting Bloom filter');
    const bits = r.u32(), hashes = r.u8();
    check(bits >= 1 && hashes >= 1 && hashes <= 32, 'bad shape');
    const sh = r.u32(), sl = r.u32(), count = r.varint();
    check(Math.ceil(bits / 2) <= r.remaining, 'truncated counters');
    const f = new CountingBloomFilter({ bits, hashes, seed: (BigInt(sh) << 32n) | BigInt(sl) });
    f.counters.set(unpackBits(r.bytes(Math.ceil(bits / 2)), bits, 4));
    f.count = count;
    r.end();
    return f;
  }
}

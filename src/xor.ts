// Xor filter (Graf and Lemire 2020): a static set of keys stored as f-bit fingerprints in an
// array of about 1.23 n slots, such that fp(x) = B[h0(x)] ^ B[h1(x)] ^ B[h2(x)] for every key.

import { check, Kind, packBits, Reader, unpackBits, Writer } from './format.js';
import { fmix32, H, hashKey, type Key, seedLimbs } from './hash.js';
import { Rng } from './rng.js';

export interface XorOptions {
  /** 8 or 16 (default 8): false-positive rate 2^-f. */
  fingerprintBits?: 8 | 16;
  seed?: number | bigint;
}

/** Three slots, one per third of the array, and the fingerprint, of hash hi:lo under attempt seed s. */
function slotsOf(hi: number, lo: number, s: number, block: number, fmask: number, out: Int32Array): number {
  const a = fmix32(lo ^ s), b = fmix32(hi ^ Math.imul(s, 0x9e3779b9)), c = fmix32((a + b) ^ 0x7feb352d);
  out[0] = Math.min(block - 1, Math.floor((a * block) / 4294967296));
  out[1] = block + Math.min(block - 1, Math.floor((b * block) / 4294967296));
  out[2] = 2 * block + Math.min(block - 1, Math.floor((c * block) / 4294967296));
  return (fmix32(hi ^ lo ^ s) & fmask) >>> 0;
}

/**
 * Immutable approximate membership: no false negatives for the keys it was built from, false
 * positives with probability 2^-f, 1.23 f + 32 f / n bits per key. Built by peeling a random
 * 3-hypergraph; construction retries with a new seed in the rare case the graph has a 2-core.
 */
export class XorFilter {
  readonly fingerprintBits: 8 | 16;
  readonly blockLength: number;
  /** Number of distinct key hashes the filter was built from. */
  readonly size: number;
  /** Peeling attempts the construction needed. */
  readonly attempts: number;
  private readonly seedHi: number;
  private readonly seedLo: number;
  private readonly attemptSeed: number;
  private readonly table: Uint16Array;
  private readonly slots = new Int32Array(3);

  private constructor(f: 8 | 16, block: number, size: number, attempts: number, sh: number, sl: number, s: number, table: Uint16Array) {
    this.fingerprintBits = f; this.blockLength = block; this.size = size; this.attempts = attempts;
    this.seedHi = sh; this.seedLo = sl; this.attemptSeed = s; this.table = table;
  }

  /** Builds a filter from keys (duplicates are allowed and ignored). */
  static build(keys: Iterable<Key>, options: XorOptions = {}): XorFilter {
    const f = options.fingerprintBits ?? 8;
    if (f !== 8 && f !== 16) throw new RangeError('fingerprintBits must be 8 or 16');
    const [sh, sl] = seedLimbs(options.seed ?? 0);
    // Hash and deduplicate: equal 64-bit hashes would never peel.
    const pairs: [number, number][] = [];
    for (const k of keys) { hashKey(k, sh, sl); pairs.push([H.hi, H.lo]); }
    pairs.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const hi: number[] = [], lo: number[] = [];
    for (const [a, b] of pairs) if (hi.length === 0 || a !== hi[hi.length - 1] || b !== lo[lo.length - 1]) { hi.push(a); lo.push(b); }
    const n = hi.length, block = Math.floor((32 + Math.ceil(1.23 * n)) / 3), cap = 3 * block, fmask = 2 ** f - 1;
    const rng = new Rng(sl ^ 0x2545f491);
    const count = new Uint32Array(cap), xorKey = new Int32Array(cap);
    const stackKey = new Int32Array(n), stackSlot = new Int32Array(n), queue = new Int32Array(cap);
    const sl3 = new Int32Array(3);
    for (let attempt = 1; attempt <= 100; attempt++) {
      const s = rng.u32();
      count.fill(0); xorKey.fill(0);
      for (let k = 0; k < n; k++) {
        slotsOf(hi[k]!, lo[k]!, s, block, fmask, sl3);
        for (let j = 0; j < 3; j++) { count[sl3[j]!]!++; xorKey[sl3[j]!]! ^= k; }
      }
      let qn = 0, sn = 0;
      for (let i = 0; i < cap; i++) if (count[i] === 1) queue[qn++] = i;
      while (qn > 0) {
        const i = queue[--qn]!;
        if (count[i] !== 1) continue;
        const k = xorKey[i]!;
        stackKey[sn] = k; stackSlot[sn] = i; sn++;
        slotsOf(hi[k]!, lo[k]!, s, block, fmask, sl3);
        for (let j = 0; j < 3; j++) {
          const t = sl3[j]!;
          count[t]!--; xorKey[t]! ^= k;
          if (count[t] === 1) queue[qn++] = t;
        }
      }
      if (sn !== n) continue;
      const table = new Uint16Array(cap);
      for (let q = n - 1; q >= 0; q--) {
        const k = stackKey[q]!;
        const fp = slotsOf(hi[k]!, lo[k]!, s, block, fmask, sl3);
        table[stackSlot[q]!] = fp ^ table[sl3[0]!]! ^ table[sl3[1]!]! ^ table[sl3[2]!]!;
      }
      return new XorFilter(f, block, n, attempt, sh, sl, s, table);
    }
    throw new Error('xor filter construction failed after 100 attempts');
  }

  has(key: Key): boolean {
    hashKey(key, this.seedHi, this.seedLo);
    const s = this.slots, t = this.table;
    const fp = slotsOf(H.hi, H.lo, this.attemptSeed, this.blockLength, 2 ** this.fingerprintBits - 1, s);
    return fp === (t[s[0]!]! ^ t[s[1]!]! ^ t[s[2]!]!);
  }

  get fpr(): number { return 2 ** -this.fingerprintBits; }

  /** The fingerprint array (a copy). */
  fingerprints(): Uint16Array { return this.table.slice(); }

  get memoryBytes(): number { return (this.table.length * this.fingerprintBits) / 8; }

  /** Bits per key actually used. */
  get bitsPerKey(): number { return (this.table.length * this.fingerprintBits) / Math.max(1, this.size); }

  /** Body: u8 f, u32 block length, u32 size, u8 attempts, u32 seed high, u32 seed low, u32 attempt seed, then 3 x block fingerprints of f bits. */
  serialize(): Uint8Array {
    return new Writer(Kind.Xor).u8(this.fingerprintBits).u32(this.blockLength).u32(this.size).u8(this.attempts)
      .u32(this.seedHi).u32(this.seedLo).u32(this.attemptSeed).bytes(packBits(this.table, this.fingerprintBits)).done();
  }

  static deserialize(bytes: Uint8Array): XorFilter {
    const r = new Reader(bytes, Kind.Xor, 'xor filter');
    const f = r.u8();
    check(f === 8 || f === 16, 'fingerprint bits must be 8 or 16');
    const block = r.u32(), size = r.u32(), attempts = r.u8(), sh = r.u32(), sl = r.u32(), s = r.u32();
    check(block >= 1 && (3 * block * f) / 8 === r.remaining, 'table size does not match the input');
    check(block === Math.floor((32 + Math.ceil(1.23 * size)) / 3), 'block length does not match the size');
    const table = unpackBits(r.bytes(r.remaining), 3 * block, f);
    return new XorFilter(f as 8 | 16, block, size, attempts, sh, sl, s, table);
  }
}

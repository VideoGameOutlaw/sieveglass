// Cuckoo filter (Fan, Andersen, Kaminsky and Mitzenmacher 2014): partial-key cuckoo hashing of
// f-bit fingerprints in buckets of b slots, with deletion.

import { check, Kind, packBits, Reader, unpackBits, Writer } from './format.js';
import { fmix32, H, hashKey, type Key, seedLimbs } from './hash.js';
import { Rng } from './rng.js';

export interface CuckooOptions {
  /**
   * Keys the filter must hold. The table gets ceil(capacity / (L b)) buckets, rounded up to an even
   * number, where L is the load that b-slot buckets reliably reach: 0.4 for b = 1, 0.8 for b = 2,
   * 0.85 for b = 3, 0.93 for b = 4 or 5 and 0.95 from b = 6 on (measured here; Fan et al. 2014 report
   * about 95 % for b = 4 in large tables, small tables fill a little earlier).
   */
  capacity: number;
  /** Fingerprint bits, 4 to 16 (default 12). The false-positive rate is at most 2b / 2^f. */
  fingerprintBits?: number;
  /** Slots per bucket, 1 to 8 (default 4). */
  bucketSize?: number;
  /** Relocations before an insert gives up, 0 to 65535 (default 500). */
  maxKicks?: number;
  seed?: number | bigint;
}

/** Load factor that buckets of b slots reach reliably, by b (index 0 unused). */
const TARGET_LOAD = [0, 0.4, 0.8, 0.85, 0.93, 0.93, 0.95, 0.95, 0.95];

/**
 * Approximate membership with deletion. A key lives in bucket i1 = h(x) or i2 = i1 + h(fp) mod B
 * when i1 is even and i1 - h(fp) mod B when it is odd, with h(fp) odd and B even: the step flips
 * the parity, so the map is an involution for any even bucket count B (xor would need a power of
 * two), and either bucket and the fingerprint give the other, so stored fingerprints can be moved
 * without the key. When an insert fails after maxKicks relocations the homeless fingerprint is
 * kept in a one-entry victim slot (so nothing is lost) and the filter reports full from then on.
 */
export class CuckooFilter {
  readonly fingerprintBits: number;
  readonly bucketSize: number;
  readonly buckets: number;
  readonly maxKicks: number;
  private readonly seedHi: number;
  private readonly seedLo: number;
  private readonly slots: Uint16Array;
  private readonly rng: Rng;
  private victimBucket = -1;
  private victimFp = 0;
  /** Number of fingerprints stored (the victim included). */
  count = 0;

  /** `exactBuckets` (internal, for `deserialize`) overrides the bucket count computed from the capacity. */
  constructor(o: CuckooOptions, exactBuckets?: number) {
    const f = o.fingerprintBits ?? 12, b = o.bucketSize ?? 4;
    if (!Number.isInteger(f) || f < 4 || f > 16) throw new RangeError('fingerprintBits must be from 4 to 16');
    if (!Number.isInteger(b) || b < 1 || b > 8) throw new RangeError('bucketSize must be from 1 to 8');
    if (!(o.capacity >= 1) || o.capacity > 2 ** 28) throw new RangeError('capacity must be from 1 to 2^28');
    const kicks = o.maxKicks ?? 500;
    if (!Number.isInteger(kicks) || kicks < 0 || kicks > 65535) throw new RangeError('maxKicks must be an integer from 0 to 65535');
    this.fingerprintBits = f; this.bucketSize = b;
    const need = Math.max(2, Math.ceil(o.capacity / (TARGET_LOAD[b]! * b)));
    this.buckets = exactBuckets ?? need + (need % 2);
    this.maxKicks = kicks;
    [this.seedHi, this.seedLo] = seedLimbs(o.seed ?? 0);
    this.slots = new Uint16Array(this.buckets * b);
    this.rng = new Rng(this.seedLo ^ 0x5bd1e995);
  }

  /** Keys the filter is sized for: the target load times the number of slots (at least the capacity asked for). */
  get capacity(): number { return Math.floor(TARGET_LOAD[this.bucketSize]! * this.buckets * this.bucketSize + 1e-6); }

  /**
   * The other bucket of a fingerprint: i + d (i even) or i - d (i odd) modulo the even bucket
   * count, with d = h(fp) forced odd, so the result has the other parity and the map is an
   * involution for every fingerprint.
   */
  altBucket(i: number, fp: number): number {
    const n = this.buckets, d = (fmix32(fp ^ this.seedLo) % n) | 1;
    return i % 2 === 0 ? (i + d) % n : (i - d + n) % n;
  }

  /** Fingerprint in [1, 2^f) and first bucket of a key. */
  private locate(key: Key): [number, number] {
    hashKey(key, this.seedHi, this.seedLo);
    const fp = (H.hi % (2 ** this.fingerprintBits - 1)) + 1;
    return [fp, Math.floor((H.lo * this.buckets) / 4294967296)];
  }

  private put(i: number, fp: number): boolean {
    const b = this.bucketSize, s = this.slots;
    for (let j = i * b; j < i * b + b; j++) if (s[j] === 0) { s[j] = fp; return true; }
    return false;
  }

  private find(i: number, fp: number): number {
    const b = this.bucketSize, s = this.slots;
    for (let j = i * b; j < i * b + b; j++) if (s[j] === fp) return j;
    return -1;
  }

  /** True once an insert failed and the victim slot is in use: further inserts return false. */
  get isFull(): boolean { return this.victimBucket >= 0; }

  /** Inserts a key (duplicates take another slot). Returns false only when the filter is full. */
  add(key: Key): boolean {
    if (this.isFull) return false;
    let [fp, i] = this.locate(key);
    const i2 = this.altBucket(i, fp);
    if (this.put(i, fp) || this.put(i2, fp)) { this.count++; return true; }
    if (this.rng.bit()) i = i2;
    for (let n = 0; n < this.maxKicks; n++) {
      const j = i * this.bucketSize + this.rng.below(this.bucketSize);
      const out = this.slots[j]!;
      this.slots[j] = fp; fp = out;
      i = this.altBucket(i, fp);
      if (this.put(i, fp)) { this.count++; return true; }
    }
    this.victimBucket = i; this.victimFp = fp;
    this.count++;
    return true;
  }

  has(key: Key): boolean {
    const [fp, i] = this.locate(key);
    const i2 = this.altBucket(i, fp);
    if (this.find(i, fp) >= 0 || this.find(i2, fp) >= 0) return true;
    return this.victimFp === fp && (this.victimBucket === i || this.victimBucket === i2);
  }

  /** Removes one copy of a key that was added; returns false if its fingerprint is not present. */
  remove(key: Key): boolean {
    const [fp, i] = this.locate(key);
    const i2 = this.altBucket(i, fp);
    if (this.victimBucket >= 0 && this.victimFp === fp && (this.victimBucket === i || this.victimBucket === i2)) {
      this.victimBucket = -1; this.victimFp = 0; this.count--;
      return true;
    }
    const j = this.find(i, fp) >= 0 ? this.find(i, fp) : this.find(i2, fp);
    if (j < 0) return false;
    this.slots[j] = 0;
    this.count--;
    if (this.victimBucket >= 0) {
      // Room was made: try to re-home the victim.
      const vb = this.victimBucket, vf = this.victimFp;
      if (this.put(vb, vf) || this.put(this.altBucket(vb, vf), vf)) { this.victimBucket = -1; this.victimFp = 0; }
    }
    return true;
  }

  /** Fraction of slots in use. */
  get load(): number { return (this.count - (this.isFull ? 1 : 0)) / this.slots.length; }

  /** Upper bound on the false-positive rate: 1 - (1 - 1/(2^f - 1))^(2b), about 2b / 2^f. */
  get fprBound(): number { return 1 - (1 - 1 / (2 ** this.fingerprintBits - 1)) ** (2 * this.bucketSize); }

  /** The fingerprint in slot j of the table (0 = empty). */
  slot(j: number): number { return this.slots[j]!; }

  get memoryBytes(): number { return Math.ceil((this.slots.length * this.fingerprintBits) / 8); }

  /**
   * Body: u8 f, u8 b, u32 buckets, u16 maxKicks, u32 seed high, u32 seed low, u32 count,
   * i32 victim bucket (-1 for none), u16 victim fingerprint, 4 x u32 relocation-generator state,
   * then buckets x b fingerprints packed f bits each.
   */
  serialize(): Uint8Array {
    const w = new Writer(Kind.Cuckoo).u8(this.fingerprintBits).u8(this.bucketSize).u32(this.buckets).u16(this.maxKicks)
      .u32(this.seedHi).u32(this.seedLo).u32(this.count).u32(this.victimBucket >>> 0).u16(this.victimFp);
    for (const s of this.rng.state()) w.u32(s);
    return w.bytes(packBits(this.slots, this.fingerprintBits)).done();
  }

  static deserialize(bytes: Uint8Array): CuckooFilter {
    const r = new Reader(bytes, Kind.Cuckoo, 'cuckoo filter');
    const f = r.u8(), b = r.u8(), buckets = r.u32(), maxKicks = r.u16();
    check(f >= 4 && f <= 16 && b >= 1 && b <= 8, 'bad shape');
    check(buckets >= 2 && buckets % 2 === 0 && buckets <= Math.ceil(2 ** 28 / (TARGET_LOAD[b]! * b)) + 1, 'bucket count must be even and in range');
    const sh = r.u32(), sl = r.u32(), count = r.u32(), vb = r.u32() | 0, vf = r.u16();
    const st = [r.u32(), r.u32(), r.u32(), r.u32()];
    check(Math.ceil((buckets * b * f) / 8) === r.remaining, 'table size does not match the input');
    const c = new CuckooFilter({ capacity: 1, fingerprintBits: f, bucketSize: b, maxKicks, seed: (BigInt(sh) << 32n) | BigInt(sl) }, buckets);
    c.slots.set(unpackBits(r.bytes(r.remaining), buckets * b, f));
    let used = 0;
    for (const s of c.slots) if (s !== 0) used++;
    check(vb === -1 ? vf === 0 : vb >= 0 && vb < buckets && vf >= 1 && vf < 2 ** f, 'bad victim');
    check(used + (vb >= 0 ? 1 : 0) === count, 'count does not match the table');
    c.count = count; c.victimBucket = vb; c.victimFp = vf;
    c.rng.setState(st);
    return c;
  }
}

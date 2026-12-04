// The binary container shared by every sketch: a four-byte header and little-endian fields.
//
//   offset 0  'S' 'G'      magic
//   offset 2  version      FORMAT_VERSION (1)
//   offset 3  kind         one byte naming the sketch (Kind below)
//   offset 4  body         the sketch's own fields, documented next to its serialise()
//
// Readers check every length against the bytes that remain before they allocate, so a hostile
// input can never make a reader allocate more than a small multiple of its own size, and every
// failure is a SieveglassFormatError.

export const FORMAT_VERSION = 1;

/** Sketch kinds as they appear in byte 3 of the header. */
export const Kind = {
  HyperLogLog: 1, Bloom: 2, CountingBloom: 3, Cuckoo: 4, Xor: 5, CountMin: 6,
  CountSketch: 7, SpaceSaving: 8, TDigest: 9, KLL: 10, MinHash: 11, Reservoir: 12, BBitMinHash: 13,
} as const;
export type Kind = (typeof Kind)[keyof typeof Kind];

/** The only error that a deserialiser throws. */
export class SieveglassFormatError extends Error {
  override readonly name = 'SieveglassFormatError';
}

const fail = (msg: string): never => { throw new SieveglassFormatError(msg); };

/** Appends little-endian fields to a growable buffer. */
export class Writer {
  private buf = new Uint8Array(64);
  private view = new DataView(this.buf.buffer);
  private n = 0;

  constructor(kind: Kind) { this.u8(0x53); this.u8(0x47); this.u8(FORMAT_VERSION); this.u8(kind); }

  private room(k: number): void {
    if (this.n + k <= this.buf.length) return;
    const b = new Uint8Array(Math.max(this.buf.length * 2, this.n + k));
    b.set(this.buf);
    this.buf = b; this.view = new DataView(b.buffer);
  }
  u8(x: number): this { this.room(1); this.buf[this.n++] = x; return this; }
  u16(x: number): this { this.room(2); this.view.setUint16(this.n, x, true); this.n += 2; return this; }
  u32(x: number): this { this.room(4); this.view.setUint32(this.n, x, true); this.n += 4; return this; }
  f64(x: number): this { this.room(8); this.view.setFloat64(this.n, x, true); this.n += 8; return this; }
  /** An unsigned integer below 2^53 in LEB128 (7 bits per byte). */
  varint(x: number): this {
    while (x >= 0x80) { this.u8((x % 0x80) | 0x80); x = Math.floor(x / 0x80); }
    return this.u8(x);
  }
  bytes(b: Uint8Array): this { this.room(b.length); this.buf.set(b, this.n); this.n += b.length; return this; }
  /** A length-prefixed UTF-8 string. */
  str(s: string): this { const b = new TextEncoder().encode(s); return this.varint(b.length).bytes(b); }
  done(): Uint8Array { return this.buf.slice(0, this.n); }
}

/** Reads fields written by Writer; every read is bounds-checked. */
export class Reader {
  private readonly view: DataView;
  private n = 4;

  constructor(private readonly buf: Uint8Array, kind: Kind, what: string) {
    if (!(buf instanceof Uint8Array)) fail('expected a Uint8Array');
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (buf.length < 4 || buf[0] !== 0x53 || buf[1] !== 0x47) fail('not a Sieveglass sketch (bad magic)');
    if (buf[2] !== FORMAT_VERSION) fail(`unsupported format version ${buf[2]}`);
    if (buf[3] !== kind) fail(`not a ${what} (kind byte ${buf[3]})`);
  }

  get remaining(): number { return this.buf.length - this.n; }
  private need(k: number): void { if (k > this.remaining) fail('truncated input'); }
  u8(): number { this.need(1); return this.buf[this.n++]!; }
  u16(): number { this.need(2); const x = this.view.getUint16(this.n, true); this.n += 2; return x; }
  u32(): number { this.need(4); const x = this.view.getUint32(this.n, true); this.n += 4; return x; }
  f64(): number { this.need(8); const x = this.view.getFloat64(this.n, true); this.n += 8; return x; }
  /** A finite double. */
  finite(field: string): number { const x = this.f64(); if (!Number.isFinite(x)) fail(`${field} is not finite`); return x; }
  varint(): number {
    let x = 0, scale = 1;
    for (let i = 0; i < 8; i++) {
      const b = this.u8();
      x += (b & 0x7f) * scale;
      if (b < 0x80) { if (x > Number.MAX_SAFE_INTEGER) fail('varint too large'); return x; }
      scale *= 0x80;
    }
    return fail('varint too long');
  }
  /** A count of items that take at least `minBytes` each, checked against the remaining input. */
  count(minBytes: number, field: string): number {
    const k = this.varint();
    if (k * minBytes > this.remaining) fail(`${field} count ${k} exceeds the input`);
    return k;
  }
  bytes(k: number): Uint8Array { this.need(k); const b = this.buf.slice(this.n, this.n + k); this.n += k; return b; }
  str(): string {
    const k = this.count(1, 'string length');
    try { return new TextDecoder('utf-8', { fatal: true }).decode(this.bytes(k)); } catch { return fail('invalid UTF-8'); }
  }
  /** Checks that the whole input was consumed. */
  end(): void { if (this.remaining !== 0) fail(`${this.remaining} trailing bytes`); }
}

/** Throws a SieveglassFormatError unless `ok`. */
export function check(ok: boolean, msg: string): asserts ok { if (!ok) fail(msg); }

/** Packs unsigned integers of `bits` bits each (1 to 16), least significant bit first. */
export function packBits(values: ArrayLike<number>, bits: number): Uint8Array {
  const out = new Uint8Array(Math.ceil((values.length * bits) / 8));
  for (let i = 0, bit = 0; i < values.length; i++, bit += bits) {
    let v = values[i]!, pos = bit;
    for (let left = bits; left > 0;) {
      const j = pos >>> 3, sh = pos & 7, take = Math.min(8 - sh, left);
      out[j]! |= (v & ((1 << take) - 1)) << sh;
      v >>>= take; pos += take; left -= take;
    }
  }
  return out;
}

/** Inverse of packBits: `n` values of `bits` bits from `bytes`. */
export function unpackBits(bytes: Uint8Array, n: number, bits: number): Uint16Array {
  const out = new Uint16Array(n);
  for (let i = 0, bit = 0; i < n; i++, bit += bits) {
    let v = 0, pos = bit, got = 0;
    while (got < bits) {
      const j = pos >>> 3, sh = pos & 7, take = Math.min(8 - sh, bits - got);
      v |= ((bytes[j]! >>> sh) & ((1 << take) - 1)) << got;
      pos += take; got += take;
    }
    out[i] = v;
  }
  return out;
}

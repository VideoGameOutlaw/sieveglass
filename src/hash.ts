// xxHash64 (Yann Collet) in 32-bit limb arithmetic, plus the byte encoding of keys.
//
// Every 64-bit value is a pair (hi, lo) of unsigned 32-bit numbers. Products are formed from
// 16-bit pieces so that no intermediate exceeds 2^53, and `Math.imul` supplies the cross terms
// that only matter modulo 2^32. No BigInt on the hot path.

/** A key that a sketch can hash: a string (UTF-8), a number (IEEE-754 double) or raw bytes. */
export type Key = string | number | Uint8Array;

/** The last 64-bit result, written by `xxh64Into` and `hashKey`. */
export const H = { hi: 0, lo: 0 };

// Scratch registers for the limb arithmetic.
let RH = 0, RL = 0;

const P1H = 0x9e3779b1, P1L = 0x85ebca87;
const P2H = 0xc2b2ae3d, P2L = 0x27d4eb4f;
const P3H = 0x165667b1, P3L = 0x9e3779f9;
const P4H = 0x85ebca77, P4L = 0xc2b2ae63;
const P5H = 0x27d4eb2f, P5L = 0x165667c5;

/** RH:RL = (ah:al * bh:bl) mod 2^64. */
function mul(ah: number, al: number, bh: number, bl: number): void {
  const a0 = al & 0xffff, a1 = al >>> 16, b0 = bl & 0xffff, b1 = bl >>> 16;
  const p00 = a0 * b0, p01 = a0 * b1, p10 = a1 * b0, p11 = a1 * b1;
  const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
  RL = (((mid & 0xffff) << 16) | (p00 & 0xffff)) >>> 0;
  RH = (p11 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16) + Math.imul(al, bh) + Math.imul(ah, bl)) >>> 0;
}

/** RH:RL = ah:al + bh:bl mod 2^64. */
function add(ah: number, al: number, bh: number, bl: number): void {
  const lo = al + bl;
  RL = lo >>> 0;
  RH = (ah + bh + (lo > 0xffffffff ? 1 : 0)) >>> 0;
}

/** RH:RL = rotate-left(h:l, r) for 0 < r < 32. */
function rotl(h: number, l: number, r: number): void {
  RH = ((h << r) | (l >>> (32 - r))) >>> 0;
  RL = ((l << r) | (h >>> (32 - r))) >>> 0;
}

/** RH:RL = rotl(acc + input * P2, 31) * P1: the xxHash64 round. */
function round(ah: number, al: number, ih: number, il: number): void {
  mul(ih, il, P2H, P2L);
  add(ah, al, RH, RL);
  rotl(RH, RL, 31);
  mul(RH, RL, P1H, P1L);
}

const rd32 = (b: Uint8Array, i: number): number => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;

/**
 * xxHash64 of `data[0, len)` with the 64-bit seed `seedHi:seedLo`; the result goes to `H`.
 * Matches the reference XXH64 bit for bit (see the test vectors in test/hash.test.ts).
 */
export function xxh64Into(data: Uint8Array, len: number, seedHi: number, seedLo: number): void {
  let i = 0, hh: number, hl: number;
  if (len >= 32) {
    add(seedHi, seedLo, P1H, P1L); add(RH, RL, P2H, P2L);
    let v1h = RH, v1l = RL;
    add(seedHi, seedLo, P2H, P2L);
    let v2h = RH, v2l = RL;
    let v3h = seedHi, v3l = seedLo;
    // seed - P1 = seed + (2^64 - P1)
    add(seedHi, seedLo, (~P1H) >>> 0, (~P1L) >>> 0); add(RH, RL, 0, 1);
    let v4h = RH, v4l = RL;
    const limit = len - 32;
    do {
      round(v1h, v1l, rd32(data, i + 4), rd32(data, i)); v1h = RH; v1l = RL;
      round(v2h, v2l, rd32(data, i + 12), rd32(data, i + 8)); v2h = RH; v2l = RL;
      round(v3h, v3l, rd32(data, i + 20), rd32(data, i + 16)); v3h = RH; v3l = RL;
      round(v4h, v4l, rd32(data, i + 28), rd32(data, i + 24)); v4h = RH; v4l = RL;
      i += 32;
    } while (i <= limit);
    rotl(v1h, v1l, 1); hh = RH; hl = RL;
    rotl(v2h, v2l, 7); add(hh, hl, RH, RL); hh = RH; hl = RL;
    rotl(v3h, v3l, 12); add(hh, hl, RH, RL); hh = RH; hl = RL;
    rotl(v4h, v4l, 18); add(hh, hl, RH, RL); hh = RH; hl = RL;
    for (const [vh, vl] of [[v1h, v1l], [v2h, v2l], [v3h, v3l], [v4h, v4l]] as const) {
      round(0, 0, vh, vl);
      mul((hh ^ RH) >>> 0, (hl ^ RL) >>> 0, P1H, P1L);
      add(RH, RL, P4H, P4L); hh = RH; hl = RL;
    }
  } else {
    add(seedHi, seedLo, P5H, P5L); hh = RH; hl = RL;
  }
  add(hh, hl, Math.floor(len / 0x100000000) >>> 0, len >>> 0); hh = RH; hl = RL;
  while (i + 8 <= len) {
    round(0, 0, rd32(data, i + 4), rd32(data, i));
    rotl((hh ^ RH) >>> 0, (hl ^ RL) >>> 0, 27);
    mul(RH, RL, P1H, P1L); add(RH, RL, P4H, P4L); hh = RH; hl = RL;
    i += 8;
  }
  if (i + 4 <= len) {
    mul(0, rd32(data, i), P1H, P1L);
    rotl((hh ^ RH) >>> 0, (hl ^ RL) >>> 0, 23);
    mul(RH, RL, P2H, P2L); add(RH, RL, P3H, P3L); hh = RH; hl = RL;
    i += 4;
  }
  while (i < len) {
    mul(0, data[i]!, P5H, P5L);
    rotl((hh ^ RH) >>> 0, (hl ^ RL) >>> 0, 11);
    mul(RH, RL, P1H, P1L); hh = RH; hl = RL;
    i++;
  }
  // Avalanche.
  hl = (hl ^ (hh >>> 1)) >>> 0;
  mul(hh, hl, P2H, P2L); hh = RH; hl = RL;
  hl = (hl ^ ((hl >>> 29) | (hh << 3))) >>> 0; hh = (hh ^ (hh >>> 29)) >>> 0;
  mul(hh, hl, P3H, P3L); hh = RH; hl = RL;
  H.hi = hh;
  H.lo = (hl ^ hh) >>> 0;
}

// ---- Key encoding -------------------------------------------------------------------------

let scratch = new Uint8Array(256);
const f64 = new Float64Array(1);
const f64Bytes = new Uint8Array(f64.buffer);
const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * Writes the UTF-8 encoding of `s` into the scratch buffer and returns its length. Lone surrogates
 * become U+FFFD, as with `TextEncoder`.
 */
function utf8(s: string): number {
  if (scratch.length < s.length * 3) scratch = new Uint8Array(s.length * 3);
  const b = scratch;
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c < 0x80) { b[n++] = c; continue; }
    if (c < 0x800) { b[n++] = 0xc0 | (c >> 6); b[n++] = 0x80 | (c & 63); continue; }
    if (c >= 0xd800 && c <= 0xdfff) {
      const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (c <= 0xdbff && d >= 0xdc00 && d <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
        i++;
        b[n++] = 0xf0 | (c >> 18); b[n++] = 0x80 | ((c >> 12) & 63);
        b[n++] = 0x80 | ((c >> 6) & 63); b[n++] = 0x80 | (c & 63);
        continue;
      }
      c = 0xfffd;
    }
    b[n++] = 0xe0 | (c >> 12); b[n++] = 0x80 | ((c >> 6) & 63); b[n++] = 0x80 | (c & 63);
  }
  return n;
}

/**
 * The bytes a key is hashed as. Strings: UTF-8. Numbers: the 8 bytes of the IEEE-754 double in
 * little-endian order, with -0 written as +0 and every NaN as 0x7ff8000000000000. Bytes: as given.
 */
export function keyBytes(key: Key): Uint8Array {
  if (typeof key === 'string') { const n = utf8(key); return scratch.slice(0, n); }
  if (typeof key === 'number') { numberBytes(key); return f64Bytes.slice(); }
  if (key instanceof Uint8Array) return key;
  return badKey(key);
}

/**
 * Anything else (bigint, boolean, objects, other typed arrays) is refused rather than hashed: a
 * bigint or a boolean has no `length`, so it would otherwise hash like the empty input.
 */
function badKey(key: unknown): never {
  throw new TypeError(`keys must be strings, numbers or Uint8Arrays, not ${typeof key === 'object' ? Object.prototype.toString.call(key) : typeof key}; convert a bigint with String() or to bytes`);
}

function numberBytes(x: number): void {
  f64[0] = x === 0 ? 0 : x;
  if (x !== x) { f64Bytes.fill(0); f64Bytes[6] = 0xf8; f64Bytes[7] = 0x7f; return; }
  if (!littleEndian) f64Bytes.reverse();
}

/** Hashes a key with xxHash64 and the seed `seedHi:seedLo`; the 64-bit result goes to `H`. */
export function hashKey(key: Key, seedHi: number, seedLo: number): void {
  if (typeof key === 'string') {
    const n = utf8(key); // may replace the scratch buffer, so encode before reading it
    xxh64Into(scratch, n, seedHi, seedLo);
  }
  else if (typeof key === 'number') { numberBytes(key); xxh64Into(f64Bytes, 8, seedHi, seedLo); }
  else if (key instanceof Uint8Array) xxh64Into(key, key.length, seedHi, seedLo);
  else badKey(key);
}

/** A 64-bit seed split into limbs. Accepts an integer in [0, 2^53) or a bigint in [0, 2^64). */
export function seedLimbs(seed: number | bigint): [number, number] {
  if (typeof seed === 'bigint') {
    if (seed < 0n || seed >= 1n << 64n) throw new RangeError('seed must be in [0, 2^64)');
    return [Number(seed >> 32n), Number(seed & 0xffffffffn)];
  }
  if (!Number.isSafeInteger(seed) || seed < 0) throw new RangeError('seed must be a non-negative safe integer or a bigint');
  return [Math.floor(seed / 0x100000000), seed >>> 0];
}

/** xxHash64 of a key as a bigint: the convenient, slower form. */
export function hash64(key: Key, seed: number | bigint = 0): bigint {
  const [sh, sl] = seedLimbs(seed);
  hashKey(key, sh, sl);
  return (BigInt(H.hi) << 32n) | BigInt(H.lo);
}

/** Number of leading zero bits of the 64-bit value hi:lo (64 for zero). */
export function clz64(hi: number, lo: number): number {
  return hi !== 0 ? Math.clz32(hi) : 32 + Math.clz32(lo);
}

/** MurmurHash3's 32-bit finaliser: a bijective mixer of 32-bit integers. */
export function fmix32(h: number): number {
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clz64, hash64, keyBytes } from '../src/hash.js';
import { Rng } from '../src/rng.js';

const M = (1n << 64n) - 1n;
const P1 = 0x9e3779b185ebca87n, P2 = 0xc2b2ae3d27d4eb4fn, P3 = 0x165667b19e3779f9n, P4 = 0x85ebca77c2b2ae63n, P5 = 0x27d4eb2f165667c5n;
const rotl = (x: bigint, r: number): bigint => ((x << BigInt(r)) | (x >> BigInt(64 - r))) & M;
const round = (a: bigint, i: bigint): bigint => (rotl((a + i * P2) & M, 31) * P1) & M;
const le = (b: Uint8Array, i: number, n: number): bigint => { let v = 0n; for (let j = n - 1; j >= 0; j--) v = (v << 8n) | BigInt(b[i + j]!); return v; };

/** XXH64 written directly from the specification in BigInt, as an independent reference. */
function reference(b: Uint8Array, seed: bigint): bigint {
  let i = 0, h: bigint;
  const n = b.length;
  if (n >= 32) {
    const v = [(seed + P1 + P2) & M, (seed + P2) & M, seed, (seed - P1) & M];
    for (; i + 32 <= n; i += 32) for (let j = 0; j < 4; j++) v[j] = round(v[j]!, le(b, i + 8 * j, 8));
    h = (rotl(v[0]!, 1) + rotl(v[1]!, 7) + rotl(v[2]!, 12) + rotl(v[3]!, 18)) & M;
    for (const x of v) h = ((h ^ round(0n, x)) * P1 + P4) & M;
  } else h = (seed + P5) & M;
  h = (h + BigInt(n)) & M;
  for (; i + 8 <= n; i += 8) { h ^= round(0n, le(b, i, 8)); h = (rotl(h, 27) * P1 + P4) & M; }
  if (i + 4 <= n) { h ^= (le(b, i, 4) * P1) & M; h = (rotl(h, 23) * P2 + P3) & M; i += 4; }
  for (; i < n; i++) { h ^= (BigInt(b[i]!) * P5) & M; h = (rotl(h, 11) * P1) & M; }
  h ^= h >> 33n; h = (h * P2) & M; h ^= h >> 29n; h = (h * P3) & M; h ^= h >> 32n;
  return h;
}

test('xxHash64 matches published test vectors', () => {
  const strings: [string, bigint][] = [
    ['', 0xef46db3751d8e999n], ['a', 0xd24ec4f1a98c6e5bn], ['abc', 0x44bc2cf5ad770999n],
    ['as', 0x1c330fb2d66be179n], ['asd', 0x631c37ce72a97393n], ['asdf', 0x415872f599cea71en],
    ['Call me Ishmael. Some years ago--never mind how long precisely-', 0x02a2e85470d6fd96n],
  ];
  for (const [s, h] of strings) assert.equal(hash64(s), h, JSON.stringify(s));
  // The xxhsum sanity buffer: byte i = top byte of PRIME32 * PRIME64^i.
  const buf = new Uint8Array(222);
  let g = 2654435761n;
  for (let i = 0; i < buf.length; i++) { buf[i] = Number(g >> 56n); g = (g * 11400714785074694797n) & M; }
  const vectors: [number, bigint, bigint][] = [
    [0, 0n, 0xef46db3751d8e999n], [0, 2654435761n, 0xac75fda2929b17efn], [1, 0n, 0xe934a84adb052768n],
    [1, 2654435761n, 0x5014607643a9b4c3n], [14, 0n, 0x8282dcc4994e35c8n], [14, 2654435761n, 0xc3bd6bf63deb6df0n],
    [222, 0n, 0xb641ae8cb691c174n], [222, 2654435761n, 0x20cb8ab7ae10c14an],
  ];
  for (const [len, seed, h] of vectors) assert.equal(hash64(buf.subarray(0, len), seed), h, `len ${len} seed ${seed}`);
});

test('the limb implementation equals the BigInt reference on random inputs and seeds', () => {
  const rng = new Rng(7);
  for (let t = 0; t < 2000; t++) {
    const b = new Uint8Array(t % 131);
    for (let i = 0; i < b.length; i++) b[i] = rng.below(256);
    const seed = (BigInt(rng.u32()) << 32n) | BigInt(rng.u32());
    assert.equal(hash64(b, seed), reference(b, seed));
  }
});

test('keys are encoded as documented', () => {
  assert.deepEqual([...keyBytes('é€😀')], [0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80]);
  assert.deepEqual([...keyBytes('a\ud800b')], [0x61, 0xef, 0xbf, 0xbd, 0x62]);
  assert.deepEqual([...keyBytes(1)], [0, 0, 0, 0, 0, 0, 0xf0, 0x3f]);
  assert.deepEqual(keyBytes(-0), keyBytes(0));
  assert.deepEqual([...keyBytes(NaN)], [0, 0, 0, 0, 0, 0, 0xf8, 0x7f]);
  const enc = new TextEncoder();
  for (const s of ['', 'hello', 'Größe', '日本語', 'x'.repeat(1000)]) assert.equal(hash64(s, 5), hash64(enc.encode(s), 5));
  assert.equal(hash64(2.5), reference(new Uint8Array(new Float64Array([2.5]).buffer), 0n));
  assert.notEqual(hash64('1'), hash64(1));
  assert.throws(() => hash64('a', -1), RangeError);
});

test('unsupported key types are refused instead of hashing like the empty input', () => {
  // A bigint or boolean has no length; hashed as bytes, every one of them gave hash64('').
  for (const k of [1n, 2n, true, false, null, undefined, {}, [1, 2], new Uint16Array([1]), new Uint8ClampedArray(1)]) {
    assert.throws(() => hash64(k as never), TypeError, String(k));
    assert.throws(() => keyBytes(k as never), TypeError, String(k));
  }
  assert.equal(hash64(Buffer.from('abc')), hash64('abc')); // a Buffer is a Uint8Array
});

test('strings hash as given: NFC and NFD forms differ, surrogate pairs are one code point', () => {
  const nfc = 'caf\u00e9', nfd = 'cafe\u0301';
  assert.equal(nfc.normalize('NFD'), nfd);
  assert.notEqual(hash64(nfc), hash64(nfd));
  assert.equal(hash64(nfd.normalize('NFC')), hash64(nfc));
  assert.deepEqual([...keyBytes('\ud83d\ude00')], [0xf0, 0x9f, 0x98, 0x80]);
  assert.deepEqual([...keyBytes('\ude00\ud83d')], [0xef, 0xbf, 0xbd, 0xef, 0xbf, 0xbd]); // reversed pair: two lone surrogates
});

test('clz64 counts across both halves', () => {
  assert.equal(clz64(0, 0), 64);
  assert.equal(clz64(1, 0), 31);
  assert.equal(clz64(0, 1), 63);
  assert.equal(clz64(0x80000000, 0), 0);
});

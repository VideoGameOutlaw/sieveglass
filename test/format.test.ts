import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BloomFilter, CountingBloomFilter } from '../src/bloom.js';
import { CountMinSketch, CountSketch } from '../src/countmin.js';
import { CuckooFilter } from '../src/cuckoo.js';
import { packBits, SieveglassFormatError, unpackBits } from '../src/format.js';
import { HyperLogLog } from '../src/hll.js';
import { KLLSketch } from '../src/kll.js';
import { BBitMinHash, MinHash } from '../src/minhash.js';
import { ReservoirSample } from '../src/reservoir.js';
import { Rng } from '../src/rng.js';
import { SpaceSaving } from '../src/spacesaving.js';
import { TDigest } from '../src/tdigest.js';
import { XorFilter } from '../src/xor.js';

interface Case { name: string; bytes: Uint8Array; read: (b: Uint8Array) => unknown; query: (s: never) => unknown }

/** One populated instance of every sketch, with a reader and a query that exercises the decoded state. */
function cases(): Case[] {
  const out: Case[] = [];
  const add = <T>(name: string, bytes: Uint8Array, read: (b: Uint8Array) => T, query: (s: T) => unknown): void => { out.push({ name, bytes, read, query: query as (s: never) => unknown }); };
  const sparse = new HyperLogLog({ precision: 10 }), dense = new HyperLogLog({ precision: 6 });
  for (let i = 0; i < 100; i++) { sparse.add(i); dense.add(i); }
  dense.toDense();
  add('HLL sparse', sparse.serialize(), HyperLogLog.deserialize, s => [s.estimate(), s.estimateHllpp(), s.registers()]);
  add('HLL dense', dense.serialize(), HyperLogLog.deserialize, s => [s.estimate(), s.estimateHllpp()]);
  const bloom = new BloomFilter({ bits: 301, hashes: 3 }), cb = new CountingBloomFilter({ bits: 101, hashes: 3 });
  for (let i = 0; i < 40; i++) { bloom.add(i); cb.add(i); }
  add('Bloom', bloom.serialize(), BloomFilter.deserialize, s => [s.has(1), s.estimateCount()]);
  add('counting Bloom', cb.serialize(), CountingBloomFilter.deserialize, s => [s.has(1), s.remove(1)]);
  const ck = new CuckooFilter({ capacity: 64, fingerprintBits: 7 });
  for (let i = 0; i < 50; i++) ck.add(i);
  add('cuckoo', ck.serialize(), CuckooFilter.deserialize, s => [s.has(3), s.add(99), s.remove(3)]);
  add('xor', XorFilter.build(['a', 'b', 'c', 'd']).serialize(), XorFilter.deserialize, s => s.has('a'));
  const cm = new CountMinSketch({ width: 16, depth: 3, conservative: true }), cs = new CountSketch({ width: 16, depth: 3 });
  for (let i = 0; i < 100; i++) { cm.add(i % 9); cs.add(i % 9, -1); }
  add('Count-Min', cm.serialize(), CountMinSketch.deserialize, s => s.estimate(3));
  add('Count Sketch', cs.serialize(), CountSketch.deserialize, s => [s.estimate(3), s.estimateF2()]);
  const ss = new SpaceSaving(4);
  for (let i = 0; i < 30; i++) ss.add(i % 3 ? `k${i % 7}` : i % 5);
  add('Space-Saving', ss.serialize(), SpaceSaving.deserialize, s => [s.top(), s.add('z'), s.estimate('k1')]);
  const td = new TDigest(20), kll = new KLLSketch(8, 3);
  for (let i = 0; i < 300; i++) { td.add(i % 17); kll.add(i % 23); }
  add('t-digest', td.serialize(), TDigest.deserialize, s => [s.quantile(0.5), s.cdf(3), s.add(1).quantile(0.1)]);
  add('KLL', kll.serialize(), KLLSketch.deserialize, s => [s.quantile(0.5), s.rank(4), s.add(2).quantile(0.9)]);
  const mh = new MinHash(8);
  for (let i = 0; i < 20; i++) mh.add(i);
  add('MinHash', mh.serialize(), MinHash.deserialize, s => s.jaccard(s));
  add('b-bit MinHash', mh.toBBit(3).serialize(), BBitMinHash.deserialize, s => s.jaccard(s));
  const rs = new ReservoirSample(3, 1);
  for (let i = 0; i < 50; i++) rs.add(i % 2 ? i : `s${i}`);
  add('reservoir', rs.serialize(), ReservoirSample.deserialize, s => [s.sample(), s.add(1)]);
  return out;
}

test('every sketch round-trips: same bytes after decode and re-encode', () => {
  for (const c of cases()) {
    const s = c.read(c.bytes) as { serialize(): Uint8Array };
    assert.deepEqual(s.serialize(), c.bytes, c.name);
  }
});

test('decoded sketches answer exactly like the originals', () => {
  const h = new HyperLogLog({ precision: 12 }), k = new KLLSketch(50, 1), t = new TDigest(), f = new CuckooFilter({ capacity: 1000 });
  for (let i = 0; i < 20000; i++) { h.add(i); k.add(i % 977); t.add(Math.sqrt(i)); if (i < 900) f.add(i); }
  const h2 = HyperLogLog.deserialize(h.serialize()), k2 = KLLSketch.deserialize(k.serialize()), t2 = TDigest.deserialize(t.serialize()), f2 = CuckooFilter.deserialize(f.serialize());
  assert.equal(h2.estimate(), h.estimate());
  for (const q of [0.01, 0.5, 0.99]) { assert.equal(k2.quantile(q), k.quantile(q)); assert.equal(t2.quantile(q), t.quantile(q)); }
  for (let i = 0; i < 2000; i++) assert.equal(f2.has(i), f.has(i));
  // The relocation generator state travels too: the same later inserts give the same table.
  for (let i = 900; i < 1000; i++) { f.add(i); f2.add(i); }
  assert.deepEqual(f2.serialize(), f.serialize());
});

test('fuzzed inputs either decode to a working sketch or throw SieveglassFormatError', () => {
  const rng = new Rng(2026);
  let decoded = 0, rejected = 0;
  for (const c of cases()) {
    for (let t = 0; t < 1500; t++) {
      const b = c.bytes.slice();
      let input: Uint8Array;
      switch (t % 5) {
        case 0: { const i = rng.below(b.length); b[i]! ^= 1 << rng.below(8); input = b; break; }
        case 1: { const i = 4 + rng.below(Math.max(1, b.length - 4)); b[i] = rng.below(256); input = b; break; }
        case 2: input = b.subarray(0, rng.below(b.length)); break;
        case 3: { const extra = new Uint8Array(1 + rng.below(8)).map(() => rng.below(256)); input = new Uint8Array([...b, ...extra]); break; }
        default: { const r = new Uint8Array(rng.below(64)).map(() => rng.below(256)); r.set(b.subarray(0, Math.min(4, r.length))); input = r; }
      }
      let s: unknown;
      try { s = c.read(input); } catch (e) {
        assert.ok(e instanceof SieveglassFormatError, `${c.name}: ${String(e)}`);
        rejected++;
        continue;
      }
      decoded++;
      c.query(s as never);
    }
  }
  assert.ok(decoded > 0 && rejected > 0);
});

test('hostile sizes are rejected before allocating', () => {
  const hll = new Uint8Array([0x53, 0x47, 1, 1, 18, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0x7f]);
  assert.throws(() => HyperLogLog.deserialize(hll), SieveglassFormatError);
  const bloom = new Uint8Array([0x53, 0x47, 1, 2, 0xff, 0xff, 0xff, 0xff, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.throws(() => BloomFilter.deserialize(bloom), SieveglassFormatError);
  const td = new Uint8Array([0x53, 0x47, 1, 9, ...new Uint8Array(new Float64Array([100, 0, 1]).buffer), 0xff, 0xff, 0xff, 0xff, 0x0f]);
  assert.throws(() => TDigest.deserialize(td), SieveglassFormatError);
  assert.throws(() => KLLSketch.deserialize(new Uint8Array([0x53, 0x47, 2, 10])), /version/);
  assert.throws(() => KLLSketch.deserialize(new BloomFilter({ bits: 8, hashes: 1 }).serialize()), /not a KLL/);
  const start = performance.now();
  for (let i = 0; i < 100; i++) try { CountMinSketch.deserialize(new Uint8Array([0x53, 0x47, 1, 6, 0, 0, 0, 4, 64])); } catch { /* expected */ }
  assert.ok(performance.now() - start < 1000);
});

test('structure-aware fuzzing: valid headers with absurd lengths and counts', () => {
  // Overwrite 1, 2, 4 or 8 bytes after the header with extreme values (0xff.., 0x7f.., 0x80..),
  // which turns length, count and shape fields into huge numbers; every reader must refuse cheaply.
  const rng = new Rng(77), fills = [0xff, 0x7f, 0x80, 0x00, 0x01];
  const start = performance.now();
  let decoded = 0;
  for (const c of cases()) {
    for (let t = 0; t < 600; t++) {
      const b = c.bytes.slice(), width = [1, 2, 4, 8][t % 4]!, at = 4 + rng.below(Math.max(1, Math.min(40, b.length - 4)));
      for (let j = 0; j < width && at + j < b.length; j++) b[at + j] = fills[rng.below(fills.length)]!;
      let s: unknown;
      try { s = c.read(b); } catch (e) {
        assert.ok(e instanceof SieveglassFormatError, `${c.name}: ${String(e)}`);
        continue;
      }
      decoded++;
      c.query(s as never);
    }
  }
  assert.ok(decoded > 0);
  assert.ok(performance.now() - start < 20000, 'decoding hostile inputs took too long');
});

test('every reader refuses a newer format version and a different kind', () => {
  const all = cases();
  for (const c of all) {
    const newer = c.bytes.slice();
    newer[2] = 2;
    assert.throws(() => c.read(newer), (e: unknown) => e instanceof SieveglassFormatError && /version 2/.test(e.message), c.name);
    for (const o of all) if (o.bytes[3] !== c.bytes[3]) assert.throws(() => c.read(o.bytes), SieveglassFormatError, `${o.name} read as ${c.name}`);
  }
});

test('MinHash and b-bit MinHash have distinct kinds, so neither decodes as the other', () => {
  // With a shared kind byte, the 8-bit signature of a k = 31775 MinHash decoded as a MinHash.
  const m = new MinHash(31775);
  for (let i = 0; i < 100; i++) m.add(i);
  const bb = m.toBBit(8).serialize();
  assert.throws(() => MinHash.deserialize(bb), SieveglassFormatError);
  assert.throws(() => BBitMinHash.deserialize(m.serialize()), SieveglassFormatError);
  assert.deepEqual(BBitMinHash.deserialize(bb).values, m.toBBit(8).values);
});

test('merging sketches with different parameters throws a RangeError', () => {
  const pairs: [string, () => unknown][] = [
    ['HLL precision', () => new HyperLogLog({ precision: 10 }).merge(new HyperLogLog({ precision: 11 }))],
    ['HLL seed', () => new HyperLogLog({ seed: 1 }).merge(new HyperLogLog({ seed: 2 }))],
    ['Bloom bits', () => new BloomFilter({ bits: 64, hashes: 3 }).merge(new BloomFilter({ bits: 65, hashes: 3 }))],
    ['Bloom type', () => new BloomFilter({ bits: 64, hashes: 3 }).merge(new CountingBloomFilter({ bits: 64, hashes: 3 }) as never)],
    ['counting Bloom seed', () => new CountingBloomFilter({ bits: 64, hashes: 3, seed: 1 }).merge(new CountingBloomFilter({ bits: 64, hashes: 3 }))],
    ['Count-Min depth', () => new CountMinSketch({ width: 8, depth: 2 }).merge(new CountMinSketch({ width: 8, depth: 3 }))],
    ['Count-Min vs Count Sketch', () => new CountMinSketch({ width: 8, depth: 2 }).merge(new CountSketch({ width: 8, depth: 2 }) as never)],
    ['Count Sketch seed', () => new CountSketch({ width: 8, depth: 2, seed: 5 }).merge(new CountSketch({ width: 8, depth: 2 }))],
    ['KLL k', () => new KLLSketch(100).merge(new KLLSketch(200))],
    ['MinHash k', () => new MinHash(16).merge(new MinHash(17))],
    ['MinHash seed', () => new MinHash(16, 1).jaccard(new MinHash(16, 2))],
    ['b-bit b', () => new MinHash(16).toBBit(2).jaccard(new MinHash(16).toBBit(3))],
    ['Space-Saving k', () => new SpaceSaving(4).merge(new SpaceSaving(5))],
    ['reservoir k', () => new ReservoirSample(4).merge(new ReservoirSample(5))],
  ];
  for (const [name, f] of pairs) assert.throws(f, RangeError, name);
});

test('reservoir state that would stop sampling is rejected', () => {
  const r = new ReservoirSample<number>(3, 1);
  for (let i = 0; i < 100; i++) r.add(i);
  const b = r.serialize(), view = new DataView(b.buffer);
  // Body: u32 k at 4, f64 seen at 8, f64 next at 16, f64 w at 24.
  const stale = b.slice(); new DataView(stale.buffer).setFloat64(16, 50, true); // next < seen: no later item would enter
  assert.throws(() => ReservoirSample.deserialize(stale), SieveglassFormatError);
  const zeroW = b.slice(); new DataView(zeroW.buffer).setFloat64(24, 0, true);
  assert.throws(() => ReservoirSample.deserialize(zeroW), SieveglassFormatError);
  assert.ok(view.getFloat64(16, true) >= 100);
  assert.deepEqual(ReservoirSample.deserialize(b).serialize(), b);
});

test('cuckoo maxKicks is validated, so it survives its u16 field', () => {
  assert.throws(() => new CuckooFilter({ capacity: 100, maxKicks: 100000 }), RangeError);
  assert.throws(() => new CuckooFilter({ capacity: 100, maxKicks: -1 }), RangeError);
  assert.equal(CuckooFilter.deserialize(new CuckooFilter({ capacity: 100, maxKicks: 65535 }).serialize()).maxKicks, 65535);
});

test('bit packing round-trips every width', () => {
  const rng = new Rng(5);
  for (let bits = 1; bits <= 16; bits++) {
    const v = Array.from({ length: 37 }, () => rng.below(2 ** bits));
    assert.deepEqual([...unpackBits(packBits(v, bits), v.length, bits)], v);
  }
});

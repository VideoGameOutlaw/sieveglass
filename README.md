# Sieveglass

[Open the live demo](https://videogameoutlaw.github.io/sieveglass/)

Sieveglass is a library of probabilistic data structures for streams in strict TypeScript with no runtime dependencies: HyperLogLog++, Bloom, counting Bloom, cuckoo and xor filters, Count-Min, Count Sketch, Space-Saving, t-digest, KLL, MinHash and reservoir sampling, each with a stated error guarantee that the test suite checks against exact answers.

> Built by Claude Opus 5.5, published as an experiment.

![The demo page: a HyperLogLog after 12,000 Zipf-distributed items, its estimate tracking the exact distinct count inside the shaded error band, the 1,024 registers as a grid and a histogram of register values, and a memory bar comparing 782 bytes of sketch with about 28.5 KB for an exact set](docs/page.png)

## Features

- **Own 64-bit hash.** xxHash64 in 32-bit limb arithmetic (no BigInt on the hot path), seeded, checked against published test vectors and an independent BigInt implementation. Strings hash as UTF-8, numbers as their IEEE-754 bytes.
- **Cardinality.** HyperLogLog with the HLL++ changes: 64-bit hash, a sparse representation at precision 25, and bias correction from a bias table derived here by a documented simulation. Ertl's improved estimator is the default.
- **Membership.** Bloom filter with optimal k and Kirsch–Mitzenmacher double hashing; counting Bloom filter with 4-bit counters and deletes; cuckoo filter with deletes and a victim slot; xor filter (Graf and Lemire) built statically.
- **Frequency.** Count-Min with optional conservative update, Count Sketch (turnstile, median of rows), Space-Saving heavy hitters with mergeable summaries.
- **Quantiles.** t-digest (merging variant, k1 scale function) and KLL with lazy compaction and random parity.
- **Similarity and sampling.** MinHash, b-bit MinHash, reservoir sampling with Li's Algorithm L.
- **Merge** where the algorithm defines one; exact where it can be (HyperLogLog registers, Bloom bits, Count-Min and Count Sketch counters, MinHash slots).
- **Compact binary format** with a version byte for every sketch. Deserialisers validate everything, allocate no more than the input justifies, and throw only `SieveglassFormatError`; they are fuzzed.
- **Planted bugs.** Thirteen deliberate bugs, each caught by the tests.
- **The page** streams seeded synthetic data through a sketch at an adjustable speed and shows the estimate against the exact answer with its error band, the sketch's internals (HyperLogLog registers, Bloom bits, cuckoo buckets, Count-Min counters, KLL compactors, t-digest centroids) and its size next to an exact structure.

## Quick start

```ts
import { HyperLogLog, BloomFilter, CountMinSketch, KLLSketch, SieveglassFormatError } from 'sieveglass';
// or one sketch only: import { HyperLogLog } from 'sieveglass/hll';

const hll = new HyperLogLog({ precision: 14 });          // 16,384 registers, 0.81 % standard error
for (const user of visits) hll.add(user);
hll.estimate();                                          // Ertl's estimator; estimateHllpp() for HLL++

const seen = BloomFilter.forCapacity(1_000_000, 0.01);   // 9,585,059 bits, 7 hashes
seen.add('alice'); seen.has('alice');                    // true; false positives about 1 %

const cm = CountMinSketch.forError(0.001, 0.01, { conservative: true });
cm.add('GET /'); cm.estimate('GET /');                   // never below the true count

const kll = new KLLSketch(200);
for (const ms of latencies) kll.add(ms);
kll.quantile(0.99);                                      // rank error about 1.33 % of N

const bytes = hll.serialize();                           // 'S' 'G' version kind, then fields
HyperLogLog.deserialize(bytes).merge(hll);               // throws only SieveglassFormatError on bad input
```

Commands (Node 22.18 or later):

```sh
npm ci
npm test            # compile with tsc, then node --test (about 3 s)
npm run planted     # thirteen planted bugs, each must be caught (about 30 s)
npm run verify      # the error table below, with more trials (about a minute)
npm run bench       # throughput and sizes
npm run bias-table  # regenerate src/hll-bias.ts (about 10 s)
npm run build       # library in lib/, page in web/dist/
npm run e2e         # Playwright page tests (Chromium)
```

## How it works

Every sketch hashes a key once to 64 bits and spends the two 32-bit halves according to its
algorithm. The details, with the departures from each paper, are in
[docs/DESIGN.md](docs/DESIGN.md); in short:

- **HyperLogLog** keeps, for each of 2^p registers, the largest "number of leading zeros plus one"
  among the hashes that land in it. Few distinct items stay in a sorted list of precision-25
  entries (near exact, by linear counting) until the list would outgrow the registers; conversion
  to registers is exact. Ertl's estimator reads the histogram of register values; the HLL++
  estimator subtracts a bias interpolated from this project's own simulated table.
- **Bloom filters** set k bits `(h1 + i h2) mod m`. The **cuckoo filter** stores a 12-bit (default)
  fingerprint in one of two buckets, `i + h(fp)` from an even bucket and `i - h(fp)` from an odd
  one (h(fp) odd, bucket count even, so the map is an involution for any table size), moving
  fingerprints cuckoo-style when both are full. The **xor filter** solves `fp(x) = B[h0] xor B[h1]
  xor B[h2]` for all keys at once by peeling a random hypergraph.
- **Count-Min** takes the minimum of d counters; conservative update only raises counters that are
  below the new estimate. **Count Sketch** adds ±1 times the count and takes the median.
  **Space-Saving** replaces the smallest of k counters and records what it inherited as error.
- **KLL** keeps compactors whose capacities shrink by 2/3 per level; a full level is sorted and
  every other item (random start) moves up with doubled weight. **t-digest** merges sorted points
  into centroids whose size is bounded by an arcsine scale function, so tails stay sharp.
- **MinHash** keeps the minimum of k salted hashes; equal slots estimate Jaccard similarity.
  **Algorithm L** skips a geometrically distributed number of items between reservoir
  replacements, using its own IEEE-only logarithm and exponential so that a seed gives the same
  sample on every JavaScript engine.

## Measured error against the bound

From `npm run verify` on the machine that built it (Apple Silicon, Node 22.23). Trial t uses seed
t for both stream and sketch, so the numbers are reproducible. Streams have 50,000 to 100,000
items; Zipf exponents 0.8, 1.1 and 1.5 over 20,000 values; "sorted", "reversed" and "repeated"
(eight distinct values) are the adversarial orders for quantiles.

| Sketch and setting | Metric | Measured | Theory or bound | Within |
|---|---|---|---|---|
| HyperLogLog p=12, n=1,000 (sparse), 200 trials | RMS relative error | 0.0001 | 0.0163 | yes |
| HyperLogLog p=12, n=10,000, 200 trials | RMS relative error | 0.0123 | 0.0163 | yes (98 % within 2 sigma) |
| HyperLogLog p=12, n=100,000, 200 trials | RMS relative error | 0.0155 | 0.0163 | yes (96.5 % within 2 sigma) |
| HyperLogLog p=12 HLL++ estimator, n=10,000 | RMS relative error | 0.0123 | 0.0163 | yes |
| Bloom n=10,000, target 1 % | false-positive rate | 0.01006 | 0.01004 | yes |
| Bloom n=10,000, target 0.1 % | false-positive rate | 0.00099 | 0.00100 | yes |
| Counting Bloom n=10,000, target 1 % | false-positive rate | 0.01006 | 0.01004 | yes |
| Cuckoo f=8, b=4, 95 % load | false-positive rate | 0.0293 | at most 0.0310 | yes |
| Cuckoo f=12, b=4, 95 % load | false-positive rate | 0.00187 | at most 0.00195 | yes |
| Cuckoo f=16, b=4, 95 % load | false-positive rate | 0.000116 | at most 0.000122 | yes |
| Xor filter f=8, n=20,000 (9.85 bits/key) | false-positive rate | 0.00396 | 0.00391 | yes |
| Xor filter f=16, n=20,000 (19.7 bits/key) | false-positive rate | 0.0000150 | 0.0000153 | yes |
| Count-Min eps=0.001, delta=0.01, uniform / Zipf 0.8 / 1.1 / 1.5 | P(overestimate > eps N) | 0 in all four | at most 0.01 | yes |
| Count-Min mean overestimate, Zipf 1.1: plain vs conservative | mean overestimate | 1.35 vs 0.48 | — | — |
| Count Sketch w=1,000, d=1, Zipf 1.1 | P(error > sqrt(3/w) L2) | 0.011 | at most 1/3 | yes |
| Count Sketch w=1,000, d=5, Zipf 1.1 | P(error > sqrt(3/w) L2) | 0 | at most 0.76 | yes |
| Space-Saving k=100, Zipf 0.8 / 1.1 / 1.5 | max overestimate / (N/k) | 0.97 / 0.67 / 0.19 | at most 1 | yes, all items above N/k found |
| Space-Saving k=100, Zipf 1.1, merged halves | max overestimate / (N/k) | 0.67 | at most 1 | yes |
| KLL k=200, n=100,000, uniform / sorted / reversed / Zipf / repeated, 50 trials | P(rank error > 1.33 %) | 0 in all five | 0.01 | yes (largest error 0.83 %) |
| KLL k=200, four sketches merged | P(rank error > 1.33 %) | 0 | 0.01 | yes (largest 0.50 %) |
| t-digest delta=100, uniform / sorted / reversed, q = 0.25, 0.5, 0.75 | max rank error | 0.00068 / 0 / 0 | our limit 0.01 | yes |
| t-digest delta=100, same streams, q = 0.001, 0.01, 0.99, 0.999 | max rank error | 0.00072 / 0 / 0 | our limit 0.001 | yes |
| t-digest delta=100, Zipf 1.1, q = 0.25, 0.5, 0.75 | max rank error | 0.0148 | our limit 0.02 | yes |
| t-digest delta=1,000, Zipf 1.1, q = 0.25, 0.5, 0.75 | max rank error | 0.0020 | our limit 0.01 | yes |
| t-digest delta=100, eight digests merged | max rank error | 0.0016 | our limit 0.01 | yes |
| MinHash k=256, J = 0.1 / 0.5 / 0.9 | RMS error | 0.0190 / 0.0282 / 0.0172 | 0.0188 / 0.0313 / 0.0187 | yes |
| 2-bit MinHash k=256, J = 0.5 | RMS error | 0.0377 | 0.0313 for full MinHash | yes (more variance expected) |
| Reservoir k=10 of 100, 20,000 trials (and merged 30 + 70) | chi-square, 99 dof | 89.8 (90.3) | 148.2 at 99.9 % | yes |

## Performance

From `npm run bench` (1,000,000 updates per sketch, Node 22.23, Apple Silicon, machine not idle).
Times include hashing.

| Operation | Updates per second | Serialised size |
|---|---|---|
| xxHash64 of a number / of a 20-byte string | 4.8 M / 1.1 M | — |
| HyperLogLog p=14 | 4.2 M | 12,302 B dense (6,269 B sparse at 2,000 items) |
| Bloom 1 % for 1M keys: add / query | 3.2 M / 3.1 M | 1.2 MB |
| Counting Bloom 1 % | 2.7 M | 4.8 MB |
| Cuckoo f=12 for 1M keys: add / query | 1.8 M / 2.0 M | 1.6 MB (load 0.93) |
| Xor8 from 1M keys: build per key / query | 0.43 M / 2.4 M | 1.23 MB (9.84 bits per key) |
| Count-Min 2,719 x 5 (plain / conservative) | 2.7 M / 2.5 M | 109 KB |
| Count Sketch 2,719 x 5 | 2.3 M | 109 KB |
| Space-Saving k=1,000, Zipf 1.1 | 1.8 M | 25 KB |
| t-digest delta=100 | 1.3 M | 1 KB (62 centroids) |
| KLL k=200 | 1.6 M | 5 KB (616 items) |
| MinHash k=128 | 1.2 M | 526 B |
| Reservoir k=1,000 | 83 M | 9 KB |

For comparison, an exact set of a million numbers needs at least 8 MB for the keys alone, and a
JavaScript `Set` uses several times that.

## Planted bugs

`npm run planted` applies each of these to a copy of the compiled library and requires a failing
test: HyperLogLog rank without the +1; sparse-to-dense conversion that drops the extra index bits;
Bloom double hashing that reuses h1 as h2; a cuckoo alternate bucket that always adds h(fp)
instead of choosing the direction by parity (not an involution); an xor-filter assignment that ignores the third slot; KLL compaction that
always keeps the same parity; KLL dropping the odd item out; Count-Min conservative update that
raises every counter; Count Sketch without the sign hash; Space-Saving newcomers that do not inherit
the evicted count as error; t-digest merging centroids without moving the mean; MinHash keeping the
maximum; Algorithm L skipping the wrong number of items. All thirteen are caught, deterministically:
every test uses fixed seeds.

## Limitations

- Bounds are checked empirically with fixed seeds and finite trials. A check that passes says the
  implementation behaves as the theory predicts on these streams, not that it is proven.
- Count-Min, Count Sketch and MinHash derive their row or slot hashes by mixing one 64-bit hash
  with salts, not from a provably pairwise independent family.
- The KLL bound is DataSketches' published fit for this design, not a constant derived here. On
  these streams this implementation stays well inside it (largest error 0.83 % against 1.33 %).
- t-digest has no worst-case guarantee. Its middle quantiles are noticeably worse on heavily skewed
  data: Zipf values come in tight clusters of near-equal values with gaps between them, and
  interpolating between centroid centres lands in a gap, off by up to half a centroid (about
  pi / (2 delta) of the weight in the middle). That gives 1.5 % rank error on Zipf 1.1 at
  delta=100 and 0.2 % at delta=1,000. Its first centroid is not a singleton under the k1 scale
  function.
- The cuckoo filter sizes its table for a load it reaches reliably: 0.93 for the default four
  slots per bucket (0.4, 0.8 and 0.85 for one, two and three slots). `capacity` reports the
  resulting number of keys. Tables for a few dozen keys, and any table with one slot per bucket,
  can still fill early; `add` then returns false and the victim slot keeps the last key. There is
  no merge for cuckoo or xor filters, and the xor filter is the 2020 design, not the smaller binary
  fuse filter. DDSketch is not implemented.
- In memory, the cuckoo and xor tables use 16-bit slots whatever the fingerprint width;
  `memoryBytes` reports the packed size that `serialize()` writes.
- Estimates (HyperLogLog's logarithms, `Math.asin` in t-digest, `**`) use the platform's math
  library, so their last digits may differ between JavaScript engines. Seeded sampling and table
  sizes do not: Algorithm L, `BloomFilter.forCapacity` and `CountMinSketch.forError` use the
  library's own IEEE-only `ln` and `exp`, and a test pins a reservoir sample that is identical on
  V8 and JavaScriptCore. Binary formats do not depend on any of them.
- At precision 4 Ertl's estimator reads several percent high on average (a fraction of its 26 %
  standard error); 1.04 / sqrt(m) is an asymptotic figure. Use precision 10 or more.
- Keys are strings (hashed as UTF-8 exactly as given: `'café'` in NFC and NFD are different keys,
  so normalise first if that matters), numbers (as their eight IEEE-754 bytes, so a number and the
  same eight bytes as a `Uint8Array` collide, as do a string and its UTF-8 bytes) or `Uint8Array`s.
  Anything else, a bigint included, throws a `TypeError`.
- Space-Saving and the reservoir keep strings and numbers only; other key types are not
  serialisable.
- Not published to npm. The package builds ESM and declarations into `lib/` with one entry point
  per sketch.

## License

MIT. See [LICENSE](LICENSE).

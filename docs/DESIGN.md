# Design

Each section names the source file, the algorithm as implemented, the guarantee the code states,
and where this implementation departs from the paper. Every sketch hashes keys with the same
64-bit function and writes the same binary container.

## Hashing (`src/hash.ts`)

xxHash64 (Collet), written in 32-bit limbs: a 64-bit value is a pair `(hi, lo)` of unsigned 32-bit
numbers. A 64 x 64 product modulo 2^64 is formed from the 16-bit pieces of the low words (every
partial product is below 2^32, every sum below 2^53) plus `Math.imul` for the two cross terms that
only matter modulo 2^32. Additions carry by comparing with 2^32. The result is checked against
fifteen published vectors (strings and the xxhsum sanity buffer with seeds 0 and 2654435761) and
against an independent BigInt implementation on 2,000 random inputs.

Key encoding: strings as UTF-8 (lone surrogates become U+FFFD, like `TextEncoder`), numbers as the
eight little-endian bytes of the IEEE-754 double with `-0` written as `+0` and every NaN as
`0x7ff8000000000000`, byte arrays as they are. So `1` and `'1'` are different keys, and `1` and
`1.0` are the same. Strings are not Unicode-normalised: `'caf\u00e9'` (NFC) and `'cafe\u0301'` (NFD)
are different keys. Any other key type (bigint, boolean, object, a typed array other than
`Uint8Array`) throws a `TypeError`; without that check a bigint, having no `length`, hashed like the
empty input. Seeds are 64-bit (`number` below 2^53 or `bigint`).

Sketches use the two halves differently: HyperLogLog takes the top p bits of `hi` as the register
index and the rest for the rank; Bloom filters take `h1 = lo`, `h2 = hi`; the cuckoo filter takes
the fingerprint from `hi` and the bucket from `lo`; Count-Min and Count Sketch derive one bucket
per row by mixing both halves with a per-row salt (MurmurHash3's `fmix32`).

## Binary format (`src/format.ts`)

`'S' 'G' version kind` then little-endian fields documented on each `serialize()`. Version is 1;
kinds 1 to 13, one per sketch (b-bit MinHash has its own kind, 13, so neither MinHash form decodes
as the other).
Readers check every length against the remaining input before allocating, validate every field
(ranges, sort orders, counts that must add up, register values that must fit the precision), and
reject trailing bytes. The only error they throw is `SieveglassFormatError`. The format tests
mutate valid encodings 1,500 times per sketch (bit flips, byte overwrites, truncation, extension,
random bodies behind a valid header), and 600 more times with runs of 0x00, 0x01, 0x7f, 0x80 or
0xff written over the length, count and shape fields, and require either that error or a sketch
whose queries run. A newer version byte is refused by every reader.

## Cardinality: HyperLogLog (`src/hll.ts`)

Flajolet, Fusy, Gandouet and Meunier (2007) with the HLL++ changes of Heule, Nunkesser and Hall
(2013):

- A 64-bit hash, so no large-range correction is needed. Register `j` = top `p` bits; rank = number
  of leading zeros of the remaining `64 - p` bits plus one, capped at `65 - p`.
- **Sparse representation.** Until the sketch holds 2^p / 4 entries it stores
  `(index25 << 6) | rank25` at precision 25 in a sorted `Uint32Array` (plus an unsorted buffer
  merged every 1,024 inserts), and estimates by linear counting over 2^25 buckets, which is
  nearly exact at small cardinalities. Converting to dense recovers the precision-p register
  exactly: if the 25 - p extra index bits are not all zero, the rank is their leading-zero count
  plus one; otherwise it is `rank25 + 25 - p`. The tests compare against an always-dense sketch.
  Unlike HLL++, the sparse entries always store the rank, and the serialised form uses varint
  deltas rather than HLL++'s exact bit layout.
- **Bias correction.** `estimateHllpp()` subtracts an empirically derived bias from the raw
  estimate when it is below 5m and switches to linear counting below Heule et al.'s thresholds.
  The bias table is this project's own, not Google's: `tools/bias-table.ts` simulates registers
  fed with uniform random 64-bit hashes (5,000 trials for p <= 10, 1,000 for p <= 14, 200 above),
  records the mean raw estimate and mean bias at 81 cardinalities from 0 to 5m, and stores both
  divided by m; the estimator interpolates linearly in the raw estimate.
- **Ertl's improved estimator** (Ertl 2017) is the default `estimate()`: from the histogram `C` of
  register values, `z = m tau(1 - C[q+1]/m)`, then `z = (z + C[k]) / 2` for k = q down to 1, then
  `z += m sigma(C[0]/m)`, and the estimate is `m^2 / (2 ln 2 z)`. It needs no table and has a
  relative standard error close to 1.04 / sqrt(m) at all cardinalities.

Merge is the register-wise maximum, so `merge(A, B)` has exactly the registers of the sketch of
`A u B` (tested for sparse, dense and mixed pairs).

## Membership (`src/bloom.ts`, `src/cuckoo.ts`, `src/xor.ts`)

**Bloom filter.** m bits, k probes `g_i = (h1 + i h2) mod m` (Kirsch and Mitzenmacher 2006: two
hash functions are enough for the asymptotic false-positive rate). `forCapacity(n, p)` picks
`m = ceil(-n ln p / ln^2 2)`, `k = round((m/n) ln 2)`. False-positive rate `(1 - e^(-kn/m))^k`;
no false negatives. Merge is bitwise OR, equal to the filter of the union. `estimateCount()` reads
the fill (Swamidass and Baldi 2007).

**Counting Bloom filter.** Same probes, 4-bit counters (Fan et al. 2000). A counter that reaches 15
stays there (it can no longer be decremented safely). `remove` first checks membership and changes
nothing for a certainly absent key; removing a key that was never added can still cause false
negatives, as with every counting filter. Merge adds counters with saturation.

**Cuckoo filter** (Fan, Andersen, Kaminsky and Mitzenmacher 2014). Buckets of b slots hold f-bit
fingerprints (`fp = (hi mod (2^f - 1)) + 1`, never 0, which marks an empty slot). A key may live in
`i1 = floor(lo B / 2^32)` or `i2 = i1 + d mod B` if i1 is even and `i1 - d mod B` if it is odd,
with `d = h(fp) mod B` forced odd and B even. The step flips the parity, so applying the map twice
returns to i1 for any even B: the map is an involution and a fingerprint can be moved knowing only
its bucket. (The usual `i1 xor h(fp)` is an involution only when B is a power of two, which would force
tables up to the next power of two, at about half load in the worst case.) The table gets
`ceil(capacity / (L b))` buckets, rounded up to even, where L is the load b-slot buckets reach
reliably in this implementation's measurements: 0.4, 0.8, 0.85, 0.93, 0.93 and 0.95 for b = 1 to 5
and above. Inserts that find both buckets full evict a random slot (seeded generator) up to
`maxKicks` (default 500) times; if that fails the homeless fingerprint
goes into a one-entry victim slot, nothing is lost, and the filter reports full. False-positive rate
at most `1 - (1 - 1/(2^f - 1))^(2b)`, about `2b / 2^f`. There is no merge: two tables of
fingerprints cannot be combined without the keys.

**Xor filter** (Graf and Lemire 2020). Static. Keys are hashed and deduplicated by their 64-bit
hash, then mapped to three slots, one in each third of an array of `3 floor((32 + 1.23 n) / 3)`
slots. Construction peels the 3-hypergraph (repeatedly removing a key that is alone in some slot,
pushing it on a stack) and assigns fingerprints in reverse so that
`fp(x) = B[h0] xor B[h1] xor B[h2]`; if peeling stalls it retries with a new seed. 8- or 16-bit
fingerprints: false-positive rate 2^-f with about 1.23 f bits per key. This is the 2020 xor filter,
not the later binary fuse filter.

## Frequency (`src/countmin.ts`, `src/spacesaving.ts`)

**Count-Min** (Cormode and Muthukrishnan 2005). Width `ceil(e / epsilon)`, depth `ceil(ln 1/delta)`,
estimate = minimum over rows. Never undercounts; overcounts by more than epsilon N with probability
at most delta per query. Rows use salted mixes of the 64-bit hash rather than a proven pairwise
independent family; the tests measure the guarantee instead. **Conservative update** (Estan and
Varghese 2002) raises only the counters below the new minimum-plus-count; counters stay
pointwise at or below the plain sketch's, so estimates are still upper bounds and never worse. Merge
adds counters: exact for plain sketches, an upper bound for conservative ones.

**Count Sketch** (Charikar, Chen and Farach-Colton 2002). Each row adds `s(x) c` to one counter with
a ±1 sign hash; the estimate is the median of `s(x) T[r][h_r(x)]`. Unbiased per row with variance at
most `||f||_2^2 / w`, so one row errs by more than `sqrt(3/w) ||f||_2` with probability at most 1/3,
and the median of d rows fails with probability at most `exp(-d/18)` (Hoeffding; loose). Accepts
negative counts. `estimateF2()` is the AMS-style second-moment estimate.

**Space-Saving** (Metwally, Agrawal and El Abbadi 2005). k counters in a binary min-heap with a
key-to-slot map. A new item replaces the minimum and inherits its count as error. For every
monitored item, `count - error <= f <= count`; `error <= N/k`; every item with `f > N/k` is
monitored. Merge follows Agarwal et al. (2012) and Cafaro et al. (2016): an item missing from a full
summary is charged that summary's minimum, and the k largest are kept.

## Quantiles (`src/tdigest.ts`, `src/kll.ts`)

**t-digest**, merging variant (Dunning and Ertl 2019), scale function
`k1(q) = delta / (2 pi) asin(2q - 1)`. Values are buffered (5 delta); a flush sorts buffer and
centroids together and merges greedily while the combined centroid spans at most one unit of k.
Quantiles interpolate linearly between centroid centres, with the exact min and max at the ends and
singleton centroids treated as points. There is no worst-case guarantee; the tests check measured
rank error and the k-size invariant.

**KLL** (Karnin, Lang and Liberty 2016), the lazy form used in practice: a stack of compactors,
level h holding items of weight 2^h, capacities `max(8, ceil(k (2/3)^depth))` below a top level of
capacity k. When the sketch holds more than the sum of capacities, the lowest full level is sorted
and every other item, starting at a random parity, moves up a level; an odd item out stays, so total
weight is preserved exactly. The random parity is what makes each compaction's rank error
zero-mean; the tests check the mean signed error on sorted input, where a fixed parity is
maximally biased. The stated guarantee is DataSketches' fit for this design: a single rank query
is within `2.296 / k^0.9723` of N (1.33 % for k = 200) with 99 % probability. The paper's proof
gives `k = O((1/eps) sqrt(log 1/delta))` without these constants. Merge concatenates levels and
compacts.

## Similarity and sampling (`src/minhash.ts`, `src/reservoir.ts`)

**MinHash** (Broder 1997). k salted 32-bit mixes of the key's 64-bit hash stand in for k random
permutations; slot i keeps the minimum. The fraction of equal slots estimates the Jaccard
similarity with standard error `sqrt(J (1 - J) / k)`. Merge is the slot-wise minimum, exactly the
signature of the union. **b-bit MinHash** (Li and König 2010) keeps the lowest b bits and corrects
for accidental agreement with `J = (P - 2^-b) / (1 - 2^-b)`, the simplified form for sets that are
small relative to the hash space.

**Reservoir sampling, Algorithm L** (Li 1994). After the first k items it keeps
`W = exp(ln(u) / k)` and skips `floor(ln u / ln(1 - W))` items between replacements, drawing
O(k (1 + log(N/k))) random numbers. W is the largest of the k smallest random keys of the items
seen. Merging two samples draws min(k, N) items one at a time, taking from side A with probability
`remaining A / (remaining A + remaining B)`, which gives the hypergeometric split of a uniform
sample of the union, and then redraws W as the k-th smallest of N uniforms (k successive order
statistics), so that later items enter at the rate for N items, not for k.

`ln`, `log1p`, `exp` and `expm1` come from `src/detmath.ts`, written with IEEE-754 `+ - * /` only
(range reduction by the exponent bits, then series), not from `Math`, whose results the language
leaves implementation-approximated. A seed therefore gives the same sample on every engine; a test
pins one, and it was checked to be identical on V8 and JavaScriptCore. `BloomFilter.forCapacity`
and `CountMinSketch.forError` use the same `ln`, so they pick the same sizes everywhere.

## References

- Bloom, B. H. (1970). Space/time trade-offs in hash coding with allowable errors. CACM 13(7).
- Broder, A. Z. (1997). On the resemblance and containment of documents. SEQUENCES '97.
- Cafaro, M., Pulimeno, M., Tempesta, P. (2016). A parallel space saving algorithm for frequent items and the Hurwitz zeta distribution. Information Sciences 329.
- Agarwal, P. K., Cormode, G., Huang, Z., Phillips, J. M., Wei, Z., Yi, K. (2012). Mergeable summaries. PODS.
- Charikar, M., Chen, K., Farach-Colton, M. (2002). Finding frequent items in data streams. ICALP.
- Cormode, G., Muthukrishnan, S. (2005). An improved data stream summary: the count-min sketch and its applications. Journal of Algorithms 55(1).
- Dunning, T., Ertl, O. (2019). Computing extremely accurate quantiles using t-digests. arXiv:1902.04023.
- Ertl, O. (2017). New cardinality estimation algorithms for HyperLogLog sketches. arXiv:1702.01284.
- Estan, C., Varghese, G. (2002). New directions in traffic measurement and accounting. SIGCOMM.
- Fan, B., Andersen, D. G., Kaminsky, M., Mitzenmacher, M. (2014). Cuckoo filter: practically better than Bloom. CoNEXT.
- Fan, L., Cao, P., Almeida, J., Broder, A. Z. (2000). Summary cache: a scalable wide-area web cache sharing protocol. IEEE/ACM ToN 8(3).
- Flajolet, P., Fusy, É., Gandouet, O., Meunier, F. (2007). HyperLogLog: the analysis of a near-optimal cardinality estimation algorithm. AofA.
- Graf, T. M., Lemire, D. (2020). Xor filters: faster and smaller than Bloom and cuckoo filters. ACM JEA 25.
- Heule, S., Nunkesser, M., Hall, A. (2013). HyperLogLog in practice: algorithmic engineering of a state of the art cardinality estimation algorithm. EDBT.
- Karnin, Z., Lang, K., Liberty, E. (2016). Optimal quantile approximation in streams. FOCS.
- Kirsch, A., Mitzenmacher, M. (2006). Less hashing, same performance: building a better Bloom filter. ESA.
- Li, K.-H. (1994). Reservoir-sampling algorithms of time complexity O(n(1 + log(N/n))). ACM TOMS 20(4).
- Li, P., König, A. C. (2010). b-Bit minwise hashing. WWW.
- Metwally, A., Agrawal, D., El Abbadi, A. (2005). Efficient computation of frequent and top-k elements in data streams. ICDT.
- Swamidass, S. J., Baldi, P. (2007). Mathematical correction for fingerprint similarity measures to improve chemical retrieval. J. Chem. Inf. Model. 47(3).

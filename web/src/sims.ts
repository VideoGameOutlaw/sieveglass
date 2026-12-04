// One simulation per sketch: the sketch, the exact answer kept beside it, the number the chart
// follows, and a drawing of the sketch's internal state.
import { BloomFilter, bloomFpr } from '../../src/bloom.js';
import { CountMinSketch } from '../../src/countmin.js';
import { CuckooFilter } from '../../src/cuckoo.js';
import { HyperLogLog } from '../../src/hll.js';
import { KLLSketch, kllRankError } from '../../src/kll.js';
import { TDigest } from '../../src/tdigest.js';
import { BRASS, fitText, font, INK, int, OXBLOOD, pct, ramp, rampRgb, RULE, signedPct, tint } from './paint.js';
import { DOMAIN } from './streams.js';

export type SketchId = 'hll' | 'bloom' | 'cuckoo' | 'countmin' | 'tdigest' | 'kll';

export const SKETCHES: readonly { id: SketchId; label: string }[] = [
  { id: 'hll', label: 'HyperLogLog (distinct count)' },
  { id: 'bloom', label: 'Bloom filter (membership)' },
  { id: 'cuckoo', label: 'Cuckoo filter (membership)' },
  { id: 'countmin', label: 'Count-Min (frequency)' },
  { id: 'kll', label: 'KLL (quantiles)' },
  { id: 'tdigest', label: 't-digest (quantiles)' },
];

/** What the chart follows: the sketch's answer, the exact answer and the error band around it. */
export interface Measure { estimate: number; exact: number; lo: number; hi: number }

export interface Sim {
  readonly title: string;
  /** What the chart's y axis shows. */
  readonly yLabel: string;
  /** Whether chart values are fractions to print as percentages. */
  readonly fractional: boolean;
  /** How the exact structure's size is estimated. */
  readonly exactWhat: string;
  add(v: number): void;
  measure(): Measure;
  readout(m: Measure): string;
  details(): string;
  sketchBytes(): number;
  exactBytes(): number;
  stateLabel(): string;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, family: string): void;
}

export interface SimConfig { seed: number; quantile: number; conservative: boolean }

/** Small caption in the corner of a state drawing. */
function caption(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, maxWidth: number, family: string): void {
  font(ctx, 11, family);
  ctx.fillStyle = INK;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  fitText(ctx, s, x, y, maxWidth);
}

/** Draws a width x height grid of cells from a colour function through an offscreen image. */
function cellImage(ctx: CanvasRenderingContext2D, cols: number, rows: number, color: (i: number) => [number, number, number] | null,
  x: number, y: number, w: number, h: number): void {
  const img = new ImageData(cols, rows);
  for (let i = 0; i < cols * rows; i++) {
    const c = color(i) ?? [255, 255, 255];
    img.data[4 * i] = c[0]; img.data[4 * i + 1] = c[1]; img.data[4 * i + 2] = c[2]; img.data[4 * i + 3] = color(i) ? 255 : 0;
  }
  const off = document.createElement('canvas');
  off.width = cols; off.height = rows;
  off.getContext('2d')!.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off, x, y, w, h);
  ctx.imageSmoothingEnabled = true;
}

/** The binomial band of a rate p measured on `trials` probes: p +- 2 sigma. */
const binomialBand = (p: number, trials: number): [number, number] => {
  const s = 2 * Math.sqrt((p * (1 - p)) / trials);
  return [Math.max(0, p - s), p + s];
};

// ---- HyperLogLog ------------------------------------------------------------------------------

class HllSim implements Sim {
  readonly title = 'HyperLogLog, 2^10 registers';
  readonly yLabel = 'distinct items';
  readonly fractional = false;
  readonly exactWhat = 'a set of the distinct values, 8 bytes each';
  private readonly h: HyperLogLog;
  private readonly seen = new Set<number>();
  private readonly band = (2 * 1.04) / 32;

  constructor(c: SimConfig) { this.h = new HyperLogLog({ precision: 10, seed: c.seed }); }
  add(v: number): void { this.h.add(v); this.seen.add(v); }
  measure(): Measure {
    const x = this.seen.size;
    return { estimate: this.h.estimate(), exact: x, lo: x * (1 - this.band), hi: x * (1 + this.band) };
  }
  readout(m: Measure): string {
    return `Distinct items: estimate ${int(m.estimate)}, exact ${int(m.exact)}, error ${signedPct(m.exact ? m.estimate / m.exact - 1 : 0)} (95 % band ±${pct(this.band, 1)})`;
  }
  details(): string {
    return `${this.h.isSparse ? `Sparse representation (${int(this.h.sparseSize)} entries at precision 25, converted to dense at 256)` : 'Dense representation'}; ${int(this.h.m)} registers of 6 bits, standard error 1.04 / √m = 3.25 %. Ertl's improved estimator.`;
  }
  sketchBytes(): number { return this.h.serialize().length; }
  exactBytes(): number { return 8 * this.seen.size; }
  stateLabel(): string { return `HyperLogLog registers: a 32 by 32 grid shaded by value and a histogram of register values, ${this.h.isSparse ? 'sparse' : 'dense'}`; }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, family: string): void {
    const reg = this.h.registers();
    let max = 1;
    for (const r of reg) if (r > max) max = r;
    const side = Math.min(h - 26, w * 0.42), gx = 8, gy = 22;
    caption(ctx, 'Registers (32 × 32)', gx, 4, side, family);
    cellImage(ctx, 32, 32, i => rampRgb(reg[i]! / Math.max(8, max)), gx, gy, side, side);
    ctx.strokeStyle = BRASS; ctx.lineWidth = 1; ctx.strokeRect(gx + 0.5, gy + 0.5, side - 1, side - 1);
    // Histogram of register values.
    const hist = new Array<number>(Math.max(13, max + 1)).fill(0);
    for (const r of reg) hist[r]!++;
    const hx = gx + side + 18, hw = w - hx - 8, hy = gy, hh = side - 16;
    caption(ctx, 'Registers by value', hx, 4, hw, family);
    const top = Math.max(...hist);
    const bw = hw / hist.length;
    for (let v = 0; v < hist.length; v++) {
      const bh = (hist[v]! / top) * hh;
      ctx.fillStyle = ramp(v / Math.max(8, max));
      ctx.fillRect(hx + v * bw + 1, hy + hh - bh, Math.max(1, bw - 2), bh);
    }
    ctx.strokeStyle = RULE; ctx.beginPath(); ctx.moveTo(hx, hy + hh + 0.5); ctx.lineTo(hx + hw, hy + hh + 0.5); ctx.stroke();
    font(ctx, 10, family); ctx.fillStyle = INK; ctx.textBaseline = 'top'; ctx.textAlign = 'center';
    for (let v = 0; v < hist.length; v += Math.ceil(hist.length / Math.max(2, Math.floor(hw / 22)))) ctx.fillText(String(v), hx + (v + 0.5) * bw, hy + hh + 3);
    ctx.textAlign = 'left';
  }
}

// ---- Bloom and cuckoo filters ----------------------------------------------------------------

const PROBES = 2000;

/** Shared bookkeeping: measured false positives on never-added keys, false negatives on added ones. */
abstract class MembershipSim {
  protected readonly seen = new Set<number>();
  protected readonly order: number[] = [];
  protected fnChecked = 0;
  protected falseNegatives = 0;
  private cursor = 0;
  abstract has(v: number): boolean;

  /** Looks up the next 500 added keys (round robin): any miss would be a false negative. */
  protected checkNegatives(): void {
    for (let i = 0; i < 500 && this.order.length; i++) {
      this.cursor = (this.cursor + 1) % this.order.length;
      this.fnChecked++;
      if (!this.has(this.order[this.cursor]!)) this.falseNegatives++;
    }
  }

  /** False-positive rate on the keys -1 .. -2000, which no stream ever produces. */
  protected measuredFpr(): number {
    let fp = 0;
    for (let i = 1; i <= PROBES; i++) if (this.has(-i)) fp++;
    return fp / PROBES;
  }

  protected negatives(): string { return `False negatives: ${int(this.falseNegatives)} in ${int(this.fnChecked)} lookups of added keys.`; }
}

class BloomSim extends MembershipSim implements Sim {
  readonly title = 'Bloom filter sized for 5,000 keys at 2 %';
  readonly yLabel = 'false-positive rate';
  readonly fractional = true;
  readonly exactWhat = 'a set of the distinct values, 8 bytes each';
  private readonly f: BloomFilter;

  constructor(c: SimConfig) { super(); this.f = BloomFilter.forCapacity(5000, 0.02, c.seed); }
  has(v: number): boolean { return this.f.has(v); }
  add(v: number): void {
    this.f.add(v);
    if (!this.seen.has(v)) { this.seen.add(v); this.order.push(v); }
  }
  measure(): Measure {
    this.checkNegatives();
    const t = bloomFpr(this.f.bits, this.f.hashes, this.seen.size), [lo, hi] = binomialBand(t, PROBES);
    return { estimate: this.measuredFpr(), exact: t, lo, hi };
  }
  readout(m: Measure): string {
    return `False-positive rate on ${int(PROBES)} keys never added: measured ${pct(m.estimate)}, theory ${pct(m.exact)} at ${int(this.seen.size)} distinct keys`;
  }
  details(): string {
    return `${int(this.f.bits)} bits, ${this.f.hashes} hashes by double hashing; ${pct(this.f.popcount() / this.f.bits, 1)} of bits set. ${this.negatives()}`;
  }
  sketchBytes(): number { return this.f.serialize().length; }
  exactBytes(): number { return 8 * this.seen.size; }
  stateLabel(): string { return `Bloom filter bit array, ${pct(this.f.popcount() / this.f.bits, 0)} of ${int(this.f.bits)} bits set`; }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, family: string): void {
    const m = this.f.bits, aw = w - 16, ah = h - 30;
    const cols = Math.ceil(Math.sqrt((m * aw) / ah)), rows = Math.ceil(m / cols);
    caption(ctx, `Bit array: ${int(m)} bits, set bits in ink`, 8, 4, aw, family);
    cellImage(ctx, cols, rows, i => (i >= m ? null : this.f.bit(i) ? [31, 43, 45] : [236, 228, 204]), 8, 22, aw, ah);
    ctx.strokeStyle = BRASS; ctx.strokeRect(8.5, 22.5, aw - 1, ah - 1);
  }
}

class CuckooSim extends MembershipSim implements Sim {
  readonly title = 'Cuckoo filter, 8-bit fingerprints, buckets of 4';
  readonly yLabel = 'false-positive rate';
  readonly fractional = true;
  readonly exactWhat = 'a set of the distinct values, 8 bytes each';
  private readonly f: CuckooFilter;
  private refused = 0;

  constructor(c: SimConfig) { super(); this.f = new CuckooFilter({ capacity: 3800, fingerprintBits: 8, seed: c.seed }); }
  has(v: number): boolean { return this.f.has(v); }
  add(v: number): void {
    if (this.seen.has(v)) return;
    if (this.f.add(v)) { this.seen.add(v); this.order.push(v); } else this.refused++;
  }
  measure(): Measure {
    this.checkNegatives();
    const t = 1 - (1 - 1 / 255) ** (2 * this.f.bucketSize * this.f.load), [lo, hi] = binomialBand(t, PROBES);
    return { estimate: this.measuredFpr(), exact: t, lo, hi };
  }
  readout(m: Measure): string {
    return `False-positive rate on ${int(PROBES)} keys never added: measured ${pct(m.estimate)}, theory ${pct(m.exact)} at load ${pct(this.f.load, 1)}`;
  }
  details(): string {
    const full = this.f.isFull ? ` Full: ${int(this.refused)} inserts refused.` : '';
    return `${int(this.f.buckets)} buckets × ${this.f.bucketSize} slots; bound ${pct(this.f.fprBound)} when full.${full} ${this.negatives()}`;
  }
  sketchBytes(): number { return this.f.serialize().length; }
  exactBytes(): number { return 8 * this.seen.size; }
  stateLabel(): string { return `Cuckoo filter buckets, ${pct(this.f.load, 0)} of slots hold a fingerprint`; }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, family: string): void {
    const b = this.f.bucketSize, n = this.f.buckets, aw = w - 16, ah = h - 30;
    // Each bucket is a column of b slots; buckets wrap into bands.
    // A power of two of buckets per band, chosen so that slots come out roughly square.
    const ideal = Math.sqrt((n * (b + 0.6) * aw) / ah);
    let perRow = 1;
    while (perRow < n && perRow * 1.41 < ideal) perRow *= 2;
    const bands = Math.ceil(n / perRow);
    const cw = aw / perRow, ch = ah / (bands * (b + 0.6));
    caption(ctx, `${int(n)} buckets of ${b} slots, tinted by fingerprint`, 8, 4, aw, family);
    for (let i = 0; i < n; i++) {
      const bx = 8 + (i % perRow) * cw, by = 22 + Math.floor(i / perRow) * ch * (b + 0.6);
      for (let s = 0; s < b; s++) {
        const fp = this.f.slot(i * b + s);
        ctx.fillStyle = fp ? tint(fp, 8) : '#ece4cc';
        ctx.fillRect(bx, by + s * ch, Math.max(1, cw - (cw > 3 ? 1 : 0)), Math.max(1, ch - (ch > 3 ? 1 : 0)));
      }
    }
  }
}

// ---- Count-Min --------------------------------------------------------------------------------

const QUERY = 9;

class CountMinSim implements Sim {
  readonly title: string;
  readonly yLabel = 'count of value 9';
  readonly fractional = false;
  readonly exactWhat = 'a map from value to count, 16 bytes per entry';
  private readonly s: CountMinSketch;
  private readonly counts = new Map<number, number>();

  constructor(c: SimConfig) {
    this.s = new CountMinSketch({ width: 64, depth: 4, conservative: c.conservative, seed: c.seed });
    this.title = `Count-Min, 64 × 4 counters, ${c.conservative ? 'conservative' : 'plain'} update`;
  }
  add(v: number): void { this.s.add(v); this.counts.set(v, (this.counts.get(v) ?? 0) + 1); }
  measure(): Measure {
    const x = this.counts.get(QUERY) ?? 0;
    return { estimate: this.s.estimate(QUERY), exact: x, lo: x, hi: x + this.s.epsilon * this.s.total };
  }
  readout(m: Measure): string {
    return `Count of value 9: estimate ${int(m.estimate)}, exact ${int(m.exact)}, overestimate ${int(m.estimate - m.exact)} (bound εN = ${int(m.hi - m.exact)})`;
  }
  details(): string {
    let over = 0, n = 0;
    const bound = this.s.epsilon * this.s.total;
    for (const [k, v] of this.counts) {
      if (n++ >= 2000) break;
      if (this.s.estimate(k) - v > bound) over++;
    }
    return `ε = e / 64 = ${pct(this.s.epsilon, 1)}, δ = e^−4 = ${pct(this.s.delta, 1)}. Keys over the εN bound: ${int(over)} of ${int(Math.min(n, 2000))} checked. ${this.s.conservative ? 'Conservative update raises only the counters below the new estimate.' : 'Every update adds to all four counters.'}`;
  }
  sketchBytes(): number { return this.s.serialize().length; }
  exactBytes(): number { return 16 * this.counts.size; }
  stateLabel(): string { return 'Count-Min counters as a heat map of 4 rows by 64 columns; the cells of value 9 are outlined'; }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, family: string): void {
    const W = this.s.width, D = this.s.depth, aw = w - 16, ah = h - 30;
    let max = 1, min = Infinity;
    for (let r = 0; r < D; r++) for (let c = 0; c < W; c++) { max = Math.max(max, this.s.cell(r, c)); min = Math.min(min, this.s.cell(r, c)); }
    caption(ctx, `Counters ${int(min)} to ${int(max)}, log shade; value 9 outlined`, 8, 4, aw, family);
    const l0 = Math.log1p(min), span = Math.max(1e-9, Math.log1p(max) - l0);
    cellImage(ctx, W, D, i => rampRgb(0.04 + (0.96 * (Math.log1p(this.s.cell(Math.floor(i / W), i % W)) - l0)) / span), 8, 22, aw, ah);
    const cols = this.s.columns(QUERY), cw = aw / W, ch = ah / D;
    ctx.strokeStyle = OXBLOOD; ctx.lineWidth = 2;
    cols.forEach((c, r) => ctx.strokeRect(8 + c * cw + 1, 22 + r * ch + 1, cw - 2, ch - 2));
    ctx.lineWidth = 1;
  }
}

// ---- Quantiles --------------------------------------------------------------------------------

/** Exact ranks from a histogram over the stream's domain. */
class Histogram {
  private readonly counts = new Uint32Array(DOMAIN);
  n = 0;
  add(v: number): void { this.counts[v]!++; this.n++; }
  /** Fractions of items below and at-or-below v. */
  ranks(v: number): [number, number] {
    let below = 0;
    const iv = Math.ceil(v);
    for (let i = 0; i < Math.min(iv, DOMAIN); i++) below += this.counts[i]!;
    const at = Number.isInteger(v) && v >= 0 && v < DOMAIN ? this.counts[v]! : 0;
    return [below / this.n, (below + at) / this.n];
  }
  /** The exact q-quantile: the smallest value whose rank reaches q n. */
  quantile(q: number): number {
    const t = Math.max(1, Math.ceil(q * this.n));
    let acc = 0;
    for (let i = 0; i < DOMAIN; i++) { acc += this.counts[i]!; if (acc >= t) return i; }
    return DOMAIN - 1;
  }
}

abstract class QuantileSim {
  readonly yLabel = 'true rank of the answer';
  readonly fractional = true;
  readonly exactWhat = 'every value in a sorted array, 8 bytes each';
  protected readonly hist = new Histogram();
  protected lastValue = NaN;
  constructor(protected readonly q: number) {}
  abstract bound(): number;
  abstract answer(): number;
  measure(): Measure {
    if (this.hist.n === 0) return { estimate: this.q, exact: this.q, lo: this.q, hi: this.q };
    const v = this.answer(), [lo, hi] = this.hist.ranks(v);
    this.lastValue = v;
    const b = this.bound();
    return { estimate: Math.min(hi, Math.max(lo, this.q)), exact: this.q, lo: this.q - b, hi: this.q + b };
  }
  readout(m: Measure): string {
    const b = this.bound();
    return `Quantile ${this.q}: estimate ${int(this.lastValue)}, exact ${int(this.hist.n ? this.hist.quantile(this.q) : NaN)}, rank error ${pct(Math.abs(m.estimate - m.exact))} (${b ? `bound ±${pct(b)}` : 'no proven bound'})`;
  }
  exactBytes(): number { return 8 * this.hist.n; }
}

class KllSim extends QuantileSim implements Sim {
  readonly title = 'KLL sketch, k = 100';
  private readonly s: KLLSketch;
  constructor(c: SimConfig) { super(c.quantile); this.s = new KLLSketch(100, c.seed); }
  add(v: number): void { this.s.add(v); this.hist.add(v); }
  bound(): number { return kllRankError(100); }
  answer(): number { return this.s.quantile(this.q); }
  details(): string {
    return `${this.s.numLevels} compactor levels; ${int(this.s.retained)} of ${int(this.s.count)} items kept. Each compaction sorts a level and promotes every other item from a random parity.`;
  }
  sketchBytes(): number { return this.s.serialize().length; }
  stateLabel(): string { return `KLL compactor levels: ${this.s.numLevels} rows of retained items placed by value, top row heaviest`; }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, family: string): void {
    const levels = this.s.levelItems(), L = levels.length, lx = 56, aw = w - lx - 10;
    const rowH = (h - 26) / Math.max(L, 4);
    caption(ctx, 'Compactor levels, items placed by value', 8, 4, w - 16, family);
    for (let i = 0; i < L; i++) {
      const lv = L - 1 - i, y = 22 + i * rowH, cap = this.s.capacity(lv), items = levels[lv]!;
      const fill = Math.min(1, items.length / cap);
      ctx.fillStyle = 'rgba(220, 187, 114, 0.22)';
      ctx.fillRect(lx, y + 2, aw * fill, rowH - 4);
      ctx.strokeStyle = RULE; ctx.strokeRect(lx + 0.5, y + 2.5, aw - 1, rowH - 5);
      font(ctx, Math.min(11, rowH - 2), family); ctx.fillStyle = INK; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      fitText(ctx, `×${2 ** lv}`, 8, y + rowH / 2, lx - 12);
      const r = Math.max(1.2, Math.min(3.5, rowH / 4));
      for (const v of items) {
        ctx.beginPath(); ctx.arc(lx + (v / DOMAIN) * aw, y + rowH / 2, r, 0, 2 * Math.PI);
        ctx.fillStyle = ramp(0.35 + (lv / Math.max(1, L)) * 0.6); ctx.fill();
      }
    }
  }
}

class TDigestSim extends QuantileSim implements Sim {
  readonly title = 't-digest, compression 50';
  private readonly s = new TDigest(50);
  constructor(c: SimConfig) { super(c.quantile); }
  add(v: number): void { this.s.add(v); this.hist.add(v); }
  bound(): number { return 0; }
  answer(): number { return this.s.quantile(this.q); }
  details(): string {
    return `${this.s.centroids().length} centroids. Centroids near the tails stay small (scale function k1), so extreme quantiles are sharp; there is no worst-case guarantee.`;
  }
  sketchBytes(): number { return this.s.serialize().length; }
  stateLabel(): string { return `t-digest centroids: ${this.s.centroids().length} lenses placed by mean, sized by weight`; }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, family: string): void {
    const cs = this.s.centroids(), N = this.s.count || 1, aw = w - 24, cy = 22 + (h - 40) / 2;
    caption(ctx, 'Centroids: position = mean, size = weight', 8, 4, w - 16, family);
    ctx.strokeStyle = RULE; ctx.beginPath(); ctx.moveTo(12, cy + 0.5); ctx.lineTo(12 + aw, cy + 0.5); ctx.stroke();
    const maxR = Math.min((h - 44) / 2, 60);
    cs.forEach(({ mean, weight }, i) => {
      const r = Math.max(2, Math.sqrt(weight / N) * maxR * 2.2);
      const x = 12 + (mean / DOMAIN) * aw, y = cy + (i % 2 ? -1 : 1) * Math.min(r * 0.35, maxR * 0.3);
      const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
      g.addColorStop(0, 'rgba(255, 255, 255, 0.85)'); g.addColorStop(1, 'rgba(45, 111, 115, 0.35)');
      ctx.beginPath(); ctx.arc(x, y, Math.min(r, maxR), 0, 2 * Math.PI);
      ctx.fillStyle = g; ctx.fill();
      ctx.strokeStyle = BRASS; ctx.lineWidth = 1.2; ctx.stroke();
    });
    ctx.lineWidth = 1;
    font(ctx, 10, family); ctx.fillStyle = INK; ctx.textBaseline = 'bottom'; ctx.textAlign = 'left';
    ctx.fillText('0', 12, h - 2); ctx.textAlign = 'right'; ctx.fillText(int(DOMAIN), 12 + aw, h - 2); ctx.textAlign = 'left';
  }
}

export function createSim(id: SketchId, c: SimConfig): Sim {
  switch (id) {
    case 'hll': return new HllSim(c);
    case 'bloom': return new BloomSim(c);
    case 'cuckoo': return new CuckooSim(c);
    case 'countmin': return new CountMinSim(c);
    case 'kll': return new KllSim(c);
    case 'tdigest': return new TDigestSim(c);
  }
}


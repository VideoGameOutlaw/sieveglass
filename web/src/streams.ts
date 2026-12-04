// Deterministic synthetic streams for the page. Every value is an integer in [0, DOMAIN), so the
// exact answers can be kept in a plain histogram.
import { Rng } from '../../src/rng.js';

export const DOMAIN = 100_000;

export type StreamKind = 'uniform' | 'zipf' | 'sorted' | 'reverse' | 'repeated';

export const STREAMS: readonly { id: StreamKind; label: string }[] = [
  { id: 'uniform', label: 'Uniform over 100,000 values' },
  { id: 'zipf', label: 'Zipf (skewed)' },
  { id: 'sorted', label: 'Sorted ascending' },
  { id: 'reverse', label: 'Sorted descending' },
  { id: 'repeated', label: 'Eight repeated values' },
];

/** An endless stream of integers drawn from a seeded generator. */
export class Stream {
  private readonly rng: Rng;
  private readonly cdf: Float64Array | null = null;
  private i = 0;

  constructor(readonly kind: StreamKind, seed: number, exponent: number) {
    this.rng = new Rng(seed);
    if (kind === 'zipf') {
      // Cumulative weights 1 / r^s for ranks r = 1..DOMAIN; a draw is a binary search.
      const c = new Float64Array(DOMAIN);
      let acc = 0;
      for (let r = 1; r <= DOMAIN; r++) { acc += 1 / r ** exponent; c[r - 1] = acc; }
      for (let r = 0; r < DOMAIN; r++) c[r] = c[r]! / acc;
      this.cdf = c;
    }
  }

  next(): number {
    const i = this.i++;
    switch (this.kind) {
      case 'uniform': return this.rng.below(DOMAIN);
      case 'sorted': return i % DOMAIN;
      case 'reverse': return DOMAIN - 1 - (i % DOMAIN);
      case 'repeated': return this.rng.below(8) * 12_500;
      case 'zipf': {
        const u = this.rng.float(), c = this.cdf!;
        let a = 0, b = DOMAIN - 1;
        while (a < b) { const m = (a + b) >> 1; if (c[m]! >= u) b = m; else a = m + 1; }
        return a;
      }
    }
  }
}

// A small seeded generator (xoshiro128**, seeded through SplitMix32) so that every randomised
// choice in the library and the tests is reproducible from one integer.

/** Deterministic pseudo-random numbers from a 32-bit seed. */
export class Rng {
  private a: number; private b: number; private c: number; private d: number;

  constructor(seed: number) {
    let s = seed >>> 0;
    const next = (): number => {
      s = (s + 0x9e3779b9) >>> 0;
      let z = s;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
      return (z ^ (z >>> 16)) >>> 0;
    };
    this.a = next(); this.b = next(); this.c = next(); this.d = next();
    if ((this.a | this.b | this.c | this.d) === 0) this.a = 1;
  }

  /** A uniform unsigned 32-bit integer. */
  u32(): number {
    const r = Math.imul(rotl(Math.imul(this.b, 5), 7), 9) >>> 0;
    const t = this.b << 9;
    this.c ^= this.a; this.d ^= this.b; this.b ^= this.c; this.a ^= this.d;
    this.c ^= t; this.d = rotl(this.d, 11);
    return r;
  }

  /** A uniform double in [0, 1) with 53 random bits. */
  float(): number {
    const hi = this.u32() >>> 5;
    const lo = this.u32() >>> 6;
    return (hi * 67108864 + lo) / 9007199254740992;
  }

  /** A uniform integer in [0, n) for 0 < n <= 2^32 (rejection sampling, no modulo bias). */
  below(n: number): number {
    const limit = 0x100000000 - (0x100000000 % n);
    for (;;) {
      const x = this.u32();
      if (x < limit) return x % n;
    }
  }

  /** One fair bit. */
  bit(): number { return this.u32() >>> 31; }

  /** The generator state, so that a sketch can serialise and restore it. */
  state(): [number, number, number, number] { return [this.a >>> 0, this.b >>> 0, this.c >>> 0, this.d >>> 0]; }

  /** Restores a state returned by `state()`. */
  setState(s: readonly number[]): void {
    this.a = s[0]! >>> 0; this.b = s[1]! >>> 0; this.c = s[2]! >>> 0; this.d = s[3]! >>> 0;
    if ((this.a | this.b | this.c | this.d) === 0) this.a = 1;
  }
}

const rotl = (x: number, r: number): number => (x << r) | (x >>> (32 - r));

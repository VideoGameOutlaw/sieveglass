// Logarithm and exponential from IEEE-754 + - * / only, so that results are identical on every
// JavaScript engine. `Math.log` and `Math.exp` are implementation-approximated: V8,
// JavaScriptCore and SpiderMonkey may differ in the last bit, and a seeded sampler or a sizing
// rule that rounds their result would then differ between platforms. These versions are
// accurate to a few units in the last place, which is all their callers need.

const view = new DataView(new ArrayBuffer(8));
/** ln 2 split so that n * LN2_HI is exact for |n| < 2^20 (the fdlibm constants). */
const LN2_HI = 6.93147180369123816490e-1;
const LN2_LO = 1.90821492927058770002e-10;
const INV_LN2 = 1.44269504088896338700;

/** Natural logarithm. */
export function ln(x: number): number {
  if (!(x > 0)) return x === 0 ? -Infinity : NaN;
  if (x === Infinity) return Infinity;
  let e = 0;
  if (x < 2.2250738585072014e-308) { x *= 18014398509481984; e = -54; } // subnormal: scale by 2^54
  view.setFloat64(0, x);
  const hi = view.getUint32(0);
  e += ((hi >>> 20) & 0x7ff) - 1023;
  view.setUint32(0, (hi & 0x000fffff) | 0x3ff00000);
  let m = view.getFloat64(0); // x = m 2^e, m in [1, 2)
  if (m > 1.4142135623730951) { m *= 0.5; e++; } // m in (0.707, 1.414]
  // ln m = 2 atanh(s) = 2 (s + s^3 / 3 + s^5 / 5 + ...), s = (m - 1) / (m + 1), |s| < 0.172.
  const f = m - 1, s = f / (2 + f), s2 = s * s;
  let p = 0;
  for (let j = 13; j >= 1; j--) p = p * s2 + 1 / (2 * j + 1);
  const lnm = 2 * s + 2 * s * s2 * p;
  return e * LN2_HI + (e * LN2_LO + lnm);
}

/** ln(1 + x), accurate for small x (Goldberg's trick). */
export function log1p(x: number): number {
  const u = 1 + x;
  if (u === 1) return x;
  if (u === Infinity) return Infinity;
  return ln(u) * (x / (u - 1));
}

/** 2^n for integer n in [-1022, 1023], built from the exponent bits. */
function pow2(n: number): number {
  view.setUint32(0, (n + 1023) << 20);
  view.setUint32(4, 0);
  return view.getFloat64(0);
}

/** e^x. */
export function exp(x: number): number {
  if (x !== x) return NaN;
  if (x > 709.782712893384) return Infinity;
  if (x < -745.1332191019412) return 0;
  const n = Math.round(x * INV_LN2);
  const r = (x - n * LN2_HI) - n * LN2_LO; // |r| <= 0.35
  let p = 1;
  for (let k = 18; k >= 1; k--) p = 1 + (p * r) / k;
  if (n > 1023) return p * pow2(1023) * pow2(n - 1023);
  if (n < -1022) return (p * pow2(n + 54)) / 18014398509481984; // subnormal result: one rounding
  return p * pow2(n);
}

/** e^x - 1, accurate for small x. */
export function expm1(x: number): number {
  if (!(Math.abs(x) < 0.5)) return x !== x ? NaN : exp(x) - 1;
  let q = 1;
  for (let k = 20; k >= 2; k--) q = 1 + (x * q) / k;
  return x * q;
}

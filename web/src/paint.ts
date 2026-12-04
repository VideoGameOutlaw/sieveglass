// Canvas helpers shared by the views: palette, colour ramp, text and number formatting.

export const INK = '#1f2b2d';
export const BRASS = '#a9792b';
export const TEAL = '#2d6f73';
export const OXBLOOD = '#8c3b2e';
export const RULE = 'rgba(31, 43, 45, 0.14)';

const STOPS: [number, number, number][] = [[244, 240, 226], [220, 187, 114], [169, 121, 43], [45, 111, 115], [31, 43, 45]];

/** Colour for t in [0, 1] along pale glass, brass, verdigris, ink. */
export function rampRgb(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t)) * (STOPS.length - 1), i = Math.min(STOPS.length - 2, Math.floor(x)), f = x - i;
  const a = STOPS[i]!, b = STOPS[i + 1]!;
  return [Math.round(a[0] + (b[0] - a[0]) * f), Math.round(a[1] + (b[1] - a[1]) * f), Math.round(a[2] + (b[2] - a[2]) * f)];
}

export function ramp(t: number): string {
  const [r, g, b] = rampRgb(t);
  return `rgb(${r}, ${g}, ${b})`;
}

/** Hue for a fingerprint value, as a muted glass tint. */
export function tint(v: number, bits: number): string {
  return `hsl(${Math.round((v / 2 ** bits) * 360)}, 38%, 52%)`;
}

/** Sets a canvas font from the element's own computed font family. */
export function font(ctx: CanvasRenderingContext2D, px: number, family: string, weight = 400): void {
  ctx.font = `${weight} ${px}px ${family}`;
}

/** Writes text shrunk to fit maxWidth. */
export function fitText(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, maxWidth: number): void {
  const w = ctx.measureText(s).width;
  if (w <= maxWidth || w === 0) { ctx.fillText(s, x, y); return; }
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(maxWidth / w, 1);
  ctx.fillText(s, 0, 0);
  ctx.restore();
}

export const int = (x: number): string => Math.round(x).toLocaleString('en-US');

export function pct(x: number, digits = 2): string {
  return `${(x * 100).toFixed(digits)} %`;
}

export function signedPct(x: number, digits = 2): string {
  return `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(digits)} %`;
}

export function bytes(n: number): string {
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

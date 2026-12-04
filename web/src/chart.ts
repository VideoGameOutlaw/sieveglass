// The two plain charts: the estimate against the exact answer over the stream, and memory.
import { BRASS, bytes, fitText, font, INK, int, OXBLOOD, RULE, TEAL } from './paint.js';
import type { Measure } from './sims.js';

export interface Point extends Measure { n: number }

/** A history of measurements, halved in resolution whenever it reaches 480 points. */
export class History {
  points: Point[] = [];
  private stride = 1;
  private skipped = 0;
  push(p: Point): void {
    if (++this.skipped < this.stride && this.points.length) { this.points[this.points.length - 1] = p; return; }
    this.skipped = 0;
    this.points.push(p);
    if (this.points.length >= 480) { this.points = this.points.filter((_, i) => i % 2 === 1); this.stride *= 2; }
  }
  clear(): void { this.points = []; this.stride = 1; this.skipped = 0; }
}

function tick(x: number, fractional: boolean, step = 0.01): string {
  if (fractional) return `${(x * 100).toFixed(Math.max(0, Math.min(6, -Math.floor(Math.log10(step * 100) + 1e-9))))} %`;
  if (Math.abs(x) >= 1e6) return `${(x / 1e6).toFixed(1)}M`;
  if (Math.abs(x) >= 1e4) return `${Math.round(x / 1e3)}k`;
  return int(x);
}

/** Round tick values (1, 2 or 5 times a power of ten) inside [lo, hi], about `count` of them. */
function niceTicks(lo: number, hi: number, count: number): number[] {
  const raw = (hi - lo) / Math.max(1, count), mag = 10 ** Math.floor(Math.log10(raw)), r = raw / mag;
  const step = (r < 1.5 ? 1 : r < 3.5 ? 2 : r < 7.5 ? 5 : 10) * mag, out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

/** Estimate (oxblood), exact (ink, dashed) and the error band (brass) against items streamed. */
export function drawChart(ctx: CanvasRenderingContext2D, w: number, h: number, family: string, pts: Point[], yLabel: string, fractional: boolean): void {
  const left = 50, right = 10, bottom = 26;
  let top = 30;
  font(ctx, 11, family);
  // Legend.
  const items: [string, string, boolean][] = [['estimate', OXBLOOD, false], ['exact', INK, true], ['error band', BRASS, false]];
  let lx = 8;
  ctx.textBaseline = 'middle';
  for (const [label, color, dashed] of items) {
    ctx.strokeStyle = color; ctx.lineWidth = label === 'error band' ? 7 : 2; ctx.globalAlpha = label === 'error band' ? 0.45 : 1;
    ctx.setLineDash(dashed ? [4, 3] : []);
    ctx.beginPath(); ctx.moveTo(lx, 12); ctx.lineTo(lx + 16, 12); ctx.stroke();
    ctx.globalAlpha = 1; ctx.setLineDash([]); ctx.lineWidth = 1;
    ctx.fillStyle = INK; ctx.fillText(label, lx + 20, 12);
    lx += 20 + ctx.measureText(label).width + 14;
  }
  if (lx + ctx.measureText(yLabel).width + 8 <= w - right) {
    ctx.textAlign = 'right'; ctx.fillText(yLabel, w - right, 12); ctx.textAlign = 'left';
  } else {
    ctx.fillStyle = INK; fitText(ctx, yLabel, 8, 28, w - 8 - right);
    top = 44;
  }
  const pw = w - left - right, ph = h - top - bottom;
  ctx.strokeStyle = RULE; ctx.strokeRect(left + 0.5, top + 0.5, pw, ph);
  if (pts.length === 0) {
    ctx.fillStyle = INK; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    ctx.fillText('Press Play to stream items', left + pw / 2, top + ph / 2); ctx.textAlign = 'left';
    return;
  }
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) { lo = Math.min(lo, p.estimate, p.exact, p.lo); hi = Math.max(hi, p.estimate, p.exact, p.hi); }
  if (fractional) lo = Math.max(0, lo);
  if (hi - lo < 1e-9) { hi += fractional ? 0.01 : 1; lo -= fractional ? 0 : 1; }
  const pad = (hi - lo) * 0.06; lo -= fractional ? Math.min(pad, lo) : pad; hi += pad;
  const n0 = pts[0]!.n, n1 = Math.max(n0 + 1, pts[pts.length - 1]!.n);
  const X = (n: number): number => left + ((n - n0) / (n1 - n0)) * pw;
  const Y = (v: number): number => top + ph - ((v - lo) / (hi - lo)) * ph;
  // Grid and ticks.
  ctx.fillStyle = INK; ctx.textBaseline = 'middle'; ctx.textAlign = 'right'; font(ctx, 10, family);
  const yt = niceTicks(lo, hi, 4), ystep = yt.length > 1 ? yt[1]! - yt[0]! : hi - lo;
  for (const v of yt) {
    const y = Y(v);
    ctx.strokeStyle = RULE; ctx.beginPath(); ctx.moveTo(left, Math.round(y) + 0.5); ctx.lineTo(left + pw, Math.round(y) + 0.5); ctx.stroke();
    fitText(ctx, tick(v, fractional, ystep), left - 4, y, left - 6);
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  let lastRight = -Infinity;
  for (const n of niceTicks(n0, n1, Math.max(2, Math.min(5, Math.floor(pw / 80))))) {
    const x = X(n), label = tick(n, false), half = ctx.measureText(label).width / 2;
    const cx = Math.min(left + pw - half, Math.max(left + half, x));
    if (cx - half < lastRight + 6) continue;
    lastRight = cx + half;
    ctx.fillText(label, cx, top + ph + 5);
    ctx.strokeStyle = RULE; ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, top + ph); ctx.lineTo(Math.round(x) + 0.5, top + ph + 3); ctx.stroke();
  }
  ctx.textAlign = 'left';
  // Band.
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(X(p.n), Y(p.hi)) : ctx.moveTo(X(p.n), Y(p.hi))));
  for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(X(pts[i]!.n), Y(pts[i]!.lo));
  ctx.closePath();
  ctx.fillStyle = 'rgba(220, 187, 114, 0.38)'; ctx.fill();
  const line = (key: 'estimate' | 'exact', color: string, dashed: boolean, width: number): void => {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(X(p.n), Y(p[key])) : ctx.moveTo(X(p.n), Y(p[key]))));
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dashed ? [5, 4] : []); ctx.stroke();
    ctx.setLineDash([]); ctx.lineWidth = 1;
  };
  line('exact', INK, true, 1.5);
  line('estimate', OXBLOOD, false, 2);
  const last = pts[pts.length - 1]!;
  ctx.beginPath(); ctx.arc(X(last.n), Y(last.estimate), 4, 0, 2 * Math.PI); ctx.fillStyle = OXBLOOD; ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.stroke();
}

/** Two bars on one linear scale: the sketch's serialised size against an exact structure's estimated size. */
export function drawMemory(ctx: CanvasRenderingContext2D, w: number, h: number, family: string, sketch: number, exact: number): void {
  const left = 8, right = 8, bw = w - left - right, rowH = (h - 18) / 2;
  const top = Math.max(sketch, exact, 1);
  const scale = (b: number): number => b / top;
  const rows: [string, number, string][] = [['Sketch', sketch, TEAL], ['Exact (estimate)', exact, BRASS]];
  rows.forEach(([label, b, color], i) => {
    const y = 4 + i * (rowH + 8);
    ctx.fillStyle = 'rgba(31, 43, 45, 0.06)'; ctx.fillRect(left, y, bw, rowH);
    const g = ctx.createLinearGradient(left, 0, left + bw, 0);
    g.addColorStop(0, color); g.addColorStop(1, i ? '#dcbb72' : '#6fa3a2');
    ctx.fillStyle = g; ctx.fillRect(left, y, Math.max(2, bw * scale(b)), rowH);
    font(ctx, Math.min(12, rowH - 4), family, 600);
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    const text = `${label}: ${bytes(b)}`;
    ctx.fillStyle = '#ffffff'; ctx.globalAlpha = 0.85; ctx.fillRect(left + 4, y + rowH / 2 - 8, Math.min(bw - 8, ctx.measureText(text).width + 8), 16); ctx.globalAlpha = 1;
    ctx.fillStyle = INK; fitText(ctx, text, left + 8, y + rowH / 2, bw - 16);
  });
}

// The page: controls, the streaming loop and the three canvases.
import { drawChart, drawMemory, History } from './chart.js';
import { bytes, int } from './paint.js';
import { createSim, type Sim, type SketchId, SKETCHES } from './sims.js';
import { Stream, type StreamKind, STREAMS } from './streams.js';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const sketchSel = $<HTMLSelectElement>('sketch');
const streamSel = $<HTMLSelectElement>('stream');
const exponent = $<HTMLInputElement>('exponent');
const exponentOut = $<HTMLOutputElement>('exponent-out');
const quantileSel = $<HTMLSelectElement>('quantile');
const conservative = $<HTMLInputElement>('conservative');
const seedInput = $<HTMLInputElement>('seed');
const speed = $<HTMLInputElement>('speed');
const speedOut = $<HTMLOutputElement>('speed-out');
const playBtn = $<HTMLButtonElement>('play');
const stepBtn = $<HTMLButtonElement>('step');
const resetBtn = $<HTMLButtonElement>('reset');
const chart = $<HTMLCanvasElement>('chart');
const state = $<HTMLCanvasElement>('state');
const memory = $<HTMLCanvasElement>('memory');
const readout = $('readout');
const details = $('details');
const memText = $('memtext');

for (const s of SKETCHES) sketchSel.add(new Option(s.label, s.id));
for (const s of STREAMS) streamSel.add(new Option(s.label, s.id));
streamSel.value = 'zipf';

/** Items processed per animation frame: 1 to 10,000 on a logarithmic slider. */
const perFrame = (): number => Math.round(10 ** (Number(speed.value) / 25));
const MAX_ITEMS = 2_000_000;
const PREFILL = 2000;

let sim: Sim;
let stream: Stream;
let n = 0;
let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
const history = new History();

function feed(k: number): void {
  const todo = Math.min(k, MAX_ITEMS - n);
  for (let i = 0; i < todo; i++) sim.add(stream.next());
  n += todo;
  history.push({ n, ...sim.measure() });
  if (n >= MAX_ITEMS && playing) setPlaying(false);
}

function syncVisibility(): void {
  const id = sketchSel.value as SketchId;
  $('quantile-field').hidden = id !== 'kll' && id !== 'tdigest';
  $('conservative-field').hidden = id !== 'countmin';
  $('exponent-field').hidden = streamSel.value !== 'zipf';
}

function reset(): void {
  syncVisibility();
  const seed = Math.max(0, Math.min(2 ** 31, Math.floor(Number(seedInput.value) || 0)));
  sim = createSim(sketchSel.value as SketchId, { seed, quantile: Number(quantileSel.value), conservative: conservative.checked });
  stream = new Stream(streamSel.value as StreamKind, seed + 1, Number(exponent.value));
  n = 0;
  history.clear();
  feed(PREFILL);
  render();
}

function setPlaying(p: boolean): void {
  playing = p;
  playBtn.textContent = p ? 'Pause' : 'Play';
  playBtn.setAttribute('aria-pressed', String(p));
}

/** Matches a canvas's backing store to its displayed size; returns the context and CSS size. */
function prepare(c: HTMLCanvasElement): [CanvasRenderingContext2D, number, number, string] {
  const dpr = Math.min(2, window.devicePixelRatio || 1), w = c.clientWidth, h = c.clientHeight;
  const bw = Math.max(1, Math.round(w * dpr)), bh = Math.max(1, Math.round(h * dpr));
  if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh; }
  const ctx = c.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return [ctx, w, h, getComputedStyle(c).fontFamily];
}

function render(): void {
  const last = history.points[history.points.length - 1]!;
  readout.textContent = `${sim.title} after ${int(n)} items. ${sim.readout(last)}.`;
  details.textContent = sim.details();
  const sb = sim.sketchBytes(), eb = sim.exactBytes();
  memText.textContent = `Serialised sketch ${bytes(sb)}; exact structure about ${bytes(eb)} (${sim.exactWhat}; real JavaScript sets and maps use several times more).`;
  {
    const [ctx, w, h, f] = prepare(chart);
    drawChart(ctx, w, h, f, history.points, sim.yLabel, sim.fractional);
    chart.setAttribute('aria-label', `Chart of the ${sim.yLabel}: estimate, exact answer and error band over ${int(n)} items`);
  }
  {
    const [ctx, w, h, f] = prepare(state);
    sim.draw(ctx, w, h, f);
    state.setAttribute('aria-label', sim.stateLabel());
  }
  {
    const [ctx, w, h, f] = prepare(memory);
    drawMemory(ctx, w, h, f, sb, eb);
    memory.setAttribute('aria-label', `Memory: sketch ${bytes(sb)} against about ${bytes(eb)} for an exact structure`);
  }
}

function loop(): void {
  if (playing) { feed(perFrame()); render(); }
  requestAnimationFrame(loop);
}

function showSpeed(): void { speedOut.value = `${int(perFrame())} items per frame`; }
function showExponent(): void { exponentOut.value = Number(exponent.value).toFixed(1); }

$('controls').addEventListener('submit', e => e.preventDefault());
for (const el of [sketchSel, streamSel, quantileSel, conservative, seedInput]) el.addEventListener('change', reset);
exponent.addEventListener('input', showExponent);
exponent.addEventListener('change', reset);
speed.addEventListener('input', showSpeed);
playBtn.addEventListener('click', () => setPlaying(!playing));
stepBtn.addEventListener('click', () => { feed(10_000); render(); });
resetBtn.addEventListener('click', reset);
new ResizeObserver(() => render()).observe(document.body);

showSpeed();
showExponent();
setPlaying(playing);
reset();
requestAnimationFrame(loop);

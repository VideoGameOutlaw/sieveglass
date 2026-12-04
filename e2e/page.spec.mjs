import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const out = name => fileURLToPath(new URL(name, import.meta.url));

const readout = page => page.getByRole('status', { name: 'Estimate readout' });
const details = page => page.getByRole('status', { name: 'Sketch details' });
const chart = page => page.getByRole('img', { name: /^Chart of the/ });
const stateView = page => page.locator('#state');
const memory = page => page.getByRole('img', { name: /^Memory:/ });

/** Distinct colours on a canvas, as a sign that it drew more than a background. */
const colours = loc => loc.evaluate(c => {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, s = new Set();
  for (let i = 0; i < d.length; i += 4) s.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
  return s.size;
});

/** A fingerprint of the canvas pixels, to see that a drawing changed. */
const pixels = loc => loc.evaluate(c => {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let h = 0;
  for (let i = 0; i < d.length; i++) h = (Math.imul(h, 31) + d[i]) | 0;
  return h;
});

/** Problems with the page's fit: sideways overflow, or a control wider than its parent. */
const fitProblems = page => page.evaluate(() => {
  const out = [];
  const de = document.documentElement;
  if (de.scrollWidth > de.clientWidth) out.push(`page overflows by ${de.scrollWidth - de.clientWidth}px`);
  for (const el of document.querySelectorAll('input, select, button, textarea, canvas, output')) {
    const r = el.getBoundingClientRect(), p = el.parentElement.getBoundingClientRect();
    if (r.width === 0) continue;
    if (r.left < p.left - 0.5 || r.right > p.right + 0.5) out.push(`${el.id || el.tagName} leaves its box`);
    if (r.right > de.clientWidth + 0.5) out.push(`${el.id || el.tagName} leaves the viewport`);
  }
  for (const el of document.querySelectorAll('button, label, h1, h2, p, .status')) if (el.scrollWidth > el.clientWidth + 1) out.push(`text spills out of ${el.id || el.tagName}`);
  return out;
});

const itemsSeen = async page => Number(/after ([\d,]+) items/.exec(await readout(page).innerText())[1].replaceAll(',', ''));

const watch = page => {
  const errors = [], outside = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', r => { if (!r.url().startsWith('http://127.0.0.1')) outside.push(r.url()); });
  return { errors, outside };
};

/** Opens the page with streaming paused, so that tests control every item. */
const openPaused = async page => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(readout(page)).toHaveText(/after [\d,]+ items/);
  await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
};

const SKETCHES = ['hll', 'bloom', 'cuckoo', 'countmin', 'kll', 'tdigest'];

for (const [width, height] of [[375, 812], [1024, 768]]) {
  for (const verdana of [false, true]) {
    test(`loads cleanly, draws every sketch and fits at ${width} px${verdana ? ' with Verdana' : ''}`, async ({ page }) => {
      const { errors, outside } = watch(page);
      await page.setViewportSize({ width, height });
      await openPaused(page);
      if (verdana) await page.addStyleTag({ content: '*, *::before, *::after { font-family: Verdana, sans-serif !important; }' });
      for (const id of SKETCHES) {
        await page.getByRole('combobox', { name: 'Sketch' }).selectOption(id);
        await page.getByRole('button', { name: 'Add 10,000 items' }).click();
        await expect(readout(page)).toHaveText(/after 12,000 items/);
        for (const c of [chart(page), stateView(page), memory(page)]) await expect.poll(() => colours(c), id).toBeGreaterThan(12);
        expect(await fitProblems(page), id).toEqual([]);
        if (id === 'hll') await page.screenshot({ path: out(`output/page-${width}${verdana ? '-verdana' : ''}.png`), fullPage: true });
        else if (!verdana) await page.locator('main').screenshot({ path: out(`output/${id}-${width}.png`) });
      }
      expect(errors).toEqual([]);
      expect(outside).toEqual([]);
    });
  }
}

test('the page streams on its own unless reduced motion is asked for', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect.poll(() => itemsSeen(page)).toBeGreaterThan(2000);
});

test('play streams items, pause stops them, and the speed slider sets the rate', async ({ page }) => {
  await openPaused(page);
  const speed = page.getByRole('slider', { name: 'Speed' });
  await speed.fill('100');
  await expect(page.locator('#speed-out')).toHaveText('10,000 items per frame');
  await speed.fill('25');
  await expect(page.locator('#speed-out')).toHaveText('10 items per frame');
  await speed.fill('75');
  const before = await itemsSeen(page);
  await page.getByRole('button', { name: 'Play' }).click();
  await expect.poll(() => itemsSeen(page)).toBeGreaterThan(before + 5000);
  await page.getByRole('button', { name: 'Pause' }).click();
  const stopped = await itemsSeen(page);
  await page.waitForTimeout(300);
  expect(await itemsSeen(page)).toBe(stopped);
});

test('HyperLogLog stays within a few standard errors of the exact count', async ({ page }) => {
  await openPaused(page);
  await page.getByRole('combobox', { name: 'Stream' }).selectOption('uniform');
  for (let i = 0; i < 5; i++) await page.getByRole('button', { name: 'Add 10,000 items' }).click();
  await expect(readout(page)).toHaveText(/after 52,000 items/);
  const text = await readout(page).innerText();
  const est = Number(/estimate ([\d,]+)/.exec(text)[1].replaceAll(',', ''));
  const exact = Number(/exact ([\d,]+)/.exec(text)[1].replaceAll(',', ''));
  expect(exact).toBeGreaterThan(35000);
  expect(Math.abs(est / exact - 1)).toBeLessThan(4 * 0.0325);
  await expect(details(page)).toContainText('Dense representation');
});

test('switching the sketch changes the internal-state view', async ({ page }) => {
  await openPaused(page);
  const seen = new Set();
  const labels = new Set();
  for (const id of SKETCHES) {
    await page.getByRole('combobox', { name: 'Sketch' }).selectOption(id);
    await expect(readout(page)).toHaveText(/after 2,000 items/);
    seen.add(await pixels(stateView(page)));
    labels.add(await stateView(page).getAttribute('aria-label'));
  }
  expect(seen.size).toBe(SKETCHES.length);
  expect(labels.size).toBe(SKETCHES.length);
  await expect(stateView(page)).toHaveAttribute('role', 'img');
});

test('filters report no false negatives and a measured false-positive rate', async ({ page }) => {
  await openPaused(page);
  await page.getByRole('combobox', { name: 'Stream' }).selectOption('uniform');
  for (const id of ['bloom', 'cuckoo']) {
    await page.getByRole('combobox', { name: 'Sketch' }).selectOption(id);
    for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Add 10,000 items' }).click();
    await expect(details(page)).toContainText(/False negatives: 0 in [\d,]+ lookups/);
    await expect(readout(page)).toHaveText(/measured \d+\.\d+ %, theory \d+\.\d+ %/);
  }
});

test('Count-Min never underestimates, and conservative update is an option', async ({ page }) => {
  await openPaused(page);
  await page.getByRole('combobox', { name: 'Sketch' }).selectOption('countmin');
  const conservative = page.getByRole('checkbox', { name: 'Conservative update' });
  await expect(conservative).toBeVisible();
  const over = async () => {
    await page.getByRole('button', { name: 'Add 10,000 items' }).click();
    const t = await readout(page).innerText();
    return [Number(/estimate ([\d,]+)/.exec(t)[1].replaceAll(',', '')), Number(/exact ([\d,]+)/.exec(t)[1].replaceAll(',', ''))];
  };
  const [e1, x1] = await over();
  expect(e1).toBeGreaterThanOrEqual(x1);
  await conservative.check();
  await expect(readout(page)).toHaveText(/after 2,000 items/);
  const [e2, x2] = await over();
  expect(e2).toBeGreaterThanOrEqual(x2);
  expect(x2).toBe(x1); // same seed, same stream
  expect(e2 - x2).toBeLessThanOrEqual(e1 - x1);
  await expect(details(page)).toContainText('Conservative update raises');
});

test('quantile sketches stay within the KLL rank bound on a sorted stream', async ({ page }) => {
  await openPaused(page);
  await page.getByRole('combobox', { name: 'Stream' }).selectOption('sorted');
  await page.getByRole('combobox', { name: 'Sketch' }).selectOption('kll');
  await page.getByRole('combobox', { name: 'Quantile' }).selectOption('0.5');
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Add 10,000 items' }).click();
  const t = await readout(page).innerText();
  const err = Number(/rank error ([\d.]+) %/.exec(t)[1]);
  const bound = Number(/bound ±([\d.]+) %/.exec(t)[1]);
  expect(err).toBeLessThanOrEqual(bound);
  await page.getByRole('combobox', { name: 'Sketch' }).selectOption('tdigest');
  await expect(readout(page)).toHaveText(/no proven bound/);
  await expect(page.getByRole('slider', { name: 'Zipf exponent' })).toBeHidden();
  await page.getByRole('combobox', { name: 'Stream' }).selectOption('zipf');
  await expect(page.getByRole('slider', { name: 'Zipf exponent' })).toBeVisible();
});

test('reset replays the same stream from the seed', async ({ page }) => {
  await openPaused(page);
  await page.getByRole('button', { name: 'Add 10,000 items' }).click();
  const first = await readout(page).innerText();
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(readout(page)).toHaveText(/after 2,000 items/);
  await page.getByRole('button', { name: 'Add 10,000 items' }).click();
  expect(await readout(page).innerText()).toBe(first);
  await page.getByRole('spinbutton', { name: 'Seed' }).fill('8');
  await page.getByRole('spinbutton', { name: 'Seed' }).press('Enter');
  await page.getByRole('spinbutton', { name: 'Seed' }).blur();
  await page.getByRole('button', { name: 'Add 10,000 items' }).click();
  expect(await readout(page).innerText()).not.toBe(first);
});

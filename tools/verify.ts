// Runs the empirical error experiments with more trials than the unit tests and prints the
// table that the README shows. `npm run verify` (a minute or two); exits 1 if any check fails.
import * as X from '../test/experiments.js';

const rows: X.Result[] = [];
const run = (r: X.Result, note = ''): void => {
  rows.push(r);
  console.log(`| ${r.name} | ${r.metric} | ${r.measured} | ${r.bound} | ${r.ok ? 'yes' : 'NO'}${note ? ` (${note})` : ''} |`);
};
console.log('| Sketch and setting | Metric | Measured | Theory or bound | Within |');
console.log('|---|---|---|---|---|');
for (const n of [1000, 10000, 100000]) { const r = X.hllError(12, n, 200); run(r, `${(100 * r.within2).toFixed(1)} % within 2 sigma`); }
{ const r = X.hllError(12, 10000, 200, 'hllpp'); run(r, `${(100 * r.within2).toFixed(1)} % within 2 sigma`); }
run(X.bloomFprExperiment(10000, 0.01, 20));
run(X.bloomFprExperiment(10000, 0.001, 20));
run(X.bloomFprExperiment(10000, 0.01, 20, true));
for (const f of [8, 12, 16]) { const r = X.cuckooExperiment(f, 10); run(r, `load ${r.load.toFixed(3)}`); }
for (const f of [8, 16] as const) { const r = X.xorExperiment(f, 20000, 5); run(r, `${r.bitsPerKey.toFixed(2)} bits/key`); }
for (const kind of ['uniform', 'zipf0.8', 'zipf1.1', 'zipf1.5'] as const) {
  const a = X.countMinExperiment(kind, 0.001, 0.01, 10), b = X.countMinExperiment(kind, 0.001, 0.01, 10, true);
  run(a, `mean overestimate ${a.meanOver.toFixed(2)}`); run(b, `mean overestimate ${b.meanOver.toFixed(2)}`);
}
for (const d of [1, 5]) { const r = X.countSketchExperiment('zipf1.1', 1000, d, 10); run(r, `mean signed error ${r.meanSigned.toFixed(3)}`); }
for (const kind of ['zipf0.8', 'zipf1.1', 'zipf1.5'] as const) { const r = X.spaceSavingExperiment(kind, 100, 10); run(r, `recall of items above N/k ${r.recall}`); }
{ const r = X.spaceSavingExperiment('zipf1.1', 100, 10, true); run(r, `recall ${r.recall}`); }
for (const kind of ['uniform', 'sorted', 'reversed', 'zipf1.1', 'repeated'] as const) {
  const r = X.kllExperiment(kind, 200, 100000, 50);
  run(r, `max ${r.maxErr.toFixed(4)}, mean signed ${r.meanSigned.toExponential(1)}`);
}
{ const r = X.kllExperiment('uniform', 200, 100000, 50, true); run(r, `max ${r.maxErr.toFixed(4)}`); }
for (const kind of ['uniform', 'sorted', 'reversed', 'zipf1.1'] as const) {
  run(X.tdigestExperiment(kind, 100, 100000, 10, [0.25, 0.5, 0.75], kind === 'zipf1.1' ? 0.02 : 0.01));
  run(X.tdigestExperiment(kind, 100, 100000, 10, [0.001, 0.01, 0.99, 0.999], 0.001));
}
run(X.tdigestExperiment('zipf1.1', 1000, 100000, 10, [0.25, 0.5, 0.75], 0.01));
run(X.tdigestExperiment('uniform', 100, 100000, 10, [0.001, 0.01, 0.5, 0.99, 0.999], 0.01, true));
for (const j of [0.1, 0.5, 0.9]) run(X.minhashExperiment(256, j, 200));
run(X.minhashExperiment(256, 0.5, 200, 2));
run(X.reservoirExperiment(20000));
run(X.reservoirExperiment(20000, true));
const failed = rows.filter(r => !r.ok).length;
console.log(`\n${rows.length - failed} of ${rows.length} within their bound`);
if (failed) process.exitCode = 1;

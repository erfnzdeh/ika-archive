// Run with: node --test dashboard/site/js/stats.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import { describe, kruskalWallis, median, medianCI, normCdf, quantile, ranks, stratifiedDifference, wilson } from "./stats.js";

const close = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} is not close to ${b}`);

test("quantiles interpolate like the Python side", () => {
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([5], 0.9), 5);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(quantile([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 1000], 0.9), 90);
  assert.equal(median([3, null, 1, undefined, 2]), 2);
});

test("normal cdf", () => {
  close(normCdf(0), 0.5);
  close(normCdf(1.96), 0.975);
  close(normCdf(-1.96), 0.025);
});

test("wilson interval matches the textbook example", () => {
  const w = wilson(81, 263);
  close(w.lo, 0.2553, 1e-3);
  close(w.hi, 0.3662, 1e-3);
  assert.equal(wilson(0, 0), null);
});

test("median confidence interval brackets the median", () => {
  const values = Array.from({ length: 100 }, (_, i) => i);
  const ci = medianCI(values);
  assert.ok(ci.lo < 49.5 && ci.hi > 49.5);
  assert.equal(medianCI([1, 2, 3]), null);
});

test("ranks average ties", () => {
  assert.deepEqual(ranks([10, 20, 20, 30]).ranks, [1, 2.5, 2.5, 4]);
  assert.deepEqual(ranks([10, 20, 20, 30]).ties, [2]);
});

test("describe", () => {
  const d = describe([0, 10, 20, 30, 100]);
  assert.equal(d.n, 5);
  assert.equal(d.median, 20);
  close(d.onTime, 0.4);
  close(d.over60, 0.2);
  assert.deepEqual(describe([]), { n: 0 });
});

test("kruskal-wallis matches scipy, and finds nothing in groups that are alike", () => {
  // scipy.stats.kruskal([1, 3, 5, 7, 9], [2, 4, 6, 8, 10], [20, 21, 22, 23, 23])
  const k = kruskalWallis([[1, 3, 5, 7, 9], [2, 4, 6, 8, 10], [20, 21, 22, 23, 23]]);
  close(k.h, 9.5170, 1e-3);
  close(k.p, 0.00858, 5e-3);
  const alike = kruskalWallis([[1, 4, 5, 8], [2, 3, 6, 7]]);
  assert.equal(alike.share, 0);
  assert.ok(alike.p > 0.8);
  assert.equal(kruskalWallis([[1, 2, 3]]), null);
});

test("stratified difference is not fooled by the mix of routes", () => {
  // Better than the others by 10 points on both routes, but it mostly flies the bad one.
  const d = stratifiedDifference([
    { k1: 30, n1: 100, k0: 4, n0: 20 },
    { k1: 18, n1: 20, k0: 80, n0: 100 },
  ]);
  close(d.diff, 0.1);
  assert.ok(d.lo < 0.1 && d.hi > 0.1 && d.n === 120);
  assert.equal(stratifiedDifference([{ k1: 1, n1: 2, k0: 0, n0: 0 }]), null);
});

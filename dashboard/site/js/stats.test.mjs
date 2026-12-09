// Run with: node --test dashboard/site/js/stats.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  boxStats,
  describe,
  ecdf,
  histogram,
  linreg,
  mannWhitney,
  median,
  medianCI,
  normCdf,
  quantile,
  ranks,
  rolling,
  spearman,
  wilson,
} from "./stats.js";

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

test("mann-whitney finds a clear shift and not a null one", () => {
  const a = Array.from({ length: 40 }, (_, i) => i + 30);
  const b = Array.from({ length: 40 }, (_, i) => i);
  const shifted = mannWhitney(a, b);
  assert.ok(shifted.p < 0.001 && shifted.effect > 0.7);
  const same = mannWhitney(b, [...b].reverse());
  assert.ok(same.p > 0.9);
  assert.equal(mannWhitney([1, 2], [3, 4, 5]), null);
});

test("spearman and regression", () => {
  const xs = [1, 2, 3, 4, 5, 6, 7, 8];
  const ys = xs.map((x) => x * x);
  close(spearman(xs, ys).rho, 1);
  const fit = linreg(xs, xs.map((x) => 3 + 2 * x));
  close(fit.slope, 2);
  close(fit.intercept, 3);
  close(fit.r2, 1);
});

test("ecdf, histogram, rolling", () => {
  assert.deepEqual(ecdf([1, 2, 3, 4], [0, 2, 4]), [0, 0.5, 1]);
  assert.deepEqual(histogram([-50, 0, 5, 14, 15, 400], [0, 15, 60, 180]), [4, 1, 1]);
  assert.deepEqual(rolling([1, null, 3, 5], 2), [1, 1, 3, 4]);
  assert.deepEqual(rolling([1, null, 3], 2, undefined, 2), [null, null, null]);
});

test("describe and box plot", () => {
  const d = describe([0, 10, 20, 30, 100]);
  assert.equal(d.n, 5);
  assert.equal(d.median, 20);
  close(d.onTime, 0.4);
  close(d.over60, 0.2);
  assert.deepEqual(describe([]), { n: 0 });
  const box = boxStats([1, 2, 3, 4, 5, 6, 7, 8, 100]);
  assert.deepEqual(box.outliers, [100]);
  assert.equal(box.hi, 8);
});

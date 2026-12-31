// Small statistics library for the dashboard. Pure functions, no DOM.

export function sortNum(values) {
  return values.filter((v) => v !== null && v !== undefined && !Number.isNaN(v)).sort((a, b) => a - b);
}

// The q quantile of sorted values by linear interpolation (same rule as ika_archive/stats.py).
export function quantileSorted(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function quantile(values, q) {
  return quantileSorted(sortNum(values), q);
}

export function median(values) {
  return quantile(values, 0.5);
}

export function mean(values) {
  const v = sortNum(values);
  if (!v.length) return null;
  let s = 0;
  for (const x of v) s += x;
  return s / v.length;
}

export function stdev(values) {
  const v = sortNum(values);
  if (v.length < 2) return null;
  const m = mean(v);
  let s = 0;
  for (const x of v) s += (x - m) ** 2;
  return Math.sqrt(s / (v.length - 1));
}

// Standard normal cumulative distribution (Abramowitz and Stegun 7.1.26 through erf).
export function normCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y =
    1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t *
      Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

// Wilson score interval of a proportion k/n, as fractions.
export function wilson(k, n, z = 1.96) {
  if (!n) return null;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

// Distribution-free 95% confidence interval of the median from order statistics.
export function medianCI(values, z = 1.96) {
  const s = sortNum(values);
  const n = s.length;
  if (n < 6) return null;
  const j = Math.max(1, Math.floor(n / 2 - (z * Math.sqrt(n)) / 2));
  const k = Math.min(n, Math.ceil(n / 2 + (z * Math.sqrt(n)) / 2) + 1);
  return { lo: s[j - 1], hi: s[k - 1] };
}

// Ranks (1-based, ties get their average rank) and the tie groups' sizes.
export function ranks(values) {
  const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const r = new Array(values.length);
  const ties = [];
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[order[k][1]] = rank;
    if (j > i) ties.push(j - i + 1);
    i = j + 1;
  }
  return { ranks: r, ties };
}

// Everything the tables show about a group of delays.
export function describe(delays) {
  const s = sortNum(delays);
  const n = s.length;
  if (!n) return { n: 0 };
  const onTime = s.filter((v) => v < 15).length;
  const w = wilson(onTime, n);
  return {
    n,
    mean: mean(s),
    median: quantileSorted(s, 0.5),
    q1: quantileSorted(s, 0.25),
    q3: quantileSorted(s, 0.75),
    p90: quantileSorted(s, 0.9),
    p95: quantileSorted(s, 0.95),
    min: s[0],
    max: s[n - 1],
    sd: stdev(s),
    onTime: onTime / n,
    onTimeLo: w.lo,
    onTimeHi: w.hi,
    over60: s.filter((v) => v >= 60).length / n,
    over180: s.filter((v) => v >= 180).length / n,
    early: s.filter((v) => v < 0).length / n,
    medianCI: medianCI(s),
  };
}

// The most common value (first seen wins ties), or null.
export function mode(values) {
  const counts = new Map();
  let best = null;
  let bestCount = 0;
  for (const v of values) {
    if (v === null || v === undefined) continue;
    const c = (counts.get(v) || 0) + 1;
    counts.set(v, c);
    if (c > bestCount) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

// Upper tail of the chi-square distribution (Wilson-Hilferty approximation).
function chiSquareTail(x, df) {
  if (x <= 0) return 1;
  const c = 2 / (9 * df);
  return 1 - normCdf(((x / df) ** (1 / 3) - (1 - c)) / Math.sqrt(c));
}

// Kruskal-Wallis test over groups of values. `share` is epsilon squared: how much of the variation
// in ranks the grouping accounts for, corrected for the number of groups (so about 0 for a
// grouping that says nothing, however many groups it has).
export function kruskalWallis(groups) {
  const g = groups.filter((v) => v.length);
  const all = g.flat();
  const n = all.length;
  if (g.length < 2 || n <= g.length) return null;
  const { ranks: r, ties } = ranks(all);
  let at = 0;
  let sum = 0;
  for (const values of g) {
    let total = 0;
    for (let i = 0; i < values.length; i++) total += r[at + i];
    at += values.length;
    sum += (total * total) / values.length;
  }
  const correction = 1 - ties.reduce((s, t) => s + (t ** 3 - t), 0) / (n ** 3 - n);
  if (correction === 0) return null;
  const h = ((12 / (n * (n + 1))) * sum - 3 * (n + 1)) / correction;
  const df = g.length - 1;
  return { h, df, n, share: Math.max(0, (h - df) / (n - g.length)), p: chiSquareTail(h, df) };
}

// Difference between two proportions within strata, pooled with Mantel-Haenszel weights.
//   strata: [{k1, n1, k0, n0}], k successes of n in the group (1) and in its comparison (0)
export function stratifiedDifference(strata, z = 1.96) {
  let weights = 0;
  let sum = 0;
  let variance = 0;
  let n = 0;
  for (const { k1, n1, k0, n0 } of strata) {
    if (!n1 || !n0) continue;
    const w = (n1 * n0) / (n1 + n0);
    // Agresti-Coull shares in the variance, so that a stratum at 0% or 100% is not taken as certain.
    const a = (k1 + 1) / (n1 + 2);
    const b = (k0 + 1) / (n0 + 2);
    weights += w;
    sum += w * (k1 / n1 - k0 / n0);
    variance += w * w * ((a * (1 - a)) / n1 + (b * (1 - b)) / n0);
    n += n1;
  }
  if (!weights) return null;
  const diff = sum / weights;
  const se = Math.sqrt(variance) / weights;
  return { diff, lo: Math.max(-1, diff - z * se), hi: Math.min(1, diff + z * se), n };
}

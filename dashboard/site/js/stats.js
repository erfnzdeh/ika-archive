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

// Two-sided Mann-Whitney U test of a against b, normal approximation with tie and continuity
// correction. `effect` is the probability that a random value of a exceeds one of b (ties count half).
export function mannWhitney(a, b) {
  const x = sortNum(a);
  const y = sortNum(b);
  const n1 = x.length;
  const n2 = y.length;
  if (n1 < 3 || n2 < 3) return null;
  const { ranks: r, ties } = ranks([...x, ...y]);
  let r1 = 0;
  for (let i = 0; i < n1; i++) r1 += r[i];
  const u1 = r1 - (n1 * (n1 + 1)) / 2;
  const n = n1 + n2;
  const tieTerm = ties.reduce((s, t) => s + (t ** 3 - t), 0) / (n * (n - 1));
  const sd = Math.sqrt(((n1 * n2) / 12) * (n + 1 - tieTerm));
  const mu = (n1 * n2) / 2;
  if (sd === 0) return { u: u1, z: 0, p: 1, effect: 0.5 };
  const diff = u1 - mu;
  const z = (diff - Math.sign(diff) * 0.5) / sd;
  return { u: u1, z, p: Math.min(1, 2 * (1 - normCdf(Math.abs(z)))), effect: u1 / (n1 * n2) };
}

export function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  if (!sxx || !syy) return null;
  return sxy / Math.sqrt(sxx * syy);
}

// Spearman rank correlation with a two-sided p-value from the t distribution's normal limit.
export function spearman(xs, ys) {
  if (xs.length < 5) return null;
  const rho = pearson(ranks(xs).ranks, ranks(ys).ranks);
  if (rho === null) return null;
  const z = rho * Math.sqrt(xs.length - 1);
  return { rho, p: 2 * (1 - normCdf(Math.abs(z))), n: xs.length };
}

// Ordinary least squares y = a + b x.
export function linreg(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
  }
  if (!sxx) return null;
  const slope = sxy / sxx;
  const r = pearson(xs, ys);
  return { slope, intercept: my - slope * mx, r, r2: r === null ? null : r * r, n };
}

// Share of values <= each x of a grid.
export function ecdf(values, grid) {
  const s = sortNum(values);
  if (!s.length) return grid.map(() => null);
  let i = 0;
  return grid.map((x) => {
    while (i < s.length && s[i] <= x) i++;
    return i / s.length;
  });
}

// Counts of values in bins [edges[i], edges[i+1]); values outside go to the first and last bins.
export function histogram(values, edges) {
  const counts = new Array(edges.length - 1).fill(0);
  for (const v of values) {
    if (v === null || v === undefined) continue;
    let i = 0;
    while (i < counts.length - 1 && v >= edges[i + 1]) i++;
    counts[i]++;
  }
  return counts;
}

// Trailing rolling statistic over a series with nulls; needs at least `min` values in the window.
export function rolling(series, size, fn = (v) => mean(v), min = 1) {
  return series.map((_, i) => {
    const window = series.slice(Math.max(0, i - size + 1), i + 1).filter((v) => v !== null && v !== undefined);
    return window.length >= min ? fn(window) : null;
  });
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

// Tukey box plot numbers: whiskers at the furthest values within 1.5 IQR of the box.
export function boxStats(values) {
  const s = sortNum(values);
  if (!s.length) return null;
  const q1 = quantileSorted(s, 0.25);
  const q3 = quantileSorted(s, 0.75);
  const iqr = q3 - q1;
  const lo = s.find((v) => v >= q1 - 1.5 * iqr);
  const hi = [...s].reverse().find((v) => v <= q3 + 1.5 * iqr);
  return {
    n: s.length,
    q1,
    q3,
    median: quantileSorted(s, 0.5),
    mean: mean(s),
    lo,
    hi,
    outliers: s.filter((v) => v < lo || v > hi),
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

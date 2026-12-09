// Hand-written SVG charts. Every chart is a <div class="chart"> that draws itself at its
// container's width and redraws when that width changes. Hover tooltips come from `data-tip`
// attributes (see ui.js) or, for line charts, from a crosshair.

import { hideTip, showTip } from "./ui.js";

export const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Categorical slots, in fixed order (validated palette). Use by entity, never by rank.
export const SERIES = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)", "var(--s6)", "var(--s7)", "var(--s8)"];

// Delay bands, coloured with the status palette and always shown with a label.
export const BANDS = [
  { key: "ontime", name: "On time (<15 min)", color: "var(--good)", test: (d) => d < 15 },
  { key: "late", name: "15-59 min late", color: "var(--warning)", test: (d) => d >= 15 && d < 60 },
  { key: "bad", name: "1-3 h late", color: "var(--serious)", test: (d) => d >= 60 && d < 180 },
  { key: "worst", name: "3 h or more late", color: "var(--critical)", test: (d) => d >= 180 },
];
export const CANCELLED_COLOR = "var(--muted-mark)";

export function bandOf(delay) {
  return BANDS.find((band) => band.test(delay));
}

// ColorBrewer sequential ramps.
const ORANGES = ["#fff5eb", "#fee6ce", "#fdd0a2", "#fdae6b", "#fd8d3c", "#f16913", "#d94801", "#a63603", "#7f2704"];
const BLUES = ["#f7fbff", "#deebf7", "#c6dbef", "#9ecae1", "#6baed6", "#4292c6", "#2171b5", "#08519c", "#08306b"];

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function ramp(stops, t) {
  t = Math.max(0, Math.min(1, t));
  const pos = t * (stops.length - 1);
  const i = Math.min(Math.floor(pos), stops.length - 2);
  const a = hexToRgb(stops[i]);
  const b = hexToRgb(stops[i + 1]);
  const f = pos - i;
  return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(",")})`;
}

// Heat colour of a delay in minutes: 0 or less is the lightest, `max` or more the darkest.
export function delayHeat(value, max = 120) {
  if (value === null || value === undefined) return "var(--empty-cell)";
  return ramp(ORANGES, value <= 0 ? 0 : Math.sqrt(value / max));
}

export function countHeat(value, max) {
  if (!value) return "var(--empty-cell)";
  return ramp(BLUES, 0.1 + 0.9 * (value / max));
}

export function heatInk(value, max = 120) {
  return value !== null && value !== undefined && Math.sqrt(Math.max(0, value) / max) > 0.62 ? "#fff" : "#222";
}

// A pleasant set of about `count` tick values covering [min, max].
export function niceTicks(min, max, count = 5) {
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const span = max - min;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const start = Math.floor(min / step) * step;
  const ticks = [];
  for (let v = start; v <= max + step * 0.5; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

function scale(d0, d1, r0, r1) {
  return (v) => (d1 === d0 ? (r0 + r1) / 2 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0));
}

const live = new Set();

// Disconnect the resize observers of charts that are no longer shown.
export function releaseCharts() {
  for (const observer of live) observer.disconnect();
  live.clear();
}

function responsive(draw, className = "chart") {
  const wrap = document.createElement("div");
  wrap.className = className;
  let last = 0;
  const observer = new ResizeObserver(() => {
    const width = Math.floor(wrap.clientWidth);
    if (width > 0 && Math.abs(width - last) > 4) {
      last = width;
      wrap.innerHTML = "";
      draw(wrap, width);
    }
  });
  observer.observe(wrap);
  live.add(observer);
  return wrap;
}

function axisY(ticks, y, left, right, format) {
  return ticks
    .map(
      (t) =>
        `<line class="grid${t === 0 ? " zero" : ""}" x1="${left}" x2="${right}" y1="${y(t)}" y2="${y(t)}"/>` +
        `<text class="tick" x="${left - 5}" y="${y(t) + 3.5}" text-anchor="end">${esc(format(t))}</text>`,
    )
    .join("");
}

function pathOf(points) {
  let d = "";
  let pen = false;
  for (const p of points) {
    if (!p) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`;
    pen = true;
  }
  return d;
}

export function legend(items) {
  return `<div class="legend">${items
    .map((item) => {
      const mark =
        item.type === "line"
          ? `<svg width="22" height="10"><line x1="1" x2="21" y1="5" y2="5" style="stroke:${item.color};stroke-width:${item.width || 2}" ${item.dash ? `stroke-dasharray="${item.dash}"` : ""}/></svg>`
          : item.type === "band"
            ? `<span class="swatch" style="background:${item.color};opacity:.35"></span>`
            : `<span class="swatch" style="background:${item.color}"></span>`;
      return `<span class="legend-item">${mark}${esc(item.name)}</span>`;
    })
    .join("")}</div>`;
}

// Line chart over numeric x values with optional shaded bands and a hover crosshair.
//   x: [number], series: [{name, values, color, width, dash, dots}], bands: [{lo, hi, color}],
//   xTicks: [number] or null, xFormat, yFormat, yTitle, height, zero, tip(i) -> html, yMin, yMax
export function lineChart(opts) {
  const { x, series, bands = [], height = 240, yFormat = (v) => v, xFormat = (v) => v, tip } = opts;
  return responsive((wrap, width) => {
    const m = { l: opts.yTitle ? 54 : 44, r: 14, t: 10, b: opts.xTitle ? 38 : 26 };
    const values = [];
    for (const s of series) for (const v of s.values) if (v !== null && v !== undefined) values.push(v);
    for (const b of bands) for (const arr of [b.lo, b.hi]) for (const v of arr) if (v !== null && v !== undefined) values.push(v);
    if (opts.zero !== false) values.push(0);
    for (const ref of opts.refLines || []) values.push(ref.y);
    if (!values.length || !x.length) {
      wrap.innerHTML = `<div class="nodata">No data in this selection.</div>`;
      return;
    }
    let lo = opts.yMin ?? Math.min(...values);
    let hi = opts.yMax ?? Math.max(...values);
    const ticks = niceTicks(lo, hi, Math.max(3, Math.floor(height / 45)));
    lo = opts.yMin ?? ticks[0];
    hi = opts.yMax ?? ticks[ticks.length - 1];
    const x0 = Math.min(...x);
    const x1 = Math.max(...x);
    const pad = x0 === x1 ? 1 : 0;
    const X = scale(x0 - pad, x1 + pad, m.l, width - m.r);
    const Y = scale(lo, hi, height - m.b, m.t);
    let svg = `<svg width="${width}" height="${height}" class="plot">`;
    svg += axisY(ticks.filter((t) => t >= lo && t <= hi), Y, m.l, width - m.r, yFormat);
    const xticks = opts.xTicks || niceTicks(x0, x1, Math.max(2, Math.floor(width / 90))).filter((t) => t >= x0 && t <= x1);
    for (const t of xticks) {
      svg += `<line class="xtick" x1="${X(t)}" x2="${X(t)}" y1="${height - m.b}" y2="${height - m.b + 4}"/>`;
      svg += `<text class="tick" x="${X(t)}" y="${height - m.b + 15}" text-anchor="middle">${esc(xFormat(t))}</text>`;
    }
    svg += `<line class="axis" x1="${m.l}" x2="${width - m.r}" y1="${height - m.b}" y2="${height - m.b}"/>`;
    for (const ref of opts.refLines || []) {
      svg += `<line class="ref" x1="${m.l}" x2="${width - m.r}" y1="${Y(ref.y)}" y2="${Y(ref.y)}"/>`;
      svg += `<text class="ref-label" x="${width - m.r - 2}" y="${Y(ref.y) - 3}" text-anchor="end">${esc(ref.label)}</text>`;
    }
    for (const b of bands) {
      // One closed polygon per run of points where both edges are known.
      let run = [];
      const flush = () => {
        if (run.length > 1) {
          const top = run.map((i) => `${X(x[i]).toFixed(1)},${Y(b.hi[i]).toFixed(1)}`);
          const bottom = run.map((i) => `${X(x[i]).toFixed(1)},${Y(b.lo[i]).toFixed(1)}`).reverse();
          svg += `<polygon points="${[...top, ...bottom].join(" ")}" style="fill:${b.color};opacity:${b.opacity ?? 0.16}"/>`;
        }
        run = [];
      };
      x.forEach((_, i) => {
        if (b.lo[i] === null || b.hi[i] === null || b.lo[i] === undefined || b.hi[i] === undefined) flush();
        else run.push(i);
      });
      flush();
    }
    for (const s of series) {
      const pts = s.values.map((v, i) => (v === null || v === undefined ? null : [X(x[i]), Y(v)]));
      svg += `<path d="${pathOf(pts)}" class="line" style="stroke:${s.color};stroke-width:${s.width || 2}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ""}/>`;
      const lonely = pts.filter((p, i) => p && !pts[i - 1] && !pts[i + 1]);
      for (const p of s.dots ? pts.filter(Boolean) : lonely)
        svg += `<circle cx="${p[0]}" cy="${p[1]}" r="${s.dots ? 2.5 : 3}" style="fill:${s.color}" class="dot"/>`;
    }
    if (opts.yTitle) svg += `<text class="axis-title" transform="translate(12,${(m.t + height - m.b) / 2}) rotate(-90)" text-anchor="middle">${esc(opts.yTitle)}</text>`;
    if (opts.xTitle) svg += `<text class="axis-title" x="${(m.l + width - m.r) / 2}" y="${height - 4}" text-anchor="middle">${esc(opts.xTitle)}</text>`;
    svg += `<line class="crosshair" x1="0" x2="0" y1="${m.t}" y2="${height - m.b}" style="display:none"/>`;
    svg += `<rect class="overlay" x="${m.l}" y="${m.t}" width="${width - m.l - m.r}" height="${height - m.t - m.b}"/>`;
    svg += "</svg>";
    wrap.innerHTML = svg;
    if (!tip) return;
    const overlay = wrap.querySelector(".overlay");
    const cross = wrap.querySelector(".crosshair");
    overlay.addEventListener("mousemove", (event) => {
      const box = overlay.getBoundingClientRect();
      const px = event.clientX - box.left + m.l;
      let best = 0;
      x.forEach((v, i) => {
        if (Math.abs(X(v) - px) < Math.abs(X(x[best]) - px)) best = i;
      });
      cross.setAttribute("x1", X(x[best]));
      cross.setAttribute("x2", X(x[best]));
      cross.style.display = "";
      showTip(tip(best), event);
    });
    overlay.addEventListener("mouseleave", () => {
      cross.style.display = "none";
      hideTip();
    });
  });
}

// Vertical (optionally stacked) bar chart.
//   categories: [label], stacks: [{name, color, values}], tip(i) -> html, yFormat, yTitle, height,
//   labelFormat(label, i), refLines: [{y, label}], yMax
export function barChart(opts) {
  const { categories, stacks, height = 220, yFormat = (v) => v, tip } = opts;
  return responsive((wrap, width) => {
    const m = { l: opts.yTitle ? 54 : 44, r: 10, t: 10, b: opts.xTitle ? 40 : 28 };
    const totals = categories.map((_, i) => stacks.reduce((s, st) => s + (st.values[i] || 0), 0));
    if (!categories.length) {
      wrap.innerHTML = `<div class="nodata">No data in this selection.</div>`;
      return;
    }
    const top = Math.max(opts.yMax ?? 0, ...totals, ...(opts.refLines || []).map((r) => r.y), 1);
    const ticks = niceTicks(0, top, Math.max(3, Math.floor(height / 45)));
    const Y = scale(0, ticks[ticks.length - 1], height - m.b, m.t);
    const band = (width - m.l - m.r) / categories.length;
    const barW = Math.max(1, Math.min(48, band * 0.78));
    let svg = `<svg width="${width}" height="${height}" class="plot">`;
    svg += axisY(ticks, Y, m.l, width - m.r, yFormat);
    const every = Math.max(1, Math.ceil(categories.length / Math.max(1, Math.floor((width - m.l) / (opts.labelWidth || 42)))));
    categories.forEach((label, i) => {
      const cx = m.l + band * i + band / 2;
      let base = 0;
      for (const st of stacks) {
        const v = st.values[i] || 0;
        if (v > 0) {
          const y1 = Y(base + v);
          const h = Y(base) - y1;
          svg += `<rect x="${cx - barW / 2}" y="${y1}" width="${barW}" height="${Math.max(0, h)}" class="bar" style="fill:${st.color}"/>`;
        }
        base += v;
      }
      if (i % every === 0) {
        const text = opts.labelFormat ? opts.labelFormat(label, i) : label;
        svg += `<text class="tick" x="${cx}" y="${height - m.b + 14}" text-anchor="middle">${esc(text)}</text>`;
      }
      if (tip) svg += `<rect class="hit" x="${m.l + band * i}" y="${m.t}" width="${band}" height="${height - m.t - m.b}" data-tip="${esc(tip(i))}"/>`;
    });
    svg += `<line class="axis" x1="${m.l}" x2="${width - m.r}" y1="${Y(0)}" y2="${Y(0)}"/>`;
    for (const ref of opts.refLines || []) {
      svg += `<line class="ref" x1="${m.l}" x2="${width - m.r}" y1="${Y(ref.y)}" y2="${Y(ref.y)}"/>`;
      svg += `<text class="ref-label" x="${width - m.r - 2}" y="${Y(ref.y) - 3}" text-anchor="end">${esc(ref.label)}</text>`;
    }
    if (opts.yTitle) svg += `<text class="axis-title" transform="translate(12,${(m.t + height - m.b) / 2}) rotate(-90)" text-anchor="middle">${esc(opts.yTitle)}</text>`;
    if (opts.xTitle) svg += `<text class="axis-title" x="${(m.l + width - m.r) / 2}" y="${height - 4}" text-anchor="middle">${esc(opts.xTitle)}</text>`;
    wrap.innerHTML = svg + "</svg>";
  });
}

// Horizontal bars with optional interval whiskers, one row per item.
//   rows: [{label, value, lo, hi, color, tip, note}], xFormat, xTitle
export function hbarChart(opts) {
  const { rows, xFormat = (v) => v } = opts;
  const rowH = opts.rowHeight || 20;
  return responsive((wrap, width) => {
    if (!rows.length) {
      wrap.innerHTML = `<div class="nodata">No data in this selection.</div>`;
      return;
    }
    const labelW = Math.min(170, Math.max(70, ...rows.map((r) => r.label.length * 6.6)));
    const m = { l: labelW + 8, r: 46, t: 6, b: opts.xTitle ? 36 : 22 };
    const height = m.t + m.b + rows.length * rowH;
    const vals = rows.flatMap((r) => [r.value, r.lo, r.hi]).filter((v) => v !== null && v !== undefined);
    const ticks = niceTicks(Math.min(0, ...vals), Math.max(1, ...vals), Math.max(2, Math.floor(width / 110)));
    const X = scale(ticks[0], ticks[ticks.length - 1], m.l, width - m.r);
    let svg = `<svg width="${width}" height="${height}" class="plot">`;
    for (const t of ticks) {
      svg += `<line class="grid${t === 0 ? " zero" : ""}" x1="${X(t)}" x2="${X(t)}" y1="${m.t}" y2="${height - m.b}"/>`;
      svg += `<text class="tick" x="${X(t)}" y="${height - m.b + 13}" text-anchor="middle">${esc(xFormat(t))}</text>`;
    }
    rows.forEach((r, i) => {
      const y = m.t + i * rowH;
      const v = r.value ?? 0;
      const xa = X(Math.min(0, v));
      const xb = X(Math.max(0, v));
      svg += `<text class="label" x="${m.l - 6}" y="${y + rowH / 2 + 4}" text-anchor="end">${esc(r.label)}</text>`;
      if (r.value !== null && r.value !== undefined)
        svg += `<rect class="bar" x="${xa}" y="${y + 3}" width="${Math.max(1, xb - xa)}" height="${rowH - 6}" style="fill:${r.color || "var(--s1)"}"/>`;
      if (r.lo !== null && r.lo !== undefined && r.hi !== null && r.hi !== undefined) {
        const yc = y + rowH / 2;
        svg += `<line class="whisker" x1="${X(r.lo)}" x2="${X(r.hi)}" y1="${yc}" y2="${yc}"/>`;
        svg += `<line class="whisker" x1="${X(r.lo)}" x2="${X(r.lo)}" y1="${yc - 4}" y2="${yc + 4}"/>`;
        svg += `<line class="whisker" x1="${X(r.hi)}" x2="${X(r.hi)}" y1="${yc - 4}" y2="${yc + 4}"/>`;
      }
      const tx = Math.max(xb, r.hi !== null && r.hi !== undefined ? X(r.hi) : xb);
      svg += `<text class="value" x="${tx + 4}" y="${y + rowH / 2 + 4}">${esc(r.note ?? (r.value === null || r.value === undefined ? "n/a" : xFormat(r.value)))}</text>`;
      if (r.tip) svg += `<rect class="hit" x="0" y="${y}" width="${width}" height="${rowH}" data-tip="${esc(r.tip)}"/>`;
    });
    if (opts.xTitle) svg += `<text class="axis-title" x="${(m.l + width - m.r) / 2}" y="${height - 4}" text-anchor="middle">${esc(opts.xTitle)}</text>`;
    wrap.innerHTML = svg + "</svg>";
  });
}

// Grid of coloured cells.
//   rows: [label], cols: [label], cell(r, c) -> {fill, text, tip} or null, colEvery, rowLabelWidth
export function heatmap(opts) {
  const { rows, cols, cell } = opts;
  const cellH = opts.cellHeight || 22;
  return responsive((wrap, width) => {
    if (!rows.length) {
      wrap.innerHTML = `<div class="nodata">No data in this selection.</div>`;
      return;
    }
    const labelW = opts.rowLabelWidth || Math.min(170, Math.max(40, ...rows.map((r) => String(r).length * 6.6)) + 8);
    const top = 18;
    const cw = (width - labelW - 2) / cols.length;
    const height = top + rows.length * cellH + 2;
    const every = Math.max(1, Math.ceil(26 / cw));
    let svg = `<svg width="${width}" height="${height}" class="plot heat">`;
    cols.forEach((c, j) => {
      if (j % every === 0)
        svg += `<text class="tick" x="${labelW + cw * j + cw / 2}" y="12" text-anchor="middle">${esc(c)}</text>`;
    });
    rows.forEach((r, i) => {
      const y = top + i * cellH;
      svg += `<text class="label" x="${labelW - 6}" y="${y + cellH / 2 + 4}" text-anchor="end">${esc(r)}</text>`;
      cols.forEach((_, j) => {
        const c = cell(i, j);
        const x = labelW + cw * j;
        svg += `<rect x="${x + 0.5}" y="${y + 0.5}" width="${Math.max(0, cw - 1)}" height="${cellH - 1}" style="fill:${c ? c.fill : "var(--empty-cell)"}" ${c && c.tip ? `data-tip="${esc(c.tip)}"` : ""} class="cell"/>`;
        if (c && c.text !== null && c.text !== undefined && cw >= 22)
          svg += `<text class="cell-text" x="${x + cw / 2}" y="${y + cellH / 2 + 4}" text-anchor="middle" style="fill:${c.ink || "#222"}">${esc(c.text)}</text>`;
      });
    });
    wrap.innerHTML = svg + "</svg>";
  });
}

// Horizontal Tukey box plots. groups: [{label, box (from boxStats), tip}], clip: [min, max]
export function boxPlot(opts) {
  const { groups, xFormat = (v) => v } = opts;
  const rowH = 22;
  return responsive((wrap, width) => {
    const shown = groups.filter((g) => g.box);
    if (!shown.length) {
      wrap.innerHTML = `<div class="nodata">No data in this selection.</div>`;
      return;
    }
    const labelW = Math.min(170, Math.max(70, ...shown.map((g) => g.label.length * 6.6)));
    const m = { l: labelW + 8, r: 16, t: 6, b: opts.xTitle ? 36 : 22 };
    const height = m.t + m.b + shown.length * rowH;
    const [cmin, cmax] = opts.clip || [-Infinity, Infinity];
    const vals = shown.flatMap((g) => [g.box.lo, g.box.hi, ...g.box.outliers]).map((v) => Math.max(cmin, Math.min(cmax, v)));
    const ticks = niceTicks(Math.min(0, ...vals), Math.max(...vals), Math.max(2, Math.floor(width / 100)));
    const X = scale(ticks[0], ticks[ticks.length - 1], m.l, width - m.r);
    const C = (v) => X(Math.max(cmin, Math.min(cmax, v)));
    let svg = `<svg width="${width}" height="${height}" class="plot">`;
    for (const t of ticks) {
      svg += `<line class="grid${t === 0 ? " zero" : ""}" x1="${X(t)}" x2="${X(t)}" y1="${m.t}" y2="${height - m.b}"/>`;
      svg += `<text class="tick" x="${X(t)}" y="${height - m.b + 13}" text-anchor="middle">${esc(xFormat(t))}</text>`;
    }
    shown.forEach((g, i) => {
      const b = g.box;
      const y = m.t + i * rowH;
      const yc = y + rowH / 2;
      svg += `<text class="label" x="${m.l - 6}" y="${yc + 4}" text-anchor="end">${esc(g.label)}</text>`;
      svg += `<line class="whisker" x1="${C(b.lo)}" x2="${C(b.q1)}" y1="${yc}" y2="${yc}"/>`;
      svg += `<line class="whisker" x1="${C(b.q3)}" x2="${C(b.hi)}" y1="${yc}" y2="${yc}"/>`;
      svg += `<line class="whisker" x1="${C(b.lo)}" x2="${C(b.lo)}" y1="${yc - 4}" y2="${yc + 4}"/>`;
      svg += `<line class="whisker" x1="${C(b.hi)}" x2="${C(b.hi)}" y1="${yc - 4}" y2="${yc + 4}"/>`;
      svg += `<rect class="box" x="${C(b.q1)}" y="${y + 4}" width="${Math.max(1, C(b.q3) - C(b.q1))}" height="${rowH - 8}" style="fill:${g.color || "var(--box-fill)"}"/>`;
      svg += `<line class="median-line" x1="${C(b.median)}" x2="${C(b.median)}" y1="${y + 4}" y2="${y + rowH - 4}"/>`;
      svg += `<path class="mean-mark" d="M${C(b.mean)},${yc - 3}l3,3l-3,3l-3,-3z"/>`;
      for (const o of b.outliers.slice(0, 200)) svg += `<circle class="outlier" cx="${C(o)}" cy="${yc}" r="1.8"/>`;
      if (g.tip) svg += `<rect class="hit" x="0" y="${y}" width="${width}" height="${rowH}" data-tip="${esc(g.tip)}"/>`;
    });
    if (opts.xTitle) svg += `<text class="axis-title" x="${(m.l + width - m.r) / 2}" y="${height - 4}" text-anchor="middle">${esc(opts.xTitle)}</text>`;
    wrap.innerHTML = svg + "</svg>";
  });
}

// Scatter plot. points: [{x, y, tip, color}], fit: {slope, intercept}, diagonal: bool
export function scatter(opts) {
  const { points, height = 300, xFormat = (v) => v, yFormat = (v) => v } = opts;
  return responsive((wrap, width) => {
    if (!points.length) {
      wrap.innerHTML = `<div class="nodata">No data in this selection.</div>`;
      return;
    }
    const m = { l: 54, r: 14, t: 10, b: 38 };
    const [cmin, cmax] = opts.clip || [-Infinity, Infinity];
    const cl = (v) => Math.max(cmin, Math.min(cmax, v));
    const xs = points.map((p) => cl(p.x));
    const ys = points.map((p) => cl(p.y));
    const lo = Math.min(0, ...xs, ...ys);
    const hi = Math.max(...xs, ...ys, 10);
    const tx = niceTicks(lo, hi, Math.max(3, Math.floor(width / 90)));
    const ty = niceTicks(lo, hi, Math.max(3, Math.floor(height / 50)));
    const X = scale(tx[0], tx[tx.length - 1], m.l, width - m.r);
    const Y = scale(ty[0], ty[ty.length - 1], height - m.b, m.t);
    let svg = `<svg width="${width}" height="${height}" class="plot">`;
    svg += axisY(ty, Y, m.l, width - m.r, yFormat);
    for (const t of tx) {
      svg += `<line class="grid${t === 0 ? " zero" : ""}" x1="${X(t)}" x2="${X(t)}" y1="${m.t}" y2="${height - m.b}"/>`;
      svg += `<text class="tick" x="${X(t)}" y="${height - m.b + 14}" text-anchor="middle">${esc(xFormat(t))}</text>`;
    }
    if (opts.diagonal) {
      const a = Math.max(tx[0], ty[0]);
      const b = Math.min(tx[tx.length - 1], ty[ty.length - 1]);
      svg += `<line class="ref" x1="${X(a)}" y1="${Y(a)}" x2="${X(b)}" y2="${Y(b)}"/>`;
    }
    points.forEach((p, i) => {
      svg += `<circle cx="${X(xs[i])}" cy="${Y(ys[i])}" r="3.2" class="pt" style="fill:${p.color || "var(--s1)"}" ${p.tip ? `data-tip="${esc(p.tip)}"` : ""}/>`;
    });
    if (opts.fit) {
      const f = (v) => opts.fit.intercept + opts.fit.slope * v;
      const a = tx[0];
      const b = tx[tx.length - 1];
      svg += `<line class="fit" x1="${X(a)}" y1="${Y(Math.max(ty[0], Math.min(ty[ty.length - 1], f(a))))}" x2="${X(b)}" y2="${Y(Math.max(ty[0], Math.min(ty[ty.length - 1], f(b))))}"/>`;
    }
    svg += `<text class="axis-title" transform="translate(12,${(m.t + height - m.b) / 2}) rotate(-90)" text-anchor="middle">${esc(opts.yTitle || "")}</text>`;
    svg += `<text class="axis-title" x="${(m.l + width - m.r) / 2}" y="${height - 4}" text-anchor="middle">${esc(opts.xTitle || "")}</text>`;
    wrap.innerHTML = svg + "</svg>";
  });
}

// Tiny inline line for tables. Returns an SVG string.
export function sparkline(values, { width = 90, height = 20, color = "var(--s1)" } = {}) {
  const v = values.filter((x) => x !== null && x !== undefined);
  if (v.length < 2) return `<span class="muted">-</span>`;
  const lo = Math.min(0, ...v);
  const hi = Math.max(...v, 1);
  const X = scale(0, values.length - 1, 2, width - 2);
  const Y = scale(lo, hi, height - 2, 2);
  const pts = values.map((x, i) => (x === null || x === undefined ? null : [X(i), Y(x)]));
  const last = [...pts].reverse().find(Boolean);
  return `<svg width="${width}" height="${height}" class="spark"><line x1="0" x2="${width}" y1="${Y(0)}" y2="${Y(0)}" class="spark-zero"/><path d="${pathOf(pts)}" style="stroke:${color}" class="spark-line"/><circle cx="${last[0]}" cy="${last[1]}" r="2" style="fill:${color}"/></svg>`;
}

// A horizontal 100% bar of shares: parts [{value, color, name}]. Returns an HTML string.
export function shareBar(parts, width = 120) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (!total) return `<span class="muted">-</span>`;
  const title = parts.map((p) => `${p.name}: ${p.value} (${((100 * p.value) / total).toFixed(0)}%)`).join("<br>");
  return `<span class="sharebar" style="width:${width}px" data-tip="${esc(title)}">${parts
    .filter((p) => p.value)
    .map((p) => `<span style="width:${(100 * p.value) / total}%;background:${p.color}"></span>`)
    .join("")}</span>`;
}

export function custom(draw) {
  return responsive(draw);
}

export { scale };

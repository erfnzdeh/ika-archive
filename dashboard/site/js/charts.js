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

const labelWidth = (labels) => Math.min(190, Math.max(60, ...labels.map((l) => String(l).length * 6.6))) + 8;

function xAxis(ticks, X, top, bottom, format) {
  return ticks
    .map(
      (t) =>
        `<line class="grid${t === 0 ? " zero" : ""}" x1="${X(t)}" x2="${X(t)}" y1="${top}" y2="${bottom}"/>` +
        `<text class="tick" x="${X(t)}" y="${bottom + 13}" text-anchor="middle">${esc(format(t))}</text>`,
    )
    .join("");
}

const inkOn = (color) => (color === "var(--critical)" ? "#fff" : "#1b1b1b");

// Dots with optional ranges, one row per item: a thin line (lo to hi) and a thick one (q1 to q3).
//   rows: [{label, value, lo, hi, q1, q3, color, tip, note}], clip: [min, max], xFormat, xTitle,
//   refLines: [{x, label}], faint(row) -> bool
export function dotPlot(opts) {
  const { rows, xFormat = (v) => v, refLines = [] } = opts;
  const rowH = opts.rowHeight || 20;
  return responsive((wrap, width) => {
    if (!rows.length) {
      wrap.innerHTML = `<div class="nodata">No data in this selection.</div>`;
      return;
    }
    const notes = rows.some((r) => r.note);
    const m = { l: labelWidth(rows.map((r) => r.label)), r: notes ? (opts.noteWidth || 52) : 14, t: refLines.some((r) => r.label) ? 18 : 6, b: opts.xTitle ? 36 : 22 };
    const height = m.t + m.b + rows.length * rowH;
    const [cmin, cmax] = opts.clip || [-Infinity, Infinity];
    const cl = (v) => Math.max(cmin, Math.min(cmax, v));
    const known = (v) => v !== null && v !== undefined;
    const vals = rows.flatMap((r) => [r.value, r.lo, r.hi, r.q1, r.q3]).filter(known).map(cl).concat(refLines.map((r) => r.x));
    const ticks = niceTicks(Math.min(...vals), Math.max(...vals), Math.max(2, Math.floor((width - m.l - m.r) / 70)));
    const X = scale(ticks[0], ticks[ticks.length - 1], m.l, width - m.r);
    let svg = `<svg width="${width}" height="${height}" class="plot">${xAxis(ticks, X, m.t, height - m.b, xFormat)}`;
    for (const ref of refLines) {
      svg += `<line class="ref" x1="${X(ref.x)}" x2="${X(ref.x)}" y1="${m.t - 4}" y2="${height - m.b}"/>`;
      if (ref.label) svg += `<text class="ref-label" x="${X(ref.x)}" y="${m.t - 7}" text-anchor="middle">${esc(ref.label)}</text>`;
    }
    rows.forEach((r, i) => {
      const y = m.t + i * rowH + rowH / 2;
      const color = r.color || "var(--s1)";
      svg += `<g ${r.faint ? 'opacity="0.5"' : ""}><text class="label" x="${m.l - 8}" y="${y + 4}" text-anchor="end">${esc(r.label)}</text>`;
      if (known(r.lo) && known(r.hi)) svg += `<line class="range" x1="${X(cl(r.lo))}" x2="${X(cl(r.hi))}" y1="${y}" y2="${y}"/>`;
      if (known(r.q1) && known(r.q3))
        svg += `<rect class="range-box" x="${X(cl(r.q1))}" y="${y - 4}" width="${Math.max(1, X(cl(r.q3)) - X(cl(r.q1)))}" height="8"/>`;
      if (known(r.value)) svg += `<circle class="dot" cx="${X(cl(r.value))}" cy="${y}" r="4.5" style="fill:${color}"/>`;
      if (r.note) svg += `<text class="value" x="${width - m.r + 6}" y="${y + 4}">${esc(r.note)}</text>`;
      svg += "</g>";
      if (r.tip) svg += `<rect class="hit" x="0" y="${y - rowH / 2}" width="${width}" height="${rowH}" data-tip="${esc(r.tip)}"/>`;
    });
    if (opts.xTitle) svg += `<text class="axis-title" x="${(m.l + width - m.r) / 2}" y="${height - 4}" text-anchor="middle">${esc(opts.xTitle)}</text>`;
    wrap.innerHTML = svg + "</svg>";
  });
}

// Rows of 100% bars, for comparing how groups of flights split into bands.
//   rows: [{label, parts: [{name, color, value}], note, tip}] or {heading}
export function shareRows(opts) {
  const { rows } = opts;
  const rowH = opts.rowHeight || 22;
  return responsive((wrap, width) => {
    if (!rows.some((r) => r.parts)) {
      wrap.innerHTML = `<div class="nodata">No data in this selection.</div>`;
      return;
    }
    const left = labelWidth(rows.filter((r) => r.parts).map((r) => r.label));
    const right = opts.noteWidth || 58;
    const height = rows.length * rowH + 18;
    const X = scale(0, 1, left, width - right);
    let svg = `<svg width="${width}" height="${height}" class="plot">`;
    rows.forEach((r, i) => {
      const y = i * rowH;
      if (!r.parts) {
        svg += `<text class="label heading" x="0" y="${y + rowH - 6}">${esc(r.heading)}</text>`;
        return;
      }
      const total = r.parts.reduce((s, p) => s + p.value, 0);
      svg += `<text class="label" x="${left - 8}" y="${y + rowH / 2 + 4}" text-anchor="end">${esc(r.label)}</text>`;
      let at = 0;
      for (const p of r.parts) {
        if (!p.value) continue;
        const share = p.value / total;
        const w = X(at + share) - X(at);
        svg += `<rect class="bar" x="${X(at)}" y="${y + 2}" width="${w}" height="${rowH - 4}" style="fill:${p.color}"/>`;
        if (w > 30) svg += `<text class="cell-text" x="${X(at) + w / 2}" y="${y + rowH / 2 + 3.5}" text-anchor="middle" style="fill:${inkOn(p.color)}">${Math.round(100 * share)}%</text>`;
        at += share;
      }
      if (!total) svg += `<text class="tick" x="${left}" y="${y + rowH / 2 + 4}">no flights</text>`;
      svg += `<text class="value" x="${width - right + 6}" y="${y + rowH / 2 + 4}">${esc(r.note ?? `n=${total}`)}</text>`;
      if (r.tip) svg += `<rect class="hit" x="0" y="${y}" width="${width}" height="${rowH}" data-tip="${esc(r.tip)}"/>`;
    });
    const base = rows.length * rowH;
    for (const t of [0, 0.25, 0.5, 0.75, 1]) svg += `<text class="tick" x="${X(t)}" y="${base + 13}" text-anchor="middle">${100 * t}%</text>`;
    wrap.innerHTML = svg + "</svg>";
  });
}

// Histogram with equal bins, so that areas can be compared; the ends collect everything beyond.
//   values, min, max, step, color(bin start) -> css colour, marks: [{x, label}], tip(lo, hi, n)
export function histogramChart(opts) {
  const { values, min, max, step, height = 230, marks = [] } = opts;
  return responsive((wrap, width) => {
    if (!values.length) {
      wrap.innerHTML = `<div class="nodata">No data in this selection.</div>`;
      return;
    }
    const bins = Math.round((max - min) / step);
    const counts = Array(bins).fill(0);
    for (const v of values) counts[Math.max(0, Math.min(bins - 1, Math.floor((v - min) / step)))]++;
    const m = { l: 54, r: 14, t: 20, b: 38 };
    const yt = niceTicks(0, Math.max(...counts, 1), Math.max(3, Math.floor(height / 50)));
    const X = scale(min, max, m.l, width - m.r);
    const Y = scale(0, yt[yt.length - 1], height - m.b, m.t);
    let svg = `<svg width="${width}" height="${height}" class="plot">${axisY(yt, Y, m.l, width - m.r, (v) => v)}`;
    counts.forEach((n, i) => {
      const lo = min + i * step;
      const x = X(lo);
      const w = X(lo + step) - x;
      if (n) svg += `<rect class="bar" x="${x}" y="${Y(n)}" width="${w}" height="${Y(0) - Y(n)}" style="fill:${opts.color ? opts.color(lo) : "var(--s1)"}"/>`;
      const from = i === 0 ? null : lo;
      const to = i === bins - 1 ? null : lo + step;
      svg += `<rect class="hit" x="${x}" y="${m.t}" width="${w}" height="${height - m.t - m.b}" data-tip="${esc(opts.tip(from, to, n))}"/>`;
    });
    const every = opts.tickStep || step * Math.max(1, Math.ceil(bins / Math.floor(width / 60)));
    for (let t = Math.ceil(min / every) * every; t <= max; t += every)
      svg += `<line class="xtick" x1="${X(t)}" x2="${X(t)}" y1="${Y(0)}" y2="${Y(0) + 4}"/><text class="tick" x="${X(t)}" y="${Y(0) + 15}" text-anchor="middle">${t}${t === max ? "+" : ""}</text>`;
    marks.forEach((mark) => {
      svg += `<line class="ref" x1="${X(mark.x)}" x2="${X(mark.x)}" y1="${m.t - 4}" y2="${Y(0)}"/>`;
      svg += `<text class="ref-label" x="${X(mark.x) + (mark.end ? -4 : 4)}" y="${m.t - 6}" text-anchor="${mark.end ? "end" : "start"}">${esc(mark.label)}</text>`;
    });
    if (opts.yTitle) svg += `<text class="axis-title" transform="translate(12,${(m.t + height - m.b) / 2}) rotate(-90)" text-anchor="middle">${esc(opts.yTitle)}</text>`;
    if (opts.xTitle) svg += `<text class="axis-title" x="${(m.l + width - m.r) / 2}" y="${height - 4}" text-anchor="middle">${esc(opts.xTitle)}</text>`;
    wrap.innerHTML = svg + "</svg>";
  });
}

// Scatter plot. points: [{x, y, tip, color}], xRange and yRange: [min, max] (points beyond sit on the
// edge), line: {f(x), label}, an optional reference line
export function scatter(opts) {
  const { points, xRange, yRange, height = 320, xFormat = (v) => v, yFormat = (v) => v } = opts;
  return responsive((wrap, width) => {
    if (!points.length) {
      wrap.innerHTML = `<div class="nodata">No data in this selection.</div>`;
      return;
    }
    const m = { l: 54, r: 14, t: 10, b: 38 };
    const clamp = (v, [lo, hi]) => Math.max(lo, Math.min(hi, v));
    const X = scale(xRange[0], xRange[1], m.l, width - m.r);
    const Y = scale(yRange[0], yRange[1], height - m.b, m.t);
    const within = (ticks, [lo, hi]) => ticks.filter((t) => t >= lo && t <= hi);
    const step = (range, px) => {
      const s = [30, 60, 120, 180, 240].find((v) => ((range[1] - range[0]) / v) * 46 <= px) || 240;
      const out = [];
      for (let t = Math.ceil(range[0] / s) * s; t <= range[1]; t += s) out.push(t);
      return out;
    };
    let svg = `<svg width="${width}" height="${height}" class="plot">`;
    svg += axisY(within(step(yRange, height - 50), yRange), Y, m.l, width - m.r, yFormat);
    svg += xAxis(within(step(xRange, width - 70), xRange), X, m.t, height - m.b, xFormat);
    if (opts.line) {
      // Drawn only where it is inside the plot.
      const pts = [];
      for (let i = 0; i <= 200; i++) {
        const x = xRange[0] + ((xRange[1] - xRange[0]) * i) / 200;
        const y = opts.line.f(x);
        if (y >= yRange[0] && y <= yRange[1]) pts.push([X(x), Y(y)]);
      }
      if (pts.length) {
        svg += `<path class="ref" d="${pathOf(pts)}" fill="none"/>`;
        svg += `<text class="ref-label" x="${pts[0][0] + 6}" y="${Math.max(m.t + 10, pts[0][1] + 4)}">${esc(opts.line.label)}</text>`;
      }
    }
    for (const p of points)
      svg += `<circle cx="${X(clamp(p.x, xRange))}" cy="${Y(clamp(p.y, yRange))}" r="3.4" class="pt" style="fill:${p.color || "var(--s1)"}" ${p.tip ? `data-tip="${esc(p.tip)}"` : ""}/>`;
    svg += `<text class="axis-title" transform="translate(12,${(m.t + height - m.b) / 2}) rotate(-90)" text-anchor="middle">${esc(opts.yTitle || "")}</text>`;
    svg += `<text class="axis-title" x="${(m.l + width - m.r) / 2}" y="${height - 4}" text-anchor="middle">${esc(opts.xTitle || "")}</text>`;
    wrap.innerHTML = svg + "</svg>";
  });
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

// Helpers shared by the pages.

import { BANDS, bandOf } from "../charts.js";
import { completed, coveredDays, delays, inWindow, isoDate, shortDate, weekdayOf } from "../data.js";
import { describe, mannWhitney } from "../stats.js";
import { el, fmt, h, stars, txt } from "../ui.js";

export const DAY = 1440;

// Groups smaller than this get a "low sample" mark and no confidence interval.
export const MIN_N = 10;

export function heading(title, lede) {
  return el("div", {}, el("h2", {}, title), lede ? el("p", { class: "lede", html: lede }) : null);
}

// A warning when the archive is younger than the selected window.
export function coverageNotice(data, days) {
  const covered = coveredDays(data, days);
  if (covered >= days - 0.01) return null;
  const hours = Math.max(1, Math.round(covered * 24));
  const have = covered < 1 ? `${hours} hour${hours === 1 ? "" : "s"}` : `${covered.toFixed(1)} days`;
  const started = (data.summary.archive.started_at || data.summary.archive.first_day || "").replace("T", " ").slice(0, 16);
  return el(
    "div",
    { class: "notice-box" },
    el("span", {
      html: `<b>Short history:</b> the archive started on ${h(started)}, so the selected period of ${days} day${days === 1 ? "" : "s"} only contains ${have} of data. Windows that reach back before the start show the same flights.`,
    }),
  );
}

// The delay of a flight as a coloured chip with its value as text.
export function chip(f) {
  if (f.state === "cancelled") return `<span class="chip cancelled">CNL</span>`;
  if (f.state === "diverted") return `<span class="chip cancelled">DIV</span>`;
  if (f.delay === null || f.delay === undefined) return `<span class="muted">-</span>`;
  const band = bandOf(f.delay);
  const text = fmt.dur(f.delay);
  if (!f.final) return `<span class="chip pending" title="Expected; not final yet">${text}</span>`;
  return `<span class="chip ${band.key}" title="${h(band.name)}">${text}</span>`;
}

export function delayChip(delay) {
  if (delay === null || delay === undefined) return `<span class="muted">-</span>`;
  const band = bandOf(delay);
  return `<span class="chip ${band.key}" title="${h(band.name)}">${fmt.dur(delay)}</span>`;
}

export function airlineCell(data, code) {
  return `${h(data.airlineName(code))} <span class="muted small">${h(code)}</span>`;
}

// Summary of a group of flights: everything the tables need.
export function summarize(flights, filters) {
  const done = completed(flights, filters);
  const d = describe(delays(done));
  const cancelled = flights.filter((f) => f.state === "cancelled").length;
  const diverted = flights.filter((f) => f.state === "diverted").length;
  const operated = d.n + cancelled;
  return {
    flights: flights.length,
    done,
    d,
    cancelled,
    diverted,
    cancelRate: operated ? cancelled / operated : null,
  };
}

// The same window just before the current one, and a Mann-Whitney test between their delays.
export function comparePrevious(data, filters, days, filterFn = () => true) {
  const cur = completed(inWindow(data, filters, days), filters).filter(filterFn);
  const prev = completed(inWindow(data, filters, days, data.now - days * DAY), filters).filter(filterFn);
  const test = mannWhitney(delays(cur), delays(prev));
  return { cur, prev, test, prevSummary: describe(delays(prev)) };
}

export function deltaCell(curMedian, prevMedian, test) {
  if (curMedian === null || curMedian === undefined || prevMedian === null || prevMedian === undefined) return `<span class="muted">-</span>`;
  const diff = curMedian - prevMedian;
  const cls = test && test.p < 0.05 ? (diff > 0 ? "trend-up" : diff < 0 ? "trend-down" : "") : "";
  const arrow = diff > 0 ? "&#9650;" : diff < 0 ? "&#9660;" : "&#8226;";
  const tip = test
    ? `Median ${txt.min(curMedian)} now vs ${txt.min(prevMedian)} in the previous period.<br>Mann-Whitney U test p = ${test.p < 0.001 ? "&lt;0.001" : test.p.toFixed(3)}${test.p < 0.05 ? " (significant at 5%)" : " (not significant)"}`
    : "Too few flights to test";
  return `<span class="${cls}" data-tip="${h(tip)}">${arrow} ${diff > 0 ? "+" : ""}${Math.round(diff)}${test ? stars(test.p) : ""}</span>`;
}

export function otpCell(d) {
  if (!d.n) return `<span class="muted">-</span>`;
  const ci = d.n >= MIN_N ? ` <span class="muted small">(${(100 * d.onTimeLo).toFixed(0)}-${(100 * d.onTimeHi).toFixed(0)})</span>` : "";
  return `${fmt.pct(d.onTime)}${ci}`;
}

export function medianCell(d) {
  if (!d.n) return `<span class="muted">-</span>`;
  const ci = d.medianCI && d.n >= MIN_N ? ` <span class="muted small">(${Math.round(d.medianCI.lo)} to ${Math.round(d.medianCI.hi)})</span>` : "";
  return `${fmt.min(d.median)}${ci}`;
}

export function sampleMark(n) {
  return n < MIN_N ? ` <span class="muted small" title="Fewer than ${MIN_N} completed flights">(low n)</span>` : "";
}

// Per-day statistics over the last `days` days (at least `minDays`), oldest first.
export function daily(data, filters, days, minDays = 14) {
  const span = Math.max(days, minDays);
  const first = Math.max(data.today - span + 1, Math.min(data.firstDay, data.today));
  const index = [];
  for (let d = first; d <= data.today; d++) index.push(d);
  const flights = inWindow(data, filters, span + 1).filter((f) => f.day >= first);
  const byDay = new Map(index.map((d) => [d, []]));
  for (const f of flights) byDay.get(f.day)?.push(f);
  return index.map((day) => {
    const group = byDay.get(day);
    const s = summarize(group, filters);
    const bands = BANDS.map((band) => s.done.filter((f) => band.test(f.delay)).length);
    return { day, label: shortDate(data, day), iso: isoDate(data, day), wd: weekdayOf(data, day), ...s, bands };
  });
}

// Tooltip body as a small two-column table.
export function tipLines(title, lines) {
  return `<b>${h(title)}</b><table>${lines
    .filter(Boolean)
    .map(([k, v]) => `<tr><td>${h(k)}</td><td><b>${v}</b></td></tr>`)
    .join("")}</table>`;
}

export function windowsFor(data) {
  return [1, 3, 7, 14, 30, 90].filter((w) => w <= data.windowDays);
}

export function pctText(v) {
  return v === null || v === undefined ? "n/a" : `${(100 * v).toFixed(1)}%`;
}

export function minText(v) {
  return v === null || v === undefined ? "n/a" : `${Math.round(v)} min`;
}

export function flightLink(f) {
  return `<a href="#flights?fn=${encodeURIComponent(f.fn || "")}">${h(f.fn || "?")}</a>`;
}

export function dayLink(data, day) {
  return `<a href="#day?d=${isoDate(data, day)}">${isoDate(data, day)}</a>`;
}

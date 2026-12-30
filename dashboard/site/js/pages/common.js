// Helpers shared by the pages.

import { BANDS, CANCELLED_COLOR, bandOf, shareBar } from "../charts.js";
import { completed, coveredDays, delays, inWindow, isoDate, shortDate, weekdayOf, windowLabel } from "../data.js";
import { describe } from "../stats.js";
import { el, fmt, h } from "../ui.js";

export const DAY = 1440;

// Groups smaller than this get a "low sample" mark and no confidence interval.
export const MIN_N = 10;

export function heading(title, lede) {
  return el("div", {}, el("h2", {}, title), lede ? el("p", { class: "lede", html: lede }) : null);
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
export function summarize(flights) {
  const done = completed(flights);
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

// Figures of the same length of time just before the period, or null if the archive does not cover it.
export function previousPeriod(data, filters, days) {
  if (coveredDays(data, 2 * days) < 2 * days - 0.5) return null;
  return describe(delays(completed(inWindow(data, filters, days, data.now - days * DAY))));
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
    const s = summarize(group);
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

export function pctText(v, digits = 1) {
  return v === null || v === undefined ? "n/a" : `${(100 * v).toFixed(digits)}%`;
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

export function flightTitle(data, f) {
  return `${data.ticket(f.fn)} ${f.dir === "arr" ? "from" : "to"} ${f.ap}`;
}

export function routeText(f) {
  return `${f.dir === "arr" ? "from" : "to"} ${h(f.ap)}`;
}

// "last 30 days", or how much of them the archive has.
export function periodText(data, days) {
  const covered = coveredDays(data, days);
  return covered >= days - 0.5 ? windowLabel(days).toLowerCase() : `last ${Math.round(covered)} days, the whole archive`;
}

// The delay bands of a group as parts of a 100% bar.
export function bandParts(flights) {
  return BANDS.map((band) => ({ name: band.name, color: band.color, value: flights.filter((f) => band.test(f.delay)).length }));
}

export function mixCell(s, width = 110) {
  return shareBar([...bandParts(s.done), { name: "Cancelled", color: CANCELLED_COLOR, value: s.cancelled }], width);
}

export function bandTip(title, flights, extra = []) {
  const n = flights.length;
  return tipLines(title, [...bandParts(flights).map((p) => [p.name, `${p.value} (${pctText(n ? p.value / n : null)})`]), ...extra]);
}

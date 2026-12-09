import { BANDS, CANCELLED_COLOR, SERIES, bandOf, barChart, hbarChart, legend, lineChart } from "../charts.js";
import { completed, delays, inWindow, isoDate, matches, stamp, windowLabel } from "../data.js";
import { describe, histogram, median, quantile, rolling } from "../stats.js";
import { el, figures, fmt, h, panel, row, table, txt } from "../ui.js";
import {
  DAY,
  MIN_N,
  airlineCell,
  chip,
  comparePrevious,
  coverageNotice,
  daily,
  dayLink,
  deltaCell,
  flightLink,
  heading,
  medianCell,
  minText,
  otpCell,
  pctText,
  summarize,
  tipLines,
  windowsFor,
} from "./common.js";

// Unequal bins for the delay distribution, in minutes.
export const DELAY_EDGES = [-Infinity, -15, 0, 15, 30, 45, 60, 90, 120, 180, 240, 360, Infinity];
export const DELAY_BIN_LABELS = ["< -15", "-15 to 0", "0-14", "15-29", "30-44", "45-59", "60-89", "90-119", "2-3 h", "3-4 h", "4-6 h", "6 h +"];

export default function overview(main, { data, filters }) {
  const w = filters.window;
  main.append(
    heading(
      "Overview",
      `How late flights at IKA have been, from the airport's own flight board. A flight is <b>on time</b> if it landed or left less than 15 minutes after its scheduled time. Delays count only once a flight is done (it left the board or has an actual time). Use the bar above to filter by period, direction, terminal and airline.`,
    ),
  );
  const notice = coverageNotice(data, w);
  if (notice) main.append(notice);

  // --- headline figures for the selected window ---
  const flights = inWindow(data, filters, w);
  const s = summarize(flights, filters);
  const cmp = comparePrevious(data, filters, w);
  const onBoard = data.live.flights.filter((f) => !f.gone && matches({ dir: f.dir === "arrivals" ? "arr" : "dep", term: f.terminal || "(unknown)", al: f.airline }, filters));
  const delayedNow = onBoard.filter((f) => f.delay !== null && f.delay >= 15).length;
  main.append(
    panel(
      `${windowLabel(w)}: at a glance`,
      figures([
        { label: "Flights scheduled", value: fmt.int(s.flights), sub: `${fmt.int(s.d.n)} completed` },
        { label: "On time", value: fmt.pct(s.d.onTime), sub: s.d.n >= MIN_N ? `95% CI ${fmt.pct(s.d.onTimeLo, 0)} to ${fmt.pct(s.d.onTimeHi, 0)}` : "too few flights for a CI" },
        { label: "Median delay", value: s.d.n ? `${fmt.min(s.d.median)} min` : fmt.min(null), sub: `previous period: ${minText(cmp.prevSummary.median)}` },
        { label: "Mean delay", value: s.d.n ? `${fmt.num(s.d.mean, 0)} min` : fmt.min(null), sub: `std. dev. ${s.d.sd ? Math.round(s.d.sd) : "n/a"} min` },
        { label: "90th percentile", value: s.d.n ? `${fmt.min(s.d.p90)} min` : fmt.min(null), sub: "1 in 10 flights is later" },
        { label: "1 hour or more late", value: fmt.pct(s.d.over60), sub: `3 h or more: ${fmt.pct(s.d.over180)}` },
        { label: "Cancelled", value: fmt.int(s.cancelled), sub: `rate ${fmt.pct(s.cancelRate)}` },
        { label: "On the board now", value: fmt.int(onBoard.length), sub: `${delayedNow} expected 15+ min late` },
      ]),
      { note: "On-time share: Wilson 95% interval. Delays are minutes after the scheduled time; negative values are early flights." },
    ),
  );

  // --- the rolling windows table ---
  const windows = windowsFor(data);
  const rows = windows.map((days) => {
    const group = inWindow(data, filters, days);
    const summary = summarize(group, filters);
    const prev = comparePrevious(data, filters, days);
    return { days, ...summary, prev };
  });
  rows.push({ days: "all", ...allTime(data, filters) });
  main.append(
    panel(
      "Delay by period (rolling windows)",
      table(
        [
          { label: "Period", html: (r) => (r.days === "all" ? "All time (daily data)" : windowLabel(r.days)) },
          { label: "Scheduled", align: "r", html: (r) => fmt.int(r.flights) },
          { label: "Completed", align: "r", html: (r) => fmt.int(r.d.n) },
          { label: "Cancelled", align: "r", html: (r) => `${fmt.int(r.cancelled)} <span class="muted small">${r.cancelRate === null ? "" : `(${fmt.pct(r.cancelRate)})`}</span>` },
          { label: "On time % (95% CI)", align: "r", html: (r) => (r.days === "all" ? fmt.pct(r.d.onTime) : otpCell(r.d)) },
          {
            label: "Median min (95% CI)",
            align: "r",
            html: (r) =>
              r.days === "all"
                ? `<span title="Approximation: the flight-weighted median of the daily medians">~${fmt.min(r.d.median)}</span>`
                : medianCell(r.d),
          },
          { label: "Mean", align: "r", html: (r) => fmt.num(r.d.mean, 0) },
          { label: "P75", align: "r", html: (r) => fmt.min(r.d.q3) },
          { label: "P90", align: "r", html: (r) => fmt.min(r.d.p90) },
          { label: "1 h+", align: "r", html: (r) => fmt.pct(r.d.over60) },
          { label: "3 h+", align: "r", html: (r) => fmt.pct(r.d.over180) },
          { label: "Early", align: "r", html: (r) => fmt.pct(r.d.early), title: "Share of completed flights before their scheduled time" },
          {
            label: "Median vs prev.",
            align: "r",
            title: "Change in median delay against the same length of time just before; stars mark a significant Mann-Whitney U test (* p<0.05, ** p<0.01, *** p<0.001)",
            html: (r) => (r.days === "all" ? `<span class="muted">-</span>` : deltaCell(r.d.median, r.prev.prevSummary.median, r.prev.test)),
          },
        ],
        rows,
      ),
      {
        note:
          "Windows are rolling: <i>Last 3 days</i> means the 72 hours before the last board reading. Each window is compared with the window of the same length just before it. All-time figures come from per-day summaries and use the board's best available time (the basis and airline filters do not apply to them).",
      },
    ),
  );

  // --- daily charts ---
  const days = daily(data, filters, w);
  const x = days.map((d) => d.day);
  const tickFmt = (v) => days.find((d) => d.day === v)?.label ?? "";
  const xTicks = pickTicks(x, 8);
  const med = days.map((d) => d.d.median ?? null);
  const roll = rolling(
    days.map((d) => d.done),
    7,
    (groups) => median(groups.flat().map((f) => f.delay)),
  );
  const trend = lineChart({
    x,
    xTicks,
    xFormat: tickFmt,
    height: 250,
    yTitle: "Minutes late",
    series: [
      { name: "Median", values: med, color: SERIES[0], width: 2, dots: true },
      { name: "Mean", values: days.map((d) => d.d.mean ?? null), color: SERIES[1], width: 1.5, dash: "5 3" },
      { name: "7-day rolling median", values: roll, color: SERIES[2], width: 2.5 },
    ],
    bands: [{ lo: days.map((d) => d.d.q1 ?? null), hi: days.map((d) => d.d.q3 ?? null), color: SERIES[0] }],
    tip: (i) =>
      tipLines(`${days[i].wd} ${days[i].iso}`, [
        ["Completed", fmt.int(days[i].d.n)],
        ["Median", minText(days[i].d.median)],
        ["Mean", minText(days[i].d.mean)],
        ["Middle half", days[i].d.n ? `${Math.round(days[i].d.q1)} to ${Math.round(days[i].d.q3)} min` : "n/a"],
        ["7-day rolling median", minText(roll[i])],
        ["On time", pctText(days[i].d.onTime)],
      ]),
  });
  const volume = barChart({
    categories: days.map((d) => d.label),
    height: 250,
    yTitle: "Flights",
    stacks: [
      ...BANDS.map((band, k) => ({ name: band.name, color: band.color, values: days.map((d) => d.bands[k]) })),
      { name: "Cancelled", color: CANCELLED_COLOR, values: days.map((d) => d.cancelled) },
    ],
    tip: (i) =>
      tipLines(`${days[i].wd} ${days[i].iso}`, [
        ...BANDS.map((band, k) => [band.name, `${days[i].bands[k]} (${pctText(days[i].d.n ? days[i].bands[k] / days[i].d.n : null)})`]),
        ["Cancelled", fmt.int(days[i].cancelled)],
        ["Not completed yet or no time", fmt.int(days[i].flights - days[i].d.n - days[i].cancelled)],
      ]),
  });
  main.append(
    row(
      panel(
        `Daily delay, last ${days.length} days`,
        [
          legend([
            { name: "Median", color: SERIES[0], type: "line" },
            { name: "Middle half of flights (25th to 75th percentile)", color: SERIES[0], type: "band" },
            { name: "Mean", color: SERIES[1], type: "line", dash: "5 3", width: 1.5 },
            { name: "7-day rolling median", color: SERIES[2], type: "line", width: 2.5 },
          ]),
          trend,
        ],
        { note: "Days are calendar days in Tehran by scheduled time. Hover for the figures of a day." },
      ),
      panel(`Completed flights per day by delay`, [legend([...BANDS, { name: "Cancelled", color: CANCELLED_COLOR }]), volume]),
    ),
  );

  const otp = lineChart({
    x,
    xTicks,
    xFormat: tickFmt,
    height: 220,
    yMin: 0,
    yMax: 100,
    yFormat: (v) => `${v}%`,
    yTitle: "On time",
    series: [{ name: "On time", values: days.map((d) => (d.d.n ? 100 * d.d.onTime : null)), color: SERIES[0], dots: true }],
    bands: [{ lo: days.map((d) => (d.d.n ? 100 * d.d.onTimeLo : null)), hi: days.map((d) => (d.d.n ? 100 * d.d.onTimeHi : null)), color: SERIES[0] }],
    refLines: s.d.n ? [{ y: 100 * s.d.onTime, label: `period: ${pctText(s.d.onTime)}` }] : [],
    tip: (i) =>
      tipLines(`${days[i].wd} ${days[i].iso}`, [
        ["On time", pctText(days[i].d.onTime)],
        ["95% interval", days[i].d.n ? `${pctText(days[i].d.onTimeLo)} to ${pctText(days[i].d.onTimeHi)}` : "n/a"],
        ["Completed", fmt.int(days[i].d.n)],
      ]),
  });

  const done = completed(flights, filters);
  const counts = histogram(delays(done), DELAY_EDGES);
  const dist = barChart({
    categories: DELAY_BIN_LABELS,
    height: 220,
    yTitle: "Flights",
    labelWidth: 44,
    stacks: [
      {
        name: "Flights",
        color: "var(--s1)",
        values: counts,
      },
    ],
    tip: (i) => tipLines(`${DELAY_BIN_LABELS[i]} min`, [["Flights", fmt.int(counts[i])], ["Share", pctText(done.length ? counts[i] / done.length : null)]]),
  });
  main.append(
    row(
      panel("On-time share per day", [legend([{ name: "On time", color: SERIES[0], type: "line" }, { name: "Wilson 95% interval", color: SERIES[0], type: "band" }]), otp], {
        note: "Wide bands mean few completed flights that day.",
      }),
      panel(`Distribution of delays, ${windowLabel(w).toLowerCase()}`, dist, {
        note: `Minutes after the scheduled time, ${fmt.int(done.length)} completed flights. Bins widen to the right.`,
      }),
    ),
  );

  // --- airlines in brief and worst delays ---
  const byAirline = new Map();
  for (const f of done) {
    if (!byAirline.has(f.al)) byAirline.set(f.al, []);
    byAirline.get(f.al).push(f.delay);
  }
  const airlineRows = [...byAirline.entries()]
    .map(([code, values]) => ({ code, d: describe(values) }))
    .filter((r) => r.d.n >= Math.min(MIN_N, 3))
    .sort((a, b) => b.d.median - a.d.median);
  const airlinesChart = hbarChart({
    rows: airlineRows.map((r) => ({
      label: `${data.airlineName(r.code)}`,
      value: r.d.median,
      lo: r.d.n >= MIN_N && r.d.medianCI ? r.d.medianCI.lo : null,
      hi: r.d.n >= MIN_N && r.d.medianCI ? r.d.medianCI.hi : null,
      color: bandOf(r.d.median).color,
      note: `${Math.round(r.d.median)} min (n=${r.d.n})`,
      tip: tipLines(`${data.airlineName(r.code)} (${r.code})`, [
        ["Completed flights", fmt.int(r.d.n)],
        ["Median delay", minText(r.d.median)],
        ["95% CI of median", r.d.medianCI ? `${Math.round(r.d.medianCI.lo)} to ${Math.round(r.d.medianCI.hi)} min` : "n/a"],
        ["On time", pctText(r.d.onTime)],
      ]),
    })),
    xFormat: (v) => `${v}`,
    xTitle: "Median minutes late (whiskers: 95% CI)",
  });
  const worst = [...done].sort((a, b) => b.delay - a.delay);
  main.append(
    row(
      panel("Median delay by airline", [legend(BANDS), airlinesChart], {
        note: `Bar colour shows the delay band of the median. Airlines with fewer than 3 completed flights are left out. <a href="#airlines">Full airline statistics</a>.`,
      }),
      panel(
        "Longest delays in this period",
        table(
          [
            { label: "Date", value: (f) => f.sched, html: (f) => dayLink(data, f.day) },
            { label: "Flight", html: (f) => flightLink(f) },
            { label: "Airline", html: (f) => airlineCell(data, f.al) },
            { label: "Route", html: (f) => `${f.dir === "arr" ? "from" : "to"} ${h(f.ap)}` },
            { label: "Sched.", align: "r", html: (f) => stamp(data, f.sched).slice(11) },
            { label: "Delay", align: "r", value: (f) => f.delay, html: (f) => chip(f) },
            { label: "Basis", html: (f) => `<span class="muted">${h(f.basis)}</span>` },
          ],
          worst,
          { limit: 12 },
        ),
      ),
    ),
  );

  // --- monthly, from the all-time summary ---
  const key = filters.dir === "arr" ? "arrivals" : filters.dir === "dep" ? "departures" : "all";
  main.append(
    panel(
      "Monthly summary (whole archive)",
      table(
        [
          { label: "Month", value: (m) => m.month, html: (m) => h(m.month) },
          { label: "Scheduled", align: "r", value: (m) => m[key].flights, html: (m) => fmt.int(m[key].flights) },
          { label: "Completed", align: "r", value: (m) => m[key].final, html: (m) => fmt.int(m[key].final) },
          { label: "Cancelled", align: "r", value: (m) => m[key].cancelled, html: (m) => fmt.int(m[key].cancelled) },
          { label: "On time", align: "r", value: (m) => m[key].on_time, html: (m) => (m[key].on_time === null ? fmt.min(null) : `${m[key].on_time}%`) },
          { label: "Median", align: "r", value: (m) => m[key].median, html: (m) => fmt.min(m[key].median) },
          { label: "Mean", align: "r", value: (m) => m[key].mean, html: (m) => fmt.num(m[key].mean, 0) },
          { label: "P90", align: "r", value: (m) => m[key].p90, html: (m) => fmt.min(m[key].p90) },
          { label: "1 h+", align: "r", value: (m) => m[key].over_60, html: (m) => (m[key].over_60 === null ? fmt.min(null) : `${m[key].over_60}%`) },
          { label: "Longest", align: "r", value: (m) => m[key].max, html: (m) => fmt.dur(m[key].max) },
        ],
        [...data.summary.monthly].reverse(),
        { sort: 0, desc: true },
      ),
      { note: "Computed in the archive's build from every day file, not only the last 90 days. Only the direction filter applies." },
    ),
  );
}

// The all-time figures, from the per-day summaries (direction filter only).
function allTime(data, filters) {
  const key = filters.dir === "arr" ? "arrivals" : filters.dir === "dep" ? "departures" : "all";
  let flights = 0;
  let final = 0;
  let cancelled = 0;
  let onTime = 0;
  let sum = 0;
  let over60 = 0;
  for (const day of data.summary.daily) {
    const s = day[key];
    flights += s.flights;
    final += s.final;
    cancelled += s.cancelled;
    if (s.final) {
      onTime += (s.on_time / 100) * s.final;
      sum += s.mean * s.final;
      over60 += (s.over_60 / 100) * s.final;
    }
  }
  // The median of daily medians, weighted by flights, approximates the overall median.
  const medians = data.summary.daily.flatMap((day) => Array(Math.min(day[key].final, 500)).fill(day[key].median)).filter((v) => v !== null);
  return {
    flights,
    cancelled,
    cancelRate: final + cancelled ? cancelled / (final + cancelled) : null,
    d: {
      n: final,
      onTime: final ? onTime / final : null,
      mean: final ? sum / final : null,
      median: medians.length ? quantile(medians, 0.5) : null,
      q3: null,
      p90: null,
      over60: final ? over60 / final : null,
      over180: null,
      early: null,
    },
  };
}

export function pickTicks(x, count) {
  if (x.length <= count) return x;
  const step = Math.ceil(x.length / count);
  return x.filter((_, i) => (x.length - 1 - i) % step === 0);
}

export { DAY, isoDate };

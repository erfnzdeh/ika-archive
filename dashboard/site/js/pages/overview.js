import { BANDS, CANCELLED_COLOR, barChart, bandOf, dotPlot, histogramChart, legend } from "../charts.js";
import { completed, delays, groupBy, inWindow, stamp, matches } from "../data.js";
import { model } from "../model.js";
import { describe, kruskalWallis } from "../stats.js";
import { el, figures, fmt, h, panel, row, table } from "../ui.js";
import {
  MIN_N,
  airlineCell,
  bandTip,
  chip,
  previousPeriod,
  daily,
  dayLink,
  flightLink,
  heading,
  minText,
  pctText,
  periodText,
  routeText,
  summarize,
  tipLines,
} from "./common.js";

export default function overview(main, { data, filters, link }) {
  const w = filters.window;
  const flights = inWindow(data, filters, w);
  const s = summarize(flights);
  const period = periodText(data, w);
  main.append(
    heading(
      "Overview",
      `How late flights at IKA are, from the airport's own flight board. A flight is <b>on time</b> if it lands or leaves less than 15 minutes after its scheduled time.`,
    ),
  );

  const onBoard = data.live.flights.filter((f) => !f.gone && matches({ dir: f.dir === "arrivals" ? "arr" : "dep", ap: f.airport || "(unknown)", al: f.airline }, filters));
  const previous = previousPeriod(data, filters, w);
  const before = (value) => (previous && previous.n >= MIN_N ? `period before: ${value(previous)}` : "");
  main.append(
    panel(
      `At a glance, ${period}`,
      figures([
        { label: "Flights", value: fmt.int(s.flights), sub: `${fmt.int(s.d.n)} completed` },
        { label: "On time", value: fmt.pct(s.d.onTime, 0), sub: before((d) => pctText(d.onTime, 0)) || (s.d.n >= MIN_N ? `95% CI ${fmt.pct(s.d.onTimeLo, 0)} to ${fmt.pct(s.d.onTimeHi, 0)}` : "few flights") },
        { label: "Typical delay", value: s.d.n ? `${fmt.min(s.d.median)} min` : fmt.min(null), sub: before((d) => minText(d.median)) || "median: half are later" },
        { label: "1 hour or more late", value: fmt.pct(s.d.over60, 0), sub: before((d) => pctText(d.over60, 0)) || `3 h or more: ${pctText(s.d.over180, 0)}` },
        { label: "Worst 1 in 10", value: s.d.n ? fmt.dur(s.d.p90) : fmt.min(null), sub: "late, or more" },
        { label: "Cancelled", value: fmt.int(s.cancelled), sub: `${pctText(s.cancelRate)} of flights` },
        { label: "On the board now", value: `<a href="${link("live")}">${fmt.int(onBoard.length)}</a>`, sub: `${onBoard.filter((f) => f.delay !== null && f.delay >= 15).length} shown as late` },
      ]),
    ),
  );

  main.append(
    row(
      panel("What the archive shows", findings(data, filters, flights, s, link), { note: "Computed from the selected flights at every reading. A finding is left out when too few flights support it." }),
      panel("What a delay depends on", factors(s.done), {
        note: "How much of the variation in delays each fact about a flight accounts for by itself (Kruskal-Wallis &epsilon;&sup2;, on ranks, so a few extreme delays do not decide it). They overlap: a flight number also fixes the airline, the route and usually the hour. Groups under 5 flights are left out.",
      }),
    ),
  );

  // --- the shape of delays, and the days ---
  const hist = histogramChart({
    values: delays(s.done),
    min: -60,
    max: 240,
    step: 15,
    tickStep: 60,
    height: 250,
    color: (lo) => bandOf(lo).color,
    marks: s.d.n ? [{ x: Math.max(-60, Math.min(240, s.d.median)), label: `median ${Math.round(s.d.median)} min` }] : [],
    xTitle: "Minutes late",
    yTitle: "Flights",
    tip: (lo, hi, n) => tipLines(lo === null ? `Over ${-hi} min early` : hi === null ? `${lo} min late or more` : `${lo} to ${hi} min`, [["Flights", fmt.int(n)], ["Share", pctText(n / s.done.length)]]),
  });
  const days = daily(data, filters, w);
  const perDay = barChart({
    categories: days.map((d) => d.label),
    height: 250,
    yTitle: "Flights",
    stacks: [
      ...BANDS.map((band, k) => ({ name: band.name, color: band.color, values: days.map((d) => d.bands[k]) })),
      { name: "Cancelled", color: CANCELLED_COLOR, values: days.map((d) => d.cancelled) },
    ],
    tip: (i) => bandTip(`${days[i].wd} ${days[i].iso}`, days[i].done, [["Cancelled", fmt.int(days[i].cancelled)], ["Typical delay", minText(days[i].d.median)]]),
  });
  main.append(
    row(
      panel("How late flights are", [legend(BANDS), hist], {
        note: `${fmt.int(s.d.n)} completed flights in 15-minute steps. The last bar holds everything from 225 minutes up, the first everything over 45 minutes early. The long tail is why this site quotes medians: the mean, ${minText(s.d.mean)}, is pulled up by a few very late flights.`,
      }),
      panel("Day by day", [legend([...BANDS, { name: "Cancelled", color: CANCELLED_COLOR }]), perDay], {
        note: `Completed and cancelled flights by scheduled day. Today fills up as flights finish. See one day flight by flight in the <a href="${link("day")}">Day View</a>.`,
      }),
    ),
  );

  main.append(
    panel(
      `Longest delays, ${period}`,
      table(
        [
          { label: "Date", value: (f) => f.sched, html: (f) => dayLink(data, f.day) },
          { label: "Flight", value: (f) => f.fn, desc: false, html: (f) => flightLink(f) },
          { label: "Airline", cls: "wide", value: (f) => data.airlineName(f.al), desc: false, html: (f) => airlineCell(data, f.al) },
          { label: "Route", value: (f) => f.ap, desc: false, html: routeText },
          { label: "Scheduled", cls: "wide", align: "r", html: (f) => stamp(data, f.sched).slice(11) },
          { label: "Delay", align: "r", value: (f) => f.delay, html: (f) => chip(f) },
          { label: "Board, 1 h before", align: "r", value: (f) => f.said[60], html: (f) => (f.said[60] === null ? fmt.min(null) : f.said[60] < 15 ? "on time" : `${fmt.dur(f.said[60])} late`) },
        ],
        s.done.filter((f) => f.delay >= 60),
        { sort: 5, desc: true, limit: 10, empty: "No flight was an hour or more late." },
      ),
    ),
  );

  if (data.summary.monthly.length > 1) main.append(monthly(data, filters));
}

// Short statements of what stands out, each with the figures behind it.
function findings(data, filters, flights, s, link) {
  const items = [];
  const add = (html) => items.push(el("li", { html }));
  const done = s.done;
  const pct = (v) => pctText(v, 0);

  if (s.d.n >= 50)
    add(`<b>${s.d.median < 15 ? "Most flights are on time" : s.d.median < 30 ? "Being a little late is normal" : "Being late is normal"}${s.d.over60 >= 0.15 ? `${s.d.median < 15 ? ", but" : ", and"} being very late is not rare` : ""}.</b> Half of all flights are ${Math.round(s.d.median)} minutes late or more, and ${pct(s.d.over60)} are an hour or more.`);

  const told = done.filter((f) => f.dir === "dep" && f.said[60] !== null && f.said[60] < 15);
  const wrong = told.filter((f) => f.delay >= 15).length / told.length;
  if (told.length >= 30)
    add(
      `<b>&ldquo;On Time&rdquo; on the board ${wrong >= 0.4 ? "says little" : wrong >= 0.2 ? "is no promise" : "can mostly be trusted"}.</b> Of the departures it still showed as on time an hour before, ${pct(wrong)} left 15 minutes late or more. <a href="${link("board")}">More</a>`,
    );

  const spread = (key, label, min) => {
    const groups = [...groupBy(done, key).entries()].map(([name, list]) => ({ name, values: delays(list), d: describe(delays(list)) })).filter((g) => g.d.n >= min);
    // Only when the groups differ by more than chance.
    if (groups.length < 3 || kruskalWallis(groups.map((g) => g.values)).p >= 0.05) return null;
    groups.sort((a, b) => b.d.onTime - a.d.onTime);
    return [groups[0], groups[groups.length - 1]].map((g) => `${h(label(g.name))} (${pct(g.d.onTime)} on time, ${g.d.n} flights)`);
  };
  const airlines = spread((f) => f.al, data.airlineName, 30);
  if (airlines) add(`<b>The airline matters.</b> From ${airlines[0]} down to ${airlines[1]}, among airlines with 30 flights or more. <a href="${link("airlines")}">More</a>`);
  const routes = spread((f) => f.ap, (v) => v, 20);
  if (routes) add(`<b>The route matters${airlines ? " too" : ""}.</b> From ${routes[0]} down to ${routes[1]}. <a href="${link("routes")}">More</a>`);

  const { turns, fastest } = model(data);
  const chosen = new Set(flights);
  const known = turns.filter((t) => chosen.has(t.dep));
  const bad = known.filter((t) => t.dep.delay >= 60);
  if (fastest !== null && bad.length >= 20)
    add(
      `<b>Late planes make late departures.</b> In ${pct(bad.filter((t) => t.spare < fastest).length / bad.length)} of departures an hour or more late, the aircraft had landed too late to leave on time. <a href="${link("knockon")}">More</a>`,
    );

  const week = kruskalWallis([...groupBy(done, (f) => f.wd).values()].map(delays).filter((g) => g.length >= 5));
  const dayCount = new Set(done.map((f) => f.day)).size;
  if (week && dayCount >= 14)
    add(
      week.p < 0.05
        ? `<b>The day of the week makes a difference</b>, though a small one. <a href="${link("hours")}">More</a>`
        : `<b>The day of the week makes no difference</b> that ${dayCount} days of flights can show (p = ${week.p.toFixed(2)}). <a href="${link("hours")}">More</a>`,
    );
  return items.length ? el("ul", { class: "findings" }, items) : `<div class="nodata">Too few flights in this selection.</div>`;
}

function factors(done) {
  const FACTORS = [
    ["Flight number", (f) => (f.fn ? `${f.fn}` : null)],
    ["Airline", (f) => f.al],
    ["Route", (f) => f.ap],
    ["Hour of day", (f) => f.hour],
    ["Arrival or departure", (f) => f.dir],
    ["Date", (f) => f.day],
    ["Day of the week", (f) => f.wd],
  ];
  const rows = FACTORS.map(([label, key]) => {
    const groups = [...groupBy(done.filter((f) => key(f) !== null), key).values()].map(delays).filter((g) => g.length >= 5);
    const test = groups.length > 1 ? kruskalWallis(groups) : null;
    return test && { label, value: 100 * test.share, note: `${Math.round(100 * test.share)}%`, tip: tipLines(label, [["Accounts for", `${(100 * test.share).toFixed(1)}%`], ["Groups compared", fmt.int(groups.length)], ["Flights", fmt.int(test.n)], ["p", fmt.pvalue(test.p)]]) };
  }).filter(Boolean);
  if (done.length < 50) return `<div class="nodata">Too few flights in this selection.</div>`;
  return dotPlot({ rows: rows.sort((a, b) => b.value - a.value), rowHeight: 26, xFormat: (v) => `${v}%`, clip: [0, 100], refLines: [{ x: 0 }], xTitle: "Share of the variation in delays" });
}

// Monthly figures of the whole archive, computed in its build.
function monthly(data, filters) {
  const key = filters.dir === "arr" ? "arrivals" : filters.dir === "dep" ? "departures" : "all";
  const pct = (v) => (v === null ? fmt.min(null) : `${Math.round(v)}%`);
  return panel(
    "Month by month",
    table(
      [
        { label: "Month", value: (m) => m.month, html: (m) => h(m.month) },
        { label: "Flights", align: "r", value: (m) => m[key].flights, html: (m) => fmt.int(m[key].flights) },
        { label: "On time", align: "r", value: (m) => m[key].on_time, html: (m) => pct(m[key].on_time) },
        { label: "Typical delay", align: "r", value: (m) => m[key].median, html: (m) => minText(m[key].median) },
        { label: "1 h+ late", align: "r", value: (m) => m[key].over_60, html: (m) => pct(m[key].over_60) },
        { label: "Worst 1 in 10", align: "r", value: (m) => m[key].p90, html: (m) => fmt.dur(m[key].p90) },
        { label: "Cancelled", align: "r", value: (m) => m[key].cancelled, html: (m) => fmt.int(m[key].cancelled) },
        { label: "Longest", align: "r", value: (m) => m[key].max, html: (m) => fmt.dur(m[key].max) },
      ],
      data.summary.monthly,
      { sort: 0, desc: true },
    ),
    { note: "The whole archive by scheduled month. Of the filters, only the direction applies." },
  );
}

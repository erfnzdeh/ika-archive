import { BANDS, CANCELLED_COLOR, SERIES, bandOf, barChart, legend, scatter, sparkline } from "../charts.js";
import { clock, completed, delays, groupBy, inWindow, isoDate, stamp, weekdayOf, windowLabel } from "../data.js";
import { describe, linreg, median, mode } from "../stats.js";
import { el, figures, fmt, h, panel, row, table } from "../ui.js";
import { MIN_N, airlineCell, chip, coverageNotice, dayLink, flightLink, heading, minText, pctText, summarize, tipLines } from "./common.js";

export default function flights(main, ctx) {
  const { data, filters, params } = ctx;
  const w = filters.window;
  main.append(
    heading(
      "Flight numbers",
      "The record of each flight number: how often the same scheduled flight is late. Search for a flight, or pick one from the tables below.",
    ),
  );

  const all = data.flights.filter((f) => f.fn);
  const numbers = [...new Set(all.map((f) => f.fn))].sort();
  const input = el("input", { type: "search", list: "fn-list", value: params.fn || "", placeholder: "e.g. IRB9700", size: 14, "aria-label": "Flight number" });
  const datalist = el("datalist", { id: "fn-list" }, numbers.map((n) => el("option", { value: n })));
  const show = () => {
    const value = input.value.trim().toUpperCase().replace(/\s+/g, "");
    ctx.setParams({ fn: value });
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") show();
  });
  input.addEventListener("change", show);
  main.append(
    panel(
      "Look up a flight",
      el(
        "div",
        { class: "panel-tools" },
        el("label", { class: "control" }, "Flight number: ", input, datalist),
        el("button", { type: "button", onclick: show }, "Show"),
        params.fn ? el("button", { type: "button", onclick: () => ctx.setParams({ fn: "" }) }, "Clear") : null,
        el("span", { class: "muted small" }, `${numbers.length} flight numbers in the last ${data.windowDays} days. The lookup uses all of them, regardless of the filters.`),
      ),
    ),
  );

  if (params.fn) main.append(...detail(data, filters, params.fn));

  const notice = coverageNotice(data, w);
  if (notice) main.append(notice);

  // --- chronically late and most reliable ---
  const flightsIn = inWindow(data, filters, w);
  const groups = groupBy(flightsIn.filter((f) => f.fn), (f) => f.fn);
  const minOps = w >= 14 ? 5 : w >= 7 ? 3 : 2;
  const rows = [...groups.entries()]
    .map(([fn, group]) => {
      const s = summarize(group, filters);
      const sample = group[0];
      return {
        fn,
        al: sample.al,
        dir: sample.dir,
        ap: mode(group.map((f) => f.ap)),
        time: mode(group.map((f) => clock(f.sched))),
        ...s,
        series: [...s.done].sort((a, b) => a.sched - b.sched).map((f) => f.delay),
      };
    })
    .filter((r) => r.d.n >= minOps);
  const columns = [
    { label: "Flight", value: (r) => r.fn, desc: false, html: (r) => flightLink({ fn: r.fn }) },
    { label: "Airline", value: (r) => data.airlineName(r.al), desc: false, html: (r) => airlineCell(data, r.al) },
    { label: "Route", value: (r) => r.ap, desc: false, html: (r) => `${r.dir === "arr" ? "from" : "to"} ${h(r.ap)}` },
    { label: "Usual time", align: "r", value: (r) => r.time, html: (r) => h(r.time) },
    { label: "Done", align: "r", value: (r) => r.d.n, html: (r) => fmt.int(r.d.n) },
    { label: "On time", align: "r", value: (r) => r.d.onTime, html: (r) => fmt.pct(r.d.onTime, 0) },
    { label: "Median", align: "r", value: (r) => r.d.median, html: (r) => fmt.min(r.d.median) },
    { label: "Mean", align: "r", value: (r) => r.d.mean, html: (r) => fmt.num(r.d.mean, 0) },
    { label: "Longest", align: "r", value: (r) => r.d.max, html: (r) => fmt.dur(r.d.max) },
    { label: "Cancelled", align: "r", value: (r) => r.cancelled, html: (r) => fmt.int(r.cancelled) },
    { label: "Each operation", html: (r) => sparkline(r.series, { width: 100 }) },
  ];
  main.append(
    row(
      panel(
        `Most often late, ${windowLabel(w).toLowerCase()}`,
        table(columns, [...rows].sort((a, b) => a.d.onTime - b.d.onTime || b.d.median - a.d.median), { limit: 15, onRowClick: (r) => ctx.setParams({ fn: r.fn }) }),
        { note: `Flight numbers with at least ${minOps} completed operations, lowest on-time share first. Click a row for its record.` },
      ),
      panel(
        `Most reliable, ${windowLabel(w).toLowerCase()}`,
        table(columns, [...rows].sort((a, b) => b.d.onTime - a.d.onTime || a.d.median - b.d.median), { limit: 15, onRowClick: (r) => ctx.setParams({ fn: r.fn }) }),
        { note: `Same flights, highest on-time share first.` },
      ),
    ),
  );

  // --- round trips ---
  main.append(...roundTrips(data, filters, flightsIn, w));
}

function detail(data, filters, fn) {
  const ops = data.flights.filter((f) => f.fn === fn).sort((a, b) => a.sched - b.sched);
  if (!ops.length) return [el("div", { class: "notice-box" }, `No flight ${h(fn)} in the last ${data.windowDays} days.`)];
  const s = summarize(ops, filters);
  const sample = ops[ops.length - 1];
  const title = `${fn}: ${data.airlineName(sample.al)}, ${sample.dir === "arr" ? "arriving from" : "departing to"} ${sample.ap}`;
  const usual = mode(ops.map((f) => clock(f.sched)));
  const bars = barChart({
    categories: ops.map((f) => isoDate(data, f.day).slice(5)),
    height: 220,
    yTitle: "Minutes late",
    labelWidth: 46,
    stacks: [
      ...BANDS.map((band) => ({ name: band.name, color: band.color, values: ops.map((f) => (f.final && f.delay !== null && f.delay > 0 && band.test(f.delay) ? f.delay : 0)) })),
      { name: "Cancelled", color: CANCELLED_COLOR, values: ops.map((f) => (f.state === "cancelled" ? 10 : 0)) },
    ],
    tip: (i) => {
      const f = ops[i];
      return tipLines(`${fn} on ${weekdayOf(data, f.day)} ${isoDate(data, f.day)}`, [
        ["Scheduled", clock(f.sched)],
        ["State", f.state],
        ["Delay", f.delay === null ? "n/a" : `${f.delay} min${f.final ? "" : " (expected)"}`],
        ["Measured from", f.basis || "n/a"],
        ["Estimate revisions", fmt.int(f.revs)],
        ["Status", h(f.status || "")],
      ]);
    },
  });
  const panelFigures = figures([
    { label: "Operations", value: fmt.int(ops.length), sub: `${isoDate(data, ops[0].day)} to ${isoDate(data, sample.day)}` },
    { label: "Usual time", value: h(usual), sub: sample.dir === "arr" ? "scheduled arrival" : "scheduled departure" },
    { label: "On time", value: fmt.pct(s.d.onTime, 0), sub: `${s.d.n} completed` },
    { label: "Median delay", value: s.d.n ? `${fmt.min(s.d.median)} min` : fmt.min(null), sub: `mean ${minText(s.d.mean)}` },
    { label: "Longest", value: fmt.dur(s.d.max) },
    { label: "Cancelled", value: fmt.int(s.cancelled) },
    { label: "Avg revisions", value: fmt.num(ops.reduce((t, f) => t + f.revs, 0) / ops.length, 1), sub: "estimate changes per flight" },
  ]);
  const opsTable = table(
    [
      { label: "Date", value: (f) => f.sched, html: (f) => `${dayLink(data, f.day)} <span class="muted small">${weekdayOf(data, f.day)}</span>` },
      { label: "Sched.", align: "r", html: (f) => clock(f.sched) },
      { label: "Final", align: "r", html: (f) => (f.delay === null ? `<span class="muted">-</span>` : clock(f.sched + f.delay)) },
      { label: "Delay", align: "r", value: (f) => f.delay, html: (f) => chip(f) },
      { label: "Basis", html: (f) => `<span class="muted">${h(f.basis || "-")}</span>` },
      { label: "First shown", align: "r", value: (f) => f.firstDelay, html: (f) => fmt.dur(f.firstDelay), title: "Delay the board showed when the flight first appeared" },
      { label: "Revisions", align: "r", value: (f) => f.revs, html: (f) => fmt.int(f.revs) },
      { label: "Notice", align: "r", value: (f) => f.notice, html: (f) => fmt.dur(f.notice), title: "Time between the first sign of a delay and the scheduled time" },
      { label: f0(sample), html: (f) => h(f.spot || "") },
      { label: "Terminal", html: (f) => h(f.term) },
      { label: "Last status", html: (f) => `${h(f.status || "")} <span class="muted">${h(f.remark || "")}</span>` },
    ],
    [...ops].reverse(),
    { limit: 30 },
  );
  return [panel(title, [panelFigures, legend([...BANDS, { name: "Cancelled", color: CANCELLED_COLOR }]), bars, opsTable], {
    tools: el("a", { href: `feeds/flights/${encodeURIComponent(fn)}.xml` }, "RSS feed of this flight"),
    note: "Early flights show as no bar. Filters for direction and basis apply to the figures.",
  })];
}

function f0(sample) {
  return sample.dir === "arr" ? "Belt" : "Gate";
}

// Pairs of flights by the same airline to and from the same airport whose numbers form a rotation
// pair (an even number and the next odd one), such as IRB9700 out and IRB9701 back, the second
// within 24 hours of the first.
function pairs(flightsIn) {
  const index = new Map();
  for (const f of flightsIn) {
    const m = /^([A-Z]+)(\d+)$/.exec(f.fn || "");
    if (!m) continue;
    const key = `${m[1]}|${f.ap}|${f.dir}`;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push({ f, num: Number(m[2]), prefix: m[1] });
  }
  const result = [];
  for (const [key, list] of index) {
    const [prefix, ap, dir] = key.split("|");
    const other = index.get(`${prefix}|${ap}|${dir === "arr" ? "dep" : "arr"}`);
    if (!other) continue;
    for (const first of list) {
      const match = other
        // Rotation pairs share all digits but the last, as in 9700 / 9701 (even, then odd).
        .filter((o) => Math.floor(o.num / 2) === Math.floor(first.num / 2) && o.num !== first.num && o.f.sched > first.f.sched && o.f.sched - first.f.sched <= 1440)
        .sort((a, b) => a.f.sched - b.f.sched)[0];
      if (match) result.push({ first: first.f, second: match.f, type: first.f.dir === "dep" ? "out" : "turn" });
    }
  }
  return result;
}

function roundTrips(data, filters, flightsIn, w) {
  const done = (f) => f.final && f.delay !== null && (filters.basis !== "actual" || f.basis === "actual");
  const found = pairs(flightsIn).filter((p) => done(p.first) && done(p.second));
  const out = found.filter((p) => p.type === "out");
  const turn = found.filter((p) => p.type === "turn");
  const clip = [-60, 600];
  const fit = (list) => linreg(list.map((p) => p.first.delay), list.map((p) => p.second.delay));
  const fitOut = fit(out);
  const fitTurn = fit(turn);
  const point = (p, color) => ({
    x: p.first.delay,
    y: p.second.delay,
    color,
    tip: tipLines(`${p.first.fn} then ${p.second.fn}`, [
      ["Date", isoDate(data, p.first.day)],
      ["Route", p.first.ap],
      [`${p.first.dir === "dep" ? "Departure" : "Arrival"} ${clock(p.first.sched)}`, minText(p.first.delay)],
      [`${p.second.dir === "dep" ? "Departure" : "Arrival"} ${clock(p.second.sched)}`, minText(p.second.delay)],
      ["Change", minText(p.second.delay - p.first.delay)],
    ]),
  });
  const chart = scatter({
    points: [...out.map((p) => point(p, SERIES[0])), ...turn.map((p) => point(p, SERIES[1]))],
    diagonal: true,
    clip,
    height: 320,
    xTitle: "First leg: minutes late",
    yTitle: "Second leg: minutes late",
  });
  const describeFit = (name, list, f) => {
    if (!list.length) return `<b>${name}:</b> no pairs found.`;
    const recovered = median(list.map((p) => p.first.delay - p.second.delay));
    return `<b>${name}:</b> ${list.length} pairs. ${f ? `Slope ${f.slope.toFixed(2)}, r = ${f.r === null ? "n/a" : f.r.toFixed(2)}: each minute of delay on the first leg adds ${f.slope.toFixed(2)} minutes to the second.` : ""} Median change from first to second leg: ${recovered >= 0 ? `${Math.round(recovered)} min recovered` : `${Math.round(-recovered)} min added`}.`;
  };
  const byAirline = groupBy(found, (p) => p.first.al);
  const airlineRows = [...byAirline.entries()].map(([code, list]) => ({
    code,
    n: list.length,
    first: median(list.map((p) => p.first.delay)),
    second: median(list.map((p) => p.second.delay)),
    recovered: median(list.map((p) => p.first.delay - p.second.delay)),
    worse: list.filter((p) => p.second.delay > p.first.delay + 15).length / list.length,
  }));
  return [
    row(
      panel(
        `Delay knock-on between paired flights, ${windowLabel(w).toLowerCase()}`,
        [
          legend([
            { name: "Out and back: departure from IKA, then the return arrival", color: SERIES[0] },
            { name: "Turnaround: arrival at IKA, then the next departure", color: SERIES[1] },
          ]),
          chart,
        ],
        {
          note: "Flights are paired when the same airline flies to and from the same airport under a rotation pair of numbers (an even number and the next odd one, such as IRB9700 / IRB9701) within 24 hours. Points above the dashed diagonal got later on the second leg. Values clipped at -60 and 600 minutes.",
        },
      ),
      panel(
        "Knock-on by airline",
        [
          el("p", { class: "note", html: describeFit("Out and back", out, fitOut) }),
          el("p", { class: "note", html: describeFit("Turnaround", turn, fitTurn) }),
          table(
            [
              { label: "Airline", value: (r) => data.airlineName(r.code), desc: false, html: (r) => airlineCell(data, r.code) },
              { label: "Pairs", align: "r", value: (r) => r.n, html: (r) => fmt.int(r.n) },
              { label: "1st leg median", align: "r", value: (r) => r.first, html: (r) => fmt.min(r.first) },
              { label: "2nd leg median", align: "r", value: (r) => r.second, html: (r) => fmt.min(r.second) },
              { label: "Recovered", align: "r", value: (r) => r.recovered, html: (r) => fmt.min(r.recovered), title: "Median of first-leg delay minus second-leg delay; negative means the delay grew" },
              { label: "Got 15+ min worse", align: "r", value: (r) => r.worse, html: (r) => fmt.pct(r.worse, 0) },
            ],
            airlineRows,
            { sort: 1, desc: true },
          ),
        ],
      ),
    ),
  ];
}

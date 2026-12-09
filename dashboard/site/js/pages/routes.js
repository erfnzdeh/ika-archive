import { BANDS, bandOf, delayHeat, hbarChart, heatInk, heatmap, legend, shareBar, sparkline } from "../charts.js";
import { completed, delays, groupBy, inWindow, windowLabel } from "../data.js";
import { describe, mannWhitney, median } from "../stats.js";
import { el, fmt, h, panel, row, table } from "../ui.js";
import { MIN_N, coverageNotice, daily, heading, medianCell, minText, otpCell, pctText, sampleMark, summarize, tipLines } from "./common.js";

export default function routes(main, { data, filters }) {
  const w = filters.window;
  main.append(
    heading(
      "Routes",
      "Delays by the other airport of each flight: where an arrival came from, or where a departure went. A route is counted in both directions unless you pick one.",
    ),
  );
  const notice = coverageNotice(data, w);
  if (notice) main.append(notice);

  const flights = inWindow(data, filters, w);
  const byAirport = groupBy(flights, (f) => f.ap);
  const trend = daily(data, filters, 30, 30);
  const first = trend[0].day;
  const trendBy = groupBy(
    completed(inWindow(data, filters, 31), filters).filter((f) => f.day >= first),
    (f) => f.ap,
  );
  const rows = [...byAirport.entries()].map(([airport, group]) => {
    const s = summarize(group, filters);
    const airlines = [...groupBy(group, (f) => f.al).entries()].sort((a, b) => b[1].length - a[1].length);
    const byDay = groupBy(trendBy.get(airport) || [], (f) => f.day);
    return {
      airport,
      ...s,
      airlines,
      arr: group.filter((f) => f.dir === "arr").length,
      dep: group.filter((f) => f.dir === "dep").length,
      spark: trend.map((d) => median((byDay.get(d.day) || []).map((f) => f.delay))),
    };
  });

  main.append(
    panel(
      `Routes, ${windowLabel(w).toLowerCase()}`,
      table(
        [
          { label: "Airport", value: (r) => r.airport, desc: false, html: (r) => `<b>${h(r.airport)}</b>${sampleMark(r.d.n)}` },
          { label: "Flights", align: "r", value: (r) => r.flights, html: (r) => fmt.int(r.flights) },
          { label: "In / out", align: "r", value: (r) => r.arr, html: (r) => `${r.arr} / ${r.dep}` },
          {
            label: "Airlines",
            value: (r) => r.airlines.length,
            html: (r) =>
              r.airlines
                .slice(0, 5)
                .map(([code, g]) => `<span title="${h(data.airlineName(code))}: ${g.length} flights">${h(code)}</span>`)
                .join(", ") + (r.airlines.length > 5 ? ` +${r.airlines.length - 5}` : ""),
          },
          { label: "Done", align: "r", value: (r) => r.d.n, html: (r) => fmt.int(r.d.n) },
          {
            label: "Delay mix",
            html: (r) =>
              shareBar(
                BANDS.map((band) => ({ name: band.name, color: band.color, value: r.done.filter((f) => band.test(f.delay)).length })).concat([
                  { name: "Cancelled", color: "var(--muted-mark)", value: r.cancelled },
                ]),
                110,
              ),
          },
          { label: "On time % (CI)", align: "r", value: (r) => r.d.onTime, html: (r) => otpCell(r.d) },
          { label: "Median (CI)", align: "r", value: (r) => r.d.median, html: (r) => medianCell(r.d) },
          { label: "Mean", align: "r", value: (r) => r.d.mean, html: (r) => fmt.num(r.d.mean, 0) },
          { label: "P90", align: "r", value: (r) => r.d.p90, html: (r) => fmt.min(r.d.p90) },
          { label: "Cancel", align: "r", value: (r) => r.cancelRate, html: (r) => fmt.pct(r.cancelRate) },
          { label: "Daily median, 30 days", html: (r) => sparkline(r.spark, { width: 100 }) },
        ],
        rows,
        { sort: 1, desc: true },
      ),
      { note: "Airport names are as the board writes them. The sparkline ignores the period filter." },
    ),
  );

  // --- median by route ---
  const top = rows
    .filter((r) => r.d.n >= 3)
    .sort((a, b) => b.d.median - a.d.median)
    .slice(0, 25);
  const bars = hbarChart({
    rows: top.map((r) => ({
      label: r.airport,
      value: r.d.median,
      lo: r.d.n >= MIN_N && r.d.medianCI ? r.d.medianCI.lo : null,
      hi: r.d.n >= MIN_N && r.d.medianCI ? r.d.medianCI.hi : null,
      color: bandOf(r.d.median).color,
      note: `${Math.round(r.d.median)} (n=${r.d.n})`,
      tip: tipLines(r.airport, [
        ["Completed", fmt.int(r.d.n)],
        ["Median", minText(r.d.median)],
        ["On time", pctText(r.d.onTime)],
        ["Airlines", r.airlines.map(([c]) => c).join(", ")],
      ]),
    })),
    xTitle: "Median minutes late (whiskers: 95% CI)",
  });

  // --- terminals ---
  const byTerminal = groupBy(flights, (f) => f.term);
  const termRows = [...byTerminal.entries()].map(([term, group]) => ({ term, ...summarize(group, filters) }));
  const termTable = table(
    [
      { label: "Terminal", html: (r) => `<b>${h(r.term)}</b>` },
      { label: "Flights", align: "r", value: (r) => r.flights, html: (r) => fmt.int(r.flights) },
      { label: "Done", align: "r", value: (r) => r.d.n, html: (r) => fmt.int(r.d.n) },
      { label: "On time % (CI)", align: "r", value: (r) => r.d.onTime, html: (r) => otpCell(r.d) },
      { label: "Median (CI)", align: "r", value: (r) => r.d.median, html: (r) => medianCell(r.d) },
      { label: "Mean", align: "r", value: (r) => r.d.mean, html: (r) => fmt.num(r.d.mean, 0) },
      { label: "Cancel", align: "r", value: (r) => r.cancelRate, html: (r) => fmt.pct(r.cancelRate) },
    ],
    termRows,
    { sort: 1, desc: true },
  );
  let termTest = "";
  if (termRows.length === 2) {
    const [a, b] = termRows;
    const test = mannWhitney(delays(a.done), delays(b.done));
    if (test)
      termTest = `Mann-Whitney U test, ${h(a.term)} vs ${h(b.term)}: a random ${h(a.term)} flight is later than a random ${h(b.term)} flight with probability ${(100 * test.effect).toFixed(0)}% (p ${test.p < 0.001 ? "&lt; 0.001" : `= ${test.p.toFixed(3)}`}, ${test.p < 0.05 ? "significant" : "not significant"} at 5%).`;
  }
  main.append(
    row(
      panel("Median delay by route", [legend(BANDS), bars], { note: "Routes with at least 3 completed flights, worst first, up to 25." }),
      panel("Terminals", [termTable, el("p", { class: "note", html: termTest || "The Salam terminal serves pilgrimage flights (mostly Iraq); Terminal One serves the rest." })]),
    ),
  );

  // --- route x airline ---
  const done = completed(flights, filters);
  const topRoutes = [...rows].sort((a, b) => b.d.n - a.d.n).filter((r) => r.d.n > 0).slice(0, 18).map((r) => r.airport);
  const topAirlines = [...groupBy(done, (f) => f.al).entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 16).map(([c]) => c);
  const byPair = groupBy(done, (f) => `${f.ap}|${f.al}`);
  main.append(
    panel(
      "Median delay by route and airline",
      heatmap({
        rows: topRoutes,
        cols: topAirlines,
        cell: (i, j) => {
          const list = byPair.get(`${topRoutes[i]}|${topAirlines[j]}`) || [];
          if (!list.length) return null;
          const d = describe(delays(list));
          return {
            fill: delayHeat(d.median),
            ink: heatInk(d.median),
            text: Math.round(d.median),
            tip: tipLines(`${topRoutes[i]}, ${data.airlineName(topAirlines[j])}`, [
              ["Completed", fmt.int(d.n)],
              ["Median", minText(d.median)],
              ["On time", pctText(d.onTime)],
              ["Longest", minText(d.max)],
            ]),
          };
        },
      }),
      { note: `${windowLabel(w)}. The busiest 18 routes and 16 airlines by completed flights. Columns are airline codes; hover for names.` },
    ),
  );
}

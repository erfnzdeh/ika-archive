import { delayHeat, heatInk, heatmap } from "../charts.js";
import { completed, delays, groupBy, inWindow } from "../data.js";
import { describe, median } from "../stats.js";
import { fmt, h, panel, table } from "../ui.js";
import { MIN_N, heading, medianCell, minText, mixCell, otpCell, pctText, periodText, sampleMark, summarize, tipLines } from "./common.js";

export default function routes(main, { data, filters, link }) {
  const flights = inWindow(data, filters, filters.window);
  main.append(heading("Routes", "Delays by the city at the other end: where an arrival came from, or where a departure went. Click a city for its own figures."));
  const rows = [...groupBy(flights, (f) => f.ap).entries()].map(([airport, group]) => {
    const s = summarize(group);
    const leg = (dir) => {
      const own = delays(s.done.filter((f) => f.dir === dir));
      return own.length >= 5 ? median(own) : null;
    };
    return { airport, ...s, out: leg("dep"), back: leg("arr"), airlines: [...groupBy(group, (f) => f.al).entries()].sort((a, b) => b[1].length - a[1].length) };
  });
  main.append(
    panel(
      `Routes, ${periodText(data, filters.window)}`,
      table(
        [
          { label: "City", value: (r) => r.airport, desc: false, html: (r) => `<a href="${link("overview", { ap: r.airport })}">${h(r.airport)}</a>${sampleMark(r.d.n)}` },
          { label: "Flights", align: "r", value: (r) => r.flights, html: (r) => fmt.int(r.flights) },
          {
            label: "Airlines",
            cls: "wide",
            value: (r) => r.airlines.length,
            html: (r) => r.airlines.slice(0, 5).map(([code, g]) => `<span title="${h(data.airlineName(code))}: ${g.length} flights">${h(code)}</span>`).join(", ") + (r.airlines.length > 5 ? ` +${r.airlines.length - 5}` : ""),
          },
          { label: "How late", html: (r) => mixCell(r, 130) },
          { label: "On time (95% CI)", align: "r", value: (r) => r.d.onTime, html: (r) => otpCell(r.d) },
          { label: "Median min (95% CI)", cls: "wide", align: "r", value: (r) => r.d.median, html: (r) => medianCell(r.d) },
          filters.dir === "all" && { label: "Going", align: "r", value: (r) => r.out, html: (r) => (r.out === null ? fmt.min(null) : minText(r.out)), title: "Median delay of departures from Tehran, from 5 flights" },
          filters.dir === "all" && { label: "Coming back", align: "r", value: (r) => r.back, html: (r) => (r.back === null ? fmt.min(null) : minText(r.back)), title: "Median delay of arrivals in Tehran, from 5 flights" },
          { label: "1 h+ late", align: "r", value: (r) => r.d.over60, html: (r) => fmt.pct(r.d.over60, 0) },
          { label: "Worst 1 in 10", cls: "wide", align: "r", value: (r) => r.d.p90, html: (r) => fmt.dur(r.d.p90) },
          { label: "Cancelled", cls: "wide", align: "r", value: (r) => r.cancelled, html: (r) => fmt.int(r.cancelled) },
        ].filter(Boolean),
        rows,
        { sort: 1, desc: true },
      ),
      { note: `<i>Going</i> and <i>Coming back</i> are the median delays of each direction. Where they differ, the timetable has slack or lacks it: see <a href="${link("knockon")}">Knock-On Delays</a>.` },
    ),
  );

  // --- which airline on a route ---
  const done = completed(flights);
  const cities = rows.filter((r) => r.d.n >= MIN_N).sort((a, b) => b.d.n - a.d.n).slice(0, 18).map((r) => r.airport);
  const codes = [...groupBy(done, (f) => f.al).entries()].sort((a, b) => b[1].length - a[1].length).map(([c]) => c);
  const byPair = groupBy(done, (f) => `${f.ap}|${f.al}`);
  main.append(
    panel(
      "Which airline to pick on a route",
      heatmap({
        rows: cities,
        cols: codes,
        cell: (i, j) => {
          const list = byPair.get(`${cities[i]}|${codes[j]}`) || [];
          if (!list.length) return null;
          const d = describe(delays(list));
          return {
            fill: delayHeat(d.median),
            ink: heatInk(d.median),
            text: d.n < 5 ? `(${Math.round(d.median)})` : Math.round(d.median),
            tip: tipLines(`${cities[i]}, ${data.airlineName(codes[j])}`, [
              ["Median", minText(d.median)],
              ["On time", pctText(d.onTime)],
              ["Longest", minText(d.max)],
              ["Completed", fmt.int(d.n)],
            ]),
          };
        },
      }),
      { note: `Median delay in minutes, both directions unless one is picked. Darker is later. In parentheses: fewer than 5 completed flights. Cities with at least ${MIN_N} completed flights, busiest first. Hover for the airline's name.` },
    ),
  );
}

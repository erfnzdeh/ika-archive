import { bandOf, delayHeat, dotPlot, heatInk, heatmap } from "../charts.js";
import { completed, delays, groupBy, inWindow, shortDate } from "../data.js";
import { quantile, stratifiedDifference } from "../stats.js";
import { fmt, h, panel, row, table } from "../ui.js";
import { MIN_N, heading, medianCell, minText, mixCell, otpCell, pctText, periodText, sampleMark, summarize, tipLines } from "./common.js";

export default function airlines(main, { data, filters, link }) {
  const flights = inWindow(data, filters, filters.window);
  const period = periodText(data, filters.window);
  main.append(
    heading(
      "Airlines",
      "Who is late, by how much, and whether that is the airline or the routes it flies. Click an airline for its own figures.",
    ),
  );
  const rows = [...groupBy(flights, (f) => f.al).entries()].map(([code, group]) => {
    const s = summarize(group);
    return { code, ...s, routes: [...groupBy(group, (f) => f.ap).entries()].sort((a, b) => b[1].length - a[1].length) };
  });
  main.append(
    panel(
      `Airlines, ${period}`,
      table(
        [
          { label: "Airline", value: (r) => data.airlineName(r.code), desc: false, html: (r) => `<a href="${link("overview", { al: r.code })}">${h(data.airlineName(r.code))}</a> <span class="muted small">${h(r.code)}</span>${sampleMark(r.d.n)}` },
          { label: "Flights", align: "r", value: (r) => r.flights, html: (r) => fmt.int(r.flights) },
          { label: "Mostly to and from", cls: "wide", html: (r) => `${r.routes.slice(0, 2).map(([ap, g]) => `${h(ap)} <span class="muted small">${pctText(g.length / r.flights, 0)}</span>`).join(", ")}` },
          { label: "How late", html: (r) => mixCell(r, 130) },
          { label: "On time (95% CI)", align: "r", value: (r) => r.d.onTime, html: (r) => otpCell(r.d) },
          { label: "Median min (95% CI)", cls: "wide", align: "r", value: (r) => r.d.median, html: (r) => medianCell(r.d) },
          { label: "1 h+ late", align: "r", value: (r) => r.d.over60, html: (r) => fmt.pct(r.d.over60, 0) },
          { label: "Worst 1 in 10", cls: "wide", align: "r", value: (r) => r.d.p90, html: (r) => fmt.dur(r.d.p90), title: "90th percentile: one flight in ten was at least this late" },
          { label: "Cancelled", cls: "wide", align: "r", value: (r) => r.cancelled, html: (r) => `${fmt.int(r.cancelled)}${r.cancelled ? ` <span class="muted small">${pctText(r.cancelRate, 0)}</span>` : ""}` },
        ],
        rows,
        { sort: 4, desc: true },
      ),
      { note: "On time: under 15 minutes late. The intervals show how far the figure could be off, given the number of flights; when those of two airlines overlap, their order may be chance." },
    ),
  );

  // --- the same route, other airlines ---
  const done = completed(flights);
  const byRoute = groupBy(done, (f) => `${f.ap}|${f.dir}`);
  const fair = rows
    .map((r) => {
      const strata = [...groupBy(r.done, (f) => `${f.ap}|${f.dir}`).entries()].map(([key, own]) => {
        const others = byRoute.get(key).filter((f) => f.al !== r.code);
        return { k1: own.filter((f) => f.delay < 15).length, n1: own.length, k0: others.filter((f) => f.delay < 15).length, n0: others.length };
      });
      const shared = strata.filter((x) => x.n0 >= MIN_N);
      return { ...r, diff: stratifiedDifference(shared), share: shared.reduce((t, x) => t + x.n1, 0) / (r.d.n || 1) };
    })
    .filter((r) => r.diff && r.diff.n >= MIN_N)
    .sort((a, b) => b.diff.diff - a.diff.diff);
  const points = (v) => `${v > 0 ? "+" : ""}${Math.round(100 * v)}`;
  const sure = (d) => (d.lo > 0 ? "var(--good)" : d.hi < 0 ? "var(--critical)" : "var(--muted-mark)");
  const fairChart = dotPlot({
    rows: fair.map((r) => ({
      label: data.airlineName(r.code),
      value: 100 * r.diff.diff,
      lo: 100 * r.diff.lo,
      hi: 100 * r.diff.hi,
      color: sure(r.diff),
      note: `${points(r.diff.diff)}`,
      tip: tipLines(data.airlineName(r.code), [
        ["On time", pctText(r.d.onTime)],
        ["Against others on its routes", `${points(r.diff.diff)} points`],
        ["95% interval", `${points(r.diff.lo)} to ${points(r.diff.hi)}`],
        ["Flights compared", `${r.diff.n} (${pctText(r.share, 0)} of its flights)`],
      ]),
    })),
    noteWidth: 38,
    refLines: [{ x: 0, label: "same as others" }],
    xFormat: (v) => `${v > 0 ? "+" : ""}${v}`,
    xTitle: "On-time share against others (points)",
  });

  const range = [...rows].filter((r) => r.d.n >= MIN_N).sort((a, b) => a.d.median - b.d.median);
  const rangeChart = dotPlot({
    rows: range.map((r) => {
      const v = delays(r.done);
      const lo = quantile(v, 0.1);
      return {
        label: data.airlineName(r.code),
        value: r.d.median,
        q1: r.d.q1,
        q3: r.d.q3,
        lo,
        hi: r.d.p90,
        color: bandOf(r.d.median).color,
        note: `${Math.round(r.d.median)} min`,
        tip: tipLines(data.airlineName(r.code), [
          ["Median", minText(r.d.median)],
          ["Middle half", `${Math.round(r.d.q1)} to ${Math.round(r.d.q3)} min`],
          ["8 in 10", `${Math.round(lo)} to ${Math.round(r.d.p90)} min`],
          ["Completed", fmt.int(r.d.n)],
        ]),
      };
    }),
    refLines: [{ x: 15, label: "late from here" }],
    xTitle: "Minutes late",
  });
  main.append(
    row(
      panel("How predictable each airline is", rangeChart, {
        note: "Dot: the median flight. Thick bar: the middle half of flights. Thin line: 8 in 10 flights. A short bar means you know what to expect.",
      }),
      panel("On the same routes, who does better?", fairChart, {
        note: `Some routes are late for everyone, so an airline that flies them looks worse than it is. Here each airline is compared only with others flying the same route in the same direction. Green and red: the 95% interval leaves out zero. Airlines without competition on their routes are missing.`,
      }),
    ),
  );
  main.append(panel("Week by week", weeks(data, filters, rows), { note: "Median delay in minutes, in blocks of 7 days that end at the last reading. Cells with fewer than 5 completed flights are in parentheses. Not affected by the period filter." }));
}

function weeks(data, filters, rows) {
  const blocks = [];
  for (let end = data.now; end > data.firstDay * 1440 + 1440 && blocks.length < 13; end -= 7 * 1440) blocks.unshift(end);
  const codes = [...rows].sort((a, b) => b.flights - a.flights).map((r) => r.code);
  const cells = blocks.map((end) => groupBy(completed(inWindow(data, filters, 7, end)), (f) => f.al));
  const everyone = blocks.map((end) => completed(inWindow(data, filters, 7, end)));
  const seen = codes.filter((c) => cells.some((block) => block.has(c)));
  const label = (end) => `${shortDate(data, Math.max(data.firstDay, Math.floor((end - 7 * 1440) / 1440)))} to ${shortDate(data, Math.floor(end / 1440))}`;
  return heatmap({
    rows: ["All airlines", ...seen.map((c) => data.airlineName(c))],
    cols: blocks.map(label),
    cell: (i, j) => {
      const list = i === 0 ? everyone[j] : cells[j].get(seen[i - 1]) || [];
      if (!list.length) return null;
      const v = quantile(delays(list), 0.5);
      return {
        fill: delayHeat(v),
        ink: heatInk(v),
        text: list.length < 5 ? `(${Math.round(v)})` : Math.round(v),
        tip: tipLines(`${i === 0 ? "All airlines" : data.airlineName(seen[i - 1])}, ${label(blocks[j])}`, [
          ["Median", minText(v)],
          ["On time", pctText(list.filter((f) => f.delay < 15).length / list.length)],
          ["Completed", fmt.int(list.length)],
        ]),
      };
    },
  });
}

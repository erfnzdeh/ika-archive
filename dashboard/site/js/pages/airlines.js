import { SERIES, boxPlot, custom, delayHeat, heatInk, heatmap, legend, lineChart, sparkline } from "../charts.js";
import { WEEKDAYS, WEEK_ORDER, completed, delays, groupBy, inWindow, windowLabel } from "../data.js";
import { boxStats, describe, ecdf, median } from "../stats.js";
import { el, fmt, h, panel, row, selectControl, table, txt } from "../ui.js";
import {
  MIN_N,
  airlineCell,
  comparePrevious,
  coverageNotice,
  daily,
  deltaCell,
  heading,
  medianCell,
  minText,
  otpCell,
  pctText,
  sampleMark,
  summarize,
  tipLines,
  windowsFor,
} from "./common.js";
import { pickTicks } from "./overview.js";

const METRICS = {
  median: { label: "Median delay (min)", get: (d) => d.median, text: (v) => Math.round(v), heat: (v) => delayHeat(v), ink: (v) => heatInk(v) },
  mean: { label: "Mean delay (min)", get: (d) => d.mean, text: (v) => Math.round(v), heat: (v) => delayHeat(v), ink: (v) => heatInk(v) },
  p90: { label: "90th percentile (min)", get: (d) => d.p90, text: (v) => Math.round(v), heat: (v) => delayHeat(v, 360), ink: (v) => heatInk(v, 360) },
  ontime: {
    label: "On-time share (%)",
    get: (d) => (d.n ? 100 * d.onTime : null),
    text: (v) => Math.round(v),
    // Lower on-time share is worse: map it onto the same heat ramp.
    heat: (v) => delayHeat(100 - v, 100),
    ink: (v) => heatInk(100 - v, 100),
  },
  over60: {
    label: "Share 1 h+ late (%)",
    get: (d) => (d.n ? 100 * d.over60 : null),
    text: (v) => Math.round(v),
    heat: (v) => delayHeat(v, 60),
    ink: (v) => heatInk(v, 60),
  },
};

export default function airlines(main, ctx) {
  const { data, filters } = ctx;
  const w = filters.window;
  const scope = { ...filters, al: "all" };
  main.append(
    heading(
      "Airlines",
      "Every airline that appeared on the board, identified by the letters of its ICAO flight number. Confidence intervals show how sure the figure is given the number of flights; small airlines have wide intervals. Click a column heading to sort.",
    ),
  );
  const notice = coverageNotice(data, w);
  if (notice) main.append(notice);

  const flights = inWindow(data, scope, w);
  const groups = groupBy(flights, (f) => f.al);
  const trendDays = daily(data, scope, 30, 30);
  const firstTrendDay = trendDays[0].day;
  const trendFlights = groupBy(
    completed(inWindow(data, scope, 31), scope).filter((f) => f.day >= firstTrendDay),
    (f) => f.al,
  );

  const rows = [...groups.entries()].map(([code, group]) => {
    const s = summarize(group, scope);
    const cmp = comparePrevious(data, scope, w, (f) => f.al === code);
    const delayed = s.done.filter((f) => f.delay >= 15);
    const byDay = groupBy(trendFlights.get(code) || [], (f) => f.day);
    const spark = trendDays.map((d) => median((byDay.get(d.day) || []).map((f) => f.delay)));
    return {
      code,
      ...s,
      cmp,
      revs: s.done.length ? s.done.reduce((t, f) => t + f.revs, 0) / s.done.length : null,
      notice: median(delayed.map((f) => f.notice)),
      spark,
      arr: group.filter((f) => f.dir === "arr").length,
      dep: group.filter((f) => f.dir === "dep").length,
    };
  });

  main.append(
    panel(
      `Airline league table, ${windowLabel(w).toLowerCase()}`,
      table(
        [
          { label: "Airline", value: (r) => data.airlineName(r.code), desc: false, html: (r) => airlineCell(data, r.code) + sampleMark(r.d.n) },
          { label: "Flights", align: "r", value: (r) => r.flights, html: (r) => `${fmt.int(r.flights)} <span class="muted small">${r.arr}/${r.dep}</span>`, title: "Scheduled flights (arrivals/departures)" },
          { label: "Done", align: "r", value: (r) => r.d.n, html: (r) => fmt.int(r.d.n), title: "Completed flights with a final delay" },
          { label: "On time % (CI)", align: "r", value: (r) => r.d.onTime, html: (r) => otpCell(r.d) },
          { label: "Median (CI)", align: "r", value: (r) => r.d.median, html: (r) => medianCell(r.d) },
          { label: "Mean", align: "r", value: (r) => r.d.mean, html: (r) => fmt.num(r.d.mean, 0) },
          { label: "P90", align: "r", value: (r) => r.d.p90, html: (r) => fmt.min(r.d.p90) },
          { label: "1 h+", align: "r", value: (r) => r.d.over60, html: (r) => fmt.pct(r.d.over60, 0) },
          { label: "Longest", align: "r", value: (r) => r.d.max, html: (r) => fmt.dur(r.d.max) },
          { label: "Cancel", align: "r", value: (r) => r.cancelRate, html: (r) => fmt.pct(r.cancelRate) },
          { label: "Revisions", align: "r", value: (r) => r.revs, html: (r) => fmt.num(r.revs, 2), title: "Average number of times the board changed the estimated time of a flight" },
          { label: "Notice", align: "r", value: (r) => r.notice, html: (r) => fmt.dur(r.notice), title: "Median time between the first sign of a delay on the board and the scheduled time, for delayed flights" },
          { label: "Median vs prev.", align: "r", value: (r) => (r.d.median ?? 0) - (r.cmp.prevSummary.median ?? 0), html: (r) => deltaCell(r.d.median, r.cmp.prevSummary.median, r.cmp.test) },
          { label: "Daily median, 30 days", html: (r) => sparkline(r.spark, { width: 110 }) },
        ],
        rows,
        { sort: 1, desc: true },
      ),
      {
        note: `Intervals: Wilson 95% for the on-time share, order-statistic 95% for the median; shown from ${MIN_N} completed flights. <i>Median vs prev.</i> compares with the ${w} day${w === 1 ? "" : "s"} before; stars mark a significant Mann-Whitney U test (* p&lt;0.05, ** p&lt;0.01, *** p&lt;0.001). The sparkline ignores the period filter.`,
      },
    ),
  );

  // --- the rolling windows matrix ---
  const metricKey = ctx.params.metric in METRICS ? ctx.params.metric : "median";
  const metric = METRICS[metricKey];
  const windows = windowsFor(data);
  const codes = [...groups.keys()].sort((a, b) => (groups.get(b)?.length || 0) - (groups.get(a)?.length || 0));
  const matrix = new Map();
  for (const days of windows) {
    const done = groupBy(completed(inWindow(data, scope, days), scope), (f) => f.al);
    for (const code of codes) matrix.set(`${code}|${days}`, describe(delays(done.get(code) || [])));
  }
  const allDone = new Map(windows.map((days) => [days, describe(delays(completed(inWindow(data, scope, days), scope)))]));
  const matrixRows = ["All airlines", ...codes];
  const matrixChart = heatmap({
    rows: matrixRows.map((code) => (code === "All airlines" ? code : `${data.airlineName(code)} (${code})`)),
    cols: windows.map((d) => windowLabel(d).replace("Last ", "")),
    cellHeight: 22,
    cell: (i, j) => {
      const code = matrixRows[i];
      const d = code === "All airlines" ? allDone.get(windows[j]) : matrix.get(`${code}|${windows[j]}`);
      const v = d && d.n ? metric.get(d) : null;
      if (v === null || v === undefined) return { fill: "var(--empty-cell)", text: "", tip: `${h(code)}: no completed flights` };
      return {
        fill: metric.heat(v),
        ink: metric.ink(v),
        text: d.n < MIN_N ? `(${metric.text(v)})` : `${metric.text(v)}`,
        tip: tipLines(`${code === "All airlines" ? code : data.airlineName(code)}, ${windowLabel(windows[j]).toLowerCase()}`, [
          ["Completed", fmt.int(d.n)],
          ["Median", minText(d.median)],
          ["Mean", minText(d.mean)],
          ["P90", minText(d.p90)],
          ["On time", pctText(d.onTime)],
          ["1 h+ late", pctText(d.over60)],
        ]),
      };
    },
  });
  main.append(
    panel("Rolling windows by airline", matrixChart, {
      tools: selectControl("Show:", Object.entries(METRICS).map(([k, m]) => [k, m.label]), metricKey, (v) => ctx.setParams({ metric: v })),
      note: `Each column is a rolling window ending at the last reading, regardless of the period filter. Values in parentheses rest on fewer than ${MIN_N} completed flights. Darker means worse.`,
    }),
  );

  // --- distributions ---
  const ranked = rows.filter((r) => r.d.n >= 3).sort((a, b) => b.d.median - a.d.median);
  const boxes = boxPlot({
    groups: ranked.map((r) => {
      const box = boxStats(delays(r.done));
      return {
        label: data.airlineName(r.code),
        box,
        tip: tipLines(`${data.airlineName(r.code)} (${r.code})`, [
          ["Completed", fmt.int(box.n)],
          ["Median", minText(box.median)],
          ["Mean (diamond)", minText(box.mean)],
          ["Middle half", `${Math.round(box.q1)} to ${Math.round(box.q3)} min`],
          ["Whiskers", `${Math.round(box.lo)} to ${Math.round(box.hi)} min`],
          ["Outliers", fmt.int(box.outliers.length)],
        ]),
      };
    }),
    clip: [-60, 600],
    xTitle: "Minutes late (clipped at -60 and 600)",
  });

  const byVolume = [...rows].sort((a, b) => b.d.n - a.d.n);
  const picked = (ctx.params.cmp || "").split(",").filter((c) => groups.has(c));
  const chosen = (picked.length ? picked : byVolume.slice(0, 3).map((r) => r.code)).slice(0, 4);
  const grid = [];
  for (let v = -30; v <= 300; v += 5) grid.push(v);
  const ecdfSeries = chosen.map((code, i) => {
    const r = rows.find((x) => x.code === code);
    return { name: `${data.airlineName(code)} (${code})`, values: ecdf(delays(r.done), grid).map((p) => (p === null ? null : 100 * p)), color: SERIES[i] };
  });
  const ecdfChart = lineChart({
    x: grid,
    series: ecdfSeries,
    height: 260,
    yMin: 0,
    yMax: 100,
    yFormat: (v) => `${v}%`,
    xFormat: (v) => `${v}`,
    xTitle: "Minutes late",
    yTitle: "Share of flights at most this late",
    refLines: [{ y: 50, label: "median" }],
    tip: (i) =>
      tipLines(`At most ${grid[i]} min late`, ecdfSeries.map((s) => [s.name, s.values[i] === null ? "n/a" : `${s.values[i].toFixed(1)}%`])),
  });
  const pickers = el(
    "span",
    { class: "panel-tools" },
    [0, 1, 2, 3].map((slot) =>
      selectControl(
        `${slot + 1}:`,
        [["", "(none)"], ...byVolume.map((r) => [r.code, `${data.airlineName(r.code)} (${r.d.n})`])],
        chosen[slot] || "",
        (v) => {
          const next = [...chosen];
          next[slot] = v;
          ctx.setParams({ cmp: next.filter(Boolean).join(",") });
        },
      ),
    ),
  );
  main.append(
    row(
      panel("Delay distribution by airline", boxes, {
        note: "Box: middle half of flights. Thick line: median. Diamond: mean. Whiskers reach the furthest flight within 1.5 box lengths; circles beyond them are outliers. Sorted by median.",
      }),
      panel("Cumulative distribution (compare up to 4 airlines)", [pickers, legend(ecdfSeries.map((s) => ({ ...s, type: "line" }))), ecdfChart], {
        note: "Read across from 50% to find each airline's median, or up from 15 minutes to find its on-time share. A curve further left and higher is better.",
      }),
    ),
  );

  // --- small multiples ---
  const multiDays = daily(data, scope, Math.max(w, 14), 14);
  const multiX = multiDays.map((d) => d.day);
  const multiFirst = multiDays[0].day;
  const multiFlights = groupBy(
    completed(inWindow(data, scope, multiDays.length + 1), scope).filter((f) => f.day >= multiFirst),
    (f) => f.al,
  );
  const seriesBy = new Map();
  let yMax = 30;
  for (const code of codes) {
    const byDay = groupBy(multiFlights.get(code) || [], (f) => f.day);
    const values = multiDays.map((d) => {
      const list = (byDay.get(d.day) || []).map((f) => f.delay);
      return list.length ? median(list) : null;
    });
    seriesBy.set(code, values);
    for (const v of values) if (v !== null) yMax = Math.max(yMax, v);
  }
  yMax = Math.min(yMax, 360);
  const multiples = el("div", { class: "row", style: "grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:8px;margin:0" });
  for (const code of codes.slice(0, 24)) {
    const values = seriesBy.get(code);
    multiples.append(
      el(
        "div",
        { style: "border:1px solid var(--line-soft);padding:4px" },
        el("div", { class: "small", html: `<b>${h(data.airlineName(code))}</b> <span class="muted">${h(code)}</span>` }),
        lineChart({
          x: multiX,
          xTicks: pickTicks(multiX, 3),
          xFormat: (v) => multiDays.find((d) => d.day === v)?.label ?? "",
          series: [{ name: "Median", values, color: SERIES[0], dots: true }],
          height: 110,
          yMin: Math.min(0, ...values.filter((v) => v !== null)),
          yMax,
          tip: (i) => {
            const list = groupBy(multiFlights.get(code) || [], (f) => f.day).get(multiDays[i].day) || [];
            return tipLines(`${data.airlineName(code)}, ${multiDays[i].wd} ${multiDays[i].iso}`, [
              ["Completed", fmt.int(list.length)],
              ["Median", minText(values[i])],
            ]);
          },
        }),
      ),
    );
  }
  main.append(
    panel(`Daily median delay per airline, last ${multiDays.length} days`, multiples, {
      note: `Same vertical scale in every panel (capped at 360 minutes), so the panels can be compared. Gaps are days without completed flights.`,
    }),
  );

  // --- airline by hour and weekday ---
  const done = completed(flights, scope);
  const byCode = groupBy(done, (f) => f.al);
  const hourCols = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
  const cellFor = (list, title) => {
    if (!list || !list.length) return null;
    const m = median(list.map((f) => f.delay));
    return {
      fill: delayHeat(m),
      ink: heatInk(m),
      text: list.length >= 3 ? Math.round(m) : "",
      tip: tipLines(title, [
        ["Completed", fmt.int(list.length)],
        ["Median", minText(m)],
        ["On time", pctText(list.filter((f) => f.delay < 15).length / list.length)],
      ]),
    };
  };
  const heatCodes = codes.filter((c) => byCode.has(c));
  const hourHeat = heatmap({
    rows: heatCodes.map((c) => data.airlineName(c)),
    cols: hourCols,
    cell: (i, j) => {
      const list = (byCode.get(heatCodes[i]) || []).filter((f) => f.hour === j);
      return cellFor(list, `${data.airlineName(heatCodes[i])}, scheduled ${hourCols[j]}:00-${hourCols[j]}:59`);
    },
  });
  const weekHeat = heatmap({
    rows: heatCodes.map((c) => data.airlineName(c)),
    cols: WEEK_ORDER.map((d) => WEEKDAYS[d]),
    cell: (i, j) => {
      const list = (byCode.get(heatCodes[i]) || []).filter((f) => f.wd === WEEK_ORDER[j]);
      return cellFor(list, `${data.airlineName(heatCodes[i])} on ${WEEKDAYS[WEEK_ORDER[j]]}`);
    },
  });
  main.append(
    panel("Median delay by airline and scheduled hour", hourHeat, {
      note: `${windowLabel(w)}. Numbers are shown from 3 completed flights; hover any cell for details. Light cells are on time or early; dark cells are late.`,
    }),
  );
  main.append(
    panel("Median delay by airline and weekday", weekHeat, {
      note: `${windowLabel(w)}. The week starts on Saturday, as in Iran. Weekday is that of the scheduled time.`,
    }),
  );
}

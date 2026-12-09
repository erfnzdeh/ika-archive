import { BANDS, CANCELLED_COLOR, SERIES, barChart, delayHeat, heatInk, heatmap, legend, lineChart } from "../charts.js";
import { WEEKDAYS, WEEK_ORDER, completed, delays, groupBy, inWindow, windowLabel } from "../data.js";
import { describe, mannWhitney, median, quantile, spearman } from "../stats.js";
import { el, figures, fmt, h, panel, row, table } from "../ui.js";
import { MIN_N, coverageNotice, heading, medianCell, minText, otpCell, pctText, summarize, tipLines } from "./common.js";

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const hh = (i) => String(i).padStart(2, "0");

export default function hours(main, { data, filters }) {
  const w = filters.window;
  main.append(
    heading(
      "Time of day",
      "When in the day flights are late. Hours are those of the <b>scheduled</b> time in Tehran: a flight scheduled at 21:40 counts in 21:00, however late it was.",
    ),
  );
  const notice = coverageNotice(data, Math.max(w, 30));
  if (notice) main.append(notice);

  // --- the same hourly profile for three fixed windows ---
  const fixed = [3, 7, 30];
  const profiles = fixed.map((days) => {
    const byHour = groupBy(completed(inWindow(data, filters, days), filters), (f) => f.hour);
    return HOURS.map((hour) => describe(delays(byHour.get(hour) || [])));
  });
  const profile = lineChart({
    x: HOURS,
    xTicks: [0, 3, 6, 9, 12, 15, 18, 21, 23],
    xFormat: (v) => `${hh(v)}:00`,
    height: 280,
    yTitle: "Median minutes late",
    series: fixed.map((days, k) => ({
      name: windowLabel(days),
      values: profiles[k].map((d) => (d.n ? d.median : null)),
      color: SERIES[k],
      width: k === 2 ? 2.5 : 2,
      dots: true,
    })),
    tip: (i) =>
      tipLines(
        `Scheduled ${hh(i)}:00-${hh(i)}:59`,
        fixed.map((days, k) => [windowLabel(days), profiles[k][i].n ? `${Math.round(profiles[k][i].median)} min median, ${pctText(profiles[k][i].onTime)} on time (n=${profiles[k][i].n})` : "no flights"]),
      ),
  });
  main.append(
    panel(
      "Median delay by scheduled hour: last 3, 7 and 30 days",
      [legend(fixed.map((days, k) => ({ name: windowLabel(days), color: SERIES[k], type: "line" }))), profile],
      { note: "These three windows are fixed and ignore the period filter; the other filters apply. Hours with no completed flights are gaps." },
    ),
  );

  // --- selected window ---
  const flights = inWindow(data, filters, w);
  const done = completed(flights, filters);
  const byHour = groupBy(done, (f) => f.hour);
  const stats = HOURS.map((hour) => describe(delays(byHour.get(hour) || [])));
  const allByHour = groupBy(flights, (f) => f.hour);
  const bands = HOURS.map((hour) => BANDS.map((band) => (byHour.get(hour) || []).filter((f) => band.test(f.delay)).length));
  const cancelledByHour = HOURS.map((hour) => (allByHour.get(hour) || []).filter((f) => f.state === "cancelled").length);

  const spread = lineChart({
    x: HOURS,
    xTicks: [0, 3, 6, 9, 12, 15, 18, 21, 23],
    xFormat: (v) => `${hh(v)}:00`,
    height: 250,
    yTitle: "Minutes late",
    series: [
      { name: "Median", values: stats.map((d) => (d.n ? d.median : null)), color: SERIES[0], dots: true },
      { name: "Mean", values: stats.map((d) => (d.n ? d.mean : null)), color: SERIES[1], dash: "5 3", width: 1.5 },
    ],
    bands: [
      { lo: stats.map((d) => (d.n ? d.q1 : null)), hi: stats.map((d) => (d.n ? d.q3 : null)), color: SERIES[0] },
      { lo: stats.map((d) => (d.n ? d.q3 : null)), hi: stats.map((d) => (d.n ? d.p90 : null)), color: SERIES[0], opacity: 0.07 },
    ],
    tip: (i) =>
      tipLines(`Scheduled ${hh(i)}:00-${hh(i)}:59`, [
        ["Completed", fmt.int(stats[i].n)],
        ["Median", minText(stats[i].median)],
        ["Mean", minText(stats[i].mean)],
        ["25th-75th percentile", stats[i].n ? `${Math.round(stats[i].q1)} to ${Math.round(stats[i].q3)} min` : "n/a"],
        ["90th percentile", minText(stats[i].p90)],
      ]),
  });
  const stack = barChart({
    categories: HOURS.map(hh),
    height: 250,
    yTitle: "Flights",
    stacks: [
      ...BANDS.map((band, k) => ({ name: band.name, color: band.color, values: bands.map((b) => b[k]) })),
      { name: "Cancelled", color: CANCELLED_COLOR, values: cancelledByHour },
    ],
    tip: (i) =>
      tipLines(`Scheduled ${hh(i)}:00-${hh(i)}:59`, [
        ...BANDS.map((band, k) => [band.name, `${bands[i][k]} (${pctText(stats[i].n ? bands[i][k] / stats[i].n : null)})`]),
        ["Cancelled", fmt.int(cancelledByHour[i])],
      ]),
  });
  main.append(
    row(
      panel(
        `Delay spread by hour, ${windowLabel(w).toLowerCase()}`,
        [
          legend([
            { name: "Median", color: SERIES[0], type: "line" },
            { name: "25th to 75th percentile", color: SERIES[0], type: "band" },
            { name: "75th to 90th percentile", color: SERIES[0], type: "band" },
            { name: "Mean", color: SERIES[1], type: "line", dash: "5 3", width: 1.5 },
          ]),
          spread,
        ],
        { note: "A mean far above the median means a few very long delays." },
      ),
      panel(`Flights by hour and delay, ${windowLabel(w).toLowerCase()}`, [legend([...BANDS, { name: "Cancelled", color: CANCELLED_COLOR }]), stack]),
    ),
  );

  // --- weekday x hour ---
  const byCell = groupBy(done, (f) => `${f.wd}|${f.hour}`);
  const grid = heatmap({
    rows: WEEK_ORDER.map((d) => WEEKDAYS[d]),
    cols: HOURS.map(hh),
    cellHeight: 26,
    rowLabelWidth: 44,
    cell: (i, j) => {
      const list = byCell.get(`${WEEK_ORDER[i]}|${j}`) || [];
      if (!list.length) return null;
      const m = median(list.map((f) => f.delay));
      return {
        fill: delayHeat(m),
        ink: heatInk(m),
        text: list.length >= 2 ? Math.round(m) : "",
        tip: tipLines(`${WEEKDAYS[WEEK_ORDER[i]]} ${hh(j)}:00-${hh(j)}:59`, [
          ["Completed", fmt.int(list.length)],
          ["Median", minText(m)],
          ["On time", pctText(list.filter((f) => f.delay < 15).length / list.length)],
        ]),
      };
    },
  });
  main.append(
    panel(`Median delay by weekday and hour, ${windowLabel(w).toLowerCase()}`, grid, {
      note: "Week starts on Saturday. Darker is later. Numbers from 2 completed flights; empty cells had none. Choose 30 or 90 days for a fuller grid.",
    }),
  );

  // --- weekday table and tests ---
  const byWeekday = groupBy(flights, (f) => f.wd);
  const dayCount = new Map();
  for (const f of flights) {
    if (!dayCount.has(f.wd)) dayCount.set(f.wd, new Set());
    dayCount.get(f.wd).add(f.day);
  }
  const weekRows = WEEK_ORDER.map((wd) => ({ wd, ...summarize(byWeekday.get(wd) || [], filters), days: dayCount.get(wd)?.size || 0 }));
  const weekTable = table(
    [
      { label: "Weekday", html: (r) => WEEKDAYS[r.wd] },
      { label: "Days", align: "r", value: (r) => r.days, html: (r) => fmt.int(r.days) },
      { label: "Flights/day", align: "r", value: (r) => (r.days ? r.flights / r.days : null), html: (r) => fmt.num(r.days ? r.flights / r.days : null, 1) },
      { label: "Completed", align: "r", value: (r) => r.d.n, html: (r) => fmt.int(r.d.n) },
      { label: "On time % (CI)", align: "r", value: (r) => r.d.onTime, html: (r) => otpCell(r.d) },
      { label: "Median (CI)", align: "r", value: (r) => r.d.median, html: (r) => medianCell(r.d) },
      { label: "Mean", align: "r", value: (r) => r.d.mean, html: (r) => fmt.num(r.d.mean, 0) },
      { label: "P90", align: "r", value: (r) => r.d.p90, html: (r) => fmt.min(r.d.p90) },
      { label: "Cancel", align: "r", value: (r) => r.cancelRate, html: (r) => fmt.pct(r.cancelRate) },
    ],
    weekRows,
  );

  const rho = spearman(
    done.map((f) => f.hour),
    done.map((f) => f.delay),
  );
  const parts = [
    ["Night (00-05)", (f) => f.hour < 6],
    ["Morning (06-11)", (f) => f.hour >= 6 && f.hour < 12],
    ["Afternoon (12-17)", (f) => f.hour >= 12 && f.hour < 18],
    ["Evening (18-23)", (f) => f.hour >= 18],
  ];
  const partStats = parts.map(([name, test]) => ({ name, d: describe(delays(done.filter(test))) }));
  const mw = mannWhitney(delays(done.filter(parts[3][1])), delays(done.filter(parts[1][1])));
  const testBox = el(
    "div",
    {},
    figures(partStats.map((p) => ({ label: p.name, value: p.d.n ? `${Math.round(p.d.median)} min` : fmt.min(null), sub: `${pctText(p.d.onTime)} on time, n=${p.d.n}` }))),
    el("p", {
      class: "note",
      html: rho
        ? `<b>Spearman rank correlation</b> between scheduled hour and delay: &rho; = ${rho.rho.toFixed(3)} (n = ${rho.n}, p ${rho.p < 0.001 ? "&lt; 0.001" : `= ${rho.p.toFixed(3)}`}). ${
            rho.p < 0.05 ? (rho.rho > 0 ? "Later flights tend to be later, as delays build up through the day." : "Earlier flights tend to be later.") : "No significant trend with the hour."
          }`
        : "Too few flights for a correlation.",
    }),
    el("p", {
      class: "note",
      html: mw
        ? `<b>Evening vs morning</b> (Mann-Whitney U): a random evening flight is later than a random morning flight with probability ${(100 * mw.effect).toFixed(0)}% (p ${mw.p < 0.001 ? "&lt; 0.001" : `= ${mw.p.toFixed(3)}`}${mw.p < 0.05 ? ", significant" : ", not significant"}).`
        : "Too few morning or evening flights to compare.",
    }),
  );

  main.append(
    row(
      panel(`By weekday, ${windowLabel(w).toLowerCase()}`, weekTable),
      panel("Does the hour matter? Tests", testBox, { note: "Delays are skewed, so these tests use ranks rather than means." }),
    ),
  );

  // --- arrivals vs departures by hour ---
  if (filters.dir === "all") {
    const dirStats = ["arr", "dep"].map((dir) => {
      const g = groupBy(done.filter((f) => f.dir === dir), (f) => f.hour);
      return HOURS.map((hour) => {
        const list = (g.get(hour) || []).map((f) => f.delay);
        return { n: list.length, m: list.length ? median(list) : null };
      });
    });
    const volumes = ["arr", "dep"].map((dir) => {
      const g = groupBy(flights.filter((f) => f.dir === dir), (f) => f.hour);
      const days = Math.max(1, new Set(flights.map((f) => f.day)).size);
      return HOURS.map((hour) => (g.get(hour) || []).length / days);
    });
    main.append(
      row(
        panel(
          "Arrivals vs departures: median delay by hour",
          [
            legend([
              { name: "Arrivals", color: SERIES[0], type: "line" },
              { name: "Departures", color: SERIES[1], type: "line" },
            ]),
            lineChart({
              x: HOURS,
              xTicks: [0, 3, 6, 9, 12, 15, 18, 21, 23],
              xFormat: (v) => `${hh(v)}:00`,
              height: 230,
              yTitle: "Median minutes late",
              series: [
                { name: "Arrivals", values: dirStats[0].map((d) => d.m), color: SERIES[0], dots: true },
                { name: "Departures", values: dirStats[1].map((d) => d.m), color: SERIES[1], dots: true },
              ],
              tip: (i) =>
                tipLines(`Scheduled ${hh(i)}:00`, [
                  ["Arrivals", `${minText(dirStats[0][i].m)} (n=${dirStats[0][i].n})`],
                  ["Departures", `${minText(dirStats[1][i].m)} (n=${dirStats[1][i].n})`],
                ]),
            }),
          ],
          { note: windowLabel(w) },
        ),
        panel(
          "Average flights scheduled per hour",
          [
            legend([
              { name: "Arrivals", color: SERIES[0] },
              { name: "Departures", color: SERIES[1] },
            ]),
            barChart({
              categories: HOURS.map(hh),
              height: 230,
              yTitle: "Flights per day",
              yFormat: (v) => v,
              stacks: [
                { name: "Arrivals", color: SERIES[0], values: volumes[0] },
                { name: "Departures", color: SERIES[1], values: volumes[1] },
              ],
              tip: (i) =>
                tipLines(`Scheduled ${hh(i)}:00`, [
                  ["Arrivals per day", volumes[0][i].toFixed(1)],
                  ["Departures per day", volumes[1][i].toFixed(1)],
                ]),
            }),
          ],
          { note: `${windowLabel(w)}, averaged over the days that had flights. Shows the airport's daily waves.` },
        ),
      ),
    );
  }
}

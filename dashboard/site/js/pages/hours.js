import { BANDS, SERIES, barChart, legend, lineChart, shareRows } from "../charts.js";
import { WEEKDAYS, WEEK_ORDER, completed, delays, groupBy, inWindow } from "../data.js";
import { describe, kruskalWallis, median } from "../stats.js";
import { el, fmt, panel, row, table } from "../ui.js";
import { MIN_N, bandParts, bandTip, flightLink, heading, minText, otpCell, pctText, periodText, tipLines } from "./common.js";

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const hh = (i) => String(i).padStart(2, "0");

export default function hours(main, { data, filters }) {
  const flights = inWindow(data, filters, filters.window);
  const done = completed(flights);
  const period = periodText(data, filters.window);
  main.append(
    heading("Time of day", "When in the day, and on which days, flights are late. Hours are those of the <b>scheduled</b> time in Tehran: a flight due at 21:40 counts in 21:00, however late it was."),
  );

  const profile = (dir, color) => {
    const byHour = groupBy(done.filter((f) => f.dir === dir), (f) => f.hour);
    const stats = HOURS.map((hour) => describe(delays(byHour.get(hour) || [])));
    const at = (get) => stats.map((d) => (d.n >= MIN_N ? get(d) : null));
    return lineChart({
      x: HOURS,
      xTicks: [0, 3, 6, 9, 12, 15, 18, 21],
      xFormat: (v) => `${hh(v)}:00`,
      height: 220,
      yMin: -60,
      yMax: 180,
      yTitle: "Minutes late",
      series: [{ name: "Median", values: at((d) => d.median), color, dots: true }],
      bands: [{ lo: at((d) => Math.max(-60, d.q1)), hi: at((d) => Math.min(180, d.q3)), color }],
      tip: (i) =>
        tipLines(`Due ${hh(i)}:00 to ${hh(i)}:59`, [
          ["Completed", fmt.int(stats[i].n)],
          stats[i].n >= MIN_N && ["Median", minText(stats[i].median)],
          stats[i].n >= MIN_N && ["Middle half", `${Math.round(stats[i].q1)} to ${Math.round(stats[i].q3)} min`],
          stats[i].n >= MIN_N && ["On time", pctText(stats[i].onTime)],
        ]),
    });
  };
  const key = (color) => legend([{ name: "Median flight", color, type: "line" }, { name: "Middle half of flights", color, type: "band" }]);
  main.append(
    row(
      panel(`Departures by hour, ${period}`, [key(SERIES[1]), profile("dep", SERIES[1])], { note: `Hours with fewer than ${MIN_N} completed flights are left out. Same scale in both panels.` }),
      panel(`Arrivals by hour, ${period}`, [key(SERIES[0]), profile("arr", SERIES[0])], { note: "The band is cut at -60 and 180 minutes." }),
    ),
  );

  // --- what makes an hour late ---
  const rows = [...groupBy(done, (f) => f.hour).entries()]
    .map(([hour, list]) => {
      const byNumber = [...groupBy(list.filter((f) => f.fn), (f) => f.fn).entries()].map(([fn, own]) => ({ fn, own, late: own.filter((f) => f.delay >= 60).length }));
      const bad = list.filter((f) => f.delay >= 60).length;
      return { hour, d: describe(delays(list)), bad, culprits: byNumber.filter((x) => x.late >= 2).sort((a, b) => b.late - a.late).slice(0, 2) };
    })
    .filter((r) => r.d.n >= MIN_N);
  const days = Math.max(1, new Set(flights.map((f) => f.day)).size);
  const volume = (dir) => HOURS.map((hour) => flights.filter((f) => f.dir === dir && f.hour === hour).length / days);
  const [arr, dep] = [volume("arr"), volume("dep")];
  main.append(
    row(
      panel(
        "Which flights make an hour late",
        table(
          [
            { label: "Due", value: (r) => r.hour, desc: false, html: (r) => `${hh(r.hour)}:00` },
            { label: "Completed", align: "r", value: (r) => r.d.n, html: (r) => fmt.int(r.d.n) },
            { label: "On time", align: "r", value: (r) => r.d.onTime, html: (r) => fmt.pct(r.d.onTime, 0) },
            { label: "Median", align: "r", value: (r) => r.d.median, html: (r) => minText(r.d.median) },
            { label: "1 h+ late", align: "r", value: (r) => r.d.over60, html: (r) => fmt.pct(r.d.over60, 0) },
            { label: "Mostly because of", html: (r) => r.culprits.map((c) => `${flightLink({ fn: c.fn })} <span class="muted small">${c.late} of ${r.bad}</span>`).join(", ") || `<span class="muted">no single flight</span>` },
          ],
          rows,
          { sort: 4, desc: true, limit: 8 },
        ),
        { note: "Hours with the most flights an hour or more late, and the flight numbers behind them. A bad hour is often one or two bad flights rather than a busy airport." },
      ),
      panel(
        "How busy each hour is",
        [
          legend([{ name: "Arrivals", color: SERIES[0] }, { name: "Departures", color: SERIES[1] }]),
          barChart({
            categories: HOURS.map(hh),
            height: 230,
            yTitle: "Flights per day",
            stacks: [{ name: "Arrivals", color: SERIES[0], values: arr }, { name: "Departures", color: SERIES[1], values: dep }],
            tip: (i) => tipLines(`${hh(i)}:00 to ${hh(i)}:59`, [["Arrivals per day", arr[i].toFixed(1)], ["Departures per day", dep[i].toFixed(1)]]),
          }),
        ],
        { note: "Scheduled flights, averaged over the days in the period." },
      ),
    ),
  );

  // --- weekdays ---
  const byDay = WEEK_ORDER.map((wd) => ({ wd, list: done.filter((f) => f.wd === wd) }));
  const test = kruskalWallis(byDay.map((r) => delays(r.list)).filter((g) => g.length >= 5));
  const verdict = !test
    ? "Too few flights to compare the days."
    : test.p < 0.05
      ? `<b>The days differ</b> by more than chance would explain (p ${test.p < 0.001 ? "&lt; 0.001" : `= ${test.p.toFixed(3)}`}), but the day accounts for only ${pctText(test.share)} of the variation in delays.`
      : `<b>No day is better than another</b>, as far as these flights can tell: differences this small would turn up by chance (p = ${test.p.toFixed(2)}).`;
  main.append(
    panel(
      `By day of the week, ${period}`,
      [
        el("p", { class: "note", html: verdict }),
        legend(BANDS),
        shareRows({
          rows: byDay.map(({ wd, list }) => ({ label: WEEKDAYS[wd], parts: bandParts(list), tip: bandTip(WEEKDAYS[wd], list, [["Median", minText(median(delays(list)))], ["On time (95% CI)", list.length ? otpCell(describe(delays(list))) : "n/a"]]) })),
        }),
      ],
      { note: "Completed flights by scheduled day. The week starts on Saturday, as in Iran. The test is Kruskal-Wallis." },
    ),
  );
}

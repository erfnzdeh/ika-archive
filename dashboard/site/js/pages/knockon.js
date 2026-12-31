import { BANDS, bandOf, dotPlot, legend, scatter, shareRows } from "../charts.js";
import { clock, groupBy, inWindow, isoDate, matches } from "../data.js";
import { model, typeName } from "../model.js";
import { median, mode, quantile } from "../stats.js";
import { figures, fmt, h, panel, row, table } from "../ui.js";
import { MIN_N, airlineCell, bandParts, bandTip, flightLink, heading, minText, mixCell, periodText, summarize, tipLines } from "./common.js";

export default function knockon(main, { data, filters }) {
  const m = model(data);
  const start = data.now - filters.window * 1440;
  const chosen = (f) => f.sched > start && matches(f, filters);
  const turns = m.turns.filter((t) => chosen(t.dep));
  const trips = m.returns.filter((p) => chosen(p.back));
  const period = periodText(data, filters.window);
  main.append(
    heading(
      "Knock-on delays",
      "Why a flight is late is often the flight before it. This page follows each aircraft from its landing to its next departure, and each trip out and back.",
    ),
  );

  const { fastest } = m;
  const enough = fastest !== null && turns.length >= MIN_N;
  const late = turns.filter((t) => t.spare < fastest);
  const bad = turns.filter((t) => t.dep.delay >= 60);
  const fine = turns.filter((t) => t.dep.delay < 60);
  const share = (list) => (list.length ? list.filter((t) => t.spare < fastest).length / list.length : null);
  const veryLate = trips.filter((p) => p.out.delay >= 120);
  main.append(
    panel(
      `At a glance, ${period}`,
      figures([
        { label: "Fastest turnaround", value: enough ? `${fastest} min` : fmt.min(null), sub: "landing to departure; 99 in 100 take longer" },
        { label: "Plane landed too late", value: enough ? fmt.pct(share(bad), 0) : fmt.min(null), sub: `of departures 1 h+ late (${bad.length})` },
        { label: "Same, other departures", value: enough ? fmt.pct(share(fine), 0) : fmt.min(null), sub: `of ${fine.length}` },
        { label: "Out 2 h+ late", value: veryLate.length ? fmt.pct(veryLate.filter((p) => p.back.delay >= 60).length / veryLate.length, 0) : fmt.min(null), sub: `came back 1 h+ late (${veryLate.length} trips)` },
        { label: "Made up on the way", value: trips.length ? minText(median(trips.map((p) => p.gained))) : fmt.min(null), sub: `median of ${fmt.int(trips.length)} trips` },
      ]),
      { note: `${fastest === null ? "Too few turnarounds are known yet to tell how fast one can be." : `A plane landed too late if it had less than ${fastest} minutes left before its departure time, less than 99 in 100 turnarounds at IKA have taken.`} Aircraft are known from the day after, for about 9 in 10 flights.` },
    ),
  );

  // --- the landing and the next departure ---
  const plot = scatter({
    points: turns
      .filter((t) => t.spare <= 360)
      .map((t) => ({
        x: t.spare,
        y: t.dep.delay,
        color: bandOf(t.dep.delay).color,
        tip: tipLines(`${data.ticket(t.dep.fn)} to ${t.dep.ap}, ${isoDate(data, t.dep.day)}`, [
          ["Aircraft", h(t.reg)],
          ["Landed", `${clock(t.arr.act)} from ${h(t.arr.ap)}, ${minText(t.arr.delay)} late`],
          ["Due out", clock(t.dep.sched)],
          ["Left", `${clock(t.dep.act)}, ${minText(t.dep.delay)} late`],
        ]),
      })),
    xRange: [-180, 360],
    yRange: [-30, 360],
    height: 340,
    line: fastest === null ? null : { f: (x) => fastest - x, label: `${fastest} min turnaround` },
    xTitle: "Minutes to spare when the plane landed",
    yTitle: "Departure: minutes late",
  });
  const bins = [
    ["Already past it", (v) => v < 0],
    ["0 to 45 min", (v) => v >= 0 && v < 45],
    ["45 to 90 min", (v) => v >= 45 && v < 90],
    ["1.5 to 3 h", (v) => v >= 90 && v < 180],
    ["3 to 6 h", (v) => v >= 180 && v < 360],
    ["6 h or more", (v) => v >= 360],
  ];
  main.append(
    row(
      panel("Landing late, leaving late", [legend(BANDS), plot], {
        note: "Each point is a departure whose aircraft is known. Left of zero, the plane landed after it should have left again. No point can fall far below the dashed line; those on it left as soon as they could, those far above it were late for another reason. Points beyond the edges sit on them.",
      }),
      panel(
        "Time the plane had, and how late it left",
        [
          legend(BANDS),
          shareRows({
            rowHeight: 30,
            rows: bins.map(([label, test]) => {
              const list = turns.filter((t) => test(t.spare)).map((t) => t.dep);
              return { label, parts: bandParts(list), tip: bandTip(`Landed with ${label.toLowerCase()} left`, list, [["Median", minText(median(list.map((f) => f.delay)))]]) };
            }),
          }),
        ],
        { note: "Departures by the time left before their scheduled departure when their aircraft landed. Once the plane has hours to spare, a late departure has another cause." },
      ),
    ),
  );

  // --- out and back ---
  const outBins = [
    ["Under 15 min late", (v) => v < 15],
    ["15 to 29 min", (v) => v >= 15 && v < 30],
    ["30 to 59 min", (v) => v >= 30 && v < 60],
    ["1 to 2 h", (v) => v >= 60 && v < 120],
    ["2 h or more", (v) => v >= 120],
  ];
  const byRoute = [...groupBy(trips, (p) => p.back.ap).entries()]
    .map(([ap, list]) => {
      const gained = list.map((p) => p.gained);
      return { ap, n: list.length, mid: median(gained), q1: quantile(gained, 0.25), q3: quantile(gained, 0.75) };
    })
    .filter((r) => r.n >= 5)
    .sort((a, b) => b.mid - a.mid);
  main.append(
    row(
      panel(
        "Out late, back late",
        [
          legend(BANDS),
          shareRows({
            rowHeight: 30,
            rows: outBins.map(([label, test]) => {
              const list = trips.filter((p) => test(p.out.delay)).map((p) => p.back);
              return { label, parts: bandParts(list), tip: bandTip(`Left Tehran: ${label.toLowerCase()}`, list, [["Median on return", minText(median(list.map((f) => f.delay)))]]) };
            }),
          }),
        ],
        { note: "How late the return landed, by how late the same trip had left Tehran. Meeting someone? Look at when their plane left for the other city. Trips are matched by flight number, an even one out and the next odd one back (IRB9700, IRB9701)." },
      ),
      panel(
        "Where trips make up time, and where they lose it",
        dotPlot({
          rows: byRoute.map((r) => ({
            label: r.ap,
            value: r.mid,
            q1: r.q1,
            q3: r.q3,
            color: r.mid >= 0 ? "var(--good)" : "var(--critical)",
            note: `n=${r.n}`,
            tip: tipLines(r.ap, [["Median", r.mid >= 0 ? `${fmt.dur(r.mid)} made up` : `${fmt.dur(-r.mid)} lost`], ["Middle half", `${Math.round(r.q1)} to ${Math.round(r.q3)} min`], ["Trips", fmt.int(r.n)]]),
          })),
          refLines: [{ x: 0 }],
          xFormat: (v) => `${v > 0 ? "+" : ""}${v}`,
          xTitle: "Minutes made up on the trip",
        }),
        { note: "Dot: the median trip. Bar: the middle half. Time is made up when the timetable has slack in it, not because planes fly faster. Cities with at least 5 trips." },
      ),
    ),
  );

  // --- turnarounds that cannot work ---
  const tight = [...groupBy(turns.filter((t) => t.dep.fn), (t) => `${t.dep.fn}|${t.arr.fn}`).values()]
    .map((list) => ({
      dep: list[list.length - 1].dep,
      arr: list[list.length - 1].arr,
      n: list.length,
      plan: median(list.map((t) => t.plan)),
      ground: median(list.map((t) => t.ground)),
      late: list.filter((t) => t.dep.delay >= 15).length,
      mid: median(list.map((t) => t.dep.delay)),
    }))
    .filter((r) => r.n >= 3 && r.plan < 120);
  main.append(
    panel(
      "Tightest turnarounds in the timetable",
      table(
        [
          { label: "Lands as", value: (r) => r.arr.fn, desc: false, html: (r) => `${flightLink(r.arr)} <span class="muted">from ${h(r.arr.ap)}</span>` },
          { label: "Leaves as", value: (r) => r.dep.fn, desc: false, html: (r) => `${flightLink(r.dep)} <span class="muted">to ${h(r.dep.ap)}</span>` },
          { label: "Airline", cls: "wide", value: (r) => data.airlineName(r.dep.al), desc: false, html: (r) => airlineCell(data, r.dep.al) },
          { label: "Times", align: "r", value: (r) => r.n, html: (r) => fmt.int(r.n) },
          { label: "Planned", align: "r", value: (r) => r.plan, desc: false, html: (r) => minText(r.plan) },
          { label: "Really took", align: "r", value: (r) => r.ground, html: (r) => minText(r.ground), title: "Median time from landing to departure" },
          { label: "Left late", align: "r", value: (r) => r.late / r.n, html: (r) => `${r.late} of ${r.n}` },
          { label: "Typical delay", align: "r", value: (r) => r.mid, html: (r) => minText(r.mid) },
        ],
        tight,
        { sort: 4, desc: false, limit: 12, empty: "No turnaround under 2 hours was flown 3 times or more." },
      ),
      { note: `Turnarounds planned at under 2 hours that one aircraft flew at least 3 times.${fastest === null ? "" : ` Anything planned under ${fastest} minutes needs the plane to land early to leave on time.`}` },
    ),
  );

  // --- the fleet ---
  const fleet = [...groupBy(inWindow(data, filters, filters.window).filter((f) => f.reg), (f) => f.reg).entries()].map(([reg, list]) => ({
    reg,
    type: mode(list.map((f) => f.type)),
    airlines: [...groupBy(list, (f) => f.al).entries()].sort((a, b) => b[1].length - a[1].length).map(([c]) => c),
    days: new Set(list.map((f) => f.day)).size,
    cities: new Set(list.map((f) => f.ap)).size,
    ...summarize(list),
  }));
  main.append(
    panel(
      `The aircraft, ${period}`,
      table(
        [
          { label: "Aircraft", value: (r) => r.reg, desc: false, html: (r) => `<b>${h(r.reg)}</b>` },
          { label: "Type", cls: "wide", value: (r) => typeName(r.type), desc: false, html: (r) => h(typeName(r.type)) || fmt.min(null) },
          { label: "Flies for", value: (r) => data.airlineName(r.airlines[0]), desc: false, html: (r) => r.airlines.map((c) => h(data.airlineName(c))).join(", ") },
          { label: "Flights", align: "r", value: (r) => r.flights, html: (r) => fmt.int(r.flights) },
          { label: "Days seen", cls: "wide", align: "r", value: (r) => r.days, html: (r) => fmt.int(r.days) },
          { label: "Per day", align: "r", value: (r) => r.flights / r.days, html: (r) => fmt.num(r.flights / r.days, 1), title: "Flights at IKA on the days it was seen" },
          { label: "Cities", cls: "wide", align: "r", value: (r) => r.cities, html: (r) => fmt.int(r.cities) },
          { label: "How late", html: (r) => mixCell(r) },
          { label: "Typical delay", align: "r", value: (r) => r.d.median, html: (r) => minText(r.d.median) },
        ],
        fleet,
        { sort: 3, desc: true, limit: 12, empty: "No aircraft is known in this selection." },
      ),
      { note: "Flights at IKA only; what an aircraft does elsewhere is not seen. Its delays say more about its airline and routes than about the plane." },
    ),
  );
}

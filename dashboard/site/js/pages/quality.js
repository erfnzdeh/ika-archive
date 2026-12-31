import { SERIES, barChart } from "../charts.js";
import { groupBy } from "../data.js";
import { el, figures, fmt, h, panel, row, table } from "../ui.js";
import { pctText, tipLines } from "./common.js";

const EXPECTED = 144; // one reading every 10 minutes

// How complete the archive is, for the Data and Methods page.
export function qualityPanels(data) {
  const readings = data.summary.readings;
  const total = readings.reduce((t, d) => t + d.readings, 0);
  // The first and the last day are partial.
  const fullDays = readings.slice(1, -1);
  const got = fullDays.reduce((t, d) => t + Math.min(EXPECTED, d.readings), 0);
  const recent = readings.slice(-14);
  const recentGap = recent.reduce((m, d) => Math.max(m, d.max_gap || 0), 0);
  const done = data.flights.filter((f) => f.state === "done");
  const actual = done.filter((f) => f.basis === "actual").length;
  // The aircraft of a day are looked up the day after.
  const looked = data.flights.filter((f) => f.day < data.today - 1 && f.state === "done");
  const byDay = groupBy(data.flights.filter((f) => f.final && f.delay !== null), (f) => f.day);
  const gaps = readings.filter((d) => d.gaps).reverse();

  return [
    panel(
      "How complete the archive is",
      figures([
        { label: "Days archived", value: fmt.int(data.summary.archive.days), sub: `since ${h(data.summary.archive.first_day || "n/a")}` },
        { label: "Readings", value: fmt.int(total), sub: fullDays.length ? `${fmt.pct(got / (fullDays.length * EXPECTED), 0)} of one every 10 min` : "needs a full day" },
        { label: "Longest gap lately", value: recentGap ? fmt.dur(recentGap) : fmt.min(null), sub: `in the last ${recent.length} days` },
        { label: "Actual time known", value: fmt.pct(done.length ? actual / done.length : null, 0), sub: "of flights that landed or left" },
        { label: "Aircraft known", value: fmt.pct(looked.length ? looked.filter((f) => f.reg).length / looked.length : null, 0), sub: "of flights over a day old" },
      ]),
      { note: "Where the board gave no actual time, the delay comes from its last estimate. Flights that left it without any time are not counted in the delays." },
    ),
    row(
      panel(
        "Readings per day",
        barChart({
          categories: readings.map((d) => d.date.slice(5)),
          height: 220,
          yTitle: "Readings",
          refLines: [{ y: EXPECTED, label: `every 10 min: ${EXPECTED}` }],
          stacks: [{ name: "Readings", color: SERIES[0], values: readings.map((d) => d.readings) }],
          tip: (i) => {
            const day = byDay.get(data.today - (readings.length - 1 - i)) || [];
            return tipLines(readings[i].date, [
              ["Readings", fmt.int(readings[i].readings)],
              ["Longest gap", `${readings[i].max_gap ?? "n/a"} min`],
              ["First / last", `${readings[i].first || ""} / ${readings[i].last || ""}`],
              ["Completed flights", fmt.int(day.length)],
              ["with an actual time", pctText(day.length ? day.filter((f) => f.basis === "actual").length / day.length : null, 0)],
            ]);
          },
        }),
        { note: "Some readings start late or fail. That loses detail, a change between two readings, but rarely a whole flight." },
      ),
      panel(
        "Gaps over 15 minutes",
        table(
          [
            { label: "Date", value: (d) => d.date, html: (d) => h(d.date) },
            { label: "Longest", align: "r", value: (d) => d.max_gap, html: (d) => fmt.dur(d.max_gap) },
            { label: "Missed", align: "r", value: (d) => d.missed, html: (d) => fmt.int(d.missed), title: "10-minute readings that fell in the gaps, estimated" },
            { label: "From (length)", cls: "wrap", html: (d) => `<span class="small">${d.gap_list.slice(0, 5).map(([t, g]) => `${h(t)} (${fmt.dur(g)})`).join(", ")}${d.gap_list.length > 5 ? ", ..." : ""}</span>` },
          ],
          gaps,
          { limit: 8, empty: "None." },
        ),
      ),
    ),
    panel(
      "Words the board uses",
      el("div", { class: "row", style: "margin:0" }, vocab("Status", data.summary.vocabulary.dispatch_status), vocab("Remark", data.summary.vocabulary.remark)),
      { note: "The last status and remark of every archived flight. Cancelled and diverted flights are recognised by these words." },
    ),
  ];
}

function vocab(title, entries) {
  return table(
    [
      { label: title, html: (r) => h(r[1]) },
      { label: "Direction", html: (r) => (r[0] === "arrivals" ? "Arrivals" : "Departures") },
      { label: "Flights", align: "r", value: (r) => r[2], html: (r) => fmt.int(r[2]) },
    ],
    entries,
    { sort: 2, desc: true, limit: 8 },
  );
}

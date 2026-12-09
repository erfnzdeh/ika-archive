import { SERIES, barChart, legend, lineChart } from "../charts.js";
import { groupBy, isoDate, shortDate } from "../data.js";
import { el, figures, fmt, h, panel, row, table } from "../ui.js";
import { heading, pctText, tipLines } from "./common.js";
import { pickTicks } from "./overview.js";

const EXPECTED = 144; // one reading every 10 minutes

export default function quality(main, { data }) {
  main.append(
    heading(
      "Data quality",
      "How complete the archive is. The board is read by a scheduled GitHub Actions job every 10 minutes; GitHub sometimes starts these runs late or skips them, and ikac.ir sometimes fails to answer. Missed readings lose detail (a change between two readings is not seen) but not whole flights, unless a flight appeared and left between two readings.",
    ),
  );
  const readings = data.summary.readings;
  const total = readings.reduce((t, d) => t + d.readings, 0);
  const fullDays = readings.slice(1, -1);
  const expected = fullDays.length * EXPECTED;
  const got = fullDays.reduce((t, d) => t + d.readings, 0);
  const worstGap = readings.reduce((m, d) => Math.max(m, d.max_gap || 0), 0);
  const persian = readings.reduce((t, d) => t + d.persian, 0);
  const unresolved = data.flights.filter((f) => f.state === "unresolved").length;
  const completedNoTime = data.flights.filter((f) => f.state === "done" && f.delay === null).length;
  const doneAll = data.flights.filter((f) => f.state === "done").length;

  main.append(
    panel(
      "Archive health",
      figures([
        { label: "Days archived", value: fmt.int(data.summary.archive.days), sub: `since ${h(data.summary.archive.first_day || "n/a")}` },
        { label: "Readings", value: fmt.int(total), sub: `${readings.length} days with readings` },
        { label: "Coverage", value: expected ? fmt.pct(got / expected) : fmt.min(null), sub: expected ? "of expected readings on full days" : "needs a full day" },
        { label: "Longest gap", value: worstGap ? fmt.dur(worstGap) : fmt.min(null), sub: "between two readings" },
        { label: "Persian board read", value: total ? fmt.pct(persian / total) : fmt.min(null), sub: "of readings" },
        { label: "Done, no time", value: fmt.int(completedNoTime), sub: `of ${fmt.int(doneAll)} done flights (90 days)`, title: "Flights that left the board with neither an actual nor an estimated time and a status other than on time" },
        { label: "Unresolved", value: fmt.int(unresolved), sub: "never marked as gone", title: "Flights from earlier days that the archive never saw leave the board" },
      ]),
      { note: "Coverage leaves out the first and the last day, which are partial." },
    ),
  );

  if (readings.length) {
    const days = readings.map((d) => d.date);
    const x = days.map((_, i) => i);
    main.append(
      row(
        panel(
          "Readings per day",
          barChart({
            categories: days.map((d) => d.slice(5)),
            height: 220,
            yTitle: "Readings",
            refLines: [{ y: EXPECTED, label: `expected ${EXPECTED}` }],
            stacks: [
              { name: "With Persian board", color: SERIES[0], values: readings.map((d) => d.persian) },
              { name: "English only", color: SERIES[1], values: readings.map((d) => d.readings - d.persian) },
            ],
            tip: (i) =>
              tipLines(readings[i].date, [
                ["Readings", fmt.int(readings[i].readings)],
                ["With Persian board", fmt.int(readings[i].persian)],
                ["Missed (estimated)", fmt.int(readings[i].missed)],
                ["Longest gap", `${readings[i].max_gap ?? "n/a"} min`],
                ["First / last", `${readings[i].first || ""} / ${readings[i].last || ""}`],
              ]),
          }),
          { note: "Blue: both boards read. Orange: only the English board answered, so Persian names were kept from before." },
        ),
        panel(
          "Longest gap between readings, per day",
          lineChart({
            x,
            xTicks: pickTicks(x, 8),
            xFormat: (i) => days[i]?.slice(5) ?? "",
            height: 100,
            yTitle: "Minutes",
            refLines: [{ y: 10, label: "normal: 10" }],
            series: [{ name: "Longest gap", values: readings.map((d) => d.max_gap), color: SERIES[0], dots: true }],
            tip: (i) => tipLines(readings[i].date, [["Longest gap", `${readings[i].max_gap ?? "n/a"} min`], ["Gaps over 15 min", fmt.int(readings[i].gaps)]]),
          }),
          { note: "Most flights on the board at once, per day: " + (readings.length ? `${Math.min(...readings.map((d) => d.board_max))} to ${Math.max(...readings.map((d) => d.board_max))}` : "n/a") + "." },
        ),
      ),
    );
  }

  // --- delay basis per day ---
  const byDay = groupBy(
    data.flights.filter((f) => f.final && f.delay !== null),
    (f) => f.day,
  );
  const dayList = [...byDay.keys()].sort((a, b) => a - b);
  const bases = ["actual", "estimated", "status"];
  const names = { actual: "Actual time", estimated: "Last estimate", status: "Status only (on time)" };
  const shares = bases.map((b) => dayList.map((d) => byDay.get(d).filter((f) => f.basis === b).length));
  main.append(
    row(
      panel(
        "How each completed flight's delay was measured",
        [
          legend(bases.map((b, i) => ({ name: names[b], color: SERIES[i] }))),
          barChart({
            categories: dayList.map((d) => shortDate(data, d)),
            height: 220,
            yTitle: "Completed flights",
            stacks: bases.map((b, i) => ({ name: names[b], color: SERIES[i], values: shares[i] })),
            tip: (i) => {
              const total = byDay.get(dayList[i]).length;
              return tipLines(isoDate(data, dayList[i]), bases.map((b, k) => [names[b], `${shares[k][i]} (${pctText(shares[k][i] / total)})`]));
            },
          }),
        ],
        { note: "The board often drops departures without an actual time, so their delay comes from the last estimate. Choose <i>Actual times only</i> in the filter bar to use only flights with an actual time." },
      ),
      panel(
        "Basis by direction (90 days)",
        table(
          [
            { label: "Direction", html: (r) => r.dir },
            ...bases.map((b) => ({ label: names[b], align: "r", html: (r) => `${fmt.int(r[b])} <span class="muted small">(${pctText(r.total ? r[b] / r.total : null)})</span>` })),
            { label: "Total", align: "r", html: (r) => fmt.int(r.total) },
          ],
          ["arr", "dep"].map((dir) => {
            const list = data.flights.filter((f) => f.dir === dir && f.final && f.delay !== null);
            return { dir: dir === "arr" ? "Arrivals" : "Departures", total: list.length, ...Object.fromEntries(bases.map((b) => [b, list.filter((f) => f.basis === b).length])) };
          }),
        ),
      ),
    ),
  );

  // --- gaps and vocabulary ---
  const recent = [...readings].reverse().slice(0, 14);
  main.append(
    row(
      panel(
        "Readings by day",
        table(
          [
            { label: "Date", value: (d) => d.date, html: (d) => h(d.date) },
            { label: "Readings", align: "r", value: (d) => d.readings, html: (d) => fmt.int(d.readings) },
            { label: "First", align: "r", html: (d) => h(d.first || "") },
            { label: "Last", align: "r", html: (d) => h(d.last || "") },
            { label: "Gaps > 15 min", align: "r", value: (d) => d.gaps, html: (d) => fmt.int(d.gaps) },
            { label: "Missed", align: "r", value: (d) => d.missed, html: (d) => fmt.int(d.missed) },
            { label: "Longest", align: "r", value: (d) => d.max_gap, html: (d) => (d.max_gap === null ? "-" : `${d.max_gap} min`) },
            { label: "Gaps (start, minutes)", html: (d) => `<span class="small">${d.gap_list.slice(0, 8).map(([t, g]) => `${h(t)} (${g})`).join(", ")}${d.gap_list.length > 8 ? ", ..." : ""}</span>` },
          ],
          recent,
          { empty: "No readings logged yet." },
        ),
        { note: "The last 14 days. <i>Missed</i> estimates how many 10-minute readings fell in the gaps." },
      ),
      panel(
        "Status and remark values seen",
        el(
          "div",
          {},
          vocab("Dispatch status", data.summary.vocabulary.dispatch_status),
          el("div", { style: "height:8px" }),
          vocab("Remark", data.summary.vocabulary.remark),
        ),
        { note: "The last value of every archived flight. Cancelled and diverted flights are recognised by these words." },
      ),
    ),
  );
}

function vocab(title, entries) {
  return table(
    [
      { label: title, html: (r) => h(r[1]) },
      { label: "Direction", html: (r) => (r[0] === "arrivals" ? "Arrivals" : "Departures") },
      { label: "Flights", align: "r", value: (r) => r[2], html: (r) => fmt.int(r[2]) },
    ],
    entries,
    { sort: 2, desc: true, limit: 12 },
  );
}

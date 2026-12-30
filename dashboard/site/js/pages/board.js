import { BANDS, SERIES, dotPlot, histogramChart, legend, shareRows } from "../charts.js";
import { clock, completed, groupBy, inWindow, isoDate } from "../data.js";
import { model } from "../model.js";
import { median, quantile, wilson } from "../stats.js";
import { figures, fmt, panel, row, table } from "../ui.js";
import { MIN_N, airlineCell, bandParts, bandTip, chip, flightLink, heading, minText, pctText, periodText, routeText, tipLines } from "./common.js";

const LEADS = [
  [360, "6 h before"],
  [180, "3 h before"],
  [60, "1 h before"],
  [0, "At its time"],
];

export default function board(main, { data, filters }) {
  const done = completed(inWindow(data, filters, filters.window));
  const period = periodText(data, filters.window);
  main.append(
    heading(
      "Can you trust the board?",
      "The archive keeps what the airport's board said at every reading, so it can be held to it. This page compares what it showed before each flight with what then happened.",
    ),
  );
  // Only flights that were on the board at that moment, and had not landed or left.
  const said = (lead) => done.filter((f) => f.said[lead] !== null);
  const fine = (lead) => said(lead).filter((f) => f.said[lead] < 15);
  const flagged = (lead) => said(lead).filter((f) => f.said[lead] >= 15);
  const rate = (list, test) => (list.length ? list.filter(test).length / list.length : null);
  const isLate = (f) => f.delay >= 15;
  const veryLate = said(60).filter((f) => f.delay >= 60);
  const off = flagged(60).map((f) => f.delay - f.said[60]);

  main.append(
    panel(
      `One hour before, ${period}`,
      figures([
        { label: "Shown as on time", value: fmt.int(fine(60).length), sub: `of ${fmt.int(said(60).length)} flights` },
        { label: "Were late after all", value: fmt.pct(rate(fine(60), isLate), 0), sub: "of those, 15 minutes or more" },
        { label: "Shown as late", value: fmt.int(flagged(60).length) },
        { label: "Were late indeed", value: fmt.pct(rate(flagged(60), isLate), 0), sub: "of those" },
        { label: "Long delays announced", value: fmt.pct(rate(veryLate, (f) => f.said[60] >= 15), 0), sub: `of ${veryLate.length} flights 1 h+ late` },
        { label: "New time was off by", value: minText(median(off.map(Math.abs))), sub: "median, when a delay was shown" },
      ]),
      { note: inShort(rate(fine(60), isLate), rate(flagged(60), isLate), fine(60).length, flagged(60).length) },
    ),
  );

  const outcome = (pick) =>
    LEADS.map(([lead, label]) => {
      const list = pick(lead);
      return { label, parts: bandParts(list), tip: bandTip(label, list, [["Median delay", minText(median(list.map((f) => f.delay)))]]) };
    });
  const dirs = filters.dir === "all" ? ["dep", "arr"] : [filters.dir];
  const name = { dep: "Departures", arr: "Arrivals" };
  main.append(
    row(
      panel(
        "The board said \u201cOn Time\u201d. What happened?",
        [legend(BANDS), shareRows({ rows: dirs.flatMap((dir) => [{ heading: name[dir] }, ...outcome((lead) => fine(lead).filter((f) => f.dir === dir))]) })],
        { note: "Flights shown as on time so long before their scheduled time, by how late they turned out. Green should fill the bar. A plane that lands early drops out of the later rows, which is why arrivals still shown as on time at their own time do so badly." },
      ),
      panel(
        "The board said it was late. What happened?",
        [legend(BANDS), shareRows({ rows: dirs.flatMap((dir) => [{ heading: name[dir] }, ...outcome((lead) => flagged(lead).filter((f) => f.dir === dir))]) })],
        { note: "Flights already shown as 15 minutes late or more. Green here is a false alarm." },
      ),
    ),
  );

  const warned = LEADS.map(([lead, label]) => {
    const list = said(lead).filter((f) => f.delay >= 60);
    const k = list.filter((f) => f.said[lead] >= 15).length;
    const ci = list.length ? wilson(k, list.length) : { lo: null, hi: null };
    return { label, value: list.length ? (100 * k) / list.length : null, lo: 100 * ci.lo, hi: 100 * ci.hi, note: list.length ? `${Math.round((100 * k) / list.length)}%` : "", tip: tipLines(label, [["Flights that ended 1 h+ late", fmt.int(list.length)], ["Already shown as late", fmt.int(k)]]) };
  }).filter((r) => r.value !== null);
  main.append(
    row(
      panel("How early long delays are announced", dotPlot({ rows: warned, rowHeight: 34, clip: [0, 100], refLines: [{ x: 0 }, { x: 100 }], xFormat: (v) => `${v}%`, xTitle: "Share already shown as late" }), {
        note: "Of the flights that ended an hour or more late, how many the board already showed as late. Lines: 95% intervals.",
      }),
      panel(
        "When it gives a new time, is that right?",
        histogramChart({
          values: off,
          min: -60,
          max: 180,
          step: 15,
          tickStep: 30,
          height: 200,
          color: () => SERIES[0],
          marks: off.length ? [{ x: 0, label: "as announced" }] : [],
          xTitle: "Minutes later than announced",
          yTitle: "Flights",
          tip: (lo, hi, n) => tipLines(lo === null ? `Over ${-hi} min earlier` : hi === null ? `${lo} min later or more` : `${lo} to ${hi} min`, [["Flights", fmt.int(n)], ["Share", pctText(n / off.length)]]),
        }),
        { note: off.length ? `${off.length} flights shown as late an hour before. 8 in 10 ended between ${Math.round(quantile(off, 0.1))} and ${Math.round(quantile(off, 0.9))} minutes from the time given${median(off) >= 5 ? `, and half slipped another ${Math.round(median(off))} minutes or more` : ""}.` : null },
      ),
    ),
  );

  // --- by airline ---
  const rows = [...groupBy(said(60), (f) => f.al).entries()].map(([code, list]) => {
    const onTime = list.filter((f) => f.said[60] < 15);
    const long = list.filter((f) => f.delay >= 60);
    return { code, n: list.length, fine: onTime, wrong: rate(onTime, isLate), bad: rate(onTime, (f) => f.delay >= 60), long, warned: rate(long, (f) => f.said[60] >= 15) };
  });
  const few = (n) => (n < MIN_N ? ` <span class="muted small">(n=${n})</span>` : "");
  main.append(
    panel(
      `Airline by airline, one hour before, ${period}`,
      table(
        [
          { label: "Airline", value: (r) => data.airlineName(r.code), desc: false, html: (r) => airlineCell(data, r.code) },
          { label: "Flights", align: "r", value: (r) => r.n, html: (r) => fmt.int(r.n) },
          { label: "Shown on time", cls: "wide", align: "r", value: (r) => r.fine.length, html: (r) => fmt.int(r.fine.length) },
          { label: "of those, late", align: "r", value: (r) => r.wrong, html: (r) => fmt.pct(r.wrong, 0) + few(r.fine.length) },
          { label: "of those, 1 h+ late", align: "r", value: (r) => r.bad, html: (r) => fmt.pct(r.bad, 0) + few(r.fine.length) },
          { label: "Flights 1 h+ late", cls: "wide", align: "r", value: (r) => r.long.length, html: (r) => fmt.int(r.long.length) },
          { label: "of those, announced", align: "r", value: (r) => r.warned, html: (r) => (r.long.length ? fmt.pct(r.warned, 0) + few(r.long.length) : fmt.min(null)) },
        ],
        rows,
        { sort: 1, desc: true },
      ),
      { note: "Airlines tell the airport about their delays, and some do it earlier than others. <i>Announced</i>: shown as late an hour before the scheduled time." },
    ),
  );

  // --- could it be better? ---
  const chosen = new Set(done);
  const test = model(data).backtest(60).filter((r) => chosen.has(r.f));
  const line = (label, list) => ({ label, list });
  const lines = [line("Returns", test.filter((r) => r.source === "leg")), line("Other flights", test.filter((r) => r.source === "record")), line("All", test)].filter((r) => r.list.length);
  const surprises = fine(60).filter((f) => f.delay >= 60);
  main.append(
    row(
      panel(
        "Could it know better?",
        table(
          [
            { label: "1 h before", html: (r) => r.label },
            { label: "Flights", align: "r", html: (r) => fmt.int(r.list.length) },
            { label: "Board off by", align: "r", html: (r) => minText(median(r.list.map((x) => x.board))) },
            { label: "Likely off by", align: "r", html: (r) => `<b>${minText(median(r.list.map((x) => x.ours)))}</b>` },
            { label: "Board &le;15 off", align: "r", html: (r) => pctText(rate(r.list, (x) => x.board <= 15), 0) },
            { label: "Likely &le;15 off", align: "r", html: (r) => `<b>${pctText(rate(r.list, (x) => x.ours <= 15), 0)}</b>` },
          ],
          lines,
        ),
        { note: "How far off the board and the <i>Likely</i> time of the <a href=\"#live\">Live Board</a> were, in the median and as the share of flights within 15 minutes, using only what was known an hour before. A return is worked out from when its outbound flight left, any other flight from its own median delay. Flights the board had already declared late are left out, unless the way out said otherwise." },
      ),
      panel(
        "Biggest surprises",
        table(
          [
            { label: "Date", value: (f) => f.sched, html: (f) => isoDate(data, f.day) },
            { label: "Flight", html: (f) => flightLink(f) },
            { label: "Route", html: routeText },
            { label: "Sched.", align: "r", html: (f) => clock(f.sched) },
            { label: "Delay", align: "r", value: (f) => f.delay, html: (f) => chip(f) },
          ],
          surprises,
          { sort: 4, desc: true, limit: 8, empty: "None in this selection." },
        ),
        { note: "Still shown as on time an hour before." },
      ),
    ),
  );
}

function inShort(wrong, right, fine, flagged) {
  if (fine < 30 || flagged < 10) return "Too few flights in this selection for a verdict.";
  const late = right >= 0.8 ? "When it says a flight is late, believe it" : "Even when it says a flight is late, it is often wrong";
  const fineText = wrong >= 0.4 ? "when it says a flight is on time, do not count on it" : "when it says a flight is on time, it usually is";
  return `<b>In short:</b> ${late}; ${fineText}.`;
}

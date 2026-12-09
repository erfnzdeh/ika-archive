import { SERIES, barChart, legend, scatter } from "../charts.js";
import { clock, groupBy, inWindow, isoDate, windowLabel } from "../data.js";
import { histogram, median, quantile } from "../stats.js";
import { el, figures, fmt, h, panel, row, table } from "../ui.js";
import { MIN_N, airlineCell, chip, coverageNotice, flightLink, heading, minText, pctText, tipLines } from "./common.js";

export default function board(main, { data, filters }) {
  const w = filters.window;
  main.append(
    heading(
      "Announcements",
      "How the board announces delays: how much warning passengers get, how often the estimate changes, and how far the final delay ends up from the first one shown. Everything here is rebuilt from the history the archive records at every reading.",
    ),
  );
  const notice = coverageNotice(data, w);
  if (notice) main.append(notice);

  const flights = inWindow(data, filters, w);
  const done = flights.filter((f) => f.final && f.delay !== null);
  const delayed = done.filter((f) => f.delay >= 15);
  const flipped = delayed.filter((f) => f.flipped);
  const notices = delayed.map((f) => f.notice).filter((v) => v !== null);
  const lateNotice = notices.filter((v) => v < 60);
  const afterSched = notices.filter((v) => v < 0);
  const creep = delayed.filter((f) => f.firstDelay !== null).map((f) => f.delay - f.firstDelay);
  const errors = done.map((f) => f.estErr).filter((v) => v !== null);
  const absErr = errors.map(Math.abs);

  main.append(
    panel(
      `${windowLabel(w)}: in figures`,
      figures([
        { label: "Delayed flights", value: fmt.int(delayed.length), sub: `of ${fmt.int(done.length)} completed (${pctText(done.length ? delayed.length / done.length : null)})` },
        { label: "First shown on time", value: fmt.pct(delayed.length ? flipped.length / delayed.length : null, 0), sub: "of delayed flights", title: "Delayed flights that the board first showed as on time" },
        { label: "Median notice", value: fmt.dur(median(notices)), sub: "before scheduled time" },
        { label: "Under 1 h notice", value: fmt.pct(notices.length ? lateNotice.length / notices.length : null, 0), sub: `after sched.: ${pctText(notices.length ? afterSched.length / notices.length : null)}` },
        { label: "Revisions", value: fmt.num(delayed.length ? delayed.reduce((t, f) => t + f.revs, 0) / delayed.length : null, 2), sub: "estimate changes per delayed flight" },
        { label: "Median creep", value: fmt.dur(median(creep)), sub: "final minus first shown delay" },
        { label: "Estimate error", value: fmt.dur(median(absErr)), sub: `median absolute, n=${errors.length}`, title: "Actual time minus the last estimate shown before it, for flights with both" },
      ]),
      {
        note: "<b>Notice</b>: time between the first reading that showed a delay (an estimate 15+ minutes late, or the status Delayed) and the scheduled time. Negative notice means the delay first showed after the flight should already have left or landed. Readings are 10 minutes apart, so all of these are accurate to about 10 minutes.",
      },
    ),
  );

  // --- notice and revisions ---
  const noticeEdges = [-Infinity, -60, 0, 30, 60, 120, 240, 480, 720, Infinity];
  const noticeLabels = ["1 h+ after", "0-1 h after", "< 30 min", "30-60 min", "1-2 h", "2-4 h", "4-8 h", "8-12 h", "12 h +"];
  const noticeCounts = histogram(notices, noticeEdges);
  const noticeChart = barChart({
    categories: noticeLabels,
    height: 230,
    yTitle: "Delayed flights",
    labelWidth: 56,
    stacks: [{ name: "Delayed flights", color: SERIES[0], values: noticeCounts }],
    tip: (i) => tipLines(`Notice: ${noticeLabels[i]}`, [["Flights", fmt.int(noticeCounts[i])], ["Share", pctText(notices.length ? noticeCounts[i] / notices.length : null)]]),
  });
  const revCats = ["0", "1", "2", "3", "4", "5+"];
  const revCount = (list) => revCats.map((_, i) => list.filter((f) => (i === 5 ? f.revs >= 5 : f.revs === i)).length);
  const onTimeDone = done.filter((f) => f.delay < 15);
  const revDelayed = revCount(delayed);
  const revOnTime = revCount(onTimeDone);
  const revChart = barChart({
    categories: revCats,
    height: 230,
    yTitle: "Flights",
    stacks: [
      { name: "Delayed flights", color: SERIES[1], values: revDelayed },
      { name: "On-time flights", color: SERIES[0], values: revOnTime },
    ],
    tip: (i) =>
      tipLines(`${revCats[i]} revision${revCats[i] === "1" ? "" : "s"}`, [
        ["Delayed flights", fmt.int(revDelayed[i])],
        ["On-time flights", fmt.int(revOnTime[i])],
      ]),
  });
  main.append(
    row(
      panel("How much warning passengers got", noticeChart, { note: "Delayed flights by how long before their scheduled time the delay first appeared." }),
      panel("How often the estimate changed", [legend([{ name: "Delayed flights", color: SERIES[1] }, { name: "On-time flights", color: SERIES[0] }]), revChart], {
        note: "Number of times the board changed a flight's estimated time while showing it.",
      }),
    ),
  );

  // --- creep ---
  const creepPoints = delayed
    .filter((f) => f.firstDelay !== null)
    .map((f) => ({
      x: f.firstDelay,
      y: f.delay,
      color: f.flipped ? SERIES[1] : SERIES[0],
      tip: tipLines(`${f.fn} on ${isoDate(data, f.day)}`, [
        ["Scheduled", clock(f.sched)],
        ["First shown", minText(f.firstDelay)],
        ["Final", minText(f.delay)],
        ["Largest shown", minText(f.maxDelay)],
        ["Revisions", fmt.int(f.revs)],
      ]),
    }));
  const creepChart = scatter({ points: creepPoints, diagonal: true, clip: [-30, 600], height: 300, xTitle: "Delay first shown (min)", yTitle: "Final delay (min)" });

  const errEdges = [-Infinity, -60, -30, -15, -5, 5, 15, 30, 60, Infinity];
  const errLabels = ["< -60", "-60 to -30", "-30 to -15", "-15 to -5", "within 5", "5 to 15", "15 to 30", "30 to 60", "> 60"];
  const errCounts = histogram(errors, errEdges);
  const errChart = barChart({
    categories: errLabels,
    height: 300,
    yTitle: "Flights",
    labelWidth: 58,
    stacks: [{ name: "Flights", color: SERIES[0], values: errCounts }],
    tip: (i) => tipLines(`Actual minus estimate: ${errLabels[i]} min`, [["Flights", fmt.int(errCounts[i])], ["Share", pctText(errors.length ? errCounts[i] / errors.length : null)]]),
  });
  main.append(
    row(
      panel("First shown vs final delay", [legend([{ name: "First shown on time", color: SERIES[1] }, { name: "First shown already late", color: SERIES[0] }]), creepChart], {
        note: "Each point is a delayed flight. Points above the dashed diagonal ended later than first announced: the delay crept up.",
      }),
      panel("Accuracy of the last estimate", errChart, {
        note: `Actual time minus the last estimate shown before the actual time appeared, for ${fmt.int(errors.length)} flights. Positive: later than the estimate. Middle 80%: ${errors.length ? `${Math.round(quantile(errors, 0.1))} to ${Math.round(quantile(errors, 0.9))} min` : "n/a"}.`,
      }),
    ),
  );

  // --- by airline ---
  const byAirline = groupBy(done, (f) => f.al);
  const rows = [...byAirline.entries()].map(([code, list]) => {
    const late = list.filter((f) => f.delay >= 15);
    const n = late.map((f) => f.notice).filter((v) => v !== null);
    const c = late.filter((f) => f.firstDelay !== null).map((f) => f.delay - f.firstDelay);
    const e = list.map((f) => f.estErr).filter((v) => v !== null).map(Math.abs);
    return {
      code,
      done: list.length,
      delayed: late.length,
      flipped: late.length ? late.filter((f) => f.flipped).length / late.length : null,
      notice: median(n),
      shortNotice: n.length ? n.filter((v) => v < 60).length / n.length : null,
      revs: late.length ? late.reduce((t, f) => t + f.revs, 0) / late.length : null,
      creep: median(c),
      under: c.length ? c.filter((v) => v >= 30).length / c.length : null,
      err: median(e),
    };
  });
  main.append(
    panel(
      `Announcement record by airline, ${windowLabel(w).toLowerCase()}`,
      table(
        [
          { label: "Airline", value: (r) => data.airlineName(r.code), desc: false, html: (r) => airlineCell(data, r.code) },
          { label: "Done", align: "r", value: (r) => r.done, html: (r) => fmt.int(r.done) },
          { label: "Delayed", align: "r", value: (r) => r.delayed, html: (r) => fmt.int(r.delayed) },
          { label: "First shown on time", align: "r", value: (r) => r.flipped, html: (r) => fmt.pct(r.flipped, 0) },
          { label: "Median notice", align: "r", value: (r) => r.notice, html: (r) => fmt.dur(r.notice) },
          { label: "Under 1 h notice", align: "r", value: (r) => r.shortNotice, html: (r) => fmt.pct(r.shortNotice, 0) },
          { label: "Revisions", align: "r", value: (r) => r.revs, html: (r) => fmt.num(r.revs, 2), title: "Estimate changes per delayed flight" },
          { label: "Median creep", align: "r", value: (r) => r.creep, html: (r) => fmt.dur(r.creep), title: "Final delay minus the delay first shown, for delayed flights" },
          { label: "Crept 30+ min", align: "r", value: (r) => r.under, html: (r) => fmt.pct(r.under, 0), title: "Delayed flights that ended at least 30 minutes later than first shown" },
          { label: "Estimate error", align: "r", value: (r) => r.err, html: (r) => fmt.dur(r.err), title: "Median absolute difference between actual time and last estimate" },
        ],
        rows,
        { sort: 2, desc: true },
      ),
      { note: "Only delayed flights (15+ minutes) count for notice, revisions and creep." },
    ),
  );

  // --- board presence ---
  const lead = flights.filter((f) => f.seen !== null).map((f) => (f.sched - f.seen) / 60);
  const leadEdges = [-Infinity, 0, 2, 4, 6, 8, 10, 12, 16, 20, 24, Infinity];
  const leadLabels = ["after", "0-2 h", "2-4 h", "4-6 h", "6-8 h", "8-10 h", "10-12 h", "12-16 h", "16-20 h", "20-24 h", "24 h +"];
  const leadCounts = histogram(lead, leadEdges);
  const leaveLag = (dir) =>
    flights
      .filter((f) => f.dir === dir && f.gone !== null && f.delay !== null && f.state === "done")
      .map((f) => f.gone - (f.sched + f.delay));
  const lagEdges = [-Infinity, -30, 0, 10, 20, 30, 45, 60, 90, 120, Infinity];
  const lagLabels = ["30+ before", "0-30 before", "0-10 after", "10-20", "20-30", "30-45", "45-60", "60-90", "90-120", "2 h +"];
  const lagArr = histogram(leaveLag("arr"), lagEdges);
  const lagDep = histogram(leaveLag("dep"), lagEdges);
  main.append(
    row(
      panel(
        "When flights first appear on the board",
        barChart({
          categories: leadLabels,
          height: 220,
          yTitle: "Flights",
          labelWidth: 50,
          stacks: [{ name: "Flights", color: SERIES[0], values: leadCounts }],
          tip: (i) => tipLines(`First seen ${leadLabels[i]} before scheduled time`, [["Flights", fmt.int(leadCounts[i])]]),
        }),
        { note: `Hours between the first reading that showed a flight and its scheduled time. Median ${lead.length ? `${median(lead).toFixed(1)} h` : "n/a"}. Flights first seen when the archive started are included and pull this down.` },
      ),
      panel(
        "When flights leave the board",
        [
          legend([
            { name: "Arrivals", color: SERIES[0] },
            { name: "Departures", color: SERIES[1] },
          ]),
          barChart({
            categories: lagLabels,
            height: 220,
            yTitle: "Flights",
            labelWidth: 56,
            stacks: [
              { name: "Arrivals", color: SERIES[0], values: lagArr },
              { name: "Departures", color: SERIES[1], values: lagDep },
            ],
            tip: (i) => tipLines(`Left the board ${lagLabels[i]} the final time`, [["Arrivals", fmt.int(lagArr[i])], ["Departures", fmt.int(lagDep[i])]]),
          }),
        ],
        { note: "Minutes between a flight's final time (actual or last estimate) and the first reading that no longer showed it. Arrivals stay while passengers collect baggage." },
      ),
    ),
  );

  // --- the biggest under-announcements ---
  const crept = delayed.filter((f) => f.firstDelay !== null).sort((a, b) => b.delay - b.firstDelay - (a.delay - a.firstDelay));
  main.append(
    panel(
      "Largest gap between first announcement and final delay",
      table(
        [
          { label: "Date", value: (f) => f.sched, html: (f) => isoDate(data, f.day) },
          { label: "Flight", html: (f) => flightLink(f) },
          { label: "Airline", html: (f) => airlineCell(data, f.al) },
          { label: "Route", html: (f) => `${f.dir === "arr" ? "from" : "to"} ${h(f.ap)}` },
          { label: "Sched.", align: "r", html: (f) => clock(f.sched) },
          { label: "First shown", align: "r", value: (f) => f.firstDelay, html: (f) => fmt.dur(f.firstDelay) },
          { label: "Final", align: "r", value: (f) => f.delay, html: (f) => chip(f) },
          { label: "Crept by", align: "r", value: (f) => f.delay - f.firstDelay, html: (f) => fmt.dur(f.delay - f.firstDelay) },
          { label: "Revisions", align: "r", value: (f) => f.revs, html: (f) => fmt.int(f.revs) },
          { label: "Notice", align: "r", value: (f) => f.notice, html: (f) => fmt.dur(f.notice) },
        ],
        crept,
        { limit: 12 },
      ),
    ),
  );
}

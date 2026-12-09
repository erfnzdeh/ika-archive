import { BANDS, CANCELLED_COLOR, bandOf, barChart, legend } from "../charts.js";
import { clock, minutesOf, stamp } from "../data.js";
import { el, figures, fmt, h, panel, row, selectControl, table } from "../ui.js";
import { airlineCell, delayChip, heading, tipLines } from "./common.js";

export default function live(main, ctx) {
  const { data, params } = ctx;
  main.append(
    heading(
      "Live board",
      `The board as of the last reading at <b>${h(stamp(data, data.now))}</b>, plus flights that left it in the last 3 hours. The page does not refresh itself; reload it for newer data (the archive updates about every 10 minutes). Click a flight to see every change the board made to it.`,
    ),
  );
  const dirFilter = params.ldir || "all";
  const showGone = params.gone !== "0";
  const all = data.live.flights.map((f) => ({ ...f, schedMin: minutesOf(data, f.scheduled) }));
  const shown = all.filter((f) => (dirFilter === "all" || f.dir === dirFilter) && (showGone || !f.gone));
  const onBoard = all.filter((f) => !f.gone);
  const expected = (list) => list.filter((f) => f.delay !== null && f.delay >= 15 && f.state !== "cancelled");

  const counts = BANDS.map((band) => onBoard.filter((f) => f.delay !== null && f.state !== "cancelled" && band.test(f.delay)).length);
  const cancelledNow = onBoard.filter((f) => f.state === "cancelled").length;
  const avg = (list) => {
    const v = list.filter((f) => f.delay !== null && f.state !== "cancelled").map((f) => f.delay);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  main.append(
    row(
      panel(
        "On the board now",
        figures([
          { label: "Arrivals", value: fmt.int(onBoard.filter((f) => f.dir === "arrivals").length), sub: `${expected(onBoard.filter((f) => f.dir === "arrivals")).length} expected 15+ min late` },
          { label: "Departures", value: fmt.int(onBoard.filter((f) => f.dir === "departures").length), sub: `${expected(onBoard.filter((f) => f.dir === "departures")).length} expected 15+ min late` },
          { label: "Average expected delay", value: fmt.dur(avg(onBoard)), sub: "of flights with a time" },
          { label: "Cancelled", value: fmt.int(cancelledNow) },
          { label: "Left in last 3 h", value: fmt.int(all.filter((f) => f.gone).length) },
        ]),
      ),
      panel(
        "Expected delay of flights on the board",
        [
          barChart({
            categories: ["On time", "15-59 min", "1-3 h", "3 h +", "Cancelled"],
            height: 150,
            labelWidth: 90,
            // One stack per band, each with a value only in its own column, so every bar wears its band colour.
            stacks: [...BANDS.map((b) => b.color), CANCELLED_COLOR].map((color, k, all) => ({
              name: k < BANDS.length ? BANDS[k].name : "Cancelled",
              color,
              values: all.map((_, j) => (j === k ? [...counts, cancelledNow][k] : 0)),
            })),
            tip: (i) => tipLines(i < BANDS.length ? BANDS[i].name : "Cancelled", [["Flights", fmt.int(i < BANDS.length ? counts[i] : cancelledNow)]]),
          }),
        ],
        { note: "Expected delays may still change. Flights without any time or status are not counted." },
      ),
    ),
  );

  const tools = el(
    "span",
    { class: "panel-tools" },
    selectControl("Show:", [["all", "Arrivals and departures"], ["arrivals", "Arrivals"], ["departures", "Departures"]], dirFilter, (v) => ctx.setParams({ ldir: v })),
    selectControl("Recently left:", [["1", "Include"], ["0", "Hide"]], showGone ? "1" : "0", (v) => ctx.setParams({ gone: v })),
  );

  for (const dir of ["arrivals", "departures"]) {
    if (dirFilter !== "all" && dirFilter !== dir) continue;
    const list = shown.filter((f) => f.dir === dir);
    const arrival = dir === "arrivals";
    const columns = [
      { label: "Sched.", value: (f) => f.schedMin, html: (f) => `${clock(f.schedMin)}${dayMark(data, f.schedMin)}` },
      { label: "Flight", value: (f) => f.flight_number, desc: false, html: (f) => `<a href="#flights?fn=${encodeURIComponent(f.flight_number || "")}" onclick="event.stopPropagation()"><b>${h(f.flight_number)}</b></a> <span class="muted small">${h(f.iata_code || "")}</span>` },
      { label: "Airline", value: (f) => data.airlineName(f.airline), desc: false, html: (f) => airlineCell(data, f.airline) },
      { label: arrival ? "From" : "To", value: (f) => f.airport, desc: false, html: (f) => `${h(f.airport || "")}${f.airport_two ? ` / ${h(f.airport_two)}` : ""}` },
      { label: "Term.", html: (f) => h(f.terminal || "") },
      { label: "Estimated", align: "r", html: (f) => timeCell(data, f.estimated) },
      { label: "Actual", align: "r", html: (f) => timeCell(data, f.actual) },
      {
        label: "Delay",
        align: "r",
        value: (f) => f.delay,
        html: (f) =>
          f.state === "cancelled"
            ? `<span class="chip cancelled">CNL</span>`
            : f.delay === null
              ? `<span class="muted">-</span>`
              : f.basis === "actual" || f.gone
                ? delayChip(f.delay)
                : `<span class="chip pending" title="Expected">${fmt.dur(f.delay)}</span>`,
      },
      { label: "Status", html: (f) => `${h(f.status || "")}` },
      { label: "Remark", html: (f) => `${h(f.remark || "")}` },
      arrival
        ? { label: "Belt", html: (f) => h(f.belt || "") }
        : { label: "Gate / counters", html: (f) => `${h(f.gate || "")}${f.check_in ? ` <span class="muted small">${h(f.check_in)}</span>` : ""}` },
      { label: "Changes", align: "r", value: (f) => f.timeline.length - 1, html: (f) => fmt.int(f.timeline.length - 1) },
      { label: "On board", html: (f) => (f.gone ? `<span class="muted">left ${h(f.gone.slice(11))}</span>` : `since ${h((f.first_seen || "").slice(11))}`) },
    ];
    const tableEl = table(columns, list, {
      sort: 0,
      desc: false,
      rowClass: (f) => (f.gone ? "muted" : ""),
      empty: `No ${dir} on the board.`,
      onRowClick: (f, tr) => toggleDetail(data, f, tr, columns.length),
    });
    main.append(panel(`${arrival ? "Arrivals" : "Departures"} (${list.length})`, tableEl, { tools: dir === "arrivals" || dirFilter !== "all" ? tools : null }));
  }
}

function dayMark(data, minutes) {
  const day = Math.floor(minutes / 1440);
  if (day === data.today) return "";
  const diff = day - data.today;
  return ` <span class="muted small">${diff > 0 ? "+" : ""}${diff}d</span>`;
}

function timeCell(data, text) {
  if (!text) return `<span class="muted">-</span>`;
  const m = minutesOf(data, text);
  return `${clock(m)}${dayMark(data, m)}`;
}

function toggleDetail(data, f, tr, span) {
  const next = tr.nextElementSibling;
  if (next && next.classList.contains("detail")) {
    next.remove();
    tr.classList.remove("selected");
    return;
  }
  tr.classList.add("selected");
  const sched = minutesOf(data, f.scheduled);
  const items = f.timeline.map((t, i) => {
    const prev = f.timeline[i - 1];
    const parts = [];
    const shownDelay = (s) => {
      const m = minutesOf(data, s.actual || s.estimated);
      return m === null ? null : m - sched;
    };
    if (!prev) parts.push(`first seen: status <b>${h(t.status || "none")}</b>${t.estimated ? `, estimated ${h(t.estimated.slice(11, 16))}` : ""}${t.remark ? `, ${h(t.remark)}` : ""}`);
    else {
      if (t.estimated !== prev.estimated) parts.push(`estimate ${h(prev.estimated ? prev.estimated.slice(11, 16) : "none")} &rarr; <b>${h(t.estimated ? t.estimated.slice(11, 16) : "none")}</b>`);
      if (t.actual !== prev.actual) parts.push(`actual <b>${h(t.actual ? t.actual.slice(11, 16) : "none")}</b>`);
      if (t.status !== prev.status) parts.push(`status &rarr; <b>${h(t.status || "none")}</b>`);
      if (t.remark !== prev.remark) parts.push(`remark &rarr; <b>${h(t.remark || "none")}</b>`);
    }
    const d = shownDelay(t);
    return `<li><span class="when">${h((t.at || "").replace("T", " "))}</span>${parts.join("; ")}${d !== null ? ` <span class="muted">(shows ${fmt.dur(d)})</span>` : ""}</li>`;
  });
  if (f.gone) items.push(`<li><span class="when">${h(f.gone.replace("T", " "))}</span>no longer on the board</li>`);
  const detail = document.createElement("tr");
  detail.className = "detail";
  detail.innerHTML = `<td colspan="${span}"><b>${h(f.flight_number)}</b> scheduled ${h((f.scheduled || "").replace("T", " ").slice(0, 16))}. Changes seen by the archive:<ul class="timeline-list">${items.join("")}</ul></td>`;
  tr.after(detail);
}

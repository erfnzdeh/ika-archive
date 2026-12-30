import { clock, matches, minutesOf, stamp } from "../data.js";
import { MIN_PAST, model } from "../model.js";
import { median } from "../stats.js";
import { el, figures, fmt, h, panel, table } from "../ui.js";
import { airlineCell, delayChip, heading, pctText } from "./common.js";

export default function live(main, { data, filters }) {
  const m = model(data);
  main.append(
    heading(
      "Live board",
      `The board as of <b>${h(stamp(data, data.now).slice(11))}</b>, next to how each flight usually does. The page picks up new readings by itself, about every 10 minutes. Click a flight to see every change the board made to it.`,
    ),
  );
  const all = data.live.flights
    .map((f) => {
      const flight = { ...f, dir: f.dir === "arrivals" ? "arr" : "dep", fn: f.flight_number, ap: f.airport || "(unknown)", al: f.airline, sched: minutesOf(data, f.scheduled) };
      const past = (m.past.get(`${flight.fn}|${flight.dir}`) || []).filter((p) => p.act < flight.sched);
      const waiting = !f.gone && f.state === "live" && f.basis !== "actual";
      return { ...flight, past, waiting, guess: waiting ? m.outlook(flight, data.now, f.delay) : null };
    })
    .filter((f) => matches(f, filters));
  const waiting = all.filter((f) => f.waiting);
  const onBoard = all.filter((f) => !f.gone);
  const left = all.filter((f) => f.gone);
  const later = waiting.filter((f) => f.guess?.source && f.guess.source !== "board" && f.guess.delay >= Math.max(15, f.delay + 15));

  main.append(
    panel(
      "On the board now",
      figures([
        { label: "Still to land", value: fmt.int(waiting.filter((f) => f.dir === "arr").length) },
        { label: "Still to leave", value: fmt.int(waiting.filter((f) => f.dir === "dep").length) },
        { label: "Shown as late", value: fmt.int(waiting.filter((f) => f.delay >= 15).length), sub: "15 minutes or more" },
        { label: "Likely later than shown", value: fmt.int(later.length), sub: "going by past flights" },
        { label: "Cancelled", value: fmt.int(onBoard.filter((f) => f.state === "cancelled").length) },
      ]),
    ),
  );

  const test = m.backtest(60);
  const miss = (key) => Math.round(median(test.map((r) => r[key])));
  const near = (key) => pctText(test.filter((r) => r[key] <= 15).length / test.length, 0);
  const note =
    `<b>Likely</b> is not from the airport. It is the board's own time once that shows a delay. Until then it is worked out from the way out (when the outbound flight left, less what this flight usually makes up), or else it is the flight's median delay. It needs ${MIN_PAST} earlier flights. ` +
    (test.length >= 50 ? `Checked on ${fmt.int(test.length)} past flights an hour ahead, using only what was known then: it was typically ${miss("ours")} minutes off (${near("ours")} within 15), the board ${miss("board")} (${near("board")}). Do not plan a connection on it.` : "");

  const dirs = filters.dir === "all" ? ["arr", "dep"] : [filters.dir];
  for (const dir of dirs) {
    const list = onBoard.filter((f) => f.dir === dir);
    main.append(panel(`${dir === "arr" ? "Arrivals" : "Departures"} (${list.length})`, board(data, list, dir, true), { note: dir === dirs[dirs.length - 1] ? note : null }));
  }
  if (left.length) main.append(panel(`Left the board in the last 3 hours (${left.length})`, board(data, left, null, false)));
}

function board(data, list, dir, likely) {
  const columns = [
    { label: "Sched.", value: (f) => f.sched, html: (f) => timeAt(data, f.sched) },
    {
      label: "Flight",
      value: (f) => f.fn,
      desc: false,
      html: (f) => `<a href="#flights?fn=${encodeURIComponent(f.fn || "")}" onclick="event.stopPropagation()"><b>${h(f.iata_code || f.fn)}</b></a> <span class="muted small wide">${h(f.fn)}</span>`,
    },
    { label: "Airline", cls: "wide", value: (f) => data.airlineName(f.al), desc: false, html: (f) => airlineCell(data, f.al) },
    { label: dir === "arr" ? "From" : dir === "dep" ? "To" : "Route", value: (f) => f.ap, desc: false, html: (f) => `${dir ? "" : f.dir === "arr" ? "from " : "to "}${h(f.ap)}${f.airport_two ? ` / ${h(f.airport_two)}` : ""}` },
    { label: "Status", cls: "wide", html: (f) => `${h(f.status || "")}${f.remark ? ` <span class="muted">${h(f.remark)}</span>` : ""}` },
    { label: "Board time", cls: "wide", align: "r", html: (f) => (f.actual || f.estimated ? timeAt(data, minutesOf(data, f.actual || f.estimated)) : `<span class="muted">-</span>`) },
    { label: "Delay", align: "r", value: (f) => f.delay, html: delayCell },
    likely && { label: "Likely", align: "r", value: (f) => f.guess?.delay ?? null, html: (f) => likelyCell(data, f), title: "What past flights suggest; see the note below" },
    { label: "Usually", cls: "wide", value: (f) => (f.past.length ? f.past.filter((p) => p.delay >= 15).length / f.past.length : null), html: record, title: "How this flight number did before" },
    { cls: "wide", label: dir === "arr" ? "Belt" : dir === "dep" ? "Gate, counters" : "Gate or belt", html: (f) => (f.dir === "arr" ? h(f.belt || "") : `${h(f.gate || "")}${f.check_in ? ` <span class="muted small">${h(f.check_in)}</span>` : ""}`) },
  ].filter(Boolean);
  return table(columns, list, { sort: 0, desc: !likely, empty: "Nothing on the board.", onRowClick: (f, tr) => toggleDetail(data, f, tr, columns.length) });
}

function delayCell(f) {
  if (f.state === "cancelled") return `<span class="chip cancelled">CNL</span>`;
  if (f.state === "diverted") return `<span class="chip cancelled">DIV</span>`;
  if (f.delay === null) return `<span class="muted">-</span>`;
  return f.waiting ? `<span class="chip pending" title="Expected by the board">${fmt.dur(f.delay)}</span>` : delayChip(f.delay);
}

function likelyCell(data, f) {
  const g = f.guess;
  if (!g || !g.source) return `<span class="muted">-</span>`;
  if (g.source === "board") return `<span class="muted">as shown</span>`;
  // To 5 minutes: more would promise a precision it does not have.
  const at = 5 * Math.round((f.sched + g.delay) / 5);
  const text = `${timeAt(data, at)}`;
  return g.delay >= f.delay + 15 && g.delay >= 15 ? `<b class="trend-up">${text}</b>` : text;
}

function record(f) {
  const n = f.past.length;
  if (!n) return `<span class="muted">new flight number</span>`;
  const late = f.past.filter((p) => p.delay >= 15).length;
  return `late ${late} of ${n} <span class="muted small">(${n >= 3 ? `typically ${fmt.dur(median(f.past.map((p) => p.delay)))}` : "few flights"})</span>`;
}

function timeAt(data, minutes) {
  const diff = Math.floor(minutes / 1440) - data.today;
  return `${clock(minutes)}${diff ? ` <span class="muted small">${diff > 0 ? "+" : ""}${diff}d</span>` : ""}`;
}

// Why the likely time is what it is, in words.
function reason(data, f) {
  const g = f.guess || {};
  const out = g.out;
  const parts = [];
  if (out && out.state === "cancelled") parts.push(`Its outbound flight ${h(data.ticket(out.fn))} was cancelled.`);
  else if (out && out.act !== null) parts.push(`Its outbound flight ${h(data.ticket(out.fn))} left at ${clock(out.act)}, ${out.delay >= 0 ? `${fmt.dur(out.delay)} late` : `${fmt.dur(-out.delay)} early`}.`);
  else if (out && data.now > out.sched) parts.push(`Its outbound flight ${h(data.ticket(out.fn))}, due out at ${clock(out.sched)}, has not left yet.`);
  if (g.source === "leg") parts.push(`${h(data.ticket(f.fn))} usually ${g.gained >= 0 ? `makes up ${fmt.dur(g.gained)}` : `loses another ${fmt.dur(-g.gained)}`} on the way back (${g.n} earlier trips).`);
  if (f.past.length) parts.push(`This flight number was ${record(f)}.`);
  return parts.length ? `<p class="note">${parts.join(" ")}</p>` : "";
}

function toggleDetail(data, f, tr, span) {
  const next = tr.nextElementSibling;
  if (next && next.classList.contains("detail")) {
    next.remove();
    tr.classList.remove("selected");
    return;
  }
  tr.classList.add("selected");
  const items = f.timeline.map((t, i) => {
    const prev = f.timeline[i - 1];
    const parts = [];
    const shownDelay = (s) => {
      const m = minutesOf(data, s.actual || s.estimated);
      return m === null ? null : m - f.sched;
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
  tr.after(
    el(
      "tr",
      { class: "detail", html: `<td colspan="${span}"><b>${h(f.iata_code || f.fn)}</b>, terminal ${h(f.terminal || "unknown")}, scheduled ${h((f.scheduled || "").replace("T", " ").slice(0, 16))}.${reason(data, f)} Changes seen by the archive:<ul class="timeline-list">${items.join("")}</ul></td>` },
    ),
  );
}

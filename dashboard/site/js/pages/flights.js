import { BANDS, CANCELLED_COLOR, bandOf, custom, esc, legend, niceTicks, scale } from "../charts.js";
import { clock, groupBy, inWindow, isoDate, weekdayOf } from "../data.js";
import { model, typeName } from "../model.js";
import { median, mode, quantile } from "../stats.js";
import { el, figures, fmt, h, panel, table } from "../ui.js";
import { MIN_N, airlineCell, chip, dayLink, flightLink, flightTitle, heading, minText, mixCell, periodText, summarize, tipLines } from "./common.js";

const MIN_FLIGHTS = 5;

export default function flights(main, ctx) {
  const { data, filters, params } = ctx;
  main.append(
    heading("Flight numbers", "The record of one flight number: how late it usually is, and what to allow for. Use the number on the ticket (W5 1101) or on the board (IRM1101)."),
  );

  // Every number under both of its names.
  const known = new Map();
  for (const f of data.flights) if (f.fn) known.set(data.ticket(f.fn), f).set(f.fn, f);
  const input = el("input", { type: "search", list: "fn-list", value: params.fn ? data.ticket(params.fn) : "", placeholder: "e.g. W5 1101", size: 14, "aria-label": "Flight number" });
  const datalist = el(
    "datalist",
    { id: "fn-list" },
    [...new Map([...known.values()].map((f) => [f.fn, f])).values()]
      .sort((a, b) => a.fn.localeCompare(b.fn))
      .map((f) => el("option", { value: data.ticket(f.fn) }, h(`${f.fn}, ${data.airlineName(f.al)} ${f.dir === "arr" ? "from" : "to"} ${f.ap}`))),
  );
  const show = () => {
    const value = input.value.trim().toUpperCase().replace(/[\s-]+/g, "");
    const fn = known.get(value)?.fn ?? value;
    if (fn !== (params.fn || "")) ctx.setParams({ fn });
  };
  input.addEventListener("change", show);
  main.append(
    panel(
      "Look up a flight",
      el(
        "div",
        { class: "panel-tools" },
        el("label", { class: "control" }, "Flight number: ", input, datalist),
        el("button", { type: "button", onclick: show }, "Show"),
        params.fn ? el("button", { type: "button", onclick: () => ctx.setParams({ fn: "" }) }, "Clear") : null,
        el("span", { class: "muted small" }, "The lookup uses every flight of the last 90 days, whatever the filters."),
      ),
    ),
  );

  if (params.fn) main.append(...detail(data, known.get(params.fn)?.fn ?? params.fn));

  // --- every flight number ---
  const rows = records(inWindow(data, filters, filters.window)).filter((r) => r.d.n >= MIN_FLIGHTS);
  main.append(
    panel(
      `Every flight number, ${periodText(data, filters.window)}`,
      numbersTable(data, rows, { sort: 6, desc: true, limit: 25 }),
      { note: `Flight numbers with at least ${MIN_FLIGHTS} completed flights; ${rows.length} in this selection. Click a heading to sort, and again to turn the order round. <i>Allow for</i> is the delay that 4 in 5 flights stayed within.` },
    ),
  );
}

function records(list) {
  return [...groupBy(list.filter((f) => f.fn), (f) => `${f.fn}|${f.dir}`).values()].map((group) => {
    const last = group[group.length - 1];
    const s = summarize(group);
    return { fn: last.fn, al: last.al, dir: last.dir, ap: mode(group.map((f) => f.ap)), time: mode(group.map((f) => clock(f.sched))), p80: quantile(s.done.map((f) => f.delay), 0.8), ...s };
  });
}

function numbersTable(data, rows, options) {
  return table(
    [
      { label: "Flight", value: (r) => r.fn, desc: false, html: (r) => `${flightLink(r)} <span class="muted small wide">${h(data.ticket(r.fn))}</span>` },
      { label: "Airline", cls: "wide", value: (r) => data.airlineName(r.al), desc: false, html: (r) => airlineCell(data, r.al) },
      { label: "Route", value: (r) => r.ap, desc: false, html: (r) => `${r.dir === "arr" ? "from" : "to"} ${h(r.ap)}` },
      { label: "Usual time", cls: "wide", align: "r", value: (r) => r.time, desc: false, html: (r) => h(r.time) },
      { label: "Flights", align: "r", value: (r) => r.flights, html: (r) => fmt.int(r.flights) },
      { label: "How late", html: (r) => mixCell(r) },
      { label: "Typical delay", align: "r", value: (r) => r.d.median, html: (r) => minText(r.d.median) },
      { label: "Allow for", align: "r", value: (r) => r.p80, html: (r) => (r.d.n ? fmt.dur(Math.max(0, r.p80)) : fmt.min(null)), title: "4 in 5 flights were at most this late" },
      { label: "On time", align: "r", value: (r) => r.d.onTime, html: (r) => fmt.pct(r.d.onTime, 0) },
      { label: "Longest", cls: "wide", align: "r", value: (r) => r.d.max, html: (r) => fmt.dur(r.d.max) },
      { label: "Cancelled", cls: "wide", align: "r", value: (r) => r.cancelled, html: (r) => fmt.int(r.cancelled) },
    ],
    rows,
    options,
  );
}

function detail(data, fn) {
  const ops = data.flights.filter((f) => f.fn === fn);
  if (!ops.length) return [el("div", { class: "notice-box" }, `No flight ${h(fn)} in the last ${data.windowDays} days. Try the number on the ticket, such as W51101, or on the board, such as IRM1101.`)];
  const m = model(data);
  const s = summarize(ops);
  const last = ops[ops.length - 1];
  const p80 = quantile(s.done.map((f) => f.delay), 0.8);
  const late = s.done.filter((f) => f.delay >= 15).length;
  const told = s.done.filter((f) => f.said[60] !== null && f.said[60] < 15);
  const wrong = told.filter((f) => f.delay >= 15).length;
  const tails = groupBy(ops.filter((f) => f.reg), (f) => f.reg);
  const usual = [...tails.entries()].sort((a, b) => b[1].length - a[1].length)[0];

  // Where the delay comes from: the way out for a return, the aircraft's last landing for a departure.
  const notes = [];
  const trips = m.returns.filter((p) => p.back.fn === fn);
  if (trips.length >= MIN_FLIGHTS) {
    const gained = median(trips.map((p) => p.gained));
    notes.push(
      `It is the return of ${flightLink(trips[trips.length - 1].out)}, and usually comes back ${Math.abs(gained) < 5 ? "about as late as that flight left" : gained > 0 ? `${fmt.dur(gained)} less late than that flight left` : `${fmt.dur(-gained)} later than that flight left`} (${trips.length} trips).`,
    );
  }
  const turns = m.turns.filter((t) => t.dep.fn === fn);
  if (turns.length >= MIN_FLIGHTS && m.fastest !== null) {
    const tight = turns.filter((t) => t.spare < m.fastest);
    if (tight.length)
      notes.push(`On ${tight.length} of ${turns.length} days its aircraft had landed less than ${m.fastest} minutes before the departure time, too late to leave on time. It then left ${minText(median(tight.map((t) => t.dep.delay)))} late, typically.`);
    else notes.push(`On all ${turns.length} days with a known aircraft, the plane had landed in good time.`);
  }

  const others = records(data.flights.filter((f) => f.ap === last.ap && f.dir === last.dir && f.fn !== fn)).filter((r) => r.d.n >= MIN_FLIGHTS);
  const out = [
    panel(
      `${flightTitle(data, last)}, ${data.airlineName(last.al)}`,
      [
        figures([
          { label: "Late", value: `${late} of ${s.d.n}`, sub: "15 minutes or more" },
          { label: "Typical delay", value: minText(s.d.median), sub: `usual time ${h(mode(ops.map((f) => clock(f.sched))))}` },
          { label: "Allow for", value: s.d.n >= MIN_FLIGHTS ? fmt.dur(Math.max(0, p80)) : fmt.min(null), sub: s.d.n >= MIN_FLIGHTS ? "4 in 5 were within this" : "too few flights" },
          { label: "Longest", cls: "wide", value: fmt.dur(s.d.max) },
          { label: "Cancelled", cls: "wide", value: fmt.int(s.cancelled), sub: `of ${ops.length}` },
          { label: "Board too hopeful", value: told.length ? `${wrong} of ${told.length}` : fmt.min(null), sub: "&ldquo;On Time&rdquo; 1 h before, then late", title: "Flights the board showed as on time an hour before, that were 15 minutes late or more" },
          { label: "Usual aircraft", value: usual ? h(usual[0]) : fmt.min(null), sub: usual ? `${h(typeName(usual[1][0].type))}, ${usual[1].length} of ${ops.filter((f) => f.reg).length}` : "not known" },
        ]),
        notes.length ? el("p", { class: "note", html: notes.join(" ") }) : null,
        legend([...BANDS, { name: "Cancelled", color: CANCELLED_COLOR }, { name: "What the board said 1 h before", color: "var(--ink)", type: "line" }]),
        opsChart(data, ops),
        table(
          [
            { label: "Date", value: (f) => f.sched, html: (f) => `${dayLink(data, f.day)} <span class="muted small">${weekdayOf(data, f.day)}</span>` },
            { label: "Scheduled", align: "r", html: (f) => clock(f.sched) },
            { label: last.dir === "arr" ? "Landed" : "Left", align: "r", html: (f) => (f.act === null ? fmt.min(null) : `${clock(f.act)}${f.basis === "actual" ? "" : ` <span class="muted" title="The board gave no actual time; this is its last word">*</span>`}`) },
            { label: "Delay", align: "r", value: (f) => f.delay, html: (f) => chip(f) },
            { label: "Board, 1 h before", align: "r", value: (f) => f.said[60], html: (f) => (f.said[60] === null ? fmt.min(null) : f.said[60] < 15 ? "on time" : `${fmt.dur(f.said[60])} late`) },
            { label: "Aircraft", cls: "wide", value: (f) => f.reg, desc: false, html: (f) => (f.reg ? `${h(f.reg)} <span class="muted small">${h(f.type || "")}</span>` : fmt.min(null)) },
            { label: last.dir === "arr" ? "Belt" : "Gate", html: (f) => h(f.spot || "") },
            { label: "Last status", cls: "wide", html: (f) => h(f.status || "") },
          ],
          ops,
          { sort: 0, desc: true, limit: 10 },
        ),
      ],
      { tools: el("a", { href: `feeds/flights/${encodeURIComponent(fn)}.xml` }, "RSS feed of this flight"), note: s.d.n < MIN_N ? `Only ${s.d.n} completed flights so far: read these figures with care.` : "Aircraft are known from the day after." },
    ),
  ];
  if (others.length)
    out.push(
      panel(`Other flights ${last.dir === "arr" ? "from" : "to"} ${last.ap}`, numbersTable(data, others, { sort: 6, desc: false, limit: 10 }), {
        note: `Least late first, over the last ${data.windowDays} days.`,
      }),
    );
  return out;
}

// One bar per flight from its scheduled time (the zero line), up if late and down if early, with a
// tick where the board said it would be an hour before.
function opsChart(data, ops) {
  return custom((wrap, width) => {
    const height = 210;
    const m = { l: 54, r: 10, t: 10, b: 24 };
    const values = ops.flatMap((f) => [f.delay, f.said[60]]).filter((v) => v !== null);
    const ticks = niceTicks(Math.min(0, ...values), Math.max(30, ...values), 4);
    const Y = scale(ticks[0], ticks[ticks.length - 1], height - m.b, m.t);
    const band = (width - m.l - m.r) / ops.length;
    const barW = Math.max(2, Math.min(40, band * 0.7));
    let svg = `<svg width="${width}" height="${height}" class="plot">`;
    for (const t of ticks)
      svg += `<line class="grid${t === 0 ? " zero" : ""}" x1="${m.l}" x2="${width - m.r}" y1="${Y(t)}" y2="${Y(t)}"/><text class="tick" x="${m.l - 5}" y="${Y(t) + 3.5}" text-anchor="end">${t}</text>`;
    const every = Math.ceil(46 / band);
    ops.forEach((f, i) => {
      const cx = m.l + band * (i + 0.5);
      if (f.state === "cancelled" || f.state === "diverted") svg += `<path d="M${cx - 4},${Y(0) - 12}l8,8m0,-8l-8,8" style="stroke:${CANCELLED_COLOR};stroke-width:2"/>`;
      else if (f.delay !== null) {
        const top = Y(Math.max(0, f.delay));
        svg += `<rect class="bar" x="${cx - barW / 2}" y="${top}" width="${barW}" height="${Math.max(2, Y(Math.min(0, f.delay)) - top)}" style="fill:${f.final ? bandOf(f.delay).color : "var(--muted-mark)"}"/>`;
      }
      if (f.said[60] !== null) svg += `<line x1="${cx - barW / 2 - 3}" x2="${cx + barW / 2 + 3}" y1="${Y(f.said[60])}" y2="${Y(f.said[60])}" style="stroke:var(--ink);stroke-width:2"/>`;
      if ((ops.length - 1 - i) % every === 0) svg += `<text class="tick" x="${cx}" y="${height - m.b + 15}" text-anchor="middle">${isoDate(data, f.day).slice(5)}</text>`;
      const tip = tipLines(`${weekdayOf(data, f.day)} ${isoDate(data, f.day)}`, [
        ["Scheduled", clock(f.sched)],
        ["Delay", f.delay === null ? h(f.state) : `${minText(f.delay)}${f.final ? "" : " (expected)"}`],
        ["Board, 1 h before", f.said[60] === null ? "n/a" : f.said[60] < 15 ? "on time" : `${fmt.dur(f.said[60])} late`],
        f.reg && ["Aircraft", h(f.reg)],
      ]);
      svg += `<rect class="hit" x="${m.l + band * i}" y="${m.t}" width="${band}" height="${height - m.t - m.b}" data-tip="${esc(tip)}"/>`;
    });
    svg += `<text class="axis-title" transform="translate(12,${(m.t + height - m.b) / 2}) rotate(-90)" text-anchor="middle">Minutes late</text>`;
    wrap.innerHTML = svg + "</svg>";
  });
}

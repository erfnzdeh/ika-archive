import { BANDS, CANCELLED_COLOR, bandOf, barChart, custom, esc, legend, scale } from "../charts.js";
import { clock, groupBy, isoDate, matches, weekdayOf } from "../data.js";
import { el, figures, fmt, h, panel, row, selectControl, table } from "../ui.js";
import { MIN_N, airlineCell, chip, flightLink, heading, minText, pctText, summarize, tipLines } from "./common.js";

export default function day(main, ctx) {
  const { data, filters, params } = ctx;
  const days = [...new Set(data.flights.map((f) => f.day))].sort((a, b) => b - a);
  if (!days.length) {
    main.append(heading("Day view", "No flights archived yet."));
    return;
  }
  const requested = params.d ? days.find((d) => isoDate(data, d) === params.d) : undefined;
  const current = requested ?? days.find((d) => d <= data.today) ?? days[0];
  const index = days.indexOf(current);
  const label = `${weekdayOf(data, current)} ${isoDate(data, current)}`;
  main.append(heading(`Day view: ${label}`, "Every flight scheduled on one day, drawn on a timeline from its scheduled time to its final time."));

  const prev = days[index + 1];
  const next = days[index - 1];
  main.append(
    el(
      "div",
      { class: "panel-tools", style: "margin-bottom:10px" },
      el("button", { type: "button", disabled: prev === undefined, onclick: () => ctx.setParams({ d: isoDate(data, prev) }) }, "◀ Previous day"),
      selectControl("Day:", days.map((d) => [isoDate(data, d), `${weekdayOf(data, d)} ${isoDate(data, d)}`]), isoDate(data, current), (v) => ctx.setParams({ d: v })),
      el("button", { type: "button", disabled: next === undefined, onclick: () => ctx.setParams({ d: isoDate(data, next) }) }, "Next day ▶"),
    ),
  );

  const flights = data.flights.filter((f) => f.day === current && matches(f, filters)).sort((a, b) => a.sched - b.sched);
  const s = summarize(flights, filters);
  const partial = current === data.today;
  main.append(
    panel(
      `Summary of ${label}`,
      figures([
        { label: "Scheduled", value: fmt.int(s.flights), sub: `${flights.filter((f) => f.dir === "arr").length} arrivals, ${flights.filter((f) => f.dir === "dep").length} departures` },
        { label: "Completed", value: fmt.int(s.d.n), sub: partial ? "day still in progress" : "" },
        { label: "On time", value: fmt.pct(s.d.onTime), sub: s.d.n >= MIN_N ? `95% CI ${fmt.pct(s.d.onTimeLo, 0)} to ${fmt.pct(s.d.onTimeHi, 0)}` : "" },
        { label: "Median delay", value: s.d.n ? `${fmt.min(s.d.median)} min` : fmt.min(null), sub: `mean ${minText(s.d.mean)}` },
        { label: "1 h+ late", value: fmt.pct(s.d.over60) },
        { label: "Longest", value: fmt.dur(s.d.max) },
        { label: "Cancelled", value: fmt.int(s.cancelled) },
      ]),
    ),
  );

  const dirs = filters.dir === "all" ? ["arr", "dep"] : [filters.dir];
  for (const dir of dirs) {
    const list = flights.filter((f) => f.dir === dir);
    main.append(
      panel(
        `${dir === "arr" ? "Arrivals" : "Departures"} timeline (${list.length})`,
        [legend([{ name: "Scheduled time", color: "var(--ink)" }, ...BANDS, { name: "Expected, not final", color: "var(--muted-mark)" }, { name: "Cancelled", color: CANCELLED_COLOR }]), gantt(data, list, current)],
        { note: "Each row is a flight: the tick is its scheduled time, the bar runs to its final (or currently expected) time. Hover a row for details." },
      ),
    );
  }

  // --- hourly profile of the day ---
  const hours = Array.from({ length: 24 }, (_, i) => i);
  const byHour = groupBy(s.done, (f) => f.hour);
  const cancelledByHour = hours.map((hr) => flights.filter((f) => f.hour === hr && f.state === "cancelled").length);
  main.append(
    row(
      panel(
        "Flights by scheduled hour",
        [
          legend([...BANDS, { name: "Cancelled", color: CANCELLED_COLOR }]),
          barChart({
            categories: hours.map((hr) => String(hr).padStart(2, "0")),
            height: 200,
            yTitle: "Flights",
            stacks: [
              ...BANDS.map((band) => ({ name: band.name, color: band.color, values: hours.map((hr) => (byHour.get(hr) || []).filter((f) => band.test(f.delay)).length) })),
              { name: "Cancelled", color: CANCELLED_COLOR, values: cancelledByHour },
            ],
            tip: (i) =>
              tipLines(`${String(i).padStart(2, "0")}:00-${String(i).padStart(2, "0")}:59`, [
                ...BANDS.map((band) => [band.name, fmt.int((byHour.get(i) || []).filter((f) => band.test(f.delay)).length)]),
                ["Cancelled", fmt.int(cancelledByHour[i])],
              ]),
          }),
        ],
      ),
      panel(
        "Airlines on this day",
        table(
          [
            { label: "Airline", value: (r) => data.airlineName(r.code), desc: false, html: (r) => airlineCell(data, r.code) },
            { label: "Flights", align: "r", value: (r) => r.flights, html: (r) => fmt.int(r.flights) },
            { label: "Done", align: "r", value: (r) => r.d.n, html: (r) => fmt.int(r.d.n) },
            { label: "On time", align: "r", value: (r) => r.d.onTime, html: (r) => fmt.pct(r.d.onTime, 0) },
            { label: "Median", align: "r", value: (r) => r.d.median, html: (r) => fmt.min(r.d.median) },
            { label: "Longest", align: "r", value: (r) => r.d.max, html: (r) => fmt.dur(r.d.max) },
            { label: "Cancelled", align: "r", value: (r) => r.cancelled, html: (r) => fmt.int(r.cancelled) },
          ],
          [...groupBy(flights, (f) => f.al).entries()].map(([code, list]) => ({ code, ...summarize(list, filters) })),
          { sort: 1, desc: true },
        ),
      ),
    ),
  );

  main.append(
    panel(
      `All flights on ${label}`,
      table(
        [
          { label: "Sched.", value: (f) => f.sched, html: (f) => clock(f.sched) },
          { label: "Dir.", html: (f) => (f.dir === "arr" ? "Arr" : "Dep") },
          { label: "Flight", value: (f) => f.fn, desc: false, html: (f) => flightLink(f) },
          { label: "Airline", value: (f) => data.airlineName(f.al), desc: false, html: (f) => airlineCell(data, f.al) },
          { label: "Route", value: (f) => f.ap, desc: false, html: (f) => `${f.dir === "arr" ? "from" : "to"} ${h(f.ap)}` },
          { label: "Term.", html: (f) => h(f.term) },
          { label: "Final", align: "r", html: (f) => (f.delay === null ? `<span class="muted">-</span>` : clock(f.sched + f.delay)) },
          { label: "Delay", align: "r", value: (f) => f.delay, html: (f) => chip(f) },
          { label: "Basis", html: (f) => `<span class="muted">${h(f.basis || "-")}</span>` },
          { label: "Revisions", align: "r", value: (f) => f.revs, html: (f) => fmt.int(f.revs) },
          { label: "Last status", html: (f) => `${h(f.status || "")} <span class="muted">${h(f.remark || "")}</span>` },
        ],
        flights,
        { sort: 0, desc: false },
      ),
    ),
  );
}

function gantt(data, list, day) {
  return custom((wrap, width) => {
    if (!list.length) {
      wrap.innerHTML = `<div class="nodata">No flights.</div>`;
      return;
    }
    const start = day * 1440;
    const ends = list.map((f) => (f.delay !== null ? f.sched + Math.max(0, f.delay) : f.sched));
    const end = Math.max(start + 1440, ...ends.map((e) => Math.ceil((e - start) / 60) * 60 + start));
    const rowH = list.length > 80 ? 9 : list.length > 40 ? 12 : 16;
    const m = { l: 92, r: 12, t: 18, b: 6 };
    const height = m.t + m.b + list.length * rowH;
    const X = scale(start, end, m.l, width - m.r);
    let svg = `<svg width="${width}" height="${height}" class="plot">`;
    const step = (end - start) / 60 > 30 ? 180 : 120;
    for (let t = start; t <= end; t += step / 2) {
      const major = (t - start) % step === 0;
      svg += `<line class="grid" x1="${X(t)}" x2="${X(t)}" y1="${m.t}" y2="${height - m.b}" ${major ? "" : 'stroke-dasharray="2 3"'}/>`;
      if (major) svg += `<text class="tick" x="${X(t)}" y="11" text-anchor="middle">${clock(t)}${t - start >= 1440 ? "+1" : ""}</text>`;
    }
    if (data.now >= start && data.now <= end) {
      svg += `<line x1="${X(data.now)}" x2="${X(data.now)}" y1="${m.t - 4}" y2="${height - m.b}" style="stroke:var(--critical);stroke-width:1.5"/>`;
      svg += `<text class="tick" x="${X(data.now) + 3}" y="${m.t - 6}" style="fill:var(--critical)">now</text>`;
    }
    list.forEach((f, i) => {
      const y = m.t + i * rowH;
      const yc = y + rowH / 2;
      const fs = rowH >= 12 ? 9.5 : 8;
      svg += `<text class="label" x="${m.l - 4}" y="${yc + 3}" text-anchor="end" style="font-size:${fs}px">${esc(f.fn || "?")}</text>`;
      if (f.state === "cancelled" || f.state === "diverted") {
        svg += `<path d="M${X(f.sched) - 3},${yc - 3}l6,6m0,-6l-6,6" style="stroke:${CANCELLED_COLOR};stroke-width:1.5"/>`;
        svg += `<text class="tick" x="${X(f.sched) + 6}" y="${yc + 3}" style="font-size:${fs}px">${f.state === "cancelled" ? "cancelled" : "diverted"}</text>`;
      } else if (f.delay !== null) {
        const a = X(f.sched + Math.min(0, f.delay));
        const b = X(f.sched + Math.max(0, f.delay));
        const color = f.final ? bandOf(f.delay).color : "var(--muted-mark)";
        svg += `<rect x="${a}" y="${y + 2}" width="${Math.max(2, b - a)}" height="${rowH - 4}" style="fill:${color}" class="bar"/>`;
      }
      svg += `<line x1="${X(f.sched)}" x2="${X(f.sched)}" y1="${y + 1}" y2="${y + rowH - 1}" style="stroke:var(--ink);stroke-width:1.5"/>`;
      const tip = tipLines(`${f.fn}: ${f.dir === "arr" ? "from" : "to"} ${f.ap}`, [
        ["Airline", h(data.airlineName(f.al))],
        ["Scheduled", clock(f.sched)],
        ["Final", f.delay === null ? "n/a" : `${clock(f.sched + f.delay)}${f.final ? "" : " (expected)"}`],
        ["Delay", f.delay === null ? "n/a" : `${f.delay} min`],
        ["State", f.state],
        ["Terminal", h(f.term)],
        ["Status", h(`${f.status || ""} ${f.remark || ""}`)],
      ]);
      svg += `<rect class="hit gantt-row" x="0" y="${y}" width="${width}" height="${rowH}" data-tip="${esc(tip)}"/>`;
    });
    wrap.innerHTML = svg + "</svg>";
  });
}

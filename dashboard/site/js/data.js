// Loading the data files and selecting flights.

const DAY = 1440;
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
// The Iranian week starts on Saturday. Values are Python weekdays (Monday = 0).
export const WEEK_ORDER = [5, 6, 0, 1, 2, 3, 4];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

async function getJSON(name) {
  const response = await fetch(`data/${name}`, { cache: "no-cache" });
  if (!response.ok) throw new Error(`data/${name}: HTTP ${response.status}`);
  return response.json();
}

export async function load() {
  const [facts, summary, live] = await Promise.all([getJSON("facts.json"), getJSON("summary.json"), getJSON("live.json")]);
  return decode(facts, summary, live);
}

function decode(facts, summary, live) {
  const col = Object.fromEntries(facts.columns.map((name, i) => [name, i]));
  const cats = facts.categories;
  const cat = (name, row) => {
    const v = row[col[name]];
    return v === null || v === undefined ? null : cats[name][v];
  };
  const [y, m, d] = facts.base.split("-").map(Number);
  const baseUTC = Date.UTC(y, m - 1, d);
  const airlines = { ...summary.airline_names, ...facts.airlines };
  const leads = facts.columns.filter((name) => /^board\d+$/.test(name)).map((name) => [Number(name.slice(5)), col[name]]);
  const flights = facts.rows.map((r) => {
    const sched = r[col.sched];
    const day = Math.floor(sched / DAY);
    return {
      dir: facts.directions[r[col.dir]] === "arrivals" ? "arr" : "dep",
      id: r[col.id],
      sched,
      day,
      hour: Math.floor((sched - day * DAY) / 60),
      wd: (facts.base_weekday + day) % 7,
      fn: cat("fn", r),
      al: cat("al", r) || "?",
      ap: cat("ap", r) || "(unknown)",
      ap2: cat("ap2", r),
      term: cat("term", r) || "(unknown)",
      status: cat("status", r),
      remark: cat("remark", r),
      state: cat("state", r),
      final: r[col.final] === 1,
      delay: r[col.delay],
      basis: cat("basis", r),
      firstDelay: r[col.first_delay],
      maxDelay: r[col.max_delay],
      revs: r[col.revs],
      notice: r[col.notice],
      flipped: r[col.flipped] === 1,
      estErr: r[col.est_err],
      seen: r[col.seen],
      gone: r[col.gone],
      changes: r[col.changes],
      spot: cat("spot", r),
      reg: cat("reg", r),
      type: cat("type", r),
      // Final time, once the flight is done.
      act: r[col.final] === 1 && r[col.delay] !== null ? sched + r[col.delay] : null,
      // said[60]: the delay the board showed 60 minutes before the scheduled time, or null.
      said: Object.fromEntries(leads.map(([lead, i]) => [lead, r[i]])),
    };
  });
  const days = Math.floor(facts.now / DAY) + 1;
  const firstDay = flights.length ? Math.min(...flights.map((f) => f.day)) : days - 1;
  return {
    flights,
    summary,
    live,
    now: facts.now,
    today: Math.floor(facts.now / DAY),
    days,
    firstDay,
    baseUTC,
    baseWeekday: facts.base_weekday,
    windowDays: facts.window_days,
    generatedAt: facts.generated_at,
    airlines,
    airlineName: (code) => airlines[code]?.name || code,
    // The number on the ticket (W51101) of a flight number on the board (IRM1101).
    ticket: (fn) => {
      const m = /^([A-Z]+)(\d.*)$/.exec(fn || "");
      return m && airlines[m[1]]?.iata ? airlines[m[1]].iata + m[2] : fn;
    },
    airports: [...new Set(flights.map((f) => f.ap))].sort(),
    airlineCodes: [...new Set(flights.map((f) => f.al))].sort(),
  };
}

// --- time -------------------------------------------------------------------------------------------

export function dateOf(data, day) {
  return new Date(data.baseUTC + day * 86400000);
}

export function isoDate(data, day) {
  return dateOf(data, day).toISOString().slice(0, 10);
}

export function shortDate(data, day) {
  const date = dateOf(data, day);
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
}

export function weekdayOf(data, day) {
  return WEEKDAYS[(data.baseWeekday + day) % 7];
}

export function clock(minutes) {
  if (minutes === null || minutes === undefined) return "";
  const m = ((Math.round(minutes) % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function stamp(data, minutes) {
  if (minutes === null || minutes === undefined) return "";
  return `${isoDate(data, Math.floor(minutes / DAY))} ${clock(minutes)}`;
}

// "Tehran local" ISO text, as in live.json, to minutes since base.
export function minutesOf(data, text) {
  if (!text) return null;
  const [date, time = "00:00"] = text.split("T");
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - data.baseUTC) / 60000) + hh * 60 + mm;
}

// --- selection --------------------------------------------------------------------------------------

export const WINDOWS = [
  [1, "Last 24 hours"],
  [7, "Last 7 days"],
  [14, "Last 14 days"],
  [30, "Last 30 days"],
  [90, "Last 90 days"],
];

export function windowLabel(days) {
  return (WINDOWS.find(([d]) => d === days) || [days, `Last ${days} days`])[1];
}

// Flights matching the filters other than the time window.
export function matches(f, filters) {
  if (filters.dir !== "all" && f.dir !== filters.dir) return false;
  if (filters.ap !== "all" && f.ap !== filters.ap) return false;
  if (filters.al !== "all" && f.al !== filters.al) return false;
  return true;
}

// Flights scheduled in the `days` before `end` (default: now) that match the filters.
export function inWindow(data, filters, days, end = data.now) {
  const start = end - days * DAY;
  return data.flights.filter((f) => f.sched > start && f.sched <= end && matches(f, filters));
}

// Flights whose delay is final.
export function completed(flights) {
  return flights.filter((f) => f.final && f.delay !== null);
}

export function delays(flights) {
  return flights.map((f) => f.delay);
}

export function groupBy(items, key) {
  const groups = new Map();
  for (const item of items) {
    const k = key(item);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  }
  return groups;
}

// How many days of data a window really has, given when the archive starts.
export function coveredDays(data, days) {
  const first = data.summary.archive.started_at || data.summary.archive.first_day;
  if (!first) return 0;
  const firstMinute = minutesOf(data, first.slice(0, 16));
  const span = (data.now - Math.max(firstMinute, data.now - days * DAY)) / DAY;
  return Math.max(0, Math.min(days, span));
}

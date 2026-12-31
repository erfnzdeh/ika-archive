// What the flights say about each other: which aircraft turned round into which departure, how a
// delay on the way out comes back, and what that suggests for a flight still on the board.

import { groupBy } from "./data.js";
import { median, quantile } from "./stats.js";

const DAY = 1440;

// A guess from the past needs this many earlier flights.
export const MIN_PAST = 5;
// The outbound leg overrides a delay shown by the board only if it implies this much more.
const LEG_OVERRIDES = 30;

const cache = new WeakMap();

// The derived tables of a data set, computed once.
export function model(data) {
  if (!cache.has(data)) cache.set(data, build(data));
  return cache.get(data);
}

// Flight numbers come in pairs, an even number out and the next odd one back (IRB9700 / IRB9701).
function pairKey(f) {
  const m = /^([A-Z]+)(\d+)$/.exec(f.fn || "");
  return m ? `${m[1]}|${Math.floor(Number(m[2]) / 2)}|${f.ap}` : null;
}

function build(data) {
  const past = groupBy(data.flights.filter((f) => f.act !== null && f.fn), (f) => `${f.fn}|${f.dir}`);
  const departures = groupBy(data.flights.filter((f) => f.dir === "dep" && pairKey(f)), pairKey);

  // The departure that an arrival is the return of: the last one within a day before it.
  const outbound = (f) => {
    if (f.dir !== "arr") return null;
    const list = (departures.get(pairKey(f)) || []).filter((d) => d.sched < f.sched && f.sched - d.sched <= DAY);
    return list.length ? list.reduce((a, b) => (b.sched > a.sched ? b : a)) : null;
  };

  const returns = [];
  for (const f of data.flights) {
    if (f.dir !== "arr" || f.act === null) continue;
    const out = outbound(f);
    if (out && out.act !== null) returns.push({ out, back: f, gained: out.delay - f.delay });
  }
  const returnsBy = groupBy(returns, (p) => p.back.fn);

  // Consecutive flights of one aircraft, in the order they really happened: an arrival, then a departure.
  const turns = [];
  for (const [reg, list] of groupBy(data.flights.filter((f) => f.reg && f.act !== null), (f) => f.reg)) {
    const flown = [...list].sort((a, b) => a.act - b.act);
    for (let i = 1; i < flown.length; i++) {
      const arr = flown[i - 1];
      const dep = flown[i];
      const plan = dep.sched - arr.sched;
      if (arr.dir !== "arr" || dep.dir !== "dep" || plan <= 0 || plan > DAY) continue;
      // `spare` is what the aircraft had left before its departure time when it landed.
      turns.push({ reg, arr, dep, plan, spare: dep.sched - arr.act, ground: dep.act - arr.act });
    }
  }
  // 99 in 100 turnarounds took longer than this, to the nearest 5 minutes.
  const fastest = turns.length >= 30 ? 5 * Math.round(quantile(turns.map((t) => t.ground), 0.01) / 5) : null;

  // What the past suggests for a flight, knowing only what was known at `at`.
  //   shown: the delay the board shows at that moment
  // Returns {delay, source, out, gained, n} or null. source: "board", "leg" (the way out), "record".
  const outlook = (f, at, shown) => {
    if (shown === null || shown === undefined) return null;
    const out = outbound(f);
    let leg = null;
    if (out && out.act !== null && out.act <= at) {
      const gains = (returnsBy.get(f.fn) || []).filter((p) => p.back.act < at).map((p) => p.gained);
      if (gains.length >= MIN_PAST) leg = { delay: out.delay - median(gains), source: "leg", gained: median(gains), n: gains.length };
    }
    let guess = null;
    if (shown >= 15) guess = leg && leg.delay >= shown + LEG_OVERRIDES ? leg : { delay: shown, source: "board" };
    else if (leg) guess = leg;
    else {
      const before = (past.get(`${f.fn}|${f.dir}`) || []).filter((p) => p.act < at).map((p) => p.delay);
      if (before.length >= MIN_PAST) guess = { delay: median(before), source: "record", n: before.length };
    }
    // It has not happened yet, so it cannot be earlier than now.
    return guess ? { ...guess, delay: Math.max(guess.delay, at - f.sched), out } : { delay: null, source: null, out };
  };

  // How the outlook would have done one hour ahead, next to the board, on flights where they differ.
  const backtest = (lead = 60) => {
    const rows = [];
    for (const f of data.flights) {
      if (f.act === null || f.said[lead] === null || f.said[lead] === undefined) continue;
      const guess = outlook(f, f.sched - lead, f.said[lead]);
      if (!guess || !guess.source || guess.source === "board") continue;
      rows.push({ f, source: guess.source, ours: Math.abs(f.delay - guess.delay), board: Math.abs(f.delay - f.said[lead]) });
    }
    return rows;
  };

  return { past, outbound, returns, turns, fastest, outlook, backtest };
}

export const TYPE_NAMES = {
  A306: "Airbus A300-600",
  A310: "Airbus A310",
  A319: "Airbus A319",
  A320: "Airbus A320",
  A20N: "Airbus A320neo",
  A321: "Airbus A321",
  A21N: "Airbus A321neo",
  A332: "Airbus A330-200",
  A333: "Airbus A330-300",
  A342: "Airbus A340-200",
  A343: "Airbus A340-300",
  A346: "Airbus A340-600",
  B733: "Boeing 737-300",
  B734: "Boeing 737-400",
  B735: "Boeing 737-500",
  B738: "Boeing 737-800",
  B744: "Boeing 747-400",
  B772: "Boeing 777-200",
  B77W: "Boeing 777-300ER",
  F100: "Fokker 100",
  MD82: "MD-82",
  MD83: "MD-83",
  MD88: "MD-88",
};

export const typeName = (code) => TYPE_NAMES[code] || code || "";

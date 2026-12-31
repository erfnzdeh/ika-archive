// Run with: node --test dashboard/site/js/model.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import { model } from "./model.js";

const DAY = 1440;

// A day's trip to Istanbul and back: out at 16:00, back at 23:45, by the same aircraft.
function trip(day, outDelay, backDelay, said = 0) {
  const flight = (dir, fn, at, delay) => ({
    dir,
    fn,
    al: "IRB",
    ap: "Istanbul",
    reg: "EP-MDT",
    sched: day * DAY + at,
    delay,
    act: delay === null ? null : day * DAY + at + delay,
    said: { 60: said },
  });
  return [flight("dep", "IRB9700", 960, outDelay), flight("arr", "IRB9701", 1425, backDelay)];
}

const past = [0, 1, 2, 3, 4, 5].flatMap((day) => trip(day, 30, 10));

test("a return is judged by how late its outbound flight left", () => {
  const [out, back] = trip(6, 180, null);
  const m = model({ flights: [...past, out, back] });
  const guess = m.outlook(back, out.act + 10, 0);
  // It usually makes up 20 minutes.
  assert.equal(guess.source, "leg");
  assert.equal(guess.delay, 160);
  assert.equal(guess.out, out);
});

test("before the outbound flight has left, only the record counts", () => {
  const [out, back] = trip(6, 180, null);
  const m = model({ flights: [...past, out, back] });
  const guess = m.outlook(back, out.act - 10, 0);
  assert.equal(guess.source, "record");
  assert.equal(guess.delay, 10);
});

test("the board's own delay stands unless the way out points to much more", () => {
  const [out, back] = trip(6, 180, null);
  const m = model({ flights: [...past, out, back] });
  assert.equal(m.outlook(back, out.act + 10, 60).source, "leg");
  assert.deepEqual([m.outlook(back, out.act + 10, 150).source, m.outlook(back, out.act + 10, 150).delay], ["board", 150]);
});

test("nothing is guessed from few flights, nor earlier than now", () => {
  const [out, back] = trip(3, 180, null);
  const few = model({ flights: [...past.slice(0, 6), out, back] });
  assert.equal(few.outlook(back, out.act + 10, 0).source, null);
  const [, last] = trip(6, null, null);
  const m = model({ flights: [...past, last] });
  assert.equal(m.outlook(last, last.sched + 45, 0).delay, 45);
});

test("the backtest does not look ahead", () => {
  // The first five trips have too little past; the sixth has exactly enough.
  const rows = model({ flights: past }).backtest(60);
  const returns = rows.filter((r) => r.f.dir === "arr");
  assert.equal(returns.length, 1);
  assert.equal(returns[0].f, past[11]);
  assert.deepEqual([returns[0].ours, returns[0].board], [0, 10]);
});

test("a turnaround runs from landing to the next departure of the same aircraft", () => {
  const { turns } = model({ flights: past });
  assert.equal(turns.length, 5);
  const [first] = turns;
  assert.equal(first.arr.fn, "IRB9701");
  assert.equal(first.dep.fn, "IRB9700");
  assert.equal(first.plan, 960 + DAY - 1425);
  assert.equal(first.spare, first.plan - 10);
  assert.equal(first.ground, first.plan + 20);
});

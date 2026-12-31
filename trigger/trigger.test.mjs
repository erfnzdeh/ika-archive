import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import worker from "./src/index.js";
import { due } from "./src/timetable.js";

// January 2027, minute by minute.
const month = [];
for (let time = Date.parse("2027-01-01T00:00Z"); time < Date.parse("2027-02-01T00:00Z"); time += 60e3) {
  month.push(...due(new Date(time)).map((job) => ({ time: new Date(time).toISOString().slice(0, 16), ...job })));
}
const of = (workflow) => month.filter((job) => job.workflow === workflow);

test("every job starts when it should", () => {
  assert.equal(of("poll.yml").length, 31 * 24 * 6);
  assert.equal(of("watch.yml").length, 31 * 24);
  assert.equal(of("daily.yml").length, 31);
  assert.equal(of("aircraft.yml").length, 2 * 31);
  assert.deepEqual(
    of("backup.yml").map(({ time, inputs }) => [time, inputs.target]),
    [
      ["2027-01-01T22:30", "zenodo"],
      ...["03", "10", "17", "24", "31"].map((day) => [`2027-01-${day}T21:30`, "weekly"]),
    ],
  );
});

test("every workflow it starts exists and takes its inputs", () => {
  for (const { workflow, inputs } of month) {
    const text = readFileSync(new URL(`../.github/workflows/${workflow}`, import.meta.url), "utf8");
    assert.match(text, /^  workflow_dispatch:/m, workflow);
    if (inputs) assert.match(text, new RegExp(`options: \\[.*\\b${inputs.target}\\b`), `${workflow} ${inputs.target}`);
  }
});

test("a failed start is tried once more", async (t) => {
  const asked = [];
  t.mock.method(console, "log", () => {});
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    asked.push([url.split("/").slice(-2)[0], JSON.parse(body)]);
    return new Response(null, { status: asked.length === 1 ? 502 : 204 });
  });
  const at = (time) => worker.scheduled({ scheduledTime: Date.parse(time) }, { GITHUB_TOKEN: "t" });
  await at("2027-01-01T22:31Z");
  assert.equal(asked.length, 0);
  await at("2027-01-01T20:45Z");
  assert.deepEqual(asked, [["daily.yml", { ref: "main" }], ["daily.yml", { ref: "main" }]]);
});
